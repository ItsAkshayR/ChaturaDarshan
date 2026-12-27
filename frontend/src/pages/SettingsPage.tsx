import { FormEvent, useEffect, useState } from 'react';
import { FolderPlus, Trash2, RefreshCw, KeyRound, Users, HardDrive, Server } from 'lucide-react';
import { api, AuthUser, Library } from '../lib/api';
import { useAuthStore } from '../store/auth';

export function SettingsPage() {
  const { user, refresh } = useAuthStore();
  const isAdmin = user?.role === 'admin';

  const [health, setHealth] = useState<{ ffmpeg_available: boolean; ffprobe_available: boolean; media_root: string } | null>(null);
  const [seedingPolicy, setSeedingPolicy] = useState('until_complete');
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [users, setUsers] = useState<AuthUser[]>([]);

  const [newPin, setNewPin] = useState('');
  const [libName, setLibName] = useState('');
  const [libPath, setLibPath] = useState('');
  const [libType, setLibType] = useState<'movie' | 'tv'>('movie');

  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newUserPin, setNewUserPin] = useState('');
  const [newRole, setNewRole] = useState<'user' | 'admin'>('user');

  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const loadAll = async () => {
    try {
      const [h, s, libs] = await Promise.all([api.health(), api.getSettings(), api.listLibraries()]);
      setHealth(h);
      setSeedingPolicy(s.settings.torrent_seeding_policy || 'until_complete');
      setLibraries(libs.libraries);
      if (isAdmin) {
        const u = await api.listUsers();
        setUsers(u.users);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load settings');
    }
  };

  useEffect(() => {
    void loadAll();
  }, [isAdmin]);

  const flash = (msg: string) => {
    setError('');
    setMessage(msg);
    setTimeout(() => setMessage(''), 3500);
  };

  const onSavePIN = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.setPIN(newPin);
      setNewPin('');
      await refresh();
      flash('Quick relogin PIN updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save PIN');
    }
  };

  const onUpdateSeeding = async (value: string) => {
    setSeedingPolicy(value);
    if (!isAdmin) return;
    try {
      await api.updateSettings({ torrent_seeding_policy: value });
      flash('Torrent seeding policy saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update seeding policy');
    }
  };

  const onAddLibrary = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.createLibrary(libName, libPath, libType);
      setLibName('');
      setLibPath('');
      await loadAll();
      flash(`Added library. Found ${res.scan.files_found ?? 0} video(s).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add library');
    }
  };

  const onScan = async (id: string) => {
    try {
      const res = await api.scanLibrary(id);
      await loadAll();
      flash(`Scan complete: ${res.scan.files_found ?? 0} video(s), ${res.scan.manifests_missing ?? 0} missing .filter.json.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scan failed');
    }
  };

  const onDeleteLib = async (id: string) => {
    try {
      await api.deleteLibrary(id);
      await loadAll();
      flash('Library removed (media files on disk were kept).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete library');
    }
  };

  const onCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.createUser(newUsername, newPassword, newRole, newUserPin);
      setNewUsername('');
      setNewPassword('');
      setNewUserPin('');
      await loadAll();
      flash('User created.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-white">Settings</h1>
        <p className="text-sm text-zinc-400">Manage libraries, torrent seeding policy, PIN relogin, and users.</p>
      </div>

      {message && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-300">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-300">
          {error}
        </div>
      )}

      {/* System Status */}
      {health && (
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
            <Server className="h-4 w-4 text-indigo-400" />
            Server Status
          </h2>
          <div className="flex flex-wrap gap-3 text-xs">
            <span className={`rounded-full px-3 py-1 ${health.ffmpeg_available ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>
              FFmpeg: {health.ffmpeg_available ? 'Available' : 'Not Found (Remux/Transcode disabled)'}
            </span>
            <span className={`rounded-full px-3 py-1 ${health.ffprobe_available ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>
              FFprobe: {health.ffprobe_available ? 'Available' : 'Not Found'}
            </span>
            <span className="rounded-full bg-zinc-800 px-3 py-1 text-zinc-300">
              Media Root: {health.media_root}
            </span>
          </div>
        </section>
      )}

      {/* Quick Relogin PIN */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
        <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold text-white">
          <KeyRound className="h-4 w-4 text-indigo-400" />
          Quick Relogin PIN
        </h2>
        <p className="mb-4 text-xs text-zinc-400">
          Used for fast relogin on trusted devices (such as Fire TV / Android TV) after your first password login.
        </p>
        <form onSubmit={onSavePIN} className="flex flex-wrap items-center gap-3">
          <input
            type="password"
            inputMode="numeric"
            maxLength={6}
            required
            value={newPin}
            onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
            placeholder="4–6 digit PIN"
            className="w-48 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={newPin.length < 4}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {user?.has_pin ? 'Update PIN' : 'Set PIN'}
          </button>
        </form>
      </section>

      {/* Torrent Seeding Policy */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
        <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold text-white">
          <HardDrive className="h-4 w-4 text-indigo-400" />
          Torrent Seeding Policy
        </h2>
        <p className="mb-4 text-xs text-zinc-400">
          Controls whether torrents seed while downloading or after reaching 100%. Local AI filter jobs always wait until download completes.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[
            { id: 'off', label: 'Off', desc: 'Never upload or seed pieces.' },
            { id: 'until_complete', label: 'Seed Until Complete', desc: 'Seed while downloading; stop automatically at 100%.' },
            { id: 'always', label: 'Keep Seeding', desc: 'Continue seeding after download completes.' },
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              disabled={!isAdmin}
              onClick={() => void onUpdateSeeding(opt.id)}
              className={`rounded-xl border p-3.5 text-left transition ${
                seedingPolicy === opt.id
                  ? 'border-indigo-500 bg-indigo-600/15 text-white'
                  : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700'
              } ${!isAdmin ? 'cursor-not-allowed opacity-70' : ''}`}
            >
              <div className="text-sm font-medium">{opt.label}</div>
              <div className="mt-1 text-xs text-zinc-400">{opt.desc}</div>
            </button>
          ))}
        </div>
      </section>

      {/* Admin Libraries */}
      {isAdmin && (
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-5">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <FolderPlus className="h-4 w-4 text-indigo-400" />
              Media Libraries &amp; Folder Parity
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Each folder must contain a matching <code>&lt;video&gt;.filter.json</code> for every video file inside it.
            </p>
          </div>

          <form onSubmit={onAddLibrary} className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <input
              type="text"
              required
              value={libName}
              onChange={(e) => setLibName(e.target.value)}
              placeholder="Library Name (e.g. Movies)"
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            />
            <input
              type="text"
              required
              value={libPath}
              onChange={(e) => setLibPath(e.target.value)}
              placeholder={health?.media_root || '/media/Movies'}
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none sm:col-span-2"
            />
            <div className="flex gap-2">
              <select
                value={libType}
                onChange={(e) => setLibType(e.target.value as 'movie' | 'tv')}
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
              >
                <option value="movie">Movies</option>
                <option value="tv">TV</option>
              </select>
              <button
                type="submit"
                className="flex-1 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-500"
              >
                Add
              </button>
            </div>
          </form>

          <div className="divide-y divide-zinc-800 rounded-lg border border-zinc-800 bg-zinc-950/60">
            {libraries.length === 0 ? (
              <div className="p-4 text-xs text-zinc-500">No libraries added yet.</div>
            ) : (
              libraries.map((lib) => (
                <div key={lib.id} className="flex flex-wrap items-center justify-between gap-3 p-3.5 text-sm">
                  <div>
                    <div className="font-medium text-white">
                      {lib.name}{' '}
                      <span className="ml-1 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] uppercase text-zinc-400">
                        {lib.type}
                      </span>
                    </div>
                    <div className="text-xs text-zinc-500">{lib.path}</div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className={`text-xs ${lib.missing_count === 0 && lib.video_count > 0 ? 'text-emerald-400' : 'text-amber-400'}`}>
                      {lib.manifest_count}/{lib.video_count} .filter.json
                    </span>
                    <button
                      onClick={() => void onScan(lib.id)}
                      className="rounded-lg border border-zinc-700 bg-zinc-900 p-1.5 text-zinc-300 hover:text-white"
                      title="Rescan"
                    >
                      <RefreshCw className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => void onDeleteLib(lib.id)}
                      className="rounded-lg border border-zinc-700 bg-zinc-900 p-1.5 text-red-400 hover:bg-red-500/10"
                      title="Remove library"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {/* Admin Users */}
      {isAdmin && (
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Users className="h-4 w-4 text-indigo-400" />
            Users
          </h2>

          <form onSubmit={onCreateUser} className="grid grid-cols-1 gap-3 sm:grid-cols-5">
            <input
              type="text"
              required
              minLength={3}
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              placeholder="Username"
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            />
            <input
              type="password"
              required
              minLength={6}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Password"
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            />
            <input
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={newUserPin}
              onChange={(e) => setNewUserPin(e.target.value.replace(/\D/g, ''))}
              placeholder="PIN (optional)"
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            />
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as 'user' | 'admin')}
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
            >
              <option value="user">User</option>
              <option value="admin">Admin</option>
            </select>
            <button
              type="submit"
              className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-500"
            >
              Add User
            </button>
          </form>

          <div className="divide-y divide-zinc-800 rounded-lg border border-zinc-800 bg-zinc-950/60">
            {users.map((u) => (
              <div key={u.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
                <span className="font-medium text-white">{u.username}</span>
                <div className="flex items-center gap-2 text-xs">
                  <span className="rounded bg-zinc-800 px-2 py-0.5 uppercase text-zinc-300">{u.role}</span>
                  <span className={u.has_pin ? 'text-emerald-400' : 'text-zinc-500'}>
                    {u.has_pin ? 'PIN set' : 'No PIN'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
