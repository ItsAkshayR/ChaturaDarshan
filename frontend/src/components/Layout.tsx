import { useEffect } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { Film, Download, Sparkles, Settings, LogOut, Moon, Sun } from 'lucide-react';
import { api } from '../lib/api';
import { useAuthStore } from '../store/auth';

export function Layout() {
  const { user, setUser, logout } = useAuthStore();
  const location = useLocation();
  const theme = user?.theme || 'dark';

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  const toggleTheme = async () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    if (user) {
      setUser({ ...user, theme: next });
      await api.setTheme(next).catch(() => {});
    }
  };

  const navClass = (path: string) =>
    `flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${
      location.pathname === path
        ? 'bg-indigo-600/20 text-indigo-600 dark:text-indigo-300'
        : 'text-zinc-600 hover:bg-zinc-200 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100'
    }`;

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100 flex flex-col transition-colors">
      <header className="sticky top-0 z-30 border-b border-zinc-200 bg-white/90 dark:border-zinc-800/80 dark:bg-zinc-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
          <div className="flex items-center gap-4 sm:gap-6">
            <Link to="/" className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
              <img
                src="/logo.jpg"
                alt="ChaturaDarshan logo"
                className="h-9 w-9 rounded-lg object-cover shadow-sm"
              />
              <span className="hidden sm:inline">ChaturaDarshan</span>
            </Link>
            <nav className="flex items-center gap-1">
              <Link to="/" className={navClass('/')}>
                <Film className="h-4 w-4" />
                Library
              </Link>
              <Link to="/downloads" className={navClass('/downloads')}>
                <Download className="h-4 w-4" />
                Downloads
              </Link>
              <Link to="/jobs" className={navClass('/jobs')}>
                <Sparkles className="h-4 w-4" />
                Filter Jobs
              </Link>
              <Link to="/settings" className={navClass('/settings')}>
                <Settings className="h-4 w-4" />
                Settings
              </Link>
            </nav>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <button
              onClick={() => void toggleTheme()}
              title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} mode`}
              className="rounded-lg border border-zinc-300 bg-zinc-100 p-2 text-zinc-700 hover:bg-zinc-200 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            {user && (
              <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-zinc-300 bg-zinc-100 px-3 py-1 text-xs dark:border-zinc-800 dark:bg-zinc-900">
                <span className="font-medium">{user.username}</span>
                <span className="uppercase tracking-wide text-indigo-500 text-[10px]">{user.role}</span>
              </span>
            )}
            <button
              onClick={() => void logout()}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-zinc-100 px-3 py-1.5 text-xs font-medium hover:bg-zinc-200 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white"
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
