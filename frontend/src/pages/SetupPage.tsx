import { FormEvent, useState } from 'react';
import { api } from '../lib/api';
import { useAuthStore } from '../store/auth';

export function SetupPage() {
  const setUser = useAuthStore((s) => s.setUser);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const passwordsMismatch = confirmPassword.length > 0 && password !== confirmPassword;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (password !== confirmPassword) {
      setError('Passwords do not match. Please re-enter them.');
      return;
    }
    setSubmitting(true);
    try {
      const { user } = await api.setupAdmin(username, password, pin);
      setUser(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Setup failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-zinc-950 px-4">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/70 p-8 shadow-xl">
        <div className="mb-6 flex items-center gap-3">
          <img src="/logo.jpg" alt="ChaturaDarshan logo" className="h-11 w-11 rounded-xl object-cover shadow" />
          <div>
            <h1 className="text-xl font-semibold text-white">Welcome to ChaturaDarshan</h1>
            <p className="text-xs text-zinc-400">Create your administrator account to get started.</p>
          </div>
        </div>

        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">Admin Username</label>
            <input
              type="text"
              required
              minLength={3}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">Admin Password</label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">Confirm Admin Password</label>
            <input
              type="password"
              required
              minLength={6}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter password"
              className={`w-full rounded-lg border bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:outline-none ${
                passwordsMismatch ? 'border-red-500 focus:border-red-500' : 'border-zinc-700 focus:border-indigo-500'
              }`}
            />
            {passwordsMismatch && (
              <p className="mt-1 text-xs text-red-400">Passwords do not match.</p>
            )}
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Quick Relogin PIN <span className="text-zinc-500">(optional, 4–6 digits)</span>
            </label>
            <input
              type="password"
              inputMode="numeric"
              pattern="[0-9]{4,6}"
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
              placeholder="e.g. 1234"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {error && <p className="rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-300">{error}</p>}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
          >
            {submitting ? 'Creating Admin…' : 'Create Admin Account'}
          </button>
        </form>
      </div>
    </div>
  );
}
