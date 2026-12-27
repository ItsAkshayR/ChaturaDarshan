import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { ACTION_LABELS, api, FILTER_CATEGORIES, FilterAction } from '../lib/api';
import { useAuthStore } from '../store/auth';

const ACTIONS: FilterAction[] = ['allow', 'mute', 'blackout', 'blackout_mute', 'skip'];

export function OnboardingPage() {
  const { user, setUser } = useAuthStore();
  const [rules, setRules] = useState<Record<string, FilterAction>>(() => {
    const initial: Record<string, FilterAction> = {};
    for (const c of FILTER_CATEGORIES) initial[c.id] = 'allow';
    return initial;
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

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
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-600 text-white shadow">
            <ShieldCheck className="h-6 w-6" />
          </span>
          <div>
            <h1 className="text-2xl font-semibold">Choose Your Scene Filter Preferences</h1>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              Select how ChaturaDarshan should handle each category during playback. You can change these anytime in Settings.
            </p>
          </div>
        </div>

        <div className="space-y-3">
          {FILTER_CATEGORIES.map((cat) => (
            <div
              key={cat.id}
              className="flex flex-col gap-3 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70 sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <div className="text-sm font-semibold">{cat.label}</div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400">{cat.desc}</div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ACTIONS.map((action) => (
                  <button
                    key={action}
                    type="button"
                    onClick={() => setRules((prev) => ({ ...prev, [cat.id]: action }))}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                      rules[cat.id] === action
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-zinc-300 bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800'
                    }`}
                  >
                    {ACTION_LABELS[action]}
                  </button>
                ))}
              </div>
            </div>
          ))}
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
