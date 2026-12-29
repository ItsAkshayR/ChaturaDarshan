import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { ACTION_LABELS, ALL_ACTIONS, FilterAction, TAXONOMY_CATEGORIES } from '../lib/api';

interface Props {
  rules: Record<string, FilterAction>;
  availableCats: string[];
  onChange: (key: string, action: FilterAction | null) => void;
}

export function CategoryFilterEditor({ rules, availableCats, onChange }: Props) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const toggle = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="space-y-3">
      {TAXONOMY_CATEGORIES.map((cat) => {
        const parentEnabled = availableCats.includes(cat.id);
        const parentAction: FilterAction = rules[cat.id] || 'allow';
        const isOpen = !!expanded[cat.id];
        const customCount = cat.subcategories.filter((s) => rules[`${cat.id}.${s.id}`] !== undefined).length;

        return (
          <div
            key={cat.id}
            className={`rounded-xl border transition ${
              parentEnabled
                ? 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900/70'
                : 'border-zinc-200/70 bg-zinc-100/70 opacity-65 dark:border-zinc-800/60 dark:bg-zinc-900/30'
            }`}
          >
            <div className="flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  <span>{cat.label}</span>
                  {!parentEnabled && (
                    <span className="rounded bg-zinc-300 px-1.5 py-0.5 text-[10px] font-medium uppercase text-zinc-700 dark:bg-zinc-800 dark:text-zinc-400">
                      Requires AI Mode
                    </span>
                  )}
                  {customCount > 0 && (
                    <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-medium text-indigo-400">
                      {customCount} custom rule{customCount > 1 ? 's' : ''}
                    </span>
                  )}
                </div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400">{cat.desc}</div>
                <button
                  type="button"
                  onClick={() => toggle(cat.id)}
                  className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-indigo-500 hover:text-indigo-400"
                >
                  {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  Customize sub-categories ({cat.subcategories.length})
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {ALL_ACTIONS.map((action) => (
                  <button
                    key={action}
                    type="button"
                    disabled={!parentEnabled}
                    onClick={() => onChange(cat.id, action)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                      !parentEnabled
                        ? 'cursor-not-allowed border-zinc-300 bg-zinc-200 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-600'
                        : parentAction === action
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-zinc-300 bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800'
                    }`}
                  >
                    {ACTION_LABELS[action]}
                  </button>
                ))}
              </div>
            </div>

            {isOpen && (
              <div className="border-t border-zinc-200 bg-zinc-50/70 px-4 py-3 space-y-2.5 dark:border-zinc-800 dark:bg-zinc-950/50 rounded-b-xl">
                {cat.subcategories.map((sub) => {
                  const key = `${cat.id}.${sub.id}`;
                  const subEnabled = availableCats.includes(key);
                  const override = rules[key];
                  const effective = override ?? parentAction;

                  return (
                    <div
                      key={sub.id}
                      className={`flex flex-col gap-2 border-b border-zinc-200/70 pb-2.5 last:border-0 last:pb-0 dark:border-zinc-800/70 lg:flex-row lg:items-center lg:justify-between ${
                        subEnabled ? '' : 'opacity-60'
                      }`}
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
                          <span>{sub.label}</span>
                          {!subEnabled && (
                            <span className="rounded bg-zinc-300 px-1.5 py-0.5 text-[10px] uppercase text-zinc-700 dark:bg-zinc-800 dark:text-zinc-400">
                              Requires AI
                            </span>
                          )}
                          {override === undefined ? (
                            <span className="text-[11px] text-zinc-500">
                              (Inherits: {ACTION_LABELS[parentAction]})
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onChange(key, null)}
                              className="text-[11px] text-indigo-400 hover:underline"
                            >
                              Reset to inherit
                            </button>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-500">{sub.desc}</div>
                      </div>

                      <div className="flex flex-wrap gap-1">
                        {ALL_ACTIONS.map((action) => (
                          <button
                            key={action}
                            type="button"
                            disabled={!subEnabled}
                            onClick={() => onChange(key, action)}
                            className={`rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                              !subEnabled
                                ? 'cursor-not-allowed border-zinc-300 bg-zinc-200 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-600'
                                : effective === action
                                ? override !== undefined
                                  ? 'border-indigo-500 bg-indigo-600 text-white'
                                  : 'border-indigo-400/50 bg-indigo-500/20 text-indigo-600 dark:text-indigo-200'
                                : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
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
            )}
          </div>
        );
      })}
    </div>
  );
}
