import taxonomyData from './taxonomy.json';

export type FilterAction = 'allow' | 'mute' | 'blur' | 'blur_mute' | 'blackout' | 'blackout_mute' | 'skip';

export interface SubcategoryDef {
  id: string;
  label: string;
  desc: string;
  detection: string;
}

export interface CategoryDef {
  id: string;
  label: string;
  desc: string;
  detection: string;
  subcategories: SubcategoryDef[];
}

export const TAXONOMY_CATEGORIES: CategoryDef[] = taxonomyData.categories;
export const FILTER_CATEGORIES: CategoryDef[] = TAXONOMY_CATEGORIES;

export function getCategoryLabel(catId: string): string {
  return TAXONOMY_CATEGORIES.find((c) => c.id === catId)?.label || catId;
}

export function getSubcategoryLabel(catId: string, subId?: string): string {
  if (!subId) return '';
  const cat = TAXONOMY_CATEGORIES.find((c) => c.id === catId);
  return cat?.subcategories.find((s) => s.id === subId)?.label || subId;
}

export const ACTION_LABELS: Record<FilterAction, string> = {
  allow: 'Allow',
  mute: 'Mute Audio',
  blur: 'Blur Video',
  blur_mute: 'Blur + Mute',
  blackout: 'Blackout Video',
  blackout_mute: 'Blackout + Mute',
  skip: 'Skip Scene',
};

export const ALL_ACTIONS: FilterAction[] = ['allow', 'mute', 'blur', 'blur_mute', 'blackout', 'blackout_mute', 'skip'];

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
  poster_url?: string;
  overview?: string;
  rating?: number;
}

export interface FilterSegment {
  id: string;
  start_ms: number;
  end_ms: number;
  category: string;
  subcategory?: string;
  severity: string;
  confidence: number;
  source: string;
  note: string;
}

export interface AnalysisStats {
  engine: string;
  grid_size?: number;
  duration_sec?: number;
  total_segments: number;
  categories: Record<string, number>;
  subcategories?: Record<string, number>;
}

export interface FilterManifest {
  schema_version: string;
  media: {
    title: string;
    tmdb_id?: number;
    runtime_ms: number;
    file_hash: string;
    release_label: string;
  };
  status: string;
  generated_at: string;
  updated_at: string;
  segments: FilterSegment[];
  analysis_stats?: AnalysisStats;
}

export interface TorrentSnapshot {
  id: string;
  info_hash: string;
  name: string;
  save_path: string;
  status: string;
  progress_pct: number;
  downloaded_bytes: number;
  total_bytes: number;
  uploaded_bytes: number;
  download_bps: number;
  upload_bps: number;
  seeding_policy: string;
  seeding_stopped: boolean;
  filter_enqueued: boolean;
  paused: boolean;
}

export interface JobRow {
  id: string;
  type: string;
  media_file_id: string;
  title: string;
  status: string;
  progress_pct: number;
  stage?: string;
  stats?: AnalysisStats;
  error_msg: string;
  started_at?: string;
  updated_at: string;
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
    request<{
      status: string;
      version: string;
      ffmpeg_available: boolean;
      ffprobe_available: boolean;
      torrent_available: boolean;
      ai_mode: 'high' | 'low' | 'none';
      available_auto_categories: string[];
      ai_worker_url: string;
      media_root: string;
    }>('/api/health'),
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
  verifyAdminPIN: (payload: { pin?: string; password?: string }) =>
    request<{ verified: boolean }>('/api/auth/verify-pin', { method: 'POST', body: JSON.stringify(payload) }),
  setTheme: (theme: 'dark' | 'light') =>
    request<{ theme: 'dark' | 'light' }>('/api/auth/theme', { method: 'PUT', body: JSON.stringify({ theme }) }),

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
  tmdbMatch: (id: string) => request<{ metadata: Record<string, unknown> }>(`/api/media/${id}/tmdb-match`, { method: 'POST' }),
  saveProgress: (id: string, position_ms: number, completed: boolean) =>
    request<{ status: string }>(`/api/media/${id}/progress`, {
      method: 'POST',
      body: JSON.stringify({ position_ms, completed }),
    }),
  deleteProgress: (id: string) =>
    request<{ status: string }>(`/api/media/${id}/progress`, { method: 'DELETE' }),

