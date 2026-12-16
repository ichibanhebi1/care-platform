import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Link2,
  Pill,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  createEmarOrder,
  evaluateVitalsHoldRule,
  formatFriendlyApiError,
  formatNdcBreakdown,
  formatVitalsHoldRule,
  linkAndAcceptInboundOrder,
  recordEmarAdministration,
  resolveOrderNdc,
  sendLyricChat,
  type EmarAdminStatus,
  type EmarOrderType,
  type InboundPharmacyOrderRead,
  type MarBoardOrder,
  type MedAdministrationRead,
  type MedicationOrderRead,
  type ResidentRead,
  type SlidingScaleTier,
  type VitalsHoldRule,
  type VitalsSnapshot,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

const DEFAULT_FALLBACK_ACTOR_UUID = 'a1111111-2222-3333-4444-555555555555';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveValidUuid(candidate?: string | null): string {
  if (candidate && UUID_RE.test(candidate)) return candidate;
  return DEFAULT_FALLBACK_ACTOR_UUID;
}

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : undefined;
}

function parseScheduleList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

// ============================================================================
// Reusable Hoverable / Focusable NDC & DEA Micro-Tooltip Badges
// ============================================================================

export interface MedNdcDeaMicroBadgesProps {
  medicationName: string;
  ndc?: string | null;
  route: string;
  orderSource?: string | null;
  isControlled: boolean;
  deaSchedule?: string | null;
}

function formatOrderSourceLabel(
  source: string | null | undefined,
  labels: { pharmacyHl7: string; manualEntry: string }
): string {
  if (!source) return labels.manualEntry;
  const lower = source.toLowerCase();
  if (lower.includes('hl7') || lower.includes('pharmacy') || lower.includes('ncpdp')) {
    return labels.pharmacyHl7;
  }
  if (lower.includes('manual')) return labels.manualEntry;
  return source;
}

export const MedNdcDeaMicroBadges: React.FC<MedNdcDeaMicroBadgesProps> = ({
  medicationName,
  ndc,
  route,
  orderSource,
  isControlled,
  deaSchedule,
}) => {
  const { t } = useSymphony();
  const eh = t.emarHub;

  const resolvedNdc = resolveOrderNdc(ndc, medicationName);
  const ndcInfo = formatNdcBreakdown(resolvedNdc);
  const sourceLabel = formatOrderSourceLabel(orderSource, {
    pharmacyHl7: eh.sourcePharmacyHl7,
    manualEntry: eh.sourceManualEntry,
  });

  return (
    <>
      {ndcInfo && (
        <span
          tabIndex={0}
          className="group/tip relative inline-flex items-center rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)] hover:border-indigo-400/40 hover:text-indigo-200 focus:border-indigo-400/50 focus:outline-none transition cursor-help"
        >
          NDC {ndcInfo.formatted}
          <span
            role="tooltip"
            className="pointer-events-none invisible opacity-0 group-hover/tip:visible group-hover/tip:opacity-100 group-focus-within/tip:visible group-focus-within/tip:opacity-100 transition-opacity duration-150 absolute left-0 top-full z-40 mt-1.5 w-60 rounded-xl border border-white/15 bg-[#0F1523] p-3 text-left shadow-2xl"
          >
            <span className="block text-[10px] font-semibold uppercase tracking-wider text-indigo-300 mb-1.5">
              {eh.ndcTooltipTitle}
            </span>
            <span className="grid grid-cols-3 gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-center font-mono text-[10px]">
              <span>
                <span className="block text-[9px] text-[var(--text-muted)]">{eh.ndcLabeler}</span>
                <span className="text-white">{ndcInfo.labeler}</span>
              </span>
              <span>
                <span className="block text-[9px] text-[var(--text-muted)]">{eh.ndcProduct}</span>
                <span className="text-white">{ndcInfo.product}</span>
              </span>
              <span>
                <span className="block text-[9px] text-[var(--text-muted)]">{eh.ndcPackage}</span>
                <span className="text-white">{ndcInfo.packageCode}</span>
              </span>
            </span>
            <span className="mt-2 flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
              <span>{eh.fieldRoute}</span>
              <span className="font-mono text-white">{route}</span>
            </span>
            <span className="mt-1 flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
              <span>{eh.orderSourceLabel}</span>
              <span className="text-white">{sourceLabel}</span>
            </span>
          </span>
        </span>
      )}

      {isControlled && (
        <span
          tabIndex={0}
          className="group/tip relative inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-200 hover:border-rose-400/60 focus:border-rose-400/70 focus:outline-none transition cursor-help"
        >
          <ShieldAlert className="h-3 w-3" />
          DEA {deaSchedule ?? 'C-II'}
          <span
            role="tooltip"
            className="pointer-events-none invisible opacity-0 group-hover/tip:visible group-hover/tip:opacity-100 group-focus-within/tip:visible group-focus-within/tip:opacity-100 transition-opacity duration-150 absolute left-0 top-full z-40 mt-1.5 w-60 rounded-xl border border-rose-500/30 bg-[#0F1523] p-3 text-left font-sans font-normal shadow-2xl"
          >
            <span className="block text-[10px] font-semibold uppercase tracking-wider text-rose-300 mb-1">
              {eh.deaTooltipTitle} · {deaSchedule ?? 'C-II'}
            </span>
            <span className="block text-[10.5px] leading-snug text-rose-100/85 mb-2">
              {eh.deaTooltipWitnessNote}
            </span>
            {ndcInfo && (
              <span className="flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
                <span>NDC</span>
                <span className="font-mono text-white">{ndcInfo.formatted}</span>
              </span>
            )}
            <span className="mt-1 flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
              <span>{eh.fieldRoute}</span>
              <span className="font-mono text-white">{route}</span>
            </span>
            <span className="mt-1 flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
              <span>{eh.orderSourceLabel}</span>
              <span className="text-white">{sourceLabel}</span>
            </span>
          </span>
        </span>
      )}
    </>
  );
};

