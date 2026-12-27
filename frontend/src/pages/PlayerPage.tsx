import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import Hls from 'hls.js';
import {
  ArrowLeft,
  AlertTriangle,
  CheckCircle2,
  Subtitles,
  Scissors,
  Download,
  Plus,
  Trash2,
  Save,
  Sparkles,
} from 'lucide-react';
import {
  api,
  FILTER_CATEGORIES,
  FilterAction,
  FilterManifest,
  FilterSegment,
  formatTimestamp,
  MediaItem,
  StreamStartResponse,
} from '../lib/api';

const ACTION_PRIORITY: Record<FilterAction, number> = {
  allow: 0,
  mute: 1,
  blackout: 2,
  blackout_mute: 3,
  skip: 4,
};

interface ActiveRule {
  start_ms: number;
  end_ms: number;
  category: string;
  action: FilterAction;
}

export function PlayerPage() {
  const { id } = useParams<{ id: string }>();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const userMutedRef = useRef<boolean>(false);
  const filterMutedRef = useRef<boolean>(false);

  const [item, setItem] = useState<MediaItem | null>(null);
  const [streamInfo, setStreamInfo] = useState<StreamStartResponse | null>(null);
  const [manifest, setManifest] = useState<FilterManifest | null>(null);
  const [manifestStatus, setManifestStatus] = useState<'loading' | 'present' | 'missing'>('loading');
  const [rules, setRules] = useState<Record<string, FilterAction>>({});

  const [selectedSub, setSelectedSub] = useState<string>('off');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [dismissMissingWarn, setDismissMissingWarn] = useState(false);

  // Real-time filter overlay state
  const [blackoutActive, setBlackoutActive] = useState(false);
  const [activeLabel, setActiveLabel] = useState('');
  const [skipToast, setSkipToast] = useState('');

  // Timestamp Editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [markStart, setMarkStart] = useState<number | null>(null);
  const [markEnd, setMarkEnd] = useState<number | null>(null);
  const [editCategory, setEditCategory] = useState('violence');
  const [editNote, setEditNote] = useState('');
  const [editorMsg, setEditorMsg] = useState('');
  const [generating, setGenerating] = useState(false);

  useEffect(() => {
    if (!id) return;
    let active = true;

    const init = async () => {
      setLoading(true);
      setError('');
      try {
        const [{ item: mediaItem }, prefs] = await Promise.all([
          api.getMedia(id),
          api.getFilterPrefs(),
        ]);
        if (!active) return;
        setItem(mediaItem);
        setRules(prefs.rules || {});

        const mf = await api.getManifest(mediaItem.file_id);
        if (!active) return;
        setManifest(mf.manifest);
        setManifestStatus(mf.status);

        const startSec = mediaItem.position_ms > 5000 && !mediaItem.completed ? mediaItem.position_ms / 1000 : 0;
        const stream = await api.startStream(mediaItem.file_id, startSec);
        if (!active) {
          if (stream.session_id) void api.stopHLS(stream.session_id);
          return;
        }
        setStreamInfo(stream);
        sessionIdRef.current = stream.session_id || null;
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Unable to start playback');
      } finally {
        if (active) setLoading(false);
      }
    };

    void init();

    return () => {
      active = false;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (sessionIdRef.current) {
        void api.stopHLS(sessionIdRef.current);
        sessionIdRef.current = null;
      }
    };
  }, [id]);

  // Compile active sorted filter timeline from manifest + user rules
  const activeTimeline = useMemo<ActiveRule[]>(() => {
    if (!manifest?.segments?.length) return [];
    const list: ActiveRule[] = [];
    for (const seg of manifest.segments) {
      const action = rules[seg.category] || 'allow';
      if (action === 'allow' || seg.end_ms <= seg.start_ms) continue;
      list.push({ start_ms: seg.start_ms, end_ms: seg.end_ms, category: seg.category, action });
    }
    list.sort((a, b) => a.start_ms - b.start_ms || ACTION_PRIORITY[b.action] - ACTION_PRIORITY[a.action]);
    return list;
  }, [manifest, rules]);

  // Attach Direct Play or HLS stream
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamInfo) return;
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (streamInfo.mode === 'direct_play') {
      video.src = streamInfo.url;
      if (item && item.position_ms > 5000 && !item.completed) {
        video.addEventListener('loadedmetadata', () => { video.currentTime = item.position_ms / 1000; }, { once: true });
      }
      return;
    }
    if (Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true, lowLatencyMode: false });
      hls.loadSource(streamInfo.url);
      hls.attachMedia(video);
      hlsRef.current = hls;
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = streamInfo.url;
    } else {
      setError('This browser does not support HLS playback.');
    }
  }, [streamInfo, item]);

  // Millisecond-accurate Scene Filtering Engine (requestAnimationFrame loop)
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const offsetMs = (streamInfo?.start_sec || 0) * 1000;
    let rafId = 0;

    const tick = () => {
      if (!editorOpen && activeTimeline.length > 0 && !video.seeking) {
        const nowMs = video.currentTime * 1000 + offsetMs;
        let winning: ActiveRule | null = null;

        for (const r of activeTimeline) {
          if (nowMs >= r.start_ms && nowMs < r.end_ms) {
            if (!winning || ACTION_PRIORITY[r.action] > ACTION_PRIORITY[winning.action]) {
              winning = r;
            }
          }
        }

        if (winning) {
          if (winning.action === 'skip') {
            let targetMs = winning.end_ms;
            // Chain adjacent skips so back-to-back scenes do not flicker
            for (const r of activeTimeline) {
              if (r.action === 'skip' && r.start_ms <= targetMs + 250 && r.end_ms > targetMs) {
                targetMs = r.end_ms;
              }
            }
            video.currentTime = Math.max(0, (targetMs - offsetMs) / 1000 + 0.05);
            setSkipToast(`Skipped: ${winning.category.replace(/_/g, ' ')}`);
            setTimeout(() => setSkipToast(''), 2200);
          } else {
            const shouldBlackout = winning.action === 'blackout' || winning.action === 'blackout_mute';
            const shouldMute = winning.action === 'mute' || winning.action === 'blackout_mute';
            setBlackoutActive(shouldBlackout);
            setActiveLabel(winning.category.replace(/_/g, ' '));
            if (shouldMute && !filterMutedRef.current) {
              userMutedRef.current = video.muted;
              video.muted = true;
              filterMutedRef.current = true;
            }
          }
        } else {
          setBlackoutActive(false);
          setActiveLabel('');
          if (filterMutedRef.current) {
            video.muted = userMutedRef.current;
            filterMutedRef.current = false;
          }
        }
      } else {
        setBlackoutActive(false);
        setActiveLabel('');
        if (filterMutedRef.current) {
          video.muted = userMutedRef.current;
          filterMutedRef.current = false;
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [activeTimeline, editorOpen, streamInfo]);

  // Keyboard shortcuts for Timestamp Editor ([ start, ] end)
  useEffect(() => {
    if (!editorOpen) return;
    const onKey = (e: KeyboardEvent) => {
      const video = videoRef.current;
      if (!video) return;
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'SELECT') return;
      const offsetMs = (streamInfo?.start_sec || 0) * 1000;
      const nowMs = Math.floor(video.currentTime * 1000 + offsetMs);
      if (e.key === '[') {
        setMarkStart(nowMs);
      } else if (e.key === ']') {
        setMarkEnd(nowMs);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editorOpen, streamInfo]);

  // Save watch progress periodically
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !id) return;
    const offset = streamInfo?.start_sec || 0;
    const timer = setInterval(() => {
      if (video.paused || video.currentTime <= 0) return;
      const posMs = Math.floor((video.currentTime + offset) * 1000);
      const durMs = item?.runtime_ms || (Number.isFinite(video.duration) ? video.duration * 1000 : 0);
      const completed = durMs > 0 && posMs / durMs > 0.92;
      void api.saveProgress(id, posMs, completed);
    }, 10000);
    return () => clearInterval(timer);
  }, [id, item, streamInfo]);

  const onGenerateNow = async () => {
    if (!item) return;
    setGenerating(true);
    setEditorMsg('Generating .filter.json…');
    try {
      await api.generateManifest(item.file_id);
      setTimeout(async () => {
        const mf = await api.getManifest(item.file_id);
        setManifest(mf.manifest);
        setManifestStatus(mf.status);
        setGenerating(false);
        setEditorMsg(mf.status === 'present' ? 'Filter manifest generated!' : 'Job queued — check Downloads dashboard.');
      }, 1800);
    } catch (err) {
      setGenerating(false);
      setEditorMsg(err instanceof Error ? err.message : 'Generation failed');
    }
  };

  const addSegment = () => {
    if (markStart === null || markEnd === null || markEnd <= markStart) {
      setEditorMsg('Mark a valid Start ([) and End (]) timestamp first.');
      return;
    }
    const newSeg: FilterSegment = {
      id: `manual_${Date.now()}`,
      start_ms: markStart,
      end_ms: markEnd,
      category: editCategory,
      severity: 'medium',
      confidence: 1,
      source: 'manual',
      note: editNote.trim(),
    };
    const base: FilterManifest = manifest || {
      schema_version: '1.0',
      media: { title: item?.title || '', runtime_ms: item?.runtime_ms || 0, file_hash: '', release_label: '' },
      status: 'edited',
      generated_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      segments: [],
    };
    setManifest({ ...base, segments: [...base.segments, newSeg].sort((a, b) => a.start_ms - b.start_ms) });
    setMarkStart(null);
    setMarkEnd(null);
    setEditNote('');
    setEditorMsg('Segment added (remember to click Save to .filter.json).');
  };

  const removeSegment = (segId: string) => {
    if (!manifest) return;
    setManifest({ ...manifest, segments: manifest.segments.filter((s) => s.id !== segId) });
  };

  const saveManifestToDisk = async () => {
    if (!item || !manifest) return;
    try {
      const res = await api.saveManifest(item.file_id, manifest);
      setManifest(res.manifest);
      setManifestStatus('present');
      setEditorMsg('Saved directly to .filter.json in media folder.');
    } catch (err) {
      setEditorMsg(err instanceof Error ? err.message : 'Failed to save manifest');
    }
  };

  const missingManifest = manifestStatus === 'missing';
  const durationMs = item?.runtime_ms || 1;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-zinc-100 px-3 py-1.5 text-xs font-medium hover:bg-zinc-200 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Library
          </Link>
          <div>
            <h1 className="text-lg font-semibold">{item?.title || 'Player'}</h1>
            {streamInfo && (
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Mode: <span className="font-medium uppercase text-indigo-400">{streamInfo.mode.replace('_', ' ')}</span> — {streamInfo.reason}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setEditorOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              editorOpen
                ? 'border-indigo-500 bg-indigo-600 text-white'
                : 'border-zinc-300 bg-zinc-100 hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
            }`}
          >
            <Scissors className="h-3.5 w-3.5" />
            {editorOpen ? 'Close Editor' : 'Timestamp Editor'}
          </button>
          {missingManifest ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-medium text-amber-400">
              <AlertTriangle className="h-3.5 w-3.5" />
              .filter.json Missing
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-medium text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {manifest?.segments.length ?? 0} filter rule(s)
            </span>
          )}
        </div>
      </div>

      {/* Missing .filter.json notification banner */}
      {missingManifest && !dismissMissingWarn && !loading && (
        <div className="flex flex-col gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <h2 className="text-sm font-semibold text-amber-600 dark:text-amber-200">
                Filter manifest (.filter.json) not found in this media folder
              </h2>
              <p className="mt-0.5 text-xs text-amber-700/80 dark:text-amber-100/80">
                Expected at <code className="rounded bg-black/20 px-1 py-0.5">{item?.filter_json_path}</code>. Scenes will play unfiltered until generated.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <button
              onClick={() => void onGenerateNow()}
              disabled={generating}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {generating ? 'Generating…' : 'Generate Now'}
            </button>
            <button
              onClick={() => { setEditorOpen(true); setDismissMissingWarn(true); }}
              className="rounded-lg border border-amber-500/40 px-3 py-1.5 text-xs font-medium hover:bg-amber-500/20"
            >
              Open Editor
            </button>
            <button
              onClick={() => setDismissMissingWarn(true)}
              className="rounded-lg border border-zinc-400/40 px-3 py-1.5 text-xs font-medium hover:bg-black/10"
            >
              Play Anyway
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-400">{error}</div>
      )}

      {/* Video Player Canvas + Real-time Blackout & Skip Overlay */}
      <div className="relative overflow-hidden rounded-2xl border border-zinc-800 bg-black shadow-2xl">
        {loading ? (
          <div className="flex aspect-video items-center justify-center text-sm text-zinc-400">Preparing stream…</div>
        ) : (
          <video
            ref={videoRef}
            controls
            playsInline
            crossOrigin="use-credentials"
            className="aspect-video w-full bg-black"
          >
            {item?.subtitle_tracks
              ?.filter((t) => selectedSub === String(t.index))
              .map((t) => (
                <track
                  key={t.index}
                  kind="subtitles"
                  label={t.title || t.language || `Track ${t.index}`}
                  srcLang={t.language || 'en'}
                  src={`/api/stream/${item.file_id}/subtitles/${t.index}.vtt`}
                  default
                />
              ))}
          </video>
        )}

        {/* GPU-accelerated Blackout layer */}
        <div
          className={`pointer-events-none absolute inset-0 flex items-center justify-center bg-black transition-opacity duration-75 ${
            blackoutActive ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {activeLabel && (
            <span className="rounded-full border border-zinc-700 bg-zinc-900/90 px-4 py-1.5 text-xs uppercase tracking-wider text-zinc-300">
              Filtered: {activeLabel}
            </span>
          )}
        </div>

        {/* Non-blocking Skip toast */}
        {skipToast && (
          <div className="pointer-events-none absolute right-4 top-4 rounded-lg bg-zinc-900/90 border border-indigo-500/40 px-3 py-1.5 text-xs font-medium text-indigo-200 shadow-lg">
            {skipToast}
          </div>
        )}
      </div>

      {/* Color-coded timeline marker bar */}
      {manifest && manifest.segments.length > 0 && durationMs > 1 && (
        <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-zinc-300 dark:bg-zinc-800" title="Filtered scene markers">
          {manifest.segments.map((seg) => {
            const left = Math.min(100, (seg.start_ms / durationMs) * 100);
            const width = Math.max(0.6, ((seg.end_ms - seg.start_ms) / durationMs) * 100);
            return (
              <div
                key={seg.id}
                title={`${seg.category.replace(/_/g, ' ')}: ${formatTimestamp(seg.start_ms)} – ${formatTimestamp(seg.end_ms)}`}
                className="absolute top-0 h-full bg-amber-500/90"
                style={{ left: `${left}%`, width: `${width}%` }}
              />
            );
          })}
        </div>
      )}

      {/* Subtitle Selector */}
      {item?.subtitle_tracks && item.subtitle_tracks.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/60">
          <Subtitles className="h-4 w-4 text-zinc-400" />
          <span className="text-zinc-500">Subtitles:</span>
          <button
            onClick={() => setSelectedSub('off')}
            className={`rounded-md px-2.5 py-1 transition ${
              selectedSub === 'off' ? 'bg-indigo-600 text-white' : 'bg-zinc-200 dark:bg-zinc-800'
            }`}
          >
            Off
          </button>
          {item.subtitle_tracks.map((t) => (
            <button
              key={t.index}
              onClick={() => setSelectedSub(String(t.index))}
              className={`rounded-md px-2.5 py-1 transition ${
                selectedSub === String(t.index) ? 'bg-indigo-600 text-white' : 'bg-zinc-200 dark:bg-zinc-800'
              }`}
            >
              {t.title || t.language || `Track ${t.index}`} ({t.codec})
            </button>
          ))}
        </div>
      )}

      {/* Built-in Timestamp Editor Panel */}
      {editorOpen && (
        <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">Timestamp Editor (Active skips paused while editing)</h2>
              <p className="text-xs text-zinc-500">
                Use hotkeys <kbd className="rounded border px-1">[</kbd> Mark Start and <kbd className="rounded border px-1">]</kbd> Mark End while playing.
              </p>
            </div>
            <div className="flex gap-2">
              {item && manifest && (
                <a
                  href={`/api/filters/media/${item.file_id}/export`}
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export JSON
                </a>
              )}
              <button
                onClick={() => void saveManifestToDisk()}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
              >
                <Save className="h-3.5 w-3.5" />
                Save to .filter.json
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
            <button
              type="button"
              onClick={() => {
                const v = videoRef.current;
                if (v) setMarkStart(Math.floor(v.currentTime * 1000 + (streamInfo?.start_sec || 0) * 1000));
              }}
              className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-xs font-medium dark:border-zinc-700 dark:bg-zinc-950"
            >
              Start: {markStart !== null ? formatTimestamp(markStart) : 'Click / ['}
            </button>
            <button
              type="button"
              onClick={() => {
                const v = videoRef.current;
                if (v) setMarkEnd(Math.floor(v.currentTime * 1000 + (streamInfo?.start_sec || 0) * 1000));
              }}
              className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-xs font-medium dark:border-zinc-700 dark:bg-zinc-950"
            >
              End: {markEnd !== null ? formatTimestamp(markEnd) : 'Click / ]'}
            </button>
            <select
              value={editCategory}
              onChange={(e) => setEditCategory(e.target.value)}
              className="rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            >
              {FILTER_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
            <input
              type="text"
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              placeholder="Optional note"
              className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            />
            <button
              type="button"
              onClick={addSegment}
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Range
            </button>
          </div>

          {editorMsg && <p className="text-xs text-indigo-400">{editorMsg}</p>}

          <div className="max-h-56 overflow-y-auto divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {!manifest?.segments?.length ? (
              <div className="p-3 text-xs text-zinc-500">No filter segments defined yet.</div>
            ) : (
              manifest.segments.map((seg) => (
                <div key={seg.id} className="flex items-center justify-between px-3 py-2 text-xs">
                  <div>
                    <span className="font-mono text-indigo-400">
                      {formatTimestamp(seg.start_ms)} – {formatTimestamp(seg.end_ms)}
                    </span>
                    <span className="ml-2 rounded bg-zinc-200 px-1.5 py-0.5 uppercase text-[10px] dark:bg-zinc-800">
                      {seg.category.replace(/_/g, ' ')}
                    </span>
                    {seg.note && <span className="ml-2 text-zinc-500">{seg.note}</span>}
                  </div>
                  <button onClick={() => removeSegment(seg.id)} className="text-red-400 hover:text-red-300">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      )}
    </div>
  );
}
