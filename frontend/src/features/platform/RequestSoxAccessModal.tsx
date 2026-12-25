import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Clock, KeyRound, Lock, X } from 'lucide-react';
import {
  createSupportAccessRequest,
  formatFriendlyApiError,
  type PlatformOrganizationRead,
  type SupportAccessRequestRead,
  type SupportDurationUnit,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

export interface SoxDurationPreset {
  id: string;
  labelKey:
    | 'dur4Hours'
    | 'dur24Hours'
    | 'dur3Days'
    | 'dur7Days'
    | 'dur2Weeks'
    | 'dur1Month'
    | 'dur3Months'
    | 'dur6Months';
  unit: SupportDurationUnit;
  value: number;
  hours: number;
  approxDays: number;
}

export const SOX_DURATION_PRESETS: SoxDurationPreset[] = [
  { id: '4h', labelKey: 'dur4Hours', unit: 'hours', value: 4, hours: 4, approxDays: 0.17 },
  { id: '24h', labelKey: 'dur24Hours', unit: 'hours', value: 24, hours: 24, approxDays: 1 },
  { id: '3d', labelKey: 'dur3Days', unit: 'days', value: 3, hours: 72, approxDays: 3 },
  { id: '7d', labelKey: 'dur7Days', unit: 'days', value: 7, hours: 168, approxDays: 7 },
  { id: '2w', labelKey: 'dur2Weeks', unit: 'weeks', value: 2, hours: 336, approxDays: 14 },
  { id: '1m', labelKey: 'dur1Month', unit: 'months', value: 1, hours: 720, approxDays: 30 },
  { id: '3m', labelKey: 'dur3Months', unit: 'months', value: 3, hours: 2160, approxDays: 90 },
  { id: '6m', labelKey: 'dur6Months', unit: 'months', value: 6, hours: 4320, approxDays: 180 },
];

interface RequestSoxAccessModalProps {
  org: PlatformOrganizationRead | null;
  initialReason?: string;
  onClose: () => void;
  onSubmitted?: (req: SupportAccessRequestRead) => void;
}

export const RequestSoxAccessModal: React.FC<RequestSoxAccessModalProps> = ({
  org,
  initialReason,
  onClose,
  onSubmitted,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();

  const maxDays = org?.sox_max_grant_days ?? 180;
  const availablePresets = useMemo(() => {
    const filtered = SOX_DURATION_PRESETS.filter((p) => p.approxDays <= maxDays);
    return filtered.length > 0 ? filtered : [SOX_DURATION_PRESETS[0]];
  }, [maxDays]);

  const [presetId, setPresetId] = useState<string>('4h');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!org) return;
    setPresetId(availablePresets[0]?.id ?? '4h');
    setReason(initialReason ?? '');
    setError(null);
  }, [org, availablePresets, initialReason]);

  useEffect(() => {
    if (!org) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [org, onClose]);

  if (!org) return null;

  const selectedPreset =
    availablePresets.find((p) => p.id === presetId) ?? availablePresets[0];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await createSupportAccessRequest(
        {
          target_org_id: org.id,
          reason: reason.trim(),
          duration_hours: selectedPreset.hours,
          duration_unit: selectedPreset.unit,
          duration_value: selectedPreset.value,
        },
        getApiClientContext()
      );
      pushToast({
        title: t.platformHud.soxRequestSentToast,
        detail: `${org.name} · ${t.platformHud[selectedPreset.labelKey]}`,
        tone: 'amber',
      });
      onSubmitted?.(res.data);
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to submit SOX support access request.'));
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t.platformHud.requestSoxAccessTitle}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-lg rounded-2xl border border-white/10 bg-[var(--bg-card)] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-400/25 bg-amber-500/15 text-amber-300">
              <KeyRound className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-serif text-2xl text-slate-50">
                {t.platformHud.requestSoxAccessTitle}
              </h2>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                <span className="truncate font-medium text-slate-200">{org.name}</span>
                {org.account_number && (
                  <span className="rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                    {org.account_number}
                  </span>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.close}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between rounded-xl border border-amber-400/20 bg-amber-500/[0.06] px-3.5 py-2.5 text-[11px] text-amber-200">
          <span className="inline-flex items-center gap-1.5">
            <Lock className="h-3.5 w-3.5 text-amber-300 shrink-0" />
            {t.platformHud.soxGateMaxWindowHint}
          </span>
          <span className="font-mono font-semibold tabular-nums">{maxDays}d max</span>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.platformHud.soxReasonLabel}
            </label>
            <textarea
              required
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t.platformHud.soxReasonPlaceholder}
              className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3.5 py-2.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
            />
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300">
                <Clock className="h-3.5 w-3.5 text-indigo-300" />
                {t.platformHud.soxDurationLabel}
              </label>
              <span className="font-mono text-[10.5px] text-slate-400">
                {t.platformHud[selectedPreset.labelKey]}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {availablePresets.map((preset) => {
                const active = preset.id === selectedPreset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setPresetId(preset.id)}
                    className={`rounded-xl border px-3 py-2 text-xs font-medium transition cursor-pointer ${
                      active
                        ? 'border-indigo-400 bg-indigo-500/20 text-white'
                        : 'border-white/10 bg-[var(--bg-input)] text-slate-300 hover:border-white/25 hover:text-white'
                    }`}
                  >
                    {t.platformHud[preset.labelKey]}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting || !reason.trim()}
            className="rounded-xl bg-amber-600 px-5 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : t.platformHud.requestSoxAccessBtn}
          </button>
        </div>
      </form>
    </div>,
    document.body
  );
};
