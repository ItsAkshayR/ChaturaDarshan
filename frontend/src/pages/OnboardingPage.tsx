import { useEffect, useState } from 'react';
import { ACTION_LABELS, api, FILTER_CATEGORIES, FilterAction } from '../lib/api';
import { useAuthStore } from '../store/auth';

const ACTIONS: FilterAction[] = ['allow', 'mute', 'blackout', 'blackout_mute', 'skip'];

const AI_MODE_LABELS: Record<'high' | 'low' | 'none', string> = {
  high: 'High-End AI Mode — All 8 categories enabled',
  low: 'Low-End Accurate AI Mode — All 8 categories enabled',
  none: 'No AI (Transcript Only) — Only Profanity / Blasphemy auto-detection is enabled',
};

export function OnboardingPage() {
  const { user, setUser } = useAuthStore();
  const [aiMode, setAiMode] = useState<'high' | 'low' | 'none'>('none');
  const [availableCats, setAvailableCats] = useState<string[]>(['profanity_blasphemy']);
  const [rules, setRules] = useState<Record<string, FilterAction>>(() => {
    const initial: Record<string, FilterAction> = {};
    for (const c of FILTER_CATEGORIES) initial[c.id] = 'allow';
    return initial;
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .getFilterPrefs()
      .then((res) => {
        setAiMode(res.ai_mode || 'none');
        setAvailableCats(res.available_auto_categories || ['profanity_blasphemy']);
      })
      .catch(() => {});
  }, []);

  const onSave = async () => {
    setSaving(true);
    setError('');
    try {
      await api.saveFilterPrefs(rules);
      if (user) {
        setUser({ ...user, onboarding_completed: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save filter preferences');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100 py-10 px-4">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex items-center gap-3">
          <img src="/logo.jpg" alt="ChaturaDarshan logo" className="h-12 w-12 rounded-xl object-cover shadow" />
          <div>
            <h1 className="text-2xl font-semibold">Choose Your Scene Filter Preferences</h1>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              Select how ChaturaDarshan should handle each category during playback. You can change these anytime in Settings.
            </p>
          </div>
        </div>

        <div
          className={`rounded-xl border px-4 py-3 text-xs ${
            aiMode === 'none'
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-200'
              : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200'
          }`}
        >
          <strong>Active Mode:</strong> {AI_MODE_LABELS[aiMode]}
          {aiMode === 'none' && (
            <span className="block mt-1 opacity-90">
              Visual categories are disabled below so we never promise automatic filtering that isn&apos;t running on your hardware. You can still mark them manually in the Player&apos;s Timestamp Editor or re-run the installer with AI enabled.
            </span>
          )}
        </div>

        <div className="space-y-3">
          {FILTER_CATEGORIES.map((cat) => {
            const enabled = availableCats.includes(cat.id);
            return (
              <div
                key={cat.id}
                className={`flex flex-col gap-3 rounded-xl border p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between ${
                  enabled
                    ? 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900/70'
                    : 'border-zinc-200/70 bg-zinc-100/70 opacity-60 dark:border-zinc-800/60 dark:bg-zinc-900/30'
                }`}
              >
                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <span>{cat.label}</span>
                    {!enabled && (
                      <span className="rounded bg-zinc-300 px-1.5 py-0.5 text-[10px] font-medium uppercase text-zinc-700 dark:bg-zinc-800 dark:text-zinc-400">
                        Requires AI Mode
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400">{cat.desc}</div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ACTIONS.map((action) => (
                    <button
                      key={action}
                      type="button"
                      disabled={!enabled}
                      onClick={() => setRules((prev) => ({ ...prev, [cat.id]: action }))}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                        !enabled
                          ? 'cursor-not-allowed border-zinc-300 bg-zinc-200 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-600'
                          : rules[cat.id] === action
                          ? 'border-indigo-500 bg-indigo-600 text-white'
                          : 'border-zinc-300 bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800'
                      }`}
                    >
                      {ACTION_LABELS[action]}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-400">{error}</div>
        )}

        <div className="flex justify-end">
          <button
            onClick={() => void onSave()}
            disabled={saving}
            className="rounded-xl bg-indigo-600 px-6 py-3 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save & Enter Library'}
          </button>
        </div>
      </div>
    </div>
  );
}
