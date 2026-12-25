import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, ClipboardCheck, Save, X } from 'lucide-react';
import {
  CLINICAL_DEFAULT_TURN_CHECKLIST,
  RESIDENTIAL_DEFAULT_TURN_CHECKLIST,
  formatFriendlyApiError,
  markBedReady,
  updateBedTurnChecklist,
  type BedRead,
  type TurnChecklistItem,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

interface TurnChecklistModalProps {
  open: boolean;
  bed: BedRead | null;
  clinicalEnabled: boolean;
  canMarkReady: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

export const TurnChecklistModal: React.FC<TurnChecklistModalProps> = ({
  open,
  bed,
  clinicalEnabled,
  canMarkReady,
  onClose,
  onCompleted,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [items, setItems] = useState<TurnChecklistItem[]>([]);
  const [busy, setBusy] = useState<'save' | 'ready' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !bed) return;
    const base =
      bed.turn_checklist && bed.turn_checklist.length > 0
        ? bed.turn_checklist
        : clinicalEnabled
          ? CLINICAL_DEFAULT_TURN_CHECKLIST
          : RESIDENTIAL_DEFAULT_TURN_CHECKLIST;
    setItems(base.map((i) => ({ ...i })));
    setError(null);
    setBusy(null);
  }, [open, bed, clinicalEnabled]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const doneCount = useMemo(() => items.filter((i) => i.done).length, [items]);
  const allDone = items.length > 0 && doneCount === items.length;

  if (!open || !bed || typeof document === 'undefined') return null;

  const unitLabel = bed.bed_label ? `${bed.room_number}-${bed.bed_label}` : bed.room_number;

  const handleSave = async () => {
    setBusy('save');
    setError(null);
    try {
      await updateBedTurnChecklist(bed.id, items, getApiClientContext());
      pushToast({ title: t.medPass.turnChecklistSaved, detail: unitLabel, tone: 'indigo' });
      onCompleted();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to save checklist.'));
    } finally {
      setBusy(null);
    }
  };

  const handleMarkReady = async () => {
    setBusy('ready');
    setError(null);
    try {
      const ctx = getApiClientContext();
      await updateBedTurnChecklist(bed.id, items, ctx);
      await markBedReady(bed.id, null, ctx);
      pushToast({
        title: `${unitLabel} · ${t.medPass.markRoomReadyBtn}`,
        detail: t.censusHud.unitReadyToast,
        tone: 'matcha',
      });
      onCompleted();
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to mark ready.'));
    } finally {
      setBusy(null);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md space-y-5 rounded-2xl border border-white/10 bg-[var(--bg-card)] p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-400/20 bg-amber-500/15 text-amber-300">
              <ClipboardCheck className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-slate-50">{t.medPass.turnChecklistTitle}</h2>
              <p className="text-xs text-slate-400">
                {unitLabel} · {doneCount}/{items.length}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-xs text-slate-400">{t.medPass.turnChecklistSubtitle}</p>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <ul className="space-y-2">
          {items.map((item, idx) => (
            <li key={`${item.item}-${idx}`}>
              <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-white/10 bg-[var(--bg-input)]/70 px-4 py-3 text-xs text-slate-100">
                <input
                  type="checkbox"
                  checked={item.done}
                  onChange={(e) =>
                    setItems((prev) =>
                      prev.map((p, i) => (i === idx ? { ...p, done: e.target.checked } : p))
                    )
                  }
                  className="h-4 w-4 accent-emerald-500"
                />
                <span className={item.done ? 'text-slate-400 line-through' : ''}>{item.item}</span>
              </label>
            </li>
          ))}
        </ul>

        <div className="flex items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-200 hover:text-white disabled:opacity-50 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            {t.common.save}
          </button>
          {canMarkReady ? (
            <button
              type="button"
              onClick={() => void handleMarkReady()}
              disabled={busy !== null || !allDone}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {t.medPass.markRoomReadyBtn}
            </button>
          ) : (
            <span className="text-[11px] text-slate-500">{t.censusHud.awaitingTurnClearance}</span>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
