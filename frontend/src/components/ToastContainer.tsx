import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';
import { useToastStore } from '../store/toast';

export function ToastContainer() {
  const { toasts, dismiss } = useToastStore();
  if (toasts.length === 0) return null;

  return (
    <div className="fixed bottom-5 right-5 z-50 flex max-w-sm flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm shadow-2xl backdrop-blur transition-all ${
            t.type === 'error'
              ? 'border-red-500/40 bg-red-950/90 text-red-100'
              : t.type === 'info'
              ? 'border-indigo-500/40 bg-zinc-900/95 text-zinc-100'
              : 'border-emerald-500/40 bg-emerald-950/90 text-emerald-100'
          }`}
        >
          {t.type === 'error' ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
          ) : t.type === 'info' ? (
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          )}
          <span className="flex-1 text-xs font-medium leading-relaxed">{t.message}</span>
          <button
            onClick={() => dismiss(t.id)}
            className="rounded p-0.5 opacity-70 hover:opacity-100"
            aria-label="Dismiss notification"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
