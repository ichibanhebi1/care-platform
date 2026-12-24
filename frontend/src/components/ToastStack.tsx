import React from 'react';
import { CheckCircle2, Info, ShieldAlert, X } from 'lucide-react';
import { useSymphony } from '../context/SymphonyContext';

export const ToastStack: React.FC = () => {
  const { toasts, dismissToast } = useSymphony();

  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed top-5 right-5 z-[9999] flex flex-col gap-2 max-w-sm">
      {toasts.map((toast) => {
        const icon = {
          indigo: <Info className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />,
          matcha: <CheckCircle2 className="h-4 w-4 text-[var(--accent-success)] shrink-0" />,
          amber: <Info className="h-4 w-4 text-[var(--accent-warm)] shrink-0" />,
          coral: <ShieldAlert className="h-4 w-4 text-[var(--accent-danger)] shrink-0" />,
        }[toast.tone];

        return (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-start gap-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] px-3.5 py-2.5 text-[var(--text-primary)] shadow-2xl"
          >
            <div className="mt-0.5">{icon}</div>
            <div className="flex-1 min-w-0">
              <div className="text-xs font-semibold">{toast.title}</div>
              {toast.detail && (
                <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  {toast.detail}
                </div>
              )}
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={(e) => {
                e.stopPropagation();
                dismissToast(toast.id);
              }}
              className="shrink-0 rounded-lg p-1 -m-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
