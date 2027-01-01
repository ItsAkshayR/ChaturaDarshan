import { useEffect, useState } from 'react';
import {
  Sparkles,
  XCircle,
  RotateCcw,
  Trash2,
  Cpu,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import {
  api,
  getCategoryLabel,
  getSubcategoryLabel,
  JobRow,
} from '../lib/api';
import { useAuthStore } from '../store/auth';
import { useToastStore } from '../store/toast';

export function JobsPage() {
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === 'admin';
  const showToast = useToastStore((s) => s.show);

  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [expandedJobStats, setExpandedJobStats] = useState<Record<string, boolean>>({});

  const refreshJobs = () => {
    api.listJobs().then((r) => setJobs(r.jobs)).catch(() => {});
  };

  useEffect(() => {
    refreshJobs();
    const timer = setInterval(refreshJobs, 2000);
    return () => clearInterval(timer);
  }, []);

  const onCancelJob = async (jobId: string) => {
    try {
      await api.cancelJob(jobId);
      refreshJobs();
      showToast('Filter analysis job canceled.', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to cancel job', 'error');
    }
  };

  const onRestartJob = async (jobId: string) => {
    try {
      await api.restartJob(jobId);
      refreshJobs();
      showToast('Filter analysis job restarted.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to restart job', 'error');
    }
  };

  const onDeleteJob = async (jobId: string) => {
    try {
      await api.deleteJob(jobId);
      refreshJobs();
      showToast('Filter analysis job removed (cached manifest cleared).', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete job', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold">Filter Analysis Jobs</h1>
        <p className="text-xs text-zinc-500">
          Monitor AI &amp; subtitle scene-filtering progress, compare engine stats, or cancel/restart jobs.
        </p>
      </div>

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Sparkles className="h-4 w-4 text-indigo-400" />
          Analysis Queue ({jobs.length})
        </h2>
        <div className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900/60">
          {jobs.length === 0 ? (
            <div className="p-4 text-xs text-zinc-500">No filter analysis jobs queued yet.</div>
          ) : (
            jobs.map((j) => {
              const pctNum = Number(j.progress_pct || 0);
              const pctText =
                j.status === 'completed'
                  ? '100%'
                  : `${pctNum.toFixed(j.status === 'running' ? 2 : 0)}%`;
              let etaText = '';
              if (j.status === 'running' && j.started_at && pctNum > 5 && pctNum < 99.5) {
                const iso = j.started_at.includes('T') ? j.started_at : `${j.started_at.replace(' ', 'T')}Z`;
                const startMs = Date.parse(iso);
                if (Number.isFinite(startMs)) {
                  const elapsedSec = Math.max(1, (Date.now() - startMs) / 1000);
                  const remSec = Math.round((elapsedSec * (100 - pctNum)) / pctNum);
                  if (remSec > 0 && Number.isFinite(remSec)) {
                    const h = Math.floor(remSec / 3600);
                    const m = Math.floor((remSec % 3600) / 60);
                    const s = remSec % 60;
                    etaText = h > 0 ? `~${h}h ${m}m left` : m > 0 ? `~${m}m ${s}s left` : `~${s}s left`;
                  }
                }
              }
              let tookText = '';
              if (j.status === 'completed' && j.stats?.duration_sec && j.stats.duration_sec > 0) {
                const sec = Math.round(j.stats.duration_sec);
                const h = Math.floor(sec / 3600);
                const m = Math.floor((sec % 3600) / 60);
                const s = sec % 60;
                tookText = h > 0 ? `Took ${h}h ${m}m` : m > 0 ? `Took ${m}m ${s}s` : `Took ${s}s`;
              }
              const barColor =
                j.status === 'completed'
                  ? 'bg-emerald-500'
                  : j.status === 'failed'
                  ? 'bg-red-500'
                  : j.status === 'canceled'
                  ? 'bg-amber-500'
                  : 'bg-indigo-500';
              const statsOpen = !!expandedJobStats[j.id];
              const catEntries = j.stats ? Object.entries(j.stats.categories || {}) : [];
              const subEntries = j.stats ? Object.entries(j.stats.subcategories || {}) : [];
              return (
                <div key={j.id} className="space-y-2 px-4 py-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{j.title || j.media_file_id}</span>
                        {j.stage && j.status === 'running' && (
                          <span className="text-[11px] text-indigo-400">· {j.stage}</span>
                        )}
                      </div>
                      {j.error_msg && <div className="mt-0.5 text-[11px] text-red-400">({j.error_msg})</div>}
                    </div>
                    <div className="flex items-center gap-2.5">
                      {etaText && <span className="font-mono text-[11px] text-indigo-400">{etaText}</span>}
                      {tookText && <span className="font-mono text-[11px] text-emerald-400">{tookText}</span>}
                      <span className="font-mono text-zinc-500">{pctText}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 uppercase ${
                          j.status === 'completed'
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : j.status === 'failed'
                            ? 'bg-red-500/15 text-red-400'
                            : j.status === 'canceled'
                            ? 'bg-amber-500/15 text-amber-400'
                            : 'bg-indigo-500/15 text-indigo-400'
                        }`}
                      >
                        {j.status}
                      </span>
                      {isAdmin && (j.status === 'queued' || j.status === 'running') && (
                        <button
                          onClick={() => void onCancelJob(j.id)}
                          title="Kill / Cancel job"
                          className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1 text-[11px] font-medium text-red-400 hover:bg-red-500/20"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Kill
                        </button>
                      )}
                      {isAdmin && j.media_file_id && (j.status === 'completed' || j.status === 'failed' || j.status === 'canceled') && (
                        <button
                          onClick={() => void onRestartJob(j.id)}
                          title="Restart scene filtering job"
                          className="inline-flex items-center gap-1 rounded-md border border-zinc-300 px-2 py-1 text-[11px] font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                        >
                          <RotateCcw className="h-3.5 w-3.5 text-indigo-400" />
                          Restart
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          onClick={() => void onDeleteJob(j.id)}
                          title="Delete job & clear cached manifest for this engine"
                          className="inline-flex items-center gap-1 rounded-md border border-zinc-300 px-2 py-1 text-[11px] font-medium text-red-400 hover:bg-red-500/10 dark:border-zinc-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${barColor}`}
                      style={{ width: `${Math.min(100, Math.max(0, Number(j.progress_pct || 0)))}%` }}
                    />
                  </div>

                  {j.stats && (
                    <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 dark:border-zinc-800 dark:bg-zinc-950/50">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedJobStats((prev) => ({ ...prev, [j.id]: !prev[j.id] }))
                        }
                        className="flex w-full items-center justify-between px-3 py-1.5 text-[11px] font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          {statsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                          <Cpu className="h-3.5 w-3.5 text-indigo-400" />
                          AI Brain: <strong className="text-zinc-900 dark:text-zinc-100">{j.stats.engine}</strong>
                          <span className="text-zinc-500">
                            · {j.stats.total_segments} scene(s)
                            {j.stats.duration_sec ? ` · ${j.stats.duration_sec}s` : ''}
                          </span>
                        </span>
                        <span>{statsOpen ? 'Hide' : 'Compare Stats'}</span>
                      </button>
                      {statsOpen && (
                        <div className="space-y-2 border-t border-zinc-200 px-3 py-2 text-[11px] dark:border-zinc-800">
                          {catEntries.length === 0 ? (
                            <div className="text-zinc-500">No flagged scenes detected across the 12 categories.</div>
                          ) : (
                            <>
                              <div className="flex flex-wrap gap-1.5">
                                {catEntries.map(([catId, count]) => (
                                  <span
                                    key={catId}
                                    className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-medium text-indigo-400"
                                  >
                                    {getCategoryLabel(catId)}: {count}
                                  </span>
                                ))}
                              </div>
                              {subEntries.length > 0 && (
                                <div className="flex flex-wrap gap-1.5">
                                  {subEntries.map(([dotted, count]) => {
                                    const [catId, subId] = dotted.split('.', 2);
                                    const label = getSubcategoryLabel(catId, subId) || subId;
                                    return (
                                      <span
                                        key={dotted}
                                        className="rounded bg-zinc-200 px-2 py-0.5 text-[10px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                                      >
                                        {label}: {count}
                                      </span>
                                    );
                                  })}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
