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
  ListFilter,
  Play,
} from 'lucide-react';
import {
  ACTION_LABELS,
  api,
  FilterAction,
  FilterManifest,
  FilterSegment,
  formatTimestamp,
  getCategoryLabel,
  getSubcategoryLabel,
  MediaItem,
  StreamStartResponse,
  TAXONOMY_CATEGORIES,
} from '../lib/api';

const ACTION_PRIORITY: Record<FilterAction, number> = {
  allow: 0,
  mute: 1,
  blur: 2,
  blur_mute: 3,
  blackout: 4,
  blackout_mute: 5,
  skip: 6,
};

interface ActiveRule {
  start_ms: number;
  end_ms: number;
  category: string;
  subcategory?: string;
  action: FilterAction;
}

function resolveSegmentAction(rules: Record<string, FilterAction>, category: string, subcategory?: string): FilterAction {
  if (subcategory) {
    const dotted = `${category}.${subcategory}`;
    if (rules[dotted] !== undefined) return rules[dotted];
  }
  return rules[category] || 'allow';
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
  const [blurActive, setBlurActive] = useState(false);
  const [activeLabel, setActiveLabel] = useState('');
  const [skipToast, setSkipToast] = useState('');

  // Per-video Scene Breakdown Dashboard filter
  const [breakdownCat, setBreakdownCat] = useState<string>('all');

  // Timestamp Editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [markStart, setMarkStart] = useState<number | null>(null);
  const [markEnd, setMarkEnd] = useState<number | null>(null);
  const [editCategory, setEditCategory] = useState(TAXONOMY_CATEGORIES[0].id);
  const [editSubcategory, setEditSubcategory] = useState(TAXONOMY_CATEGORIES[0].subcategories[0]?.id || '');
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
        const [{ item: mediaItem }, prefs] = await Promise.all([api.getMedia(id), api.getFilterPrefs()]);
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

  // Compile active sorted filter timeline using parent->child inheritance
  const activeTimeline = useMemo<ActiveRule[]>(() => {
    if (!manifest?.segments?.length) return [];
    const list: ActiveRule[] = [];
    for (const seg of manifest.segments) {
      const action = resolveSegmentAction(rules, seg.category, seg.subcategory);
      if (action === 'allow' || seg.end_ms <= seg.start_ms) continue;
      list.push({
        start_ms: seg.start_ms,
        end_ms: seg.end_ms,
        category: seg.category,
        subcategory: seg.subcategory,
        action,
      });
    }
    list.sort((a, b) => a.start_ms - b.start_ms || ACTION_PRIORITY[b.action] - ACTION_PRIORITY[a.action]);
    return list;
  }, [manifest, rules]);

  // Group counts for the Per-Video Scene Breakdown Dashboard
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const seg of manifest?.segments || []) {
      counts[seg.category] = (counts[seg.category] || 0) + 1;
    }
    return counts;
  }, [manifest]);

  const breakdownSegments = useMemo(() => {
    const segs = manifest?.segments || [];
    if (breakdownCat === 'all') return segs;
    return segs.filter((s) => s.category === breakdownCat);
  }, [manifest, breakdownCat]);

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
          const friendlyName =
            getSubcategoryLabel(winning.category, winning.subcategory) || getCategoryLabel(winning.category);
          if (winning.action === 'skip') {
            let targetMs = winning.end_ms;
            for (const r of activeTimeline) {
              if (r.action === 'skip' && r.start_ms <= targetMs + 250 && r.end_ms > targetMs) {
                targetMs = r.end_ms;
              }
            }
            video.currentTime = Math.max(0, (targetMs - offsetMs) / 1000 + 0.05);
            setSkipToast(`Skipped: ${friendlyName}`);
            setTimeout(() => setSkipToast(''), 2200);
          } else {
            const shouldBlackout = winning.action === 'blackout' || winning.action === 'blackout_mute';
            const shouldBlur = winning.action === 'blur' || winning.action === 'blur_mute';
            const shouldMute =
              winning.action === 'mute' || winning.action === 'blackout_mute' || winning.action === 'blur_mute';
            setBlackoutActive(shouldBlackout);
            setBlurActive(shouldBlur);
            setActiveLabel(friendlyName);
            if (shouldMute && !filterMutedRef.current) {
              userMutedRef.current = video.muted;
              video.muted = true;
              filterMutedRef.current = true;
            }
          }
        } else {
          setBlackoutActive(false);
          setBlurActive(false);
          setActiveLabel('');
          if (filterMutedRef.current) {
            video.muted = userMutedRef.current;
            filterMutedRef.current = false;
          }
        }
      } else {
        setBlackoutActive(false);
        setBlurActive(false);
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
      if (e.key === '[') setMarkStart(nowMs);
      else if (e.key === ']') setMarkEnd(nowMs);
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

  const jumpToMS = (ms: number) => {
    const video = videoRef.current;
    if (!video) return;
    const offsetMs = (streamInfo?.start_sec || 0) * 1000;
    video.currentTime = Math.max(0, (ms - offsetMs) / 1000);
    void video.play().catch(() => {});
  };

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
      subcategory: editSubcategory || undefined,
      severity: 'medium',
      confidence: 1,
      source: 'manual',
      note: editNote.trim(),
    };
    const base: FilterManifest = manifest || {
      schema_version: '2.0',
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
  const currentEditorCat = TAXONOMY_CATEGORIES.find((c) => c.id === editCategory) || TAXONOMY_CATEGORIES[0];

  return (
    <div className="space-y-5">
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
              {manifest?.segments.length ?? 0} detected scene(s)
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

      {/* Video Player Canvas + Blackout / Blur / Skip Overlays */}
      <div className="relative overflow-hidden rounded-2xl border border-zinc-800 bg-black shadow-2xl">
        {loading ? (
          <div className="flex aspect-video items-center justify-center text-sm text-zinc-400">Preparing stream…</div>
        ) : (
          <video
            ref={videoRef}
            controls
            playsInline
            crossOrigin="use-credentials"
            style={blurActive ? { filter: 'blur(28px)' } : undefined}
            className="aspect-video w-full bg-black transition-[filter] duration-150"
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
            <span className="rounded-full border border-zinc-700 bg-zinc-900/90 px-4 py-1.5 text-xs font-medium text-zinc-200">
              Blacked Out: {activeLabel}
            </span>
          )}
        </div>

        {/* Soft Blur overlay badge */}
        {blurActive && !blackoutActive && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25 backdrop-blur-2xl">
            {activeLabel && (
              <span className="rounded-full border border-white/20 bg-black/70 px-4 py-1.5 text-xs font-medium text-white shadow">
                Blurred: {activeLabel}
              </span>
            )}
          </div>
        )}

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
            const label = getSubcategoryLabel(seg.category, seg.subcategory) || getCategoryLabel(seg.category);
            return (
              <div
                key={seg.id}
                title={`${label}: ${formatTimestamp(seg.start_ms)} – ${formatTimestamp(seg.end_ms)}`}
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

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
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
              onChange={(e) => {
                const nextCat = e.target.value;
                setEditCategory(nextCat);
                const found = TAXONOMY_CATEGORIES.find((c) => c.id === nextCat);
                setEditSubcategory(found?.subcategories[0]?.id || '');
              }}
              className="rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            >
              {TAXONOMY_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
            <select
              value={editSubcategory}
              onChange={(e) => setEditSubcategory(e.target.value)}
              className="rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            >
              {currentEditorCat.subcategories.map((s) => (
                <option key={s.id} value={s.id}>{s.label}</option>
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
        </section>
      )}

      {/* Per-Video Scene Breakdown Dashboard */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <ListFilter className="h-4 w-4 text-indigo-400" />
              Scene Breakdown for This Video
            </h2>
            <p className="text-xs text-zinc-500">
              See every detected or manually marked scene in this video, how your profile handles it, and jump to inspect.
            </p>
          </div>
          {!missingManifest && item && (
            <button
              onClick={() => void onGenerateNow()}
              disabled={generating}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
              {generating ? 'Re-analyzing…' : 'Re-run AI Scan'}
            </button>
          )}
        </div>

        {/* Category Summary Chips */}
        {manifest && manifest.segments.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => setBreakdownCat('all')}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                breakdownCat === 'all'
                  ? 'border-indigo-500 bg-indigo-600 text-white'
                  : 'border-zinc-300 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950'
              }`}
            >
              All Scenes ({manifest.segments.length})
            </button>
            {Object.entries(categoryCounts).map(([catId, count]) => (
              <button
                key={catId}
                onClick={() => setBreakdownCat(catId)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                  breakdownCat === catId
                    ? 'border-indigo-500 bg-indigo-600 text-white'
                    : 'border-zinc-300 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950'
                }`}
              >
                {getCategoryLabel(catId)} ({count})
              </button>
            ))}
          </div>
        )}

        {/* Scene List */}
        <div className="max-h-72 overflow-y-auto divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {!manifest?.segments?.length ? (
            <div className="p-4 text-xs text-zinc-500">
              {missingManifest
                ? 'No .filter.json manifest yet. Click "Generate Now" above or use the Timestamp Editor.'
                : 'No flagged scenes detected in this video — clean playback!'}
            </div>
          ) : (
            breakdownSegments.map((seg) => {
              const userAction = resolveSegmentAction(rules, seg.category, seg.subcategory);
              const subLabel = getSubcategoryLabel(seg.category, seg.subcategory);
              return (
                <div key={seg.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-medium text-indigo-400">
                        {formatTimestamp(seg.start_ms)} – {formatTimestamp(seg.end_ms)}
                      </span>
                      <span className="font-semibold">{getCategoryLabel(seg.category)}</span>
                      {subLabel && (
                        <span className="rounded bg-zinc-200 px-2 py-0.5 text-[11px] dark:bg-zinc-800">
                          {subLabel}
                        </span>
                      )}
                    </div>
                    {seg.note && <div className="text-[11px] text-zinc-500">{seg.note}</div>}
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-medium ${
                        userAction === 'allow'
                          ? 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                          : 'bg-indigo-500/20 text-indigo-400'
                      }`}
                    >
                      {ACTION_LABELS[userAction]}
                    </span>
                    <button
                      onClick={() => jumpToMS(seg.start_ms)}
                      className="inline-flex items-center gap-1 rounded-md border border-zinc-300 px-2 py-1 text-[11px] hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                      title="Jump to scene"
                    >
                      <Play className="h-3 w-3" />
                      Jump
                    </button>
                    {editorOpen && (
                      <button
                        onClick={() => removeSegment(seg.id)}
                        className="text-red-400 hover:text-red-300"
                        title="Remove segment"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
