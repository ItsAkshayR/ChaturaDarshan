import { useEffect, useState } from 'react';
import { api, FilterAction, TAXONOMY_CATEGORIES } from '../lib/api';
import { CategoryFilterEditor } from '../components/CategoryFilterEditor';
import { useAuthStore } from '../store/auth';
import { useToastStore } from '../store/toast';

const AI_MODE_LABELS: Record<'high' | 'low' | 'none', string> = {
  high: 'High-End AI Mode — All 12 categories & sub-categories enabled',
  low: 'Low-End Accurate AI Mode — All 12 categories & sub-categories enabled',
  none: 'No AI (Transcript Only) — Only subtitle/text-based filtering is auto-enabled',
};

export function OnboardingPage() {
  const { user, setUser } = useAuthStore();
  const showToast = useToastStore((s) => s.show);
  const [aiMode, setAiMode] = useState<'high' | 'low' | 'none'>('none');
  const [availableCats, setAvailableCats] = useState<string[]>(['language_religion']);
  const [rules, setRules] = useState<Record<string, FilterAction>>(() => {
    const initial: Record<string, FilterAction> = {};
    for (const c of TAXONOMY_CATEGORIES) initial[c.id] = 'allow';
    return initial;
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .getFilterPrefs()
      .then((res) => {
        setAiMode(res.ai_mode || 'none');
        setAvailableCats(res.available_auto_categories || ['language_religion']);
      })
      .catch(() => {});
  }, []);

  const handleRuleChange = (key: string, action: FilterAction | null) => {
    setRules((prev) => {
      const next = { ...prev };
      if (action === null) {
        delete next[key];
      } else {
        next[key] = action;
      }
      return next;
    });
  };

  const onSave = async () => {
    setSaving(true);
    setError('');
    try {
      await api.saveFilterPrefs(rules);
      showToast('Filter preferences saved!', 'success');
      if (user) {
        setUser({ ...user, onboarding_completed: true });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save filter preferences';
      setError(msg);
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100 py-10 px-4">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex items-center gap-3">
          <img src="/logo.jpg" alt="ChaturaDarshan logo" className="h-12 w-12 rounded-xl object-cover shadow" />
          <div>
            <h1 className="text-2xl font-semibold">Choose Your Scene Filter Preferences</h1>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              Pick a default action per category, or expand sub-categories to block only what you want without story gaps.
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

        <CategoryFilterEditor rules={rules} availableCats={availableCats} onChange={handleRuleChange} />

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
