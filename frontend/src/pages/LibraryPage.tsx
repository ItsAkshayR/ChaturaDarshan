import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Film, Search, Play, AlertTriangle, CheckCircle2, FolderOpen, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { api, formatBytes, formatDuration, Library, MediaItem } from '../lib/api';
import { useAuthStore } from '../store/auth';
import { useToastStore } from '../store/toast';

export function LibraryPage() {
  const user = useAuthStore((s) => s.user);
  const showToast = useToastStore((s) => s.show);
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [selectedLib, setSelectedLib] = useState('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [scanningId, setScanningId] = useState<string | null>(null);
  const [matchingId, setMatchingId] = useState<string | null>(null);

  const loadData = async (q = query, libId = selectedLib) => {
    setLoading(true);
    try {
      const [libRes, mediaRes] = await Promise.all([api.listLibraries(), api.listMedia(q, libId)]);
      setLibraries(libRes.libraries);
      setItems(mediaRes.items);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData('', '');
  }, []);

  const onSearch = (val: string) => {
    setQuery(val);
    void loadData(val, selectedLib);
  };

  const onSelectLib = (libId: string) => {
    setSelectedLib(libId);
    void loadData(query, libId);
  };

  const onScan = async (id: string) => {
    setScanningId(id);
    try {
      await api.scanLibrary(id);
      await loadData();
    } finally {
      setScanningId(null);
    }
  };

  const onMatchTMDB = async (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMatchingId(id);
    try {
      await api.tmdbMatch(id);
      await loadData();
    } finally {
      setMatchingId(null);
    }
  };

  const continueWatching = items.filter((i) => i.position_ms > 5000 && !i.completed);

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Library</h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Browse local media, fetch TMDB metadata, and monitor 1:1 .filter.json folder parity.
          </p>
        </div>

        <div className="relative w-full sm:w-80">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            type="search"
            value={query}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Search movies or shows…"
            className="w-full rounded-lg border border-zinc-300 bg-white py-2 pl-9 pr-3 text-sm focus:border-indigo-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900"
          />
        </div>
      </div>

      {libraries.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => onSelectLib('')}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
              selectedLib === ''
                ? 'border-indigo-500 bg-indigo-600/20 text-indigo-600 dark:text-indigo-200'
                : 'border-zinc-300 bg-zinc-100 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400'
            }`}
          >
            All Libraries
          </button>
          {libraries.map((lib) => (
            <div key={lib.id} className="inline-flex items-center gap-1">
              <button
                onClick={() => onSelectLib(lib.id)}
                className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                  selectedLib === lib.id
                    ? 'border-indigo-500 bg-indigo-600/20 text-indigo-600 dark:text-indigo-200'
                    : 'border-zinc-300 bg-zinc-100 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300'
                }`}
              >
                <FolderOpen className="h-3.5 w-3.5 text-zinc-500" />
                <span>{lib.name}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                    lib.missing_count === 0 && lib.video_count > 0
                      ? 'bg-emerald-500/15 text-emerald-500'
                      : 'bg-amber-500/15 text-amber-500'
                  }`}
                >
                  {lib.manifest_count}/{lib.video_count} json
                </span>
              </button>
              {user?.role === 'admin' && (
                <button
                  onClick={() => void onScan(lib.id)}
                  title={`Rescan ${lib.name}`}
                  className="rounded-full border border-zinc-300 bg-zinc-100 p-1.5 text-zinc-500 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:text-white"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanningId === lib.id ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Continue Watching Row */}
      {!query && continueWatching.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-500">Continue Watching</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {continueWatching.map((item) => {
              const pct = item.runtime_ms > 0 ? Math.min(100, (item.position_ms / item.runtime_ms) * 100) : 0;
              return (
                <div
                  key={`cw-${item.id}`}
                  className="group relative overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm transition hover:border-indigo-500/60 dark:border-zinc-800 dark:bg-zinc-900/70"
                >
                  <Link to={`/media/${item.id}`} className="block p-3.5 pr-10">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold">{item.title}</div>
                        <div className="text-xs text-indigo-400">Resume at {formatDuration(item.position_ms)}</div>
                      </div>
                      <Play className="h-5 w-5 shrink-0 text-indigo-400 fill-current" />
                    </div>
                  </Link>
                  <button
                    type="button"
                    title="Remove from Continue Watching"
                    onClick={async (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      try {
                        await api.deleteProgress(item.id);
                        setItems((prev) =>
                          prev.map((x) => (x.id === item.id ? { ...x, position_ms: 0, completed: false } : x)),
                        );
                        showToast(`Removed "${item.title}" from Continue Watching`, 'info');
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : 'Failed to remove progress', 'error');
                      }
                    }}
                    className="absolute right-2 top-2 rounded-md p-1 text-zinc-400 opacity-75 transition hover:bg-red-500/15 hover:text-red-400 group-hover:opacity-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                  <div className="h-1 bg-zinc-200 dark:bg-zinc-800">
                    <div className="h-full bg-indigo-500" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {loading ? (
        <div className="py-16 text-center text-sm text-zinc-500">Loading library…</div>
      ) : libraries.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/50 px-6 py-16 text-center dark:border-zinc-800 dark:bg-zinc-900/40">
          <Film className="mx-auto mb-3 h-10 w-10 text-zinc-500" />
          <h2 className="text-base font-medium">No media folders configured yet</h2>
          <p className="mt-1 text-sm text-zinc-500">
            {user?.role === 'admin'
              ? 'Head to Settings to add your first Movies or TV Shows folder.'
              : 'Ask your administrator to add a media folder in Settings.'}
          </p>
          {user?.role === 'admin' && (
            <Link
              to="/settings"
              className="mt-5 inline-flex items-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
            >
              Open Settings
            </Link>
          )}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-zinc-200 bg-white/50 px-6 py-12 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/40">
          No matching videos found. Try rescanning your library folder or adjusting your search.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => (
            <Link
              key={item.id}
              to={`/media/${item.id}`}
              className="group overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm transition hover:border-indigo-500/60 dark:border-zinc-800 dark:bg-zinc-900/70"
            >
              {item.poster_url && (
                <div className="h-44 w-full overflow-hidden bg-zinc-900">
                  <img src={item.poster_url} alt={item.title} className="h-full w-full object-cover" />
                </div>
              )}
              <div className="p-4 flex flex-col justify-between">
                <div>
                  <div className="mb-3 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate text-base font-semibold group-hover:text-indigo-400">{item.title}</h3>
                      <p className="mt-0.5 text-xs text-zinc-500">
                        {item.year > 0 ? `${item.year} • ` : ''}
                        {formatDuration(item.runtime_ms)} • {formatBytes(item.size_bytes)}
                      </p>
                    </div>
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-600/20 text-indigo-400 transition group-hover:bg-indigo-600 group-hover:text-white">
                      <Play className="h-4 w-4 fill-current ml-0.5" />
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span className="rounded bg-zinc-200 px-2 py-0.5 uppercase dark:bg-zinc-800">
                      {item.container || 'video'}
                    </span>
                    {item.video_codec && (
                      <span className="rounded bg-zinc-200 px-2 py-0.5 uppercase dark:bg-zinc-800">{item.video_codec}</span>
                    )}
                    {item.height > 0 && (
                      <span className="rounded bg-zinc-200 px-2 py-0.5 dark:bg-zinc-800">{item.height}p</span>
                    )}
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-zinc-200 pt-3 text-xs dark:border-zinc-800/80">
                  {item.filter_status === 'present' ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-500">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      .filter.json present
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-amber-500">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {item.filter_status === 'analyzing' ? 'Analyzing…' : '.filter.json missing'}
                    </span>
                  )}
                  {user?.role === 'admin' && !item.poster_url && (
                    <button
                      onClick={(e) => void onMatchTMDB(e, item.id)}
                      className="inline-flex items-center gap-1 text-indigo-400 hover:underline"
                    >
                      <Sparkles className="h-3 w-3" />
                      {matchingId === item.id ? 'Matching…' : 'TMDB'}
                    </button>
                  )}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
