import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Film, Search, Play, AlertTriangle, CheckCircle2, FolderOpen, RefreshCw } from 'lucide-react';
import { api, formatBytes, formatDuration, Library, MediaItem } from '../lib/api';
import { useAuthStore } from '../store/auth';

export function LibraryPage() {
  const user = useAuthStore((s) => s.user);
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [selectedLib, setSelectedLib] = useState('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [scanningId, setScanningId] = useState<string | null>(null);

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

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">Library</h1>
          <p className="text-sm text-zinc-400">Browse local media and monitor 1:1 .filter.json folder parity.</p>
        </div>

        <div className="relative w-full sm:w-80">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            type="search"
            value={query}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Search movies or shows…"
            className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pl-9 pr-3 text-sm text-white placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
          />
        </div>
      </div>

      {libraries.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => onSelectLib('')}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
              selectedLib === ''
                ? 'border-indigo-500 bg-indigo-600/20 text-indigo-200'
                : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-100'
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
                    ? 'border-indigo-500 bg-indigo-600/20 text-indigo-200'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:text-white'
                }`}
              >
                <FolderOpen className="h-3.5 w-3.5 text-zinc-500" />
                <span>{lib.name}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                    lib.missing_count === 0 && lib.video_count > 0
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-amber-500/15 text-amber-300'
                  }`}
                >
                  {lib.manifest_count}/{lib.video_count} json
                </span>
              </button>
              {user?.role === 'admin' && (
                <button
                  onClick={() => void onScan(lib.id)}
                  title={`Rescan ${lib.name}`}
                  className="rounded-full border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:text-white"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanningId === lib.id ? 'animate-spin' : ''}`} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {loading ? (
        <div className="py-16 text-center text-sm text-zinc-500">Loading library…</div>
      ) : libraries.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/40 px-6 py-16 text-center">
          <Film className="mx-auto mb-3 h-10 w-10 text-zinc-600" />
          <h2 className="text-base font-medium text-white">No media folders configured yet</h2>
          <p className="mt-1 text-sm text-zinc-400">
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
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 px-6 py-12 text-center text-sm text-zinc-400">
          No matching videos found. Try rescanning your library folder or adjusting your search.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => (
            <Link
              key={item.id}
              to={`/play/${item.id}`}
              className="group flex flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 transition hover:border-indigo-500/60 hover:bg-zinc-900"
            >
              <div>
                <div className="mb-3 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate text-base font-semibold text-white group-hover:text-indigo-300">
                      {item.title}
                    </h3>
                    <p className="mt-0.5 text-xs text-zinc-400">
                      {item.year > 0 ? `${item.year} • ` : ''}
                      {formatDuration(item.runtime_ms)} • {formatBytes(item.size_bytes)}
                    </p>
                  </div>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-600/20 text-indigo-300 transition group-hover:bg-indigo-600 group-hover:text-white">
                    <Play className="h-4 w-4 fill-current ml-0.5" />
                  </span>
                </div>

                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  <span className="rounded bg-zinc-800 px-2 py-0.5 uppercase text-zinc-300">
                    {item.container || 'video'}
                  </span>
                  {item.video_codec && (
                    <span className="rounded bg-zinc-800 px-2 py-0.5 uppercase text-zinc-300">{item.video_codec}</span>
                  )}
                  {item.height > 0 && (
                    <span className="rounded bg-zinc-800 px-2 py-0.5 text-zinc-300">{item.height}p</span>
                  )}
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-zinc-800/80 pt-3 text-xs">
                {item.filter_status === 'present' ? (
                  <span className="inline-flex items-center gap-1.5 text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    .filter.json present
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-amber-400">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    .filter.json missing
                  </span>
                )}
                {item.position_ms > 0 && !item.completed && (
                  <span className="text-indigo-300">Resume {formatDuration(item.position_ms)}</span>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