// ============================================================================
// 1. Portaled 5-Rights Administration Modal
// ============================================================================

export interface AdministerMedModalProps {
  order: MarBoardOrder;
  residentName: string;
  actorId?: string | null;
  actorName: string;
  onClose: () => void;
  onRecorded: (admin: MedAdministrationRead) => void;
}

export const AdministerMedModal: React.FC<AdministerMedModalProps> = ({
  order,
  residentName,
  actorId,
  actorName,
  onClose,
  onRecorded,
}) => {
  const { getApiClientContext, t } = useSymphony();
  const eh = t.emarHub;

  const [status, setStatus] = useState<EmarAdminStatus>('given');
  const [doseGiven, setDoseGiven] = useState<string>(
    order.order_type === 'sliding_scale' ? '' : order.dosage
  );
  const [sbp, setSbp] = useState<string>('');
  const [dbp, setDbp] = useState<string>('');
  const [hr, setHr] = useState<string>('');
  const [bg, setBg] = useState<string>('');
  const [holdOverrideReason, setHoldOverrideReason] = useState<string>('');
  const [witnessName, setWitnessName] = useState<string>('');
  const [prnReason, setPrnReason] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [idempotencyKey] = useState<string>(() => crypto.randomUUID());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (e.key === '1') {
        e.preventDefault();
        setStatus('given');
      } else if (e.key === '2') {
        e.preventDefault();
        setStatus('held');
      } else if (e.key === '3') {
        e.preventDefault();
        setStatus('refused');
      } else if (e.key === '4') {
        e.preventDefault();
        setStatus('missed');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const vitalsSnapshot = useMemo<VitalsSnapshot | null>(() => {
    const snap: VitalsSnapshot = {};
    const nSbp = parseOptionalNumber(sbp);
    const nDbp = parseOptionalNumber(dbp);
    const nHr = parseOptionalNumber(hr);
    const nBg = parseOptionalNumber(bg);
    if (nSbp !== undefined) snap.sbp = nSbp;
    if (nDbp !== undefined) snap.dbp = nDbp;
    if (nHr !== undefined) snap.hr = nHr;
    if (nBg !== undefined) snap.bg = nBg;
    return Object.keys(snap).length > 0 ? snap : null;
  }, [sbp, dbp, hr, bg]);

  const vitalsHoldViolated = useMemo(
    () => evaluateVitalsHoldRule(order.vitals_hold_rule, vitalsSnapshot),
    [order.vitals_hold_rule, vitalsSnapshot]
  );

  // Sliding-scale helper: match BG against sliding_scale tiers and auto-fill dose_given
  const matchedTier = useMemo<SlidingScaleTier | null>(() => {
    if (order.order_type !== 'sliding_scale' || !order.sliding_scale?.length) return null;
    const bgVal = parseOptionalNumber(bg);
    if (bgVal === undefined) return null;
    return (
      order.sliding_scale.find((tier) => bgVal >= tier.bg_low && bgVal <= tier.bg_high) ?? null
    );
  }, [order.order_type, order.sliding_scale, bg]);

  useEffect(() => {
    if (matchedTier) {
      setDoseGiven(`${matchedTier.dose_units} units`);
    }
  }, [matchedTier]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (vitalsHoldViolated && status === 'given' && !holdOverrideReason.trim()) {
      setErrorMsg(eh.vitalsHoldRequiredError);
      return;
    }

    if (order.is_controlled && status === 'given' && !witnessName.trim()) {
      setErrorMsg(eh.witnessRequiredError);
      return;
    }

    if (order.order_type === 'prn' && status === 'given' && !prnReason.trim()) {
      setErrorMsg(eh.prnReasonRequiredError);
      return;
    }

    setSubmitting(true);
    try {
      const res = await recordEmarAdministration(
        {
          order_id: order.order_id,
          idempotency_key: idempotencyKey,
          status,
          dose_given: doseGiven.trim() || order.dosage,
          vitals_snapshot: vitalsSnapshot,
          hold_override_reason: holdOverrideReason.trim() || null,
          witness_name: witnessName.trim() || null,
          prn_reason: prnReason.trim() || null,
          notes: notes.trim() || null,
          administered_by: resolveValidUuid(actorId),
          administered_by_name: actorName,
          client_recorded_at: new Date().toISOString(),
          offline_recorded: false,
        },
        getApiClientContext()
      );
      onRecorded(res.data);
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="fixed inset-0" aria-hidden="true" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        className="relative z-10 w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/10 bg-[#0B0F17] p-6 text-[var(--text-primary)] shadow-2xl space-y-5"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-indigo-200">
                {order.resident_mrn ?? 'RESIDENT'}
              </span>
              <span className="text-xs font-medium text-white">{residentName}</span>
              <MedNdcDeaMicroBadges
                medicationName={order.medication_name}
                ndc={order.ndc}
                route={order.route}
                orderSource={order.order_source}
                isControlled={order.is_controlled}
                deaSchedule={order.dea_schedule}
              />
            </div>
            <h3 className="text-base font-semibold text-white">
              {order.medication_name} {order.strength}
            </h3>
            <p className="text-xs text-[var(--text-secondary)]">
              {order.dosage} · {order.route} · {order.frequency}
              {order.schedules.length > 0 ? ` · ${order.schedules.join(', ')}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-[var(--text-secondary)] hover:text-white cursor-pointer"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {errorMsg && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {/* Action Status Selector (Hotkeys 1-4) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                {eh.adminStatusLabel}
              </label>
              <span className="font-mono text-[10px] text-[var(--text-muted)]">
                {eh.hotkeysHint}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {(
                [
                  { id: 'given', keycap: '1', label: eh.statusGiven, active: 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200' },
                  { id: 'held', keycap: '2', label: eh.statusHold, active: 'border-amber-400/60 bg-amber-500/20 text-amber-200' },
                  { id: 'refused', keycap: '3', label: eh.statusRefused, active: 'border-rose-400/60 bg-rose-500/20 text-rose-200' },
                  { id: 'missed', keycap: '4', label: eh.statusMissed, active: 'border-slate-400/60 bg-slate-500/20 text-slate-200' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStatus(opt.id)}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition cursor-pointer ${
                    status === opt.id
                      ? opt.active
                      : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-white'
                  }`}
                >
                  <kbd className="rounded border border-white/15 bg-black/30 px-1 py-0.5 font-mono text-[9.5px] leading-none text-white/75">
                    {opt.keycap}
                  </kbd>
                  <span>{opt.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Vitals Hold Rule Banner + Vitals Inputs */}
          {order.vitals_hold_rule && (
            <div
              className={`rounded-xl border p-3.5 text-xs space-y-1.5 ${
                vitalsHoldViolated
                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-100'
                  : 'border-amber-500/25 bg-amber-500/[0.07] text-amber-100'
              }`}
            >
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span className="flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {eh.vitalsHoldGuardTitle}: {formatVitalsHoldRule(order.vitals_hold_rule)}
                </span>
                {vitalsHoldViolated && status === 'given' && (
                  <button
                    type="button"
                    onClick={() => setStatus('held')}
                    className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30 cursor-pointer"
                  >
                    {eh.switchToHoldBtn}
                  </button>
                )}
              </div>
              {vitalsHoldViolated && (
                <p className="text-[11px] text-rose-200/90">{eh.vitalsHoldBreachHint}</p>
              )}
            </div>
          )}

          {/* Vitals Snapshot Inputs */}
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1.5 flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-indigo-400" />
              {eh.vitalsSnapshotLabel}
            </label>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div>
                <span className="block text-[10px] text-[var(--text-muted)] mb-1">SBP (mmHg)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={sbp}
                  onChange={(e) => setSbp(e.target.value)}
                  placeholder="120"
                  className="w-full rounded-xl border border-white/10 bg-[#121826] px-2.5 py-1.5 text-xs tabular-nums text-white focus:border-indigo-400 focus:outline-none"
                />
              </div>
              <div>
                <span className="block text-[10px] text-[var(--text-muted)] mb-1">DBP (mmHg)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={dbp}
                  onChange={(e) => setDbp(e.target.value)}
                  placeholder="76"
                  className="w-full rounded-xl border border-white/10 bg-[#121826] px-2.5 py-1.5 text-xs tabular-nums text-white focus:border-indigo-400 focus:outline-none"
                />
              </div>
              <div>
                <span className="block text-[10px] text-[var(--text-muted)] mb-1">HR (bpm)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={hr}
                  onChange={(e) => setHr(e.target.value)}
                  placeholder="72"
                  className="w-full rounded-xl border border-white/10 bg-[#121826] px-2.5 py-1.5 text-xs tabular-nums text-white focus:border-indigo-400 focus:outline-none"
                />
              </div>
              <div>
                <span className="block text-[10px] text-[var(--text-muted)] mb-1">BG (mg/dL)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={bg}
                  onChange={(e) => setBg(e.target.value)}
                  placeholder="165"
                  className="w-full rounded-xl border border-white/10 bg-[#121826] px-2.5 py-1.5 text-xs tabular-nums text-white focus:border-indigo-400 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Sliding Scale Helper */}
          {order.order_type === 'sliding_scale' && order.sliding_scale && order.sliding_scale.length > 0 && (
            <div className="rounded-xl border border-indigo-400/25 bg-indigo-500/[0.06] p-3.5 space-y-2">
              <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-200">
                <span>{eh.slidingScaleHelperTitle}</span>
                {matchedTier && (
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] text-emerald-200 tabular-nums">
                    {eh.slidingScaleAutoFilled}: {matchedTier.dose_units} units
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {order.sliding_scale.map((tier, idx) => {
                  const isActive =
                    matchedTier &&
                    matchedTier.bg_low === tier.bg_low &&
                    matchedTier.bg_high === tier.bg_high;
                  return (
                    <button
                      key={`${tier.bg_low}-${tier.bg_high}-${idx}`}
                      type="button"
                      onClick={() => setDoseGiven(`${tier.dose_units} units`)}
                      className={`rounded-lg border px-2.5 py-1.5 text-left text-[11px] tabular-nums transition cursor-pointer ${
                        isActive
                          ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-100'
                          : 'border-white/10 bg-[#0B0F17]/70 text-[var(--text-secondary)] hover:border-white/20'
                      }`}
                    >
                      <div className="font-mono">
                        BG {tier.bg_low}–{tier.bg_high}
                      </div>
                      <div className="font-semibold text-white">{tier.dose_units} units</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Hold Override Reason (shown if vitals hold breached and user keeps status === 'given') */}
          {vitalsHoldViolated && status === 'given' && (
            <div>
              <label className="block text-[11px] font-semibold text-rose-200 mb-1">
                {eh.holdOverrideReasonLabel} *
              </label>
              <input
                type="text"
                required
                value={holdOverrideReason}
                onChange={(e) => setHoldOverrideReason(e.target.value)}
                placeholder={eh.holdOverrideReasonPlaceholder}
                className="w-full rounded-xl border border-rose-500/40 bg-[#121826] px-3 py-2 text-xs text-white focus:border-rose-400 focus:outline-none"
              />
            </div>
          )}

          {/* Dose Given */}
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
              {eh.doseGivenLabel}
            </label>
            <input
              type="text"
              value={doseGiven}
              onChange={(e) => setDoseGiven(e.target.value)}
              placeholder={order.dosage}
              className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
            />
          </div>

          {/* Controlled Substance Witness */}
          {order.is_controlled && status === 'given' && (
            <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] p-3.5 space-y-2">
              <label className="block text-[11px] font-semibold text-rose-200">
                {eh.witnessNameLabel} *
              </label>
              <input
                type="text"
                required
                value={witnessName}
                onChange={(e) => setWitnessName(e.target.value)}
                placeholder={eh.witnessNamePlaceholder}
                className="w-full rounded-xl border border-white/15 bg-[#0B0F17] px-3 py-2 text-xs text-white focus:border-rose-400 focus:outline-none"
              />
            </div>
          )}

          {/* PRN Reason */}
          {order.order_type === 'prn' && (
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.prnReasonLabel} {status === 'given' ? '*' : ''}
              </label>
              <input
                type="text"
                required={status === 'given'}
                value={prnReason}
                onChange={(e) => setPrnReason(e.target.value)}
                placeholder={eh.prnReasonPlaceholder}
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
              {status === 'given' && (
                <p className="mt-1 text-[10.5px] text-amber-300/85">{eh.prnFollowupScheduledHint}</p>
              )}
            </div>
          )}

          {/* Notes */}
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
              {eh.notesLabel}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={eh.notesPlaceholder}
              className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none resize-none"
            />
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between gap-3 border-t border-white/10 pt-4">
            <span className="font-mono text-[10px] text-[var(--text-muted)]">
              IDEMP: {idempotencyKey.slice(0, 8)}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-white cursor-pointer"
              >
                {eh.cancelBtn}
              </button>
              <button
                type="submit"
                disabled={submitting}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 transition cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {submitting ? eh.recordingBtn : eh.confirmSignPassBtn}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};

// ============================================================================
// 2. Portaled Link & Accept Receive Meds Slide-Over Drawer
// ============================================================================

export interface LinkAndAcceptDrawerProps {
  inbound: InboundPharmacyOrderRead;
  residents: ResidentRead[];
  facilityId: string;
  actorId?: string | null;
  onClose: () => void;
  onAccepted: (order: MedicationOrderRead) => void;
}

export const LinkAndAcceptDrawer: React.FC<LinkAndAcceptDrawerProps> = ({
  inbound,
  residents,
  facilityId,
  actorId,
  onClose,
  onAccepted,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const eh = t.emarHub;

  const [residentId, setResidentId] = useState<string>(inbound.resident_id ?? residents[0]?.id ?? '');
  const [medicationName, setMedicationName] = useState<string>(inbound.medication_name);
  const [strength, setStrength] = useState<string>(inbound.strength);
  const [dosage, setDosage] = useState<string>(inbound.dosage);
  const [route, setRoute] = useState<string>(inbound.route);
  const [frequency, setFrequency] = useState<string>(inbound.frequency);
  const [schedulesText, setSchedulesText] = useState<string>(
    (inbound.structured_schedules ?? []).join(', ')
  );
  const [slidingScale, setSlidingScale] = useState<SlidingScaleTier[] | null>(
    inbound.sliding_scale ?? null
  );
  const [prescriberName, setPrescriberName] = useState<string>('');
  const [instructions, setInstructions] = useState<string>(inbound.raw_sig);
  const [parsingLyric, setParsingLyric] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handlePopulateWithLyric = async () => {
    setParsingLyric(true);
    setErrorMsg(null);
    try {
      const prompt = `Parse this pharmacy order sig: ${medicationName} ${strength} ${inbound.raw_sig}`;
      const res = await sendLyricChat(
        {
          messages: [{ role: 'user', content: prompt }],
          facility_id: facilityId,
          intent: 'fast-extract',
        },
        getApiClientContext(),
        { clinicalEnabled: true, facilityName: 'Clinical Campus' }
      );
      const parsed = res.data.parsed_order;
      if (parsed) {
        if (parsed.medication) setMedicationName(parsed.medication);
        if (parsed.strength) setStrength(parsed.strength);
        if (parsed.dosage) setDosage(parsed.dosage);
        if (parsed.route) setRoute(parsed.route);
        if (parsed.frequency) setFrequency(parsed.frequency);
        if (parsed.schedules && parsed.schedules.length > 0) {
          setSchedulesText(parsed.schedules.join(', '));
        }
        if (parsed.sliding_scale && parsed.sliding_scale.length > 0) {
          setSlidingScale(parsed.sliding_scale);
        }
        pushToast({
          title: eh.lyricPopulatedToast,
          detail: eh.lyricPopulatedDetail,
          tone: 'indigo',
        });
      } else {
        // Gentle fallback schedule extraction if Lyric returned narrative only
        if (!schedulesText.trim()) {
          const lower = inbound.raw_sig.toLowerCase();
          if (lower.includes('twice') || lower.includes('bid')) setSchedulesText('08:00, 20:00');
          else if (lower.includes('once') || lower.includes('daily')) setSchedulesText('08:00');
        }
        pushToast({
          title: eh.lyricPopulatedToast,
          detail: res.data.reply.slice(0, 120),
          tone: 'indigo',
        });
      }
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setParsingLyric(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!residentId) {
      setErrorMsg(eh.selectResidentRequiredError);
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await linkAndAcceptInboundOrder(
        inbound.id,
        {
          resident_id: residentId,
          linked_by: resolveValidUuid(actorId),
          medication_name: medicationName.trim() || inbound.medication_name,
          strength: strength.trim() || inbound.strength,
          dosage: dosage.trim() || inbound.dosage,
          route: route.trim() || inbound.route,
          frequency: frequency.trim() || inbound.frequency,
          schedules: parseScheduleList(schedulesText),
          sliding_scale: slidingScale,
          is_controlled: inbound.is_controlled,
          dea_schedule: inbound.dea_schedule ?? null,
          instructions: instructions.trim() || inbound.raw_sig,
          prescriber_name: prescriberName.trim() || null,
        },
        getApiClientContext()
      );
      onAccepted(res.data);
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex justify-end bg-black/60 backdrop-blur-sm">
      <div className="fixed inset-0" aria-hidden="true" onClick={onClose} />
      <aside
        role="dialog"
        aria-modal="true"
        className="relative z-10 flex h-full w-full max-w-xl flex-col border-l border-white/10 bg-[#0B0F17] text-[var(--text-primary)] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/10 px-6 py-5">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-indigo-200">
                {inbound.pharmacy_source}
              </span>
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                {inbound.hl7_message_type} · {inbound.external_order_id}
              </span>
            </div>
            <h3 className="text-base font-semibold text-white">{eh.linkDrawerTitle}</h3>
            <p className="text-xs text-[var(--text-secondary)]">
              PID-3: <span className="font-mono text-white">{inbound.external_patient_id}</span> ·{' '}
              {inbound.patient_name_raw}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-[var(--text-secondary)] hover:text-white cursor-pointer"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {errorMsg && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}

          {/* Resident Linking Section */}
          <div className="rounded-2xl border border-indigo-400/25 bg-indigo-500/[0.06] p-4 space-y-2.5">
            <label className="block text-xs font-semibold text-indigo-200 flex items-center gap-1.5">
              <Link2 className="h-3.5 w-3.5" />
              {eh.selectResidentLabel}
            </label>
            <select
              required
              value={residentId}
              onChange={(e) => setResidentId(e.target.value)}
              className="w-full rounded-xl border border-white/15 bg-[#0B0F17] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
            >
              <option value="">{eh.chooseResidentOption}</option>
              {residents.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.mrn} — {r.last_name}, {r.first_name}
                  {r.external_pharmacy_id ? ` (PID-3: ${r.external_pharmacy_id})` : ''}
                </option>
              ))}
            </select>
            <p className="text-[11px] leading-relaxed text-indigo-200/80">
              {eh.pid3PermanentLinkNote
                .replace('{pid3}', inbound.external_patient_id)
                .replace('{source}', inbound.pharmacy_source)}
            </p>
          </div>

          {/* Raw Sig + Populate with Lyric */}
          <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                {eh.rawSigLabel}
              </span>
              <button
                type="button"
                disabled={parsingLyric}
                onClick={() => void handlePopulateWithLyric()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 transition cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {parsingLyric ? eh.lyricParsingBtn : eh.populateWithLyricBtn}
              </button>
            </div>
            <p className="text-xs text-white font-mono leading-relaxed">{inbound.raw_sig}</p>
            {inbound.ndc && (
              <div className="text-[10.5px] font-mono text-[var(--text-muted)]">
                NDC: {inbound.ndc}
              </div>
            )}
          </div>

          {/* Structured Order Fields */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldMedName}
              </label>
              <input
                type="text"
                required
                value={medicationName}
                onChange={(e) => setMedicationName(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldStrength}
              </label>
              <input
                type="text"
                required
                value={strength}
                onChange={(e) => setStrength(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldDosage}
              </label>
              <input
                type="text"
                required
                value={dosage}
                onChange={(e) => setDosage(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldRoute}
              </label>
              <input
                type="text"
                required
                value={route}
                onChange={(e) => setRoute(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldFrequency}
              </label>
              <input
                type="text"
                required
                value={frequency}
                onChange={(e) => setFrequency(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldSchedules}
              </label>
              <input
                type="text"
                value={schedulesText}
                onChange={(e) => setSchedulesText(e.target.value)}
                placeholder="08:00, 20:00"
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 font-mono text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
              {eh.fieldPrescriber}
            </label>
            <input
              type="text"
              value={prescriberName}
              onChange={(e) => setPrescriberName(e.target.value)}
              placeholder="Dr. Robert Chen, MD"
              className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
              {eh.fieldInstructions}
            </label>
            <textarea
              rows={2}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none resize-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-white/10 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-white cursor-pointer"
            >
              {eh.cancelBtn}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {submitting ? eh.acceptingBtn : eh.linkAndPromoteBtn}
            </button>
          </div>
        </form>
      </aside>
    </div>,
    document.body
  );
};

// ============================================================================
// 3. Portaled + Manual / Lyric Order Entry Modal
// ============================================================================

export interface ManualOrderModalProps {
  residents: ResidentRead[];
  facilityId: string;
  onClose: () => void;
  onCreated: (order: MedicationOrderRead) => void;
}

export const ManualOrderModal: React.FC<ManualOrderModalProps> = ({
  residents,
  facilityId,
  onClose,
  onCreated,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const eh = t.emarHub;

  const [residentId, setResidentId] = useState<string>(residents[0]?.id ?? '');
  const [lyricSigInput, setLyricSigInput] = useState<string>('');
  const [parsingLyric, setParsingLyric] = useState<boolean>(false);

  const [orderType, setOrderType] = useState<EmarOrderType>('scheduled');
  const [medicationName, setMedicationName] = useState<string>('');
  const [ndc, setNdc] = useState<string>('');
  const [strength, setStrength] = useState<string>('');
  const [dosage, setDosage] = useState<string>('');
  const [route, setRoute] = useState<string>('PO');
  const [frequency, setFrequency] = useState<string>('daily');
  const [schedulesText, setSchedulesText] = useState<string>('08:00');
  const [prescriberName, setPrescriberName] = useState<string>('');
  const [instructions, setInstructions] = useState<string>('');

  // Vitals hold rule
  const [enableHoldRule, setEnableHoldRule] = useState<boolean>(false);
  const [holdMetric, setHoldMetric] = useState<'sbp' | 'dbp' | 'hr' | 'bg'>('sbp');
  const [holdOperator, setHoldOperator] = useState<'<' | '>' | '<=' | '>='>('<');
  const [holdThreshold, setHoldThreshold] = useState<string>('100');

  // Controlled substance
  const [isControlled, setIsControlled] = useState<boolean>(false);
  const [deaSchedule, setDeaSchedule] = useState<string>('C-II');

  // Sliding scale tiers
  const [slidingTiers, setSlidingTiers] = useState<SlidingScaleTier[]>([
    { bg_low: 150, bg_high: 200, dose_units: 2 },
    { bg_low: 201, bg_high: 250, dose_units: 4 },
    { bg_low: 251, bg_high: 300, dose_units: 6 },
  ]);

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handlePopulateWithLyric = async () => {
    const raw = lyricSigInput.trim() || instructions.trim();
    if (!raw) {
      setErrorMsg(eh.lyricPromptEmptyError);
      return;
    }
    setParsingLyric(true);
    setErrorMsg(null);
    try {
      const res = await sendLyricChat(
        {
          messages: [{ role: 'user', content: `Parse this sig into a structured order: ${raw}` }],
          facility_id: facilityId,
          intent: 'fast-extract',
        },
        getApiClientContext(),
        { clinicalEnabled: true, facilityName: 'Clinical Campus' }
      );
      const parsed = res.data.parsed_order;
      if (parsed) {
        if (parsed.medication) setMedicationName(parsed.medication);
        if (parsed.strength) setStrength(parsed.strength);
        if (parsed.dosage) setDosage(parsed.dosage);
        if (parsed.route) setRoute(parsed.route);
        if (parsed.frequency) setFrequency(parsed.frequency);
        if (parsed.schedules && parsed.schedules.length > 0) {
          setSchedulesText(parsed.schedules.join(', '));
        }
        if (parsed.sliding_scale && parsed.sliding_scale.length > 0) {
          setOrderType('sliding_scale');
          setSlidingTiers(parsed.sliding_scale);
        } else if (raw.toLowerCase().includes('prn') || raw.toLowerCase().includes('as needed')) {
          setOrderType('prn');
        }
        if (!instructions.trim()) setInstructions(raw);
        pushToast({
          title: eh.lyricPopulatedToast,
          detail: eh.lyricPopulatedDetail,
          tone: 'indigo',
        });
      } else {
        if (!instructions.trim()) setInstructions(raw);
        pushToast({
          title: eh.lyricPopulatedToast,
          detail: res.data.reply.slice(0, 120),
          tone: 'indigo',
        });
      }
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setParsingLyric(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!residentId || !medicationName.trim() || !strength.trim() || !dosage.trim()) {
      setErrorMsg(eh.manualOrderRequiredError);
      return;
    }

    let vitalsHoldRule: VitalsHoldRule | null = null;
    if (enableHoldRule) {
      const thresholdVal = Number(holdThreshold);
      if (Number.isFinite(thresholdVal)) {
        vitalsHoldRule = {
          metric: holdMetric,
          operator: holdOperator,
          threshold: thresholdVal,
        };
      }
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await createEmarOrder(
        {
          resident_id: residentId,
          order_source: 'manual_entry',
          medication_name: medicationName.trim(),
          ndc: ndc.trim() || null,
          strength: strength.trim(),
          dosage: dosage.trim(),
          route: route.trim() || 'PO',
          frequency: frequency.trim() || (orderType === 'prn' ? 'q6h prn' : 'daily'),
          order_type: orderType,
          schedules: orderType === 'prn' ? [] : parseScheduleList(schedulesText),
          sliding_scale: orderType === 'sliding_scale' ? slidingTiers : null,
          vitals_hold_rule: vitalsHoldRule,
          is_controlled: isControlled,
          dea_schedule: isControlled ? deaSchedule : null,
          instructions: instructions.trim() || null,
          prescriber_name: prescriberName.trim() || null,
        },
        getApiClientContext()
      );
      onCreated(res.data);
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="fixed inset-0" aria-hidden="true" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        className="relative z-10 w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/10 bg-[#0B0F17] p-6 text-[var(--text-primary)] shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
          <div>
            <h3 className="text-base font-semibold text-white flex items-center gap-2">
              <Pill className="h-4 w-4 text-indigo-400" />
              {eh.manualModalTitle}
            </h3>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {eh.manualModalSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-[var(--text-secondary)] hover:text-white cursor-pointer"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {errorMsg && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        {/* Lyric Free-Text Order Extraction Bar */}
        <div className="rounded-2xl border border-amber-400/25 bg-amber-500/[0.06] p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5" />
              {eh.lyricFreeTextTitle}
            </span>
            <button
              type="button"
              disabled={parsingLyric}
              onClick={() => void handlePopulateWithLyric()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30 transition cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {parsingLyric ? eh.lyricParsingBtn : eh.populateWithLyricBtn}
            </button>
          </div>
          <input
            type="text"
            value={lyricSigInput}
            onChange={(e) => setLyricSigInput(e.target.value)}
            placeholder={eh.lyricFreeTextPlaceholder}
            className="w-full rounded-xl border border-white/15 bg-[#0B0F17] px-3 py-2 text-xs text-white placeholder:text-[var(--text-muted)] focus:border-amber-400 focus:outline-none"
          />
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.selectResidentLabel}
              </label>
              <select
                required
                value={residentId}
                onChange={(e) => setResidentId(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              >
                <option value="">{eh.chooseResidentOption}</option>
                {residents.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.mrn} — {r.last_name}, {r.first_name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldOrderType}
              </label>
              <select
                value={orderType}
                onChange={(e) => setOrderType(e.target.value as EmarOrderType)}
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              >
                <option value="scheduled">{eh.typeScheduled}</option>
                <option value="prn">{eh.typePrn}</option>
                <option value="sliding_scale">{eh.typeSlidingScale}</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldMedName} *
              </label>
              <input
                type="text"
                required
                value={medicationName}
                onChange={(e) => setMedicationName(e.target.value)}
                placeholder="Metoprolol Tartrate"
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldNdc}
              </label>
              <input
                type="text"
                maxLength={14}
                value={ndc}
                onChange={(e) => setNdc(e.target.value)}
                placeholder="00378-3250-01"
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 font-mono text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldStrength} *
              </label>
              <input
                type="text"
                required
                value={strength}
                onChange={(e) => setStrength(e.target.value)}
                placeholder="25 mg"
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldDosage} *
              </label>
              <input
                type="text"
                required
                value={dosage}
                onChange={(e) => setDosage(e.target.value)}
                placeholder="1 tablet"
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldRoute} *
              </label>
              <input
                type="text"
                required
                value={route}
                onChange={(e) => setRoute(e.target.value)}
                placeholder="PO / SUBQ"
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldFrequency} *
              </label>
              <input
                type="text"
                required
                value={frequency}
                onChange={(e) => setFrequency(e.target.value)}
                placeholder="BID / q6h prn"
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {orderType !== 'prn' && (
              <div>
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  {eh.fieldSchedules}
                </label>
                <input
                  type="text"
                  value={schedulesText}
                  onChange={(e) => setSchedulesText(e.target.value)}
                  placeholder="08:00, 20:00"
                  className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 font-mono text-xs text-white focus:border-indigo-400 focus:outline-none"
                />
              </div>
            )}
            <div className={orderType === 'prn' ? 'sm:col-span-2' : ''}>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldPrescriber}
              </label>
              <input
                type="text"
                value={prescriberName}
                onChange={(e) => setPrescriberName(e.target.value)}
                placeholder="Dr. Robert Chen, MD"
                className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
          </div>

          {/* Sliding Scale Tiers Builder */}
          {orderType === 'sliding_scale' && (
            <div className="rounded-xl border border-indigo-400/25 bg-indigo-500/[0.05] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-indigo-200">
                  {eh.slidingScaleTiersLabel}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setSlidingTiers((prev) => [
                      ...prev,
                      {
                        bg_low: (prev[prev.length - 1]?.bg_high ?? 150) + 1,
                        bg_high: (prev[prev.length - 1]?.bg_high ?? 150) + 50,
                        dose_units: (prev[prev.length - 1]?.dose_units ?? 2) + 2,
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/35 bg-indigo-500/15 px-2 py-0.5 text-[10.5px] font-medium text-indigo-200 hover:bg-indigo-500/25 cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                  {eh.addTierBtn}
                </button>
              </div>
              <div className="space-y-2">
                {slidingTiers.map((tier, idx) => (
                  <div key={idx} className="grid grid-cols-10 items-center gap-2">
                    <input
                      type="number"
                      value={tier.bg_low}
                      onChange={(e) =>
                        setSlidingTiers((prev) =>
                          prev.map((tRow, i) =>
                            i === idx ? { ...tRow, bg_low: Number(e.target.value) } : tRow
                          )
                        )
                      }
                      aria-label="BG Low"
                      className="col-span-3 rounded-lg border border-white/10 bg-[#0B0F17] px-2 py-1 text-xs tabular-nums text-white"
                    />
                    <input
                      type="number"
                      value={tier.bg_high}
                      onChange={(e) =>
                        setSlidingTiers((prev) =>
                          prev.map((tRow, i) =>
                            i === idx ? { ...tRow, bg_high: Number(e.target.value) } : tRow
                          )
                        )
                      }
                      aria-label="BG High"
                      className="col-span-3 rounded-lg border border-white/10 bg-[#0B0F17] px-2 py-1 text-xs tabular-nums text-white"
                    />
                    <input
                      type="number"
                      value={tier.dose_units}
                      onChange={(e) =>
                        setSlidingTiers((prev) =>
                          prev.map((tRow, i) =>
                            i === idx ? { ...tRow, dose_units: Number(e.target.value) } : tRow
                          )
                        )
                      }
                      aria-label="Units"
                      className="col-span-3 rounded-lg border border-white/10 bg-[#0B0F17] px-2 py-1 text-xs tabular-nums text-white"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setSlidingTiers((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="col-span-1 flex justify-center text-[var(--text-muted)] hover:text-rose-300 cursor-pointer"
                      aria-label="Remove tier"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Vitals Hold Guardrail & Controlled Substance Toggles */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3.5 space-y-2.5">
              <label className="flex items-center gap-2 text-xs font-medium text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={enableHoldRule}
                  onChange={(e) => setEnableHoldRule(e.target.checked)}
                  className="rounded border-white/20 bg-[#0B0F17]"
                />
                {eh.enableVitalsHoldToggle}
              </label>
              {enableHoldRule && (
                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={holdMetric}
                    onChange={(e) =>
                      setHoldMetric(e.target.value as 'sbp' | 'dbp' | 'hr' | 'bg')
                    }
                    className="rounded-lg border border-white/10 bg-[#0B0F17] px-2 py-1.5 text-xs text-white"
                  >
                    <option value="sbp">SBP</option>
                    <option value="dbp">DBP</option>
                    <option value="hr">HR</option>
                    <option value="bg">BG</option>
                  </select>
                  <select
                    value={holdOperator}
                    onChange={(e) =>
                      setHoldOperator(e.target.value as '<' | '>' | '<=' | '>=')
                    }
                    className="rounded-lg border border-white/10 bg-[#0B0F17] px-2 py-1.5 font-mono text-xs text-white"
                  >
                    <option value="<">&lt;</option>
                    <option value="<=">&lt;=</option>
                    <option value=">">&gt;</option>
                    <option value=">=">&gt;=</option>
                  </select>
                  <input
                    type="number"
                    value={holdThreshold}
                    onChange={(e) => setHoldThreshold(e.target.value)}
                    className="rounded-lg border border-white/10 bg-[#0B0F17] px-2 py-1.5 text-xs tabular-nums text-white"
                  />
                </div>
              )}
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3.5 space-y-2.5">
              <label className="flex items-center gap-2 text-xs font-medium text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={isControlled}
                  onChange={(e) => setIsControlled(e.target.checked)}
                  className="rounded border-white/20 bg-[#0B0F17]"
                />
                {eh.controlledSubstanceToggle}
              </label>
              {isControlled && (
                <select
                  value={deaSchedule}
                  onChange={(e) => setDeaSchedule(e.target.value)}
                  className="w-full rounded-lg border border-rose-500/30 bg-[#0B0F17] px-2.5 py-1.5 font-mono text-xs text-rose-200"
                >
                  <option value="C-II">DEA Schedule II (C-II)</option>
                  <option value="C-III">DEA Schedule III (C-III)</option>
                  <option value="C-IV">DEA Schedule IV (C-IV)</option>
                  <option value="C-V">DEA Schedule V (C-V)</option>
                </select>
              )}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
              {eh.fieldInstructions}
            </label>
            <textarea
              rows={2}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder={eh.fieldInstructionsPlaceholder}
              className="w-full rounded-xl border border-white/10 bg-[#121826] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none resize-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-white/10 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-white cursor-pointer"
            >
              {eh.cancelBtn}
            </button>
            <button
              type="submit"
              disabled={submitting}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 transition cursor-pointer disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {submitting ? eh.savingOrderBtn : eh.saveOrderBtn}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};