  getFilterPrefs: () =>
    request<{
      categories: string[];
      available_auto_categories: string[];
      ai_mode: 'high' | 'low' | 'none';
      rules: Record<string, FilterAction>;
      onboarding_completed: boolean;
    }>('/api/filters/preferences'),
  saveFilterPrefs: (rules: Record<string, FilterAction>) =>
    request<{
      onboarding_completed: boolean;
      ai_mode: 'high' | 'low' | 'none';
      available_auto_categories: string[];
      rules: Record<string, FilterAction>;
    }>('/api/filters/preferences', {
      method: 'PUT',
      body: JSON.stringify({ rules }),
    }),
  getManifest: (fileId: string) =>
    request<{ status: 'present' | 'missing'; path: string; manifest: FilterManifest | null; cached_engines?: string[] }>(
      `/api/filters/media/${fileId}`,
    ),
  saveManifest: (fileId: string, manifest: FilterManifest) =>
    request<{ status: string; manifest: FilterManifest }>(`/api/filters/media/${fileId}`, {
      method: 'PUT',
      body: JSON.stringify(manifest),
    }),
  generateManifest: (
    fileId: string,
    opts?: { ai_engine?: string; replace?: boolean; force?: boolean; allow_runtime_mismatch?: boolean },
  ) =>
    request<{ job_id?: string; status: string; cached?: boolean; manifest?: FilterManifest }>(
      `/api/filters/media/${fileId}/generate`,
      {
        method: 'POST',
        body: opts ? JSON.stringify(opts) : undefined,
      },
    ),
  recheckSegment: (fileId: string, segId: string) =>
    request<{
      ai_used: boolean;
      confirmed: boolean;
      removed: boolean;
      explanation: string;
      manifest?: FilterManifest;
    }>(`/api/filters/media/${fileId}/segments/${segId}/recheck`, { method: 'POST' }),
  deleteSegment: (fileId: string, segId: string) =>
    request<{ removed: boolean; manifest?: FilterManifest }>(`/api/filters/media/${fileId}/segments/${segId}`, {
      method: 'DELETE',
    }),

  listWordlists: () => request<{ terms: { id: string; term: string; category: string; enabled: boolean }[] }>('/api/wordlists'),
  addWordlist: (term: string, category = 'profanity_blasphemy') =>
    request<{ id: string; term: string }>('/api/wordlists', { method: 'POST', body: JSON.stringify({ term, category }) }),
  deleteWordlist: (id: string) => request<{ status: string }>(`/api/wordlists/${id}`, { method: 'DELETE' }),
  listJobs: () => request<{ jobs: JobRow[] }>('/api/jobs'),
  cancelJob: (id: string) => request<{ status: string }>(`/api/jobs/${id}/cancel`, { method: 'POST' }),
  restartJob: (id: string) => request<{ job_id: string; status: string }>(`/api/jobs/${id}/restart`, { method: 'POST' }),
  deleteJob: (id: string) => request<{ status: string }>(`/api/jobs/${id}`, { method: 'DELETE' }),
  aiStatus: () =>
    request<{
      ai_mode: 'high' | 'low' | 'none';
      worker_reachable: boolean;
      model: string;
      model_status: 'ready' | 'pulling' | 'missing' | 'unavailable' | 'offline' | 'not_configured' | 'disabled';
      available_models: string[];
    }>('/api/ai/status'),

  listTorrents: () =>
    request<{ available: boolean; seeding_policy: string; torrents: TorrentSnapshot[] }>('/api/torrents'),
  addMagnet: (magnet: string) =>
    request<{ torrent: TorrentSnapshot }>('/api/torrents/magnet', { method: 'POST', body: JSON.stringify({ magnet }) }),
  uploadTorrent: async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/torrents/upload', { method: 'POST', credentials: 'include', body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data as { error?: string }).error || `Upload failed (${res.status})`);
    return data as { torrent: TorrentSnapshot };
  },
  pauseTorrent: (hash: string) => request<{ status: string }>(`/api/torrents/${hash}/pause`, { method: 'POST' }),
  resumeTorrent: (hash: string) => request<{ status: string }>(`/api/torrents/${hash}/resume`, { method: 'POST' }),
  removeTorrent: (hash: string, deleteFiles = false) =>
    request<{ status: string }>(`/api/torrents/${hash}${deleteFiles ? '?delete_files=1' : ''}`, { method: 'DELETE' }),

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

export function formatTimestamp(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function formatEndsAt(remainingMs: number): string {
  if (!remainingMs || remainingMs <= 0) return '';
  const end = new Date(Date.now() + remainingMs);
  return end.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
