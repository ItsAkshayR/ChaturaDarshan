import { FormEvent, useState } from 'react';
import { ShieldCheck, KeyRound, User } from 'lucide-react';
import { api } from '../lib/api';
import { useAuthStore } from '../store/auth';

export function LoginPage() {
  const { trustedProfiles, setUser, refresh } = useAuthStore();
  const pinProfiles = trustedProfiles.filter((p) => p.has_pin);

  const [mode, setMode] = useState<'pin' | 'password'>(pinProfiles.length > 0 ? 'pin' : 'password');
  const [selectedUser, setSelectedUser] = useState<string>(pinProfiles[0]?.username || '');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const onPasswordLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const { user } = await api.login(username, password);
      setUser(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed');
    } finally {
      setSubmitting(false);
    }
  };

  const onPINLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const { user } = await api.pinLogin(selectedUser, pin);
      setUser(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid PIN');
      setPin('');
    } finally {
      setSubmitting(false);
    }
  };

  const onForget = async () => {
    await api.forgetDevice();
    await refresh();
    setMode('password');
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-zinc-950 px-4">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/70 p-8 shadow-xl">
        <div className="mb-6 flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white">
            <ShieldCheck className="h-6 w-6" />
          </span>
          <div>
            <h1 className="text-xl font-semibold text-white">ChaturaDarshan</h1>
            <p className="text-xs text-zinc-400">
              {mode === 'pin' ? 'Quick relogin on this trusted device' : 'Sign in with your username and password'}
            </p>
          </div>
        </div>

        {pinProfiles.length > 0 && (
          <div className="mb-5 grid grid-cols-2 gap-1 rounded-lg bg-zinc-950 p-1">
            <button
              type="button"
              onClick={() => {
                setMode('pin');
                setError('');
              }}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition ${
                mode === 'pin' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              PIN Relogin
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('password');
                setError('');
              }}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition ${
                mode === 'password' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <User className="h-3.5 w-3.5" />
              Password
            </button>
          </div>
        )}

        {mode === 'pin' && pinProfiles.length > 0 ? (
          <form onSubmit={onPINLogin} className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {pinProfiles.map((p) => (
                <button
                  key={p.username}
                  type="button"
                  onClick={() => setSelectedUser(p.username)}
                  className={`rounded-lg border px-3 py-2 text-sm font-medium transition ${
                    selectedUser === p.username
                      ? 'border-indigo-500 bg-indigo-600/20 text-white'
                      : 'border-zinc-700 bg-zinc-950 text-zinc-300 hover:border-zinc-500'
                  }`}
                >
                  {p.username}
                </button>
              ))}
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">Enter PIN for {selectedUser}</label>
              <input
                type="password"
                inputMode="numeric"
                required
                maxLength={6}
                autoFocus
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                placeholder="••••"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2.5 text-center text-lg tracking-[0.4em] text-white placeholder-zinc-600 focus:border-indigo-500 focus:outline-none"
              />
            </div>
            {error && <p className="rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-300">{error}</p>}
            <button
              type="submit"
              disabled={submitting || !selectedUser || pin.length < 4}
              className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
            >
              {submitting ? 'Unlocking…' : 'Unlock'}
            </button>
            <button
              type="button"
              onClick={() => void onForget()}
              className="w-full text-center text-xs text-zinc-500 hover:text-zinc-300"
            >
              Forget this trusted device
            </button>
          </form>
        ) : (
          <form onSubmit={onPasswordLogin} className="space-y-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">Username</label>
              <input
                type="text"
                required
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">Password</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
            {error && <p className="rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-300">{error}</p>}
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
            >
              {submitting ? 'Signing in…' : 'Sign In'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
