import { Link, Outlet, useLocation } from 'react-router-dom';
import { Film, Settings, LogOut, ShieldCheck } from 'lucide-react';
import { useAuthStore } from '../store/auth';

export function Layout() {
  const { user, logout } = useAuthStore();
  const location = useLocation();

  const navClass = (path: string) =>
    `flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${
      location.pathname === path
        ? 'bg-indigo-600/20 text-indigo-300'
        : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100'
    }`;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      <header className="sticky top-0 z-30 border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
          <div className="flex items-center gap-6">
            <Link to="/" className="flex items-center gap-2.5 text-lg font-semibold tracking-tight text-white">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm">
                <ShieldCheck className="h-5 w-5" />
              </span>
              <span>ChaturaDarshan</span>
            </Link>
            <nav className="flex items-center gap-1">
              <Link to="/" className={navClass('/')}>
                <Film className="h-4 w-4" />
                Library
              </Link>
              <Link to="/settings" className={navClass('/settings')}>
                <Settings className="h-4 w-4" />
                Settings
              </Link>
            </nav>
          </div>

          <div className="flex items-center gap-3">
            {user && (
              <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1 text-xs text-zinc-300">
                <span className="font-medium text-white">{user.username}</span>
                <span className="uppercase tracking-wide text-indigo-400 text-[10px]">{user.role}</span>
              </span>
            )}
            <button
              onClick={() => void logout()}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-white"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">
        <Outlet />
      </main>
    </div>
  );
}
