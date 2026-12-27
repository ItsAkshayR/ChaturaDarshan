export interface AuthUser {
  id: string;
  username: string;
  role: 'admin' | 'user';
  onboarding_completed: boolean;
  theme: 'dark' | 'light';
  has_pin: boolean;
}

export interface TrustedProfile {
  username: string;
  role: 'admin' | 'user';
  has_pin: boolean;
}

export interface AuthStatus {
  setup_required: boolean;
  user: AuthUser | null;
  trusted_profiles: TrustedProfile[];
}

export interface Library {
  id: string;
  name: string;
  path: string;
  type: 'movie' | 'tv';
  last_scanned_at: string;
  video_count: number;
  manifest_count: number;
  missing_count: number;
}

export interface SubtitleTrack {
  index: number;
  codec: string;
  language: string;
  title: string;
  external: boolean;
}

export interface MediaItem {
  id: string;
  library_id: string;
  type: string;
  title: string;
  year: number;
  runtime_ms: number;
  file_id: string;
  folder_path: string;
  file_path: string;
  size_bytes: number;
  container: string;
  video_codec: string;
  audio_codecs?: string[];
  subtitle_tracks?: SubtitleTrack[];
  width: number;
  height: number;
  filter_json_path: string;
  filter_status: 'present' | 'missing' | 'queued' | 'analyzing' | 'error';
  position_ms: number;
  completed: boolean;
}

export interface StreamStartResponse {
  mode: 'direct_play' | 'remux' | 'transcode';
  reason: string;
  session_id?: string;
  url: string;
  start_sec?: number;
  filter_status: string;
  filter_json_path: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  health: () =>
    request<{ status: string; version: string; ffmpeg_available: boolean; ffprobe_available: boolean; media_root: string }>(
      '/api/health',
    ),
  authStatus: () => request<AuthStatus>('/api/auth/status'),
  setupAdmin: (username: string, password: string, pin: string) =>
    request<{ user: AuthUser }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password, pin }),
    }),
  login: (username: string, password: string) =>
    request<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  pinLogin: (username: string, pin: string) =>
    request<{ user: AuthUser }>('/api/auth/pin-login', {
      method: 'POST',
      body: JSON.stringify({ username, pin }),
    }),
  logout: () => request<{ status: string }>('/api/auth/logout', { method: 'POST' }),
  forgetDevice: () => request<{ status: string }>('/api/auth/forget-device', { method: 'POST' }),
  setPIN: (pin: string) =>
    request<{ has_pin: boolean }>('/api/auth/pin', { method: 'POST', body: JSON.stringify({ pin }) }),

  getSettings: () => request<{ settings: Record<string, string> }>('/api/settings'),
  updateSettings: (settings: Record<string, string>) =>
    request<{ settings: Record<string, string> }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  listUsers: () => request<{ users: AuthUser[] }>('/api/admin/users'),
  createUser: (username: string, password: string, role: 'admin' | 'user', pin: string) =>
    request<{ user: AuthUser }>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify({ username, password, role, pin }),
    }),

  listLibraries: () => request<{ libraries: Library[] }>('/api/libraries'),
  createLibrary: (name: string, path: string, type: 'movie' | 'tv') =>
    request<{ library: Library; scan: Record<string, number> }>('/api/libraries', {
      method: 'POST',
      body: JSON.stringify({ name, path, type }),
    }),
  scanLibrary: (id: string) => request<{ scan: Record<string, number> }>(`/api/libraries/${id}/scan`, { method: 'POST' }),
  deleteLibrary: (id: string) => request<{ status: string }>(`/api/libraries/${id}`, { method: 'DELETE' }),

  listMedia: (q?: string, libraryId?: string) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (libraryId) params.set('library_id', libraryId);
    const qs = params.toString();
    return request<{ items: MediaItem[] }>(`/api/media${qs ? `?${qs}` : ''}`);
  },
  getMedia: (id: string) => request<{ item: MediaItem }>(`/api/media/${id}`),
  saveProgress: (id: string, position_ms: number, completed: boolean) =>
    request<{ status: string }>(`/api/media/${id}/progress`, {
      method: 'POST',
      body: JSON.stringify({ position_ms, completed }),
    }),

  startStream: (fileId: string, startSec = 0) => {
    const v = document.createElement('video');
    const supportsHEVC =
      v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') !== '' ||
      v.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"') !== '';
    const supportsVP9 = v.canPlayType('video/webm; codecs="vp9"') !== '';
    const supportsAV1 = v.canPlayType('video/mp4; codecs="av01.0.05M.08"') !== '';
    return request<StreamStartResponse>(`/api/stream/${fileId}/start`, {
      method: 'POST',
      body: JSON.stringify({
        start_sec: startSec,
        supports_hevc: supportsHEVC,
        supports_vp9: supportsVP9,
        supports_av1: supportsAV1,
      }),
    });
  },
  stopHLS: (sessionId: string) =>
    fetch(`/api/hls/${sessionId}`, { method: 'DELETE', credentials: 'include', keepalive: true }).catch(() => {}),
};

export function formatDuration(ms: number): string {
  if (!ms || ms <= 0) return '—';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s.toString().padStart(2, '0')}s`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
