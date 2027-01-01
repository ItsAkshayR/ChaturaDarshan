import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Play,
  RotateCcw,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Film,
  ListFilter,
  Star,
  Eye,
  Flag,
  Lock,
  Trash2,
  ChevronDown,
  ChevronRight,
  X,
} from 'lucide-react';
import {
  ACTION_LABELS,
  api,
  FilterAction,
  FilterManifest,
  FilterSegment,
  formatBytes,
  formatDuration,
  formatEndsAt,
  formatTimestamp,
  getCategoryLabel,
  getSubcategoryLabel,
  MediaItem,
} from '../lib/api';
import { useAuthStore } from '../store/auth';
import { useToastStore } from '../store/toast';

function resolveAction(rules: Record<string, FilterAction>, category: string, subcategory?: string): FilterAction {
  if (subcategory && rules[`${category}.${subcategory}`] !== undefined) {
    return rules[`${category}.${subcategory}`];
  }
  return rules[category] || 'allow';
}

export function MediaDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const addToast = useToastStore((s) => s.show);
  const isAdmin = user?.role === 'admin';

  const [item, setItem] = useState<MediaItem | null>(null);
  const [manifest, setManifest] = useState<FilterManifest | null>(null);
  const [manifestStatus, setManifestStatus] = useState<'present' | 'missing'>('missing');
  const [rules, setRules] = useState<Record<string, FilterAction>>({});
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [selectedEngine, setSelectedEngine] = useState<string>('default');
  const [activeJob, setActiveJob] = useState<{ id: string; progress_pct: number; stage?: string } | null>(null);
  const [matching, setMatching] = useState(false);
  const [error, setError] = useState('');
  const [nowTick, setNowTick] = useState(Date.now());
  const [showScenes, setShowScenes] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [cachedEngines, setCachedEngines] = useState<string[]>([]);
  const [runtimePrompt, setRuntimePrompt] = useState<{ engine: string; message: string } | null>(null);

  // Admin PIN modal for unfiltered scene preview / back-to-back review
  const [pendingPreviewTarget, setPendingPreviewTarget] = useState<
    | { type: 'single'; seg: FilterSegment }
    | { type: 'review'; category: string | null; count: number; firstSeg: FilterSegment }
    | null
  >(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [verifyingPin, setVerifyingPin] = useState(false);

  // False-positive recheck state
  const [recheckingSegId, setRecheckingSegId] = useState<string | null>(null);
  const [dismissableSegIds, setDismissableSegIds] = useState<Record<string, boolean>>({});

  const pollTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
      }
    };
  }, []);

  const startPollingJob = (jobId: string) => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
    }
    const poll = async () => {
      if (!mountedRef.current) return;
      try {
        const { jobs } = await api.listJobs();
        if (!mountedRef.current) return;
        const job = jobs.find((j) => j.id === jobId);
        if (job) {
          setActiveJob({ id: job.id, progress_pct: job.progress_pct, stage: job.stage });
          if (job.status === 'completed') {
            setActiveJob(null);
            await load();
            setGenerating(false);
            addToast('Filter manifest ready!', 'success');
            return;
          }
          if (job.status === 'failed' || job.status === 'canceled') {
            setActiveJob(null);
            await load();
            setGenerating(false);
            addToast(job.error_msg || `Filter job ${job.status}`, 'error');
            return;
          }
        }
      } catch {
        // keep polling
      }
      if (mountedRef.current) {
        pollTimerRef.current = window.setTimeout(() => void poll(), 1500);
      }
    };
    pollTimerRef.current = window.setTimeout(() => void poll(), 1000);
  };

  const load = async () => {
    if (!id) return;
    setLoading(true);
    setError('');
    try {
      const [{ item: mediaItem }, prefs] = await Promise.all([api.getMedia(id), api.getFilterPrefs()]);
      if (!mountedRef.current) return;
      setItem(mediaItem);
      setRules(prefs.rules || {});
      const [mf, jobsRes] = await Promise.all([
        api.getManifest(mediaItem.file_id),
        api.listJobs().catch(() => ({ jobs: [] })),
      ]);
      if (!mountedRef.current) return;
      setManifest(mf.manifest);
      setManifestStatus(mf.status);
      setCachedEngines(mf.cached_engines || []);
      const running = jobsRes.jobs.find(
        (j) => j.media_file_id === mediaItem.file_id && (j.status === 'queued' || j.status === 'running'),
      );
      if (running) {
        setGenerating(true);
        setActiveJob({ id: running.id, progress_pct: running.progress_pct, stage: running.stage });
        startPollingJob(running.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load media details');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [id]);

  // Keep "Ends at" clock fresh every 30s
  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const categorySummary = useMemo(() => {
    const map: Record<string, number> = {};
    for (const seg of manifest?.segments || []) {
      map[seg.category] = (map[seg.category] || 0) + 1;
    }
    return Object.entries(map);
  }, [manifest]);

  const onGenerate = async (engineOverride?: string, opts?: { force?: boolean; allowRuntimeMismatch?: boolean }) => {
    if (!item) return;
    const eng = engineOverride ?? selectedEngine;
    setRuntimePrompt(null);
    setGenerating(true);
    setActiveJob({ id: '', progress_pct: 5, stage: 'Checking cached filters…' });
    try {
      const res = await api.generateManifest(item.file_id, {
        ai_engine: eng && eng !== 'default' ? eng : undefined,
        replace: true,
        force: opts?.force,
        allow_runtime_mismatch: opts?.allowRuntimeMismatch,
      });
      if (res.status === 'restored' && res.manifest) {
        setManifest(res.manifest);
        setManifestStatus('present');
        setActiveJob(null);
        setGenerating(false);
        addToast('Loaded cached filter manifest instantly!', 'success');
        return;
      }
      const jobId = res.job_id || '';
      setActiveJob({ id: jobId, progress_pct: 5, stage: 'Queued…' });
      startPollingJob(jobId);
    } catch (err) {
      setActiveJob(null);
      setGenerating(false);
      const msg = err instanceof Error ? err.message : 'Failed to start filter generation';
      if (msg.toLowerCase().includes('runtime differs')) {
        setRuntimePrompt({ engine: eng, message: msg });
        return;
      }
      addToast(msg, 'error');
    }
  };

  const onMatchTMDB = async () => {
    if (!item) return;
    setMatching(true);
    try {
      await api.tmdbMatch(item.id);
      await load();
    } finally {
      setMatching(false);
    }
  };

  const openReviewPrompt = (category: string | null) => {
    if (!manifest?.segments?.length) return;
    const filtered = manifest.segments
      .filter((seg) => !category || seg.category === category)
      .slice()
      .sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms);
    if (!filtered.length) return;
    setPinInput('');
    setPinError('');
    setPendingPreviewTarget({
      type: 'review',
      category,
      count: filtered.length,
      firstSeg: filtered[0],
    });
  };

  const onConfirmPreviewPin = async (e: FormEvent) => {
    e.preventDefault();
    if (!item || !pendingPreviewTarget) return;
    setPinError('');
    setVerifyingPin(true);
    try {
      await api.verifyAdminPIN(user?.has_pin ? { pin: pinInput } : { password: pinInput });
      const target = pendingPreviewTarget;
      setPendingPreviewTarget(null);
      setPinInput('');
      if (target.type === 'single') {
        const startSec = Math.max(0, Math.floor(target.seg.start_ms / 1000) - 3);
        navigate(`/play/${item.id}?t=${startSec}&preview=${encodeURIComponent(target.seg.id)}`);
      } else {
        const startSec = Math.max(0, Math.floor(target.firstSeg.start_ms / 1000) - 2);
        const catQS = target.category ? `&cat=${encodeURIComponent(target.category)}` : '';
        navigate(`/play/${item.id}?t=${startSec}&review=1${catQS}`);
      }
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setVerifyingPin(false);
    }
  };

  const onRecheckSegment = async (seg: FilterSegment) => {
    if (!item) return;
    setRecheckingSegId(seg.id);
    try {
      const res = await api.recheckSegment(item.file_id, seg.id);
      if (res.manifest) setManifest(res.manifest);
      if (res.removed) {
        addToast(res.explanation || 'AI confirmed false positive and removed segment.', 'success');
      } else {
        setDismissableSegIds((prev) => ({ ...prev, [seg.id]: true }));
        addToast(res.explanation || 'AI confirmed this scene. You can still dismiss it manually.', 'info');
      }
    } catch (err) {
      setDismissableSegIds((prev) => ({ ...prev, [seg.id]: true }));
      addToast(err instanceof Error ? err.message : 'AI re-check failed', 'error');
    } finally {
      setRecheckingSegId(null);
    }
  };

  const onDismissSegment = async (seg: FilterSegment) => {
    if (!item) return;
    try {
      const res = await api.deleteSegment(item.file_id, seg.id);
      if (res.manifest) setManifest(res.manifest);
      addToast('Segment dismissed from filter manifest.', 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to dismiss segment', 'error');
    }
  };

  if (loading) {
    return <div className="py-20 text-center text-sm text-zinc-500">Loading details…</div>;
  }

  if (error || !item) {
    return (
      <div className="space-y-4">
        <Link to="/" className="inline-flex items-center gap-1.5 text-xs text-indigo-400 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Library
        </Link>
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-400">
          {error || 'Media item not found'}
        </div>
      </div>
    );
  }

  const hasResume = item.position_ms > 5000 && !item.completed;
  const remainingMs = Math.max(0, item.runtime_ms - (hasResume ? item.position_ms : 0));
  const endsAt = remainingMs > 0 ? formatEndsAt(remainingMs + (nowTick - nowTick)) : '';

  return (
    <div className="space-y-8">
      <div>
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-zinc-100 px-3 py-1.5 text-xs font-medium hover:bg-zinc-200 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Library
        </Link>
      </div>

      {/* Jellyfin-Style Hero Section */}
      <section className="relative overflow-hidden rounded-2xl border border-zinc-200 bg-gradient-to-br from-zinc-100 via-white to-indigo-50/40 p-6 shadow-lg dark:border-zinc-800 dark:from-zinc-900 dark:via-zinc-950 dark:to-indigo-950/30 sm:p-8">
        <div className="flex flex-col gap-6 md:flex-row">
          {/* Poster Card */}
          <div className="w-40 shrink-0 self-center md:self-start overflow-hidden rounded-xl border border-zinc-300 bg-zinc-200 shadow-xl dark:border-zinc-800 dark:bg-zinc-900 aspect-[2/3] flex items-center justify-center">
            {item.poster_url ? (
              <img src={item.poster_url} alt={item.title} className="h-full w-full object-cover" />
            ) : (
              <Film className="h-12 w-12 text-zinc-500" />
            )}
          </div>

          {/* Info & Actions */}
          <div className="flex-1 space-y-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-indigo-600/15 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-indigo-500 dark:text-indigo-300">
                  {item.type === 'episode' ? 'TV Show' : 'Movie'}
                </span>
                {item.year > 0 && <span className="text-sm text-zinc-500">{item.year}</span>}
                {item.rating ? (
                  <span className="inline-flex items-center gap-1 text-sm text-amber-500">
                    <Star className="h-3.5 w-3.5 fill-current" />
                    {item.rating.toFixed(1)}
                  </span>
                ) : null}
              </div>

              <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{item.title}</h1>

              <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400">
                <span className="inline-flex items-center gap-1 font-medium text-zinc-700 dark:text-zinc-200">
                  <Clock className="h-3.5 w-3.5 text-indigo-400" />
                  {formatDuration(item.runtime_ms)}
                </span>
                {endsAt && (
                  <span className="rounded-full bg-indigo-500/15 px-2.5 py-0.5 text-indigo-600 dark:text-indigo-300 font-medium">
                    Ends at {endsAt}
                  </span>
                )}
                <span>•</span>
                <span>{formatBytes(item.size_bytes)}</span>
                {item.height > 0 && (
                  <>
                    <span>•</span>
                    <span>{item.height}p</span>
                  </>
                )}
                {item.video_codec && (
                  <>
                    <span>•</span>
                    <span className="uppercase">{item.video_codec}</span>
                  </>
                )}
              </div>
            </div>

            {item.overview ? (
              <p className="max-w-3xl text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">{item.overview}</p>
            ) : (
              <p className="text-xs italic text-zinc-500">
                No overview yet. Fetch metadata from TMDB or start watching directly.
              </p>
            )}

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              {(() => {
                const canPlay = !generating && (manifestStatus === 'present' || isAdmin);
                return (
                  <>
                    <button
                      onClick={() => navigate(`/play/${item.id}`)}
                      disabled={!canPlay}
                      title={
                        generating
                          ? 'Please wait until filter generation completes'
                          : !canPlay
                          ? 'Filter file (.filter.json) required — only Admin can play without a filter'
                          : 'Play video'
                      }
                      className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-6 py-3 text-sm font-semibold text-white shadow-md transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      <Play className="h-4 w-4 fill-current" />
                      {generating
                        ? 'Preparing Filter…'
                        : hasResume
                        ? `Resume (${formatTimestamp(item.position_ms)})`
                        : 'Play'}
                    </button>

                    {hasResume && (
                      <button
                        disabled={!canPlay}
                        onClick={async () => {
                          await api.saveProgress(item.id, 0, false);
                          navigate(`/play/${item.id}`);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 bg-white px-4 py-3 text-xs font-medium hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Start Over
                      </button>
                    )}

                    {isAdmin && manifestStatus === 'present' && !!manifest?.segments?.length && (
                      <button
                        type="button"
                        disabled={generating}
                        onClick={() => openReviewPrompt(null)}
                        title="Admin PIN required: watch all filtered scenes back-to-back with Next, Skip, and Close controls"
                        className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs font-semibold text-amber-400 hover:bg-amber-500/20 disabled:opacity-45"
                      >
                        <Lock className="h-3.5 w-3.5" />
                        <Eye className="h-3.5 w-3.5" />
                        Review Filtered ({manifest.segments.length})
                      </button>
                    )}
                  </>
                );
              })()}

              {/* Pre-Playback AI Engine Picker + Generate/Switch */}
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={selectedEngine}
                  disabled={generating}
                  onChange={(e) => setSelectedEngine(e.target.value)}
                  title="Choose AI engine for .filter.json"
                  className="rounded-xl border border-zinc-300 bg-white px-3 py-3 text-xs font-medium dark:border-zinc-700 dark:bg-zinc-900 disabled:opacity-50"
                >
                  <option value="default">AI Engine: Default (Server Setting)</option>
                  <option value="onnx">Fast CPU (ONNX CLIP){cachedEngines.includes('onnx') ? ' ✓ Cached' : ''}</option>
                  <option value="onnx_llm">ONNX + Subtitle Text LLM{cachedEngines.includes('onnx_llm') ? ' ✓ Cached' : ''}</option>
                  <option value="none">No AI (Subtitles + Flash Only){cachedEngines.includes('none') ? ' ✓ Cached' : ''}</option>
                </select>
                <button
                  onClick={() => void onGenerate()}
                  disabled={generating}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 bg-white px-4 py-3 text-xs font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800"
                >
                  <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
                  {generating
                    ? 'Analyzing…'
                    : cachedEngines.includes(selectedEngine)
                    ? 'Use Cached Filter'
                    : manifestStatus === 'present'
                    ? 'Replace & Re-Analyze'
                    : 'Generate .filter.json'}
                </button>
                {cachedEngines.includes(selectedEngine) && !generating && (
                  <button
                    onClick={() => void onGenerate(selectedEngine, { force: true })}
                    title="Ignore cached filter and re-run AI analysis from scratch"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 bg-white px-3 py-3 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Force Re-Analyze
                  </button>
                )}
              </div>

              {!item.poster_url && (
                <button
                  onClick={() => void onMatchTMDB()}
                  disabled={matching}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 bg-white px-4 py-3 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800"
                >
                  {matching ? 'Matching TMDB…' : 'Fetch TMDB Info'}
                </button>
              )}
            </div>

            {runtimePrompt && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-300">
                <span>{runtimePrompt.message}</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void onGenerate(runtimePrompt.engine, { allowRuntimeMismatch: true })}
                    className="rounded-lg border border-amber-500/50 bg-amber-500/20 px-3 py-1.5 font-medium hover:bg-amber-500/30"
                  >
                    Reuse Anyway
                  </button>
                  <button
                    type="button"
                    onClick={() => void onGenerate(runtimePrompt.engine, { force: true })}
                    className="rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500"
                  >
                    Re-Analyze
                  </button>
                </div>
              </div>
            )}

            {/* Live Loading Bar while regenerating filter */}
            {generating && activeJob && (
              <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-indigo-300">
                    Generating new .filter.json{activeJob.stage ? ` — ${activeJob.stage}` : ''}
                  </span>
                  <span className="font-mono text-indigo-300">{Number(activeJob.progress_pct || 0).toFixed(2)}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-indigo-500 transition-all duration-500"
                    style={{ width: `${Math.min(100, Math.max(2, Number(activeJob.progress_pct || 0)))}%` }}
                  />
                </div>
                <p className="text-[11px] text-zinc-400">Playback is locked until the new filter file is ready.</p>
              </div>
            )}

            {/* Filter Parity Status */}
            <div className="pt-1 text-xs">
              {manifestStatus === 'present' ? (
                <span className="inline-flex flex-wrap items-center gap-1.5 text-emerald-500">
                  <CheckCircle2 className="h-4 w-4" />
                  Filter manifest ready ({manifest?.segments.length ?? 0} flagged scene(s))
                  {manifest?.analysis_stats?.engine && (
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-400">
                      Engine: {manifest.analysis_stats.engine}
                    </span>
                  )}
                  {manifest?.analysis_stats?.duration_sec && manifest.analysis_stats.duration_sec > 0 && (
                    <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[11px] text-indigo-300">
                      Time taken:{' '}
                      {(() => {
                        const sec = Math.round(manifest.analysis_stats.duration_sec);
                        const h = Math.floor(sec / 3600);
                        const m = Math.floor((sec % 3600) / 60);
                        const s = sec % 60;
                        return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s}s` : `${s}s`;
                      })()}
                    </span>
                  )}
                </span>
              ) : !generating ? (
                <span className="inline-flex items-center gap-1.5 text-amber-500">
                  <AlertTriangle className="h-4 w-4" />
                  {isAdmin
                    ? '.filter.json missing — generate before watching to apply scene filters (Admin can still play unfiltered)'
                    : '.filter.json missing — playback is blocked until a filter file is generated'}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </section>

      {/* Scene Breakdown Preview (collapsed by default) */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/60 space-y-4">
        <button
          type="button"
          onClick={() => setShowScenes((v) => !v)}
          className="flex w-full items-center justify-between text-left"
        >
          <span className="flex items-center gap-2 text-sm font-semibold">
            {showScenes ? (
              <ChevronDown className="h-4 w-4 text-indigo-400" />
            ) : (
              <ChevronRight className="h-4 w-4 text-indigo-400" />
            )}
            <ListFilter className="h-4 w-4 text-indigo-400" />
            Detected Scene Breakdown
          </span>
          <span className="text-xs text-zinc-500">
            {manifest?.segments.length ?? 0} total segment(s) · {showScenes ? 'Hide' : 'Show'}
          </span>
        </button>

        {showScenes && (
          <>
            {categorySummary.length > 0 && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedCategory(null)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                    selectedCategory === null
                      ? 'border-indigo-500 bg-indigo-500/20 text-indigo-300'
                      : 'border-zinc-300 bg-zinc-100 hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:hover:bg-zinc-800'
                  }`}
                >
                  All ({manifest?.segments.length ?? 0})
                </button>
                {categorySummary.map(([catId, count]) => (
                  <button
                    key={catId}
                    type="button"
                    onClick={() => setSelectedCategory((prev) => (prev === catId ? null : catId))}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                      selectedCategory === catId
                        ? 'border-indigo-500 bg-indigo-500/20 text-indigo-300'
                        : 'border-zinc-300 bg-zinc-100 hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:hover:bg-zinc-800'
                    }`}
                  >
                    {getCategoryLabel(catId)} ({count})
                  </button>
                ))}
                {isAdmin && !!manifest?.segments?.length && (
                  <button
                    type="button"
                    onClick={() => openReviewPrompt(selectedCategory)}
                    title="Admin PIN required: watch these filtered scenes back-to-back"
                    className="ml-auto inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-xs font-medium text-amber-400 hover:bg-amber-500/20"
                  >
                    <Lock className="h-3 w-3" />
                    <Eye className="h-3 w-3" />
                    {selectedCategory
                      ? `Review ${getCategoryLabel(selectedCategory)} (${manifest.segments.filter((s) => s.category === selectedCategory).length})`
                      : `Review All (${manifest.segments.length})`}
                  </button>
                )}
              </div>
            )}

            <div className="max-h-72 overflow-y-auto divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
              {!manifest?.segments?.length ? (
                <div className="p-4 text-xs text-zinc-500">
                  {manifestStatus === 'present'
                    ? 'No flagged scenes detected — clean playback!'
                    : 'No .filter.json manifest yet. Click "Generate .filter.json" above.'}
                </div>
              ) : (
                manifest.segments
                  .filter((seg) => !selectedCategory || seg.category === selectedCategory)
                  .map((seg) => {
                  const act = resolveAction(rules, seg.category, seg.subcategory);
                  const sub = getSubcategoryLabel(seg.category, seg.subcategory);
                  const preRollSec = Math.max(0, Math.floor(seg.start_ms / 1000) - 5);
                  const isRechecking = recheckingSegId === seg.id;
                  const canDismiss = dismissableSegIds[seg.id];
                  return (
                    <div
                      key={seg.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-indigo-400">
                          {formatTimestamp(seg.start_ms)} – {formatTimestamp(seg.end_ms)}
                        </span>
                        <span className="font-semibold">{getCategoryLabel(seg.category)}</span>
                        {sub && (
                          <span className="rounded bg-zinc-200 px-2 py-0.5 text-[11px] dark:bg-zinc-800">
                            {sub}
                          </span>
                        )}
                        <span className="rounded-full bg-indigo-500/15 px-2.5 py-0.5 text-[10px] font-medium text-indigo-400">
                          {ACTION_LABELS[act]}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => navigate(`/play/${item.id}?t=${preRollSec}`)}
                          title="Play from 5s before this scene with your filters active"
                          className="inline-flex items-center gap-1 rounded-md border border-zinc-300 px-2 py-1 text-[11px] font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                        >
                          <Play className="h-3 w-3" />
                          Play from here
                        </button>

                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setPinInput('');
                                setPinError('');
                                setPendingPreviewTarget({ type: 'single', seg });
                              }}
                              title="Admin PIN required: inspect this scene unfiltered, then continue filtered playback"
                              className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-400 hover:bg-amber-500/20"
                            >
                              <Lock className="h-3 w-3" />
                              <Eye className="h-3 w-3" />
                              Preview Unfiltered
                            </button>

                            <button
                              type="button"
                              disabled={isRechecking}
                              onClick={() => void onRecheckSegment(seg)}
                              title="Ask AI to re-verify this segment for false positives"
                              className="inline-flex items-center gap-1 rounded-md border border-zinc-300 px-2 py-1 text-[11px] font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
                            >
                              <Flag className="h-3 w-3" />
                              {isRechecking ? 'Checking…' : 'Report False Positive'}
                            </button>

                            {canDismiss && (
                              <button
                                type="button"
                                onClick={() => void onDismissSegment(seg)}
                                title="Manually remove this segment from .filter.json"
                                className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1 text-[11px] font-medium text-red-400 hover:bg-red-500/20"
                              >
                                <Trash2 className="h-3 w-3" />
                                Dismiss
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </section>

      {/* Admin PIN Verification Modal for Unfiltered Scene Preview / Back-to-Back Review */}
      {pendingPreviewTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900 p-6 text-white shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <Lock className="h-5 w-5 text-amber-400" />
                <div>
                  <h3 className="text-sm font-semibold">Admin PIN Required</h3>
                  <p className="text-xs text-zinc-400">
                    {pendingPreviewTarget.type === 'single' ? (
                      <>
                        Verify to preview {getCategoryLabel(pendingPreviewTarget.seg.category)} (
                        {formatTimestamp(pendingPreviewTarget.seg.start_ms)} –{' '}
                        {formatTimestamp(pendingPreviewTarget.seg.end_ms)})
                      </>
                    ) : (
                      <>
                        Verify to watch {pendingPreviewTarget.count} filtered scene
                        {pendingPreviewTarget.count === 1 ? '' : 's'} back-to-back
                        {pendingPreviewTarget.category
                          ? ` (${getCategoryLabel(pendingPreviewTarget.category)})`
                          : ''}
                      </>
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingPreviewTarget(null)}
                className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={onConfirmPreviewPin} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  {user?.has_pin ? 'Enter your Admin PIN' : 'Enter your Admin Password (no PIN set)'}
                </label>
                <input
                  type="password"
                  autoFocus
                  required
                  inputMode={user?.has_pin ? 'numeric' : 'text'}
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  placeholder={user?.has_pin ? '4–6 digit PIN' : 'Admin password'}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              {pinError && (
                <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                  {pinError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPendingPreviewTarget(null)}
                  className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={verifyingPin}
                  className="rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  {verifyingPin
                    ? 'Verifying…'
                    : pendingPreviewTarget.type === 'review'
                    ? 'Unlock & Review'
                    : 'Unlock & Preview'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
