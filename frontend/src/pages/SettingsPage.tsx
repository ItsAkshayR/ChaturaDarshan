import { FormEvent, useEffect, useState } from 'react';
import {
  FolderPlus,
  Trash2,
  RefreshCw,
  KeyRound,
  Users,
  HardDrive,
  Server,
  Shield,
  Sparkles,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { api, AuthUser, FilterAction, Library } from '../lib/api';
import { CategoryFilterEditor } from '../components/CategoryFilterEditor';
import { useAuthStore } from '../store/auth';
import { useToastStore } from '../store/toast';

export function SettingsPage() {
  const { user, refresh } = useAuthStore();
  const isAdmin = user?.role === 'admin';

  const [health, setHealth] = useState<{
    ffmpeg_available: boolean;
    ffprobe_available: boolean;
    torrent_available: boolean;
    ai_mode: 'high' | 'low' | 'none';
    available_auto_categories: string[];
    media_root: string;
  } | null>(null);
  const [aiMode, setAiMode] = useState<'high' | 'low' | 'none'>('none');
  const [aiModelStatus, setAiModelStatus] = useState<{ model: string; model_status: string; available_models: string[] } | null>(null);
  const [availableCats, setAvailableCats] = useState<string[]>(['profanity_blasphemy']);
  const [seedingPolicy, setSeedingPolicy] = useState('until_complete');
  const [tmdbKey, setTmdbKey] = useState('');
  const [aiWorkerURL, setAiWorkerURL] = useState('');
  const [ollamaURL, setOllamaURL] = useState('');
  const [ollamaModel, setOllamaModel] = useState('');
  const [sampleInterval, setSampleInterval] = useState('2');
  const [aiEngine, setAiEngine] = useState<'onnx' | 'hybrid' | 'ollama' | 'external' | 'none'>('ollama');
  const [gridSize, setGridSize] = useState<string>('3');
  const [aiConcurrency, setAiConcurrency] = useState<string>('2');
  const [aiOnnxConcurrency, setAiOnnxConcurrency] = useState<string>('2');
  const [aiOllamaConcurrency, setAiOllamaConcurrency] = useState<string>('1');
  const [aiApiConcurrency, setAiApiConcurrency] = useState<string>('4');
  const [aiExtractConcurrency, setAiExtractConcurrency] = useState<string>('2');
  const [aiJobConcurrency, setAiJobConcurrency] = useState<string>('1');
  const [subtitleJobConcurrency, setSubtitleJobConcurrency] = useState<string>('2');
  const [sceneThreshold, setSceneThreshold] = useState('0.22');
  const [confidenceThreshold, setConfidenceThreshold] = useState('0.65');
  const [flashThreshold, setFlashThreshold] = useState('45');
  const [externalApiUrl, setExternalApiUrl] = useState('');
  const [externalApiKey, setExternalApiKey] = useState('');
  const [externalApiModel, setExternalApiModel] = useState('gpt-4o-mini');
  const [showAdvancedAI, setShowAdvancedAI] = useState(false);
  const [rules, setRules] = useState<Record<string, FilterAction>>({});
  const [libraries, setLibraries] = useState<Library[]>([]);
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [wordlists, setWordlists] = useState<{ id: string; term: string }[]>([]);
  const [newTerm, setNewTerm] = useState('');

  const [newPin, setNewPin] = useState('');
  const [libName, setLibName] = useState('');
  const [libPath, setLibPath] = useState('');
  const [libType, setLibType] = useState<'movie' | 'tv'>('movie');

  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newUserPin, setNewUserPin] = useState('');
  const [newRole, setNewRole] = useState<'user' | 'admin'>('user');

  const [showFilters, setShowFilters] = useState(false);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const toggleSection = (key: string) => setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const showToast = useToastStore((s) => s.show);

  const loadAll = async () => {
    try {
      const [h, s, libs, fp, wl, ai] = await Promise.all([
        api.health(),
        api.getSettings(),
        api.listLibraries(),
        api.getFilterPrefs(),
        api.listWordlists(),
        api.aiStatus().catch(() => null),
      ]);
      setHealth(h);
      setAiMode(fp.ai_mode || 'none');
      setAiModelStatus(
        ai ? { model: ai.model, model_status: ai.model_status, available_models: ai.available_models || [] } : null,
      );
      setAvailableCats(fp.available_auto_categories || ['profanity_blasphemy']);
      setSeedingPolicy(s.settings.torrent_seeding_policy || 'until_complete');
      setTmdbKey(s.settings.tmdb_api_key || '');
      setAiWorkerURL(s.settings.ai_worker_url || '');
      setOllamaURL(s.settings.ollama_url || '');
      setOllamaModel(s.settings.ollama_model || '');
      setSampleInterval(s.settings.ai_sample_interval_sec || '2');
      const rawEngine = (s.settings.ai_engine || '').toLowerCase();
      if (rawEngine === 'onnx' || rawEngine === 'hybrid' || rawEngine === 'ollama' || rawEngine === 'external' || rawEngine === 'none') {
        setAiEngine(rawEngine);
      } else {
        setAiEngine(fp.ai_mode === 'none' ? 'none' : 'ollama');
      }
      const gs = Number(s.settings.ai_grid_size || '3');
      setGridSize(Number.isFinite(gs) && gs >= 1 && gs <= 10 ? String(Math.floor(gs)) : '3');
      setAiConcurrency(s.settings.ai_concurrency || '2');
      setAiOnnxConcurrency(s.settings.ai_onnx_concurrency || s.settings.ai_concurrency || '2');
      setAiOllamaConcurrency(s.settings.ai_ollama_concurrency || '1');
      setAiApiConcurrency(s.settings.ai_api_concurrency || '4');
      setAiExtractConcurrency(s.settings.ai_extract_concurrency || '2');
      setAiJobConcurrency(s.settings.ai_job_concurrency || '1');
      setSubtitleJobConcurrency(s.settings.subtitle_job_concurrency || '2');
      setSceneThreshold(s.settings.ai_scene_threshold || '0.22');
      setConfidenceThreshold(s.settings.ai_confidence_threshold || '0.65');
      setFlashThreshold(s.settings.ai_flash_threshold || '45');
      setExternalApiUrl(s.settings.external_api_url || '');
      setExternalApiKey(s.settings.external_api_key || '');
      setExternalApiModel(s.settings.external_api_model || 'gpt-4o-mini');
      setLibraries(libs.libraries);
      setRules(fp.rules || {});
      setWordlists(wl.terms || []);
      if (isAdmin) {
        const u = await api.listUsers();
        setUsers(u.users);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load settings';
      setError(msg);
      showToast(msg, 'error');
    }
  };

  useEffect(() => {
    void loadAll();
  }, [isAdmin]);

  const flash = (msg: string) => {
    setError('');
    setMessage(msg);
    showToast(msg, 'success');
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

  const onSaveFilterRules = async () => {
    try {
      await api.saveFilterPrefs(rules);
      flash('Scene filter preferences saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save filter preferences');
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

  const onSaveIntegrations = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.updateSettings({
        tmdb_api_key: tmdbKey,
        ai_worker_url: aiWorkerURL,
        ollama_url: ollamaURL,
        ollama_model: ollamaModel,
        ai_sample_interval_sec: sampleInterval,
        ai_engine: aiEngine,
        ai_grid_size: gridSize,
        ai_concurrency: aiConcurrency,
        ai_extract_concurrency: aiExtractConcurrency,
        ai_scene_threshold: sceneThreshold,
        ai_confidence_threshold: confidenceThreshold,
        ai_flash_threshold: flashThreshold,
        external_api_url: externalApiUrl,
        external_api_key: externalApiKey,
        external_api_model: externalApiModel,
      });
      await loadAll();
      flash('AI engine, model & integration settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save integrations');
    }
  };

  const onSaveParallelism = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.updateSettings({
        ai_job_concurrency: aiJobConcurrency,
        subtitle_job_concurrency: subtitleJobConcurrency,
        ai_extract_concurrency: aiExtractConcurrency,
        ai_onnx_concurrency: aiOnnxConcurrency,
        ai_ollama_concurrency: aiOllamaConcurrency,
        ai_api_concurrency: aiApiConcurrency,
        ai_concurrency: aiConcurrency,
      });
      await loadAll();
      flash('Parallelism & performance settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save parallelism settings');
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
      flash('Library removed.');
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

  const onAddTerm = async (e: FormEvent) => {
    e.preventDefault();
    if (!newTerm.trim()) return;
    await api.addWordlist(newTerm.trim());
    setNewTerm('');
    await loadAll();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Manage your scene filters, torrent seeding policy, libraries, Local AI worker, TMDB, PIN, and users.
        </p>
      </div>

      {message && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-400">{message}</div>
      )}
      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-400">{error}</div>
      )}

      {/* System Status */}
      {health && (
        <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
            <Server className="h-4 w-4 text-indigo-400" />
            Server Status
          </h2>
          <div className="flex flex-wrap gap-2 text-xs">
            <span className={`rounded-full px-3 py-1 ${health.ffmpeg_available ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}`}>
              FFmpeg: {health.ffmpeg_available ? 'Available' : 'Not Found'}
            </span>
            <span className={`rounded-full px-3 py-1 ${health.ffprobe_available ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}`}>
              FFprobe: {health.ffprobe_available ? 'Available' : 'Not Found'}
            </span>
            <span className={`rounded-full px-3 py-1 ${health.torrent_available ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}`}>
              Torrent Engine: {health.torrent_available ? 'Active' : 'Unavailable'}
            </span>
            <span className={`rounded-full px-3 py-1 uppercase ${aiMode === 'none' ? 'bg-amber-500/15 text-amber-400' : 'bg-indigo-500/15 text-indigo-400'}`}>
              AI Mode: {aiMode === 'none' ? 'No AI (Transcript Only)' : aiMode === 'high' ? 'High-End AI' : 'Low-End AI'}
            </span>
            {aiMode !== 'none' && aiModelStatus && (
              <span
                className={`rounded-full px-3 py-1 ${
                  aiModelStatus.model_status === 'ready'
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : aiModelStatus.model_status === 'pulling'
                    ? 'bg-indigo-500/15 text-indigo-400 animate-pulse'
                    : 'bg-amber-500/15 text-amber-400'
                }`}
              >
                Model{aiModelStatus.model ? ` (${aiModelStatus.model})` : ''}:{' '}
                {aiModelStatus.model_status === 'ready'
                  ? 'Downloaded & Ready (Idle until analysis)'
                  : aiModelStatus.model_status === 'pulling'
                  ? 'Pulling…'
                  : aiModelStatus.model_status === 'missing'
                  ? 'Not Downloaded (will auto-pull)'
                  : aiModelStatus.model_status === 'offline'
                  ? 'AI Worker Offline'
                  : aiModelStatus.model_status}
              </span>
            )}
            <span className="rounded-full bg-zinc-200 px-3 py-1 dark:bg-zinc-800">
              Media Root: {health.media_root}
            </span>
          </div>
        </section>
      )}

      {/* Personal Scene Filter Rules (Collapsed by default to keep Settings compact) */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className="flex items-center gap-2 text-left text-sm font-semibold hover:text-indigo-400"
          >
            {showFilters ? <ChevronDown className="h-4 w-4 text-indigo-400" /> : <ChevronRight className="h-4 w-4 text-indigo-400" />}
            <Shield className="h-4 w-4 text-indigo-400" />
            <span>My Scene Filter Preferences</span>
            <span className="text-xs font-normal text-zinc-500">
              ({showFilters ? 'Click to hide' : 'Click to customize'})
            </span>
          </button>
          {showFilters && (
            <button
              onClick={() => void onSaveFilterRules()}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
            >
              Save Filters
            </button>
          )}
        </div>
        {showFilters && (
          <>
            {aiMode === 'none' && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-200">
                Running in <strong>No AI (Transcript Only)</strong> mode. Only subtitle/text-based categories are auto-enabled; visual categories are disabled to avoid false promises (manual Timestamp Editor still works for all categories).
              </p>
            )}
            <CategoryFilterEditor
              rules={rules}
              availableCats={availableCats}
              onChange={(key, action) => {
                setRules((prev) => {
                  const next = { ...prev };
                  if (action === null) {
                    delete next[key];
                  } else {
                    next[key] = action;
                  }
                  return next;
                });
              }}
            />
          </>
        )}
      </section>

      {/* Quick Relogin PIN */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60 space-y-3">
        <button
          type="button"
          onClick={() => toggleSection('pin')}
          className="flex w-full items-center justify-between text-left"
        >
          <span className="flex items-center gap-2 text-sm font-semibold">
            {openSections.pin ? <ChevronDown className="h-4 w-4 text-indigo-400" /> : <ChevronRight className="h-4 w-4 text-indigo-400" />}
            <KeyRound className="h-4 w-4 text-indigo-400" />
            Quick Relogin PIN
          </span>
          <span className="text-xs text-zinc-500">
            {user?.has_pin ? 'PIN configured' : 'Not set'} · {openSections.pin ? 'Hide' : 'Show'}
          </span>
        </button>
        {openSections.pin && (
          <>
            <p className="text-xs text-zinc-500">Used for fast relogin on trusted devices (e.g. Fire TV / Android TV).</p>
            <form onSubmit={onSavePIN} className="flex flex-wrap items-center gap-3">
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                required
                value={newPin}
                onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
                placeholder="4–6 digit PIN"
                className="w-48 rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
              />
              <button
                type="submit"
                disabled={newPin.length < 4}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {user?.has_pin ? 'Update PIN' : 'Set PIN'}
              </button>
            </form>
          </>
        )}
      </section>

      {/* Torrent Seeding Policy */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60 space-y-3">
        <button
          type="button"
          onClick={() => toggleSection('seeding')}
          className="flex w-full items-center justify-between text-left"
        >
          <span className="flex items-center gap-2 text-sm font-semibold">
            {openSections.seeding ? <ChevronDown className="h-4 w-4 text-indigo-400" /> : <ChevronRight className="h-4 w-4 text-indigo-400" />}
            <HardDrive className="h-4 w-4 text-indigo-400" />
            Torrent Seeding Policy
          </span>
          <span className="text-xs text-zinc-500">
            {seedingPolicy} · {openSections.seeding ? 'Hide' : 'Show'}
          </span>
        </button>
        {openSections.seeding && (
          <>
            <p className="text-xs text-zinc-500">
              AI filter generation never runs until a torrent reaches 100%.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {[
                { id: 'off', label: 'Off', desc: 'Disable uploading/seeding completely.' },
                { id: 'until_complete', label: 'Seed Until Complete', desc: 'Stop seeding automatically at 100%.' },
                { id: 'always', label: 'Keep Seeding', desc: 'Continue seeding after completion.' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={!isAdmin}
                  onClick={() => void onUpdateSeeding(opt.id)}
                  className={`rounded-xl border p-3.5 text-left transition ${
                    seedingPolicy === opt.id
                      ? 'border-indigo-500 bg-indigo-600/15'
                      : 'border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950'
                  } ${!isAdmin ? 'cursor-not-allowed opacity-70' : ''}`}
                >
                  <div className="text-sm font-medium">{opt.label}</div>
                  <div className="mt-1 text-xs text-zinc-500">{opt.desc}</div>
                </button>
              ))}
            </div>
          </>
        )}
      </section>

      {/* Admin: Integrations, Wordlist, Libraries, Users */}
      {isAdmin && (
        <>
          <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60 space-y-4">
            <button
              type="button"
              onClick={() => toggleSection('ai')}
              className="flex w-full items-center justify-between text-left"
            >
              <span className="flex items-center gap-2 text-sm font-semibold">
                {openSections.ai ? <ChevronDown className="h-4 w-4 text-indigo-400" /> : <ChevronRight className="h-4 w-4 text-indigo-400" />}
                <Sparkles className="h-4 w-4 text-indigo-400" />
                AI Scene Detection Engine, Grid Batching &amp; Integrations
              </span>
              <span className="text-xs text-zinc-500">
                {aiEngine.toUpperCase()} · {openSections.ai ? 'Hide' : 'Show'}
              </span>
            </button>
            {openSections.ai && (
              <>
                <p className="text-xs text-zinc-500">
                  Choose the engine that fits your hardware: fast CPU ONNX (no GPU needed), Hybrid (ONNX pre-filter + grid-batched VLM), Local Ollama VLM, or an External Vision API.
                </p>
            <form onSubmit={onSaveIntegrations} className="space-y-4">
              {/* AI Engine Mode */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                {[
                  { id: 'onnx', label: 'Fast CPU (ONNX)', desc: '~1m/movie on any CPU' },
                  { id: 'hybrid', label: 'Hybrid (ONNX + VLM)', desc: 'Fast + high accuracy' },
                  { id: 'ollama', label: 'Local VLM (Ollama)', desc: 'Full local VLM scan' },
                  { id: 'external', label: 'External Vision API', desc: 'OpenAI / Gemini / etc.' },
                  { id: 'none', label: 'No AI', desc: 'Subtitles & flash only' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setAiEngine(opt.id as typeof aiEngine)}
                    className={`rounded-xl border p-2.5 text-left transition ${
                      aiEngine === opt.id
                        ? 'border-indigo-500 bg-indigo-600/15'
                        : 'border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950'
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div className="mt-0.5 text-[11px] text-zinc-500">{opt.desc}</div>
                  </button>
                ))}
              </div>

              {/* Grid Batching (used by Hybrid, Ollama, and External API) */}
              {(aiEngine === 'hybrid' || aiEngine === 'ollama' || aiEngine === 'external') && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-500">
                      VLM Grid Batching {aiEngine === 'hybrid' ? '(Hybrid VLM Pass)' : ''}
                    </label>
                    <div className="flex gap-2">
                      <select
                        value={Number(gridSize) >= 1 && Number(gridSize) <= 10 ? String(Math.floor(Number(gridSize))) : '3'}
                        onChange={(e) => setGridSize(e.target.value)}
                        className="flex-1 rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        <option value="1">1×1 (Gridless — 1 frame/call)</option>
                        <option value="2">2×2 (4 frames/call)</option>
                        <option value="3">3×3 (9 frames/call — Default)</option>
                        <option value="4">4×4 (16 frames/call)</option>
                        <option value="5">5×5 (25 frames/call)</option>
                        <option value="6">6×6 (36 frames/call)</option>
                        <option value="7">7×7 (49 frames/call)</option>
                        <option value="8">8×8 (64 frames/call)</option>
                        <option value="9">9×9 (81 frames/call)</option>
                        <option value="10">10×10 (100 frames/call)</option>
                      </select>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        value={gridSize}
                        onChange={(e) => setGridSize(e.target.value)}
                        title="Custom grid size N (N×N, 1–10)"
                        className="w-16 rounded-lg border border-zinc-300 bg-zinc-50 px-2 py-2 text-center text-sm dark:border-zinc-700 dark:bg-zinc-950"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-500">Sampling Interval</label>
                    <select
                      value={sampleInterval}
                      onChange={(e) => setSampleInterval(e.target.value)}
                      className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                    >
                      <option value="1">1s — Ultra-High Accuracy</option>
                      <option value="2">2s — High Accuracy (Default)</option>
                      <option value="3">3s — Balanced</option>
                      <option value="5">5s — Fast / Low-Power CPU</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-500">TMDB v3 API Key (optional)</label>
                    <input
                      type="password"
                      value={tmdbKey}
                      onChange={(e) => setTmdbKey(e.target.value)}
                      placeholder="TMDB v3 API Key"
                      className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                </div>
              )}

              {/* Local Ollama Settings */}
              {(aiEngine === 'ollama' || aiEngine === 'hybrid') && (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <input
                      type="text"
                      value={ollamaURL}
                      onChange={(e) => setOllamaURL(e.target.value)}
                      placeholder="Ollama Endpoint URL (e.g. http://host.docker.internal:11434)"
                      className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <input
                      type="text"
                      value={ollamaModel}
                      onChange={(e) => setOllamaModel(e.target.value)}
                      placeholder="Ollama Model (e.g. qwen2.5vl:7b or qwen2.5vl:3b)"
                      className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                  {aiModelStatus && aiModelStatus.available_models.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-zinc-500">Installed on Ollama:</span>
                      {aiModelStatus.available_models.map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setOllamaModel(m)}
                          className={`rounded-full border px-2.5 py-0.5 transition ${
                            ollamaModel === m
                              ? 'border-indigo-500 bg-indigo-600 text-white'
                              : 'border-zinc-300 bg-zinc-100 hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:hover:bg-zinc-800'
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* External OpenAI-Compatible Vision API Settings */}
              {(aiEngine === 'external' || aiEngine === 'hybrid') && (
                <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">
                      External Vision API {aiEngine === 'hybrid' ? '(Optional: used instead of Ollama for Hybrid)' : '(OpenAI-compatible)'}
                    </span>
                    <span className="text-[11px] text-amber-500">Sends sampled frames to external endpoint</span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <input
                      type="text"
                      value={externalApiUrl}
                      onChange={(e) => setExternalApiUrl(e.target.value)}
                      placeholder="Base URL (e.g. https://api.openai.com/v1)"
                      className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
                    />
                    <input
                      type="password"
                      value={externalApiKey}
                      onChange={(e) => setExternalApiKey(e.target.value)}
                      placeholder="API Key (stored masked)"
                      className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
                    />
                    <input
                      type="text"
                      value={externalApiModel}
                      onChange={(e) => setExternalApiModel(e.target.value)}
                      placeholder="Model (e.g. gpt-4o-mini, gemini-2.5-flash)"
                      className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
                    />
                  </div>
                </div>
              )}

              {/* Collapsible Advanced AI Tuning */}
              <div className="rounded-lg border border-zinc-200 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => setShowAdvancedAI((v) => !v)}
                  className="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                >
                  <span>Advanced AI Tuning (Confidence, Scene-Change, Flash &amp; Worker URL)</span>
                  <span>{showAdvancedAI ? 'Hide' : 'Show'}</span>
                </button>
                {showAdvancedAI && (
                  <div className="grid grid-cols-1 gap-3 border-t border-zinc-200 p-3 dark:border-zinc-800 sm:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-[11px] text-zinc-500">Confidence Threshold (0.3–0.95)</label>
                      <input
                        type="number"
                        step="0.05"
                        min="0.3"
                        max="0.95"
                        value={confidenceThreshold}
                        onChange={(e) => setConfidenceThreshold(e.target.value)}
                        className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-zinc-500">Scene-Change Threshold (0 = off)</label>
                      <input
                        type="number"
                        step="0.02"
                        min="0"
                        max="0.8"
                        value={sceneThreshold}
                        onChange={(e) => setSceneThreshold(e.target.value)}
                        className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-zinc-500">Flash Delta Threshold</label>
                      <input
                        type="number"
                        min="15"
                        max="90"
                        value={flashThreshold}
                        onChange={(e) => setFlashThreshold(e.target.value)}
                        className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-zinc-500">AI Worker URL</label>
                      <input
                        type="text"
                        value={aiWorkerURL}
                        onChange={(e) => setAiWorkerURL(e.target.value)}
                        placeholder="http://ai-worker:8000"
                        className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500">
                  Save AI &amp; Integration Settings
                </button>
              </div>
            </form>

            <div className="pt-2 space-y-2">
              <div className="text-xs font-medium text-zinc-500">Subtitle Profanity / Blasphemy Wordlist</div>
              <form onSubmit={onAddTerm} className="flex gap-2">
                <input
                  type="text"
                  value={newTerm}
                  onChange={(e) => setNewTerm(e.target.value)}
                  placeholder="Add word or phrase…"
                  className="flex-1 rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                />
                <button type="submit" className="rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700">
                  Add Term
                </button>
              </form>
              <div className="flex flex-wrap gap-1.5">
                {wordlists.map((w) => (
                  <span key={w.id} className="inline-flex items-center gap-1 rounded-full bg-zinc-200 px-2.5 py-0.5 text-xs dark:bg-zinc-800">
                    {w.term}
                    <button onClick={() => void api.deleteWordlist(w.id).then(loadAll)} className="text-red-400">×</button>
                  </span>
                ))}
              </div>
            </div>
              </>
            )}
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60 space-y-4">
            <button
              type="button"
              onClick={() => toggleSection('parallelism')}
              className="flex w-full items-center justify-between text-left"
            >
              <span className="flex items-center gap-2 text-sm font-semibold">
                {openSections.parallelism ? <ChevronDown className="h-4 w-4 text-indigo-400" /> : <ChevronRight className="h-4 w-4 text-indigo-400" />}
                <RefreshCw className="h-4 w-4 text-indigo-400" />
                Parallelism &amp; Performance
              </span>
              <span className="text-xs text-zinc-500">
                ONNX: {aiOnnxConcurrency}x · Ollama: {aiOllamaConcurrency}x · API: {aiApiConcurrency}x · Subs: {subtitleJobConcurrency}x · {openSections.parallelism ? 'Hide' : 'Show'}
              </span>
            </button>
            {openSections.parallelism && (
              <form onSubmit={onSaveParallelism} className="space-y-4">
                <p className="text-xs text-zinc-500">
                  Tune parallel workers per engine so lightweight tasks (ONNX, External APIs, Subtitle-only scans) run fast without overloading RAM/VRAM during heavy Local Ollama analysis. (TMDB metadata lookups stay sequential to protect your API key.)
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-500">
                      ONNX / MobileCLIP Workers (1–8)
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="8"
                      value={aiOnnxConcurrency}
                      onChange={(e) => setAiOnnxConcurrency(e.target.value)}
                      className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Lightweight CPU/RAM (~100–300 MB). Safe at <code>2–4</code> on most servers.
                    </p>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-500">
                      Local Ollama Workers (1–8)
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="8"
                      value={aiOllamaConcurrency}
                      onChange={(e) => setAiOllamaConcurrency(e.target.value)}
                      className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Heavy VRAM/RAM. Keep at <code>1</code> unless you have a high-VRAM GPU or Apple Silicon Pro/Max.
                    </p>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-500">
                      External VLM API Workers (1–8)
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="8"
                      value={aiApiConcurrency}
                      onChange={(e) => setAiApiConcurrency(e.target.value)}
                      className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Zero local GPU cost—limited only by your API rate limits. <code>3–6</code> works well.
                    </p>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-500">
                      Concurrent AI Video Jobs (1–4)
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="4"
                      value={aiJobConcurrency}
                      onChange={(e) => setAiJobConcurrency(e.target.value)}
                      className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Videos analyzed at once in AI mode. Keep at <code>1</code> for Local Ollama.
                    </p>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-500">
                      Concurrent Subtitle / No-AI Jobs (1–8)
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="8"
                      value={subtitleJobConcurrency}
                      onChange={(e) => setSubtitleJobConcurrency(e.target.value)}
                      className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Videos scanned at once in No-AI / subtitle mode. Very light—<code>2–4</code> is safe.
                    </p>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-zinc-500">
                      FFmpeg Frame &amp; Flash Workers (1–8)
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="8"
                      value={aiExtractConcurrency}
                      onChange={(e) => setAiExtractConcurrency(e.target.value)}
                      className="w-full rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Splits Flashing Lights &amp; Key Frame extraction across parallel CPU chunks.
                    </p>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500">
                    Save Parallelism Settings
                  </button>
                </div>
              </form>
            )}
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60 space-y-4">
            <button
              type="button"
              onClick={() => toggleSection('libraries')}
              className="flex w-full items-center justify-between text-left"
            >
              <span className="flex items-center gap-2 text-sm font-semibold">
                {openSections.libraries ? <ChevronDown className="h-4 w-4 text-indigo-400" /> : <ChevronRight className="h-4 w-4 text-indigo-400" />}
                <FolderPlus className="h-4 w-4 text-indigo-400" />
                Media Libraries &amp; 1:1 Folder Parity
              </span>
              <span className="text-xs text-zinc-500">
                {libraries.length} library(ies) · {openSections.libraries ? 'Hide' : 'Show'}
              </span>
            </button>
            {openSections.libraries && (
              <>
                <form onSubmit={onAddLibrary} className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <input type="text" required value={libName} onChange={(e) => setLibName(e.target.value)} placeholder="Library Name" className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950" />
                  <input type="text" required value={libPath} onChange={(e) => setLibPath(e.target.value)} placeholder={health?.media_root || '/media/Movies'} className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950 sm:col-span-2" />
                  <div className="flex gap-2">
                    <select value={libType} onChange={(e) => setLibType(e.target.value as 'movie' | 'tv')} className="rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950">
                      <option value="movie">Movies</option>
                      <option value="tv">TV</option>
                    </select>
                    <button type="submit" className="flex-1 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-500">Add</button>
                  </div>
                </form>
                <div className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                  {libraries.length === 0 ? (
                    <div className="p-4 text-xs text-zinc-500">No libraries added yet.</div>
                  ) : (
                    libraries.map((lib) => (
                      <div key={lib.id} className="flex flex-wrap items-center justify-between gap-3 p-3.5 text-sm">
                        <div>
                          <div className="font-medium">{lib.name}</div>
                          <div className="text-xs text-zinc-500">{lib.path}</div>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className={`text-xs ${lib.missing_count === 0 && lib.video_count > 0 ? 'text-emerald-500' : 'text-amber-500'}`}>
                            {lib.manifest_count}/{lib.video_count} .filter.json
                          </span>
                          <button onClick={() => void onScan(lib.id)} className="rounded-lg border border-zinc-300 p-1.5 dark:border-zinc-700"><RefreshCw className="h-4 w-4" /></button>
                          <button onClick={() => void onDeleteLib(lib.id)} className="rounded-lg border border-zinc-300 p-1.5 text-red-400 dark:border-zinc-700"><Trash2 className="h-4 w-4" /></button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60 space-y-4">
            <button
              type="button"
              onClick={() => toggleSection('users')}
              className="flex w-full items-center justify-between text-left"
            >
              <span className="flex items-center gap-2 text-sm font-semibold">
                {openSections.users ? <ChevronDown className="h-4 w-4 text-indigo-400" /> : <ChevronRight className="h-4 w-4 text-indigo-400" />}
                <Users className="h-4 w-4 text-indigo-400" />
                Users
              </span>
              <span className="text-xs text-zinc-500">
                {users.length} user(s) · {openSections.users ? 'Hide' : 'Show'}
              </span>
            </button>
            {openSections.users && (
              <>
                <form onSubmit={onCreateUser} className="grid grid-cols-1 gap-3 sm:grid-cols-5">
                  <input type="text" required minLength={3} value={newUsername} onChange={(e) => setNewUsername(e.target.value)} placeholder="Username" className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950" />
                  <input type="password" required minLength={6} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="Password" className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950" />
                  <input type="password" inputMode="numeric" maxLength={6} value={newUserPin} onChange={(e) => setNewUserPin(e.target.value.replace(/\D/g, ''))} placeholder="PIN (optional)" className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950" />
                  <select value={newRole} onChange={(e) => setNewRole(e.target.value as 'user' | 'admin')} className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950">
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                  <button type="submit" className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-500">Add User</button>
                </form>
                <div className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                  {users.map((u) => (
                    <div key={u.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
                      <span className="font-medium">{u.username}</span>
                      <div className="flex items-center gap-2 text-xs">
                        <span className="rounded bg-zinc-200 px-2 py-0.5 uppercase dark:bg-zinc-800">{u.role}</span>
                        <span className={u.has_pin ? 'text-emerald-500' : 'text-zinc-500'}>{u.has_pin ? 'PIN set' : 'No PIN'}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}
