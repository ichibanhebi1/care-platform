import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Clock,
  Copy,
  Edit3,
  HeartPulse,
  Link2,
  LogOut,
  Save,
  User,
  X,
} from 'lucide-react';
import {
  formatFriendlyApiError,
  getRecordedOccupantEvents,
  updateCensusResident,
  type AdtEventRead,
  type BedRead,
  type ResidentRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { formatClinicalDate } from '../../i18n';

interface OccupantDrawerProps {
  occupant: ResidentRead | null;
  bed: BedRead | null;
  clinicalEnabled: boolean;
  onClose: () => void;
  onOpenTransfer: (occupant: ResidentRead) => void;
  onOpenDischarge: (occupant: ResidentRead) => void;
  onUpdated: (updated: ResidentRead) => void;
}

function formatUsdFromCents(cents: number): string {
  return (cents / 100).toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  });
}

function formatEventCategory(category: string, clinicalEnabled: boolean): string {
  if (category === 'move_in') return clinicalEnabled ? 'Admission' : 'Move-In';
  if (category === 'transfer') return clinicalEnabled ? 'Bed Transfer' : 'Unit Transfer';
  if (category === 'move_out') return clinicalEnabled ? 'Discharge' : 'Move-Out';
  if (category === 'loa_out') return 'Hospital / LOA';
  if (category === 'loa_return') return 'Return from LOA';
  if (category === 'profile_update') return 'Profile Update';
  return category;
}

function formatIsoDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const OccupantDrawer: React.FC<OccupantDrawerProps> = ({
  occupant,
  bed,
  clinicalEnabled,
  onClose,
  onOpenTransfer,
  onOpenDischarge,
  onUpdated,
}) => {
  const { getApiClientContext, pushToast, locale, t } = useSymphony();

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [events, setEvents] = useState<AdtEventRead[]>([]);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);

  const copyBadgeValue = (label: string, value: string) => {
    void navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedToken(value);
    pushToast({
      title: `${label}: ${value}`,
      detail: t.censusHud.idCopiedToast,
      tone: 'indigo',
    });
    window.setTimeout(() => {
      setCopiedToken((curr) => (curr === value ? null : curr));
    }, 1800);
  };

  // Minimal edit state
  const [preferredName, setPreferredName] = useState('');
  const [monthlyRateDollars, setMonthlyRateDollars] = useState('');
  const [rpName, setRpName] = useState('');
  const [rpRelation, setRpRelation] = useState('');
  const [rpPhone, setRpPhone] = useState('');
  const [codeStatus, setCodeStatus] = useState('');
  const [careTier, setCareTier] = useState('');

  useEffect(() => {
    if (!occupant) return;
    setEditing(false);
    setEditError(null);
    setPreferredName(occupant.preferred_name ?? '');
    setMonthlyRateDollars(String(Math.round(occupant.monthly_rate_cents / 100)));
    setRpName(String(occupant.responsible_party?.name ?? ''));
    setRpRelation(String(occupant.responsible_party?.relation ?? ''));
    setRpPhone(String(occupant.responsible_party?.phone ?? ''));
    setCodeStatus(occupant.code_status ?? '');
    setCareTier(occupant.care_level_tier ?? '');
    setEvents(getRecordedOccupantEvents(occupant.id));
  }, [occupant]);

  useEffect(() => {
    if (!occupant) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [occupant, onClose]);

  if (!occupant) return null;

  const allergyEntries = Object.entries(occupant.allergies ?? {});
  const diagnosisEntries = Object.entries(occupant.diagnoses ?? {});
  const unitLabel = bed
    ? bed.bed_label
      ? `${bed.room_number}-${bed.bed_label}`
      : bed.room_number
    : t.censusHud.unassignedLabel;

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setEditError(null);
    try {
      const rateCents = Math.max(0, Math.round(Number(monthlyRateDollars || '0') * 100));
      const res = await updateCensusResident(
        occupant.id,
        {
          preferred_name: preferredName.trim() || null,
          monthly_rate_cents: rateCents,
          responsible_party: {
            ...(occupant.responsible_party ?? {}),
            name: rpName.trim() || undefined,
            relation: rpRelation.trim() || undefined,
            phone: rpPhone.trim() || undefined,
          },
          ...(clinicalEnabled
            ? {
                code_status: codeStatus.trim() || null,
                care_level_tier: careTier.trim() || null,
              }
            : {}),
        },
        getApiClientContext()
      );
      setEvents(getRecordedOccupantEvents(occupant.id));
      setEditing(false);
      onUpdated(res.data);
      pushToast({
        title: t.censusHud.profileSavedToast,
        detail: `${res.data.first_name} ${res.data.last_name}`,
        tone: 'matcha',
      });
    } catch (err) {
      setEditError(formatFriendlyApiError(err, 'Unable to save profile.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-xl flex-col border-l border-white/10 bg-[#0B0F17] text-slate-100 shadow-2xl"
      >
        {/* Serene Drawer Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/10 px-6 py-5">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400">
              <button
                type="button"
                onClick={() =>
                  copyBadgeValue(
                    clinicalEnabled ? t.censusHud.residentIdLabel : t.censusHud.tenantIdLabel,
                    occupant.mrn
                  )
                }
                title={t.common.copy}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-2.5 py-0.5 text-[10.5px] text-slate-200 transition hover:border-indigo-400/50 hover:text-indigo-200 cursor-pointer"
              >
                <span className="text-slate-400">
                  {clinicalEnabled ? t.censusHud.residentIdLabel : t.censusHud.tenantIdLabel}
                </span>
                <span className="font-semibold">{occupant.mrn}</span>
                {copiedToken === occupant.mrn ? (
                  <Check className="h-3 w-3 text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3 text-slate-400" />
                )}
              </button>

              {occupant.account_number && (
                <button
                  type="button"
                  onClick={() =>
                    copyBadgeValue(t.censusHud.accountNumberLabel, occupant.account_number!)
                  }
                  title={t.common.copy}
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-2.5 py-0.5 text-[10.5px] text-slate-200 transition hover:border-indigo-400/50 hover:text-indigo-200 cursor-pointer"
                >
                  <span className="text-slate-400">{t.censusHud.accountNumberShort}</span>
                  <span className="font-semibold">{occupant.account_number}</span>
                  {copiedToken === occupant.account_number ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3 text-slate-400" />
                  )}
                </button>
              )}

              <span>·</span>
              <span className="text-slate-200">{unitLabel}</span>
              <span className="rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                {occupant.status}
              </span>
            </div>

            <h2 className="font-serif text-2xl text-slate-50 truncate">
              {occupant.first_name} {occupant.last_name}
              {occupant.preferred_name ? (
                <span className="ml-2 font-sans text-sm font-normal text-slate-400">
                  “{occupant.preferred_name}”
                </span>
              ) : null}
            </h2>

            {/* Pharmacy Cross-Ref ID (PID-3) — strictly rendered ONLY when clinicalEnabled === true */}
            {clinicalEnabled && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {occupant.external_pharmacy_id ? (
                  <button
                    type="button"
                    onClick={() =>
                      copyBadgeValue(
                        t.censusHud.pharmacyCrossRefLabel,
                        occupant.external_pharmacy_id!
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-full border border-indigo-400/25 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[10.5px] text-indigo-200 transition hover:border-indigo-400/60 cursor-pointer"
                  >
                    <Link2 className="h-3 w-3 text-indigo-300" />
                    <span className="text-indigo-300/80">{t.censusHud.pharmacyCrossRefLabel}:</span>
                    <span className="font-semibold">{occupant.external_pharmacy_id}</span>
                    {copiedToken === occupant.external_pharmacy_id ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3 text-indigo-300/80" />
                    )}
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.025] px-2.5 py-0.5 font-mono text-[10.5px] text-slate-400">
                    <Link2 className="h-3 w-3 text-slate-500" />
                    <span>{t.censusHud.pharmacyCrossRefLabel}:</span>
                    <span className="text-slate-500">{t.censusHud.pharmacyUnlinkedBadge}</span>
                  </span>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="rounded-xl border border-white/10 bg-white/[0.03] p-2 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Single-Click Action Bar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-white/[0.015] px-6 py-3.5">
          <button
            type="button"
            onClick={() => onOpenTransfer(occupant)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-slate-100 transition hover:border-indigo-400/50 hover:text-indigo-200 cursor-pointer"
          >
            <ArrowRightLeft className="h-3.5 w-3.5 text-indigo-300" />
            {clinicalEnabled
              ? t.censusHud.actionTransferClinical
              : t.censusHud.actionTransferResidential}
          </button>

          <button
            type="button"
            onClick={() => onOpenDischarge(occupant)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:border-amber-400/50 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5 text-amber-300" />
            {clinicalEnabled
              ? t.censusHud.actionDischargeClinical
              : t.censusHud.actionMoveOutResidential}
          </button>

          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            className="ml-auto inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-white/25 hover:text-white cursor-pointer"
          >
            <Edit3 className="h-3.5 w-3.5" />
            {t.censusHud.editProfileBtn}
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {editing ? (
            <form
              onSubmit={(e) => void handleSaveEdit(e)}
              className="rounded-2xl border border-white/10 bg-[#121826] p-5 space-y-4"
            >
              <div className="text-xs font-semibold uppercase tracking-wider text-indigo-300">
                {t.censusHud.editProfileBtn}
              </div>

              {editError && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                  <span>{editError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">
                    {t.censusHud.preferredNameLabel}
                  </label>
                  <input
                    type="text"
                    value={preferredName}
                    onChange={(e) => setPreferredName(e.target.value)}
                    className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">
                    {t.censusHud.monthlyRateLabel} (USD)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={monthlyRateDollars}
                    onChange={(e) => setMonthlyRateDollars(e.target.value)}
                    className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100 tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">
                    {t.censusHud.responsiblePartyLabel}
                  </label>
                  <input
                    type="text"
                    value={rpName}
                    onChange={(e) => setRpName(e.target.value)}
                    className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">
                    {t.censusHud.phoneLabel}
                  </label>
                  <input
                    type="text"
                    value={rpPhone}
                    onChange={(e) => setRpPhone(e.target.value)}
                    className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100"
                  />
                </div>
                {clinicalEnabled && (
                  <>
                    <div>
                      <label className="mb-1 block text-[11px] text-slate-400">
                        {t.censusHud.codeStatusLabel}
                      </label>
                      <input
                        type="text"
                        value={codeStatus}
                        onChange={(e) => setCodeStatus(e.target.value)}
                        className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-slate-400">
                        {t.censusHud.careTierLabel}
                      </label>
                      <input
                        type="text"
                        value={careTier}
                        onChange={(e) => setCareTier(e.target.value)}
                        className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
                      />
                    </div>
                  </>
                )}
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="rounded-xl border border-white/10 px-3 py-1.5 text-xs text-slate-400 cursor-pointer"
                >
                  {t.common.cancel}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? t.common.loading : t.common.save}
                </button>
              </div>
            </form>
          ) : null}

          {/* Demographics & Lease / Responsible Party */}
          <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 space-y-4">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <User className="h-3.5 w-3.5 text-indigo-300" />
              {clinicalEnabled
                ? t.censusHud.demographicsSectionClinical
                : t.censusHud.demographicsSectionResidential}
            </div>

            <div className="grid grid-cols-2 gap-4 text-xs">
              <div>
                <div className="text-[11px] text-slate-500">{t.censusHud.dobLabel}</div>
                <div className="mt-0.5 font-mono text-slate-200 tabular-nums">
                  {formatClinicalDate(occupant.date_of_birth, locale)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">{t.censusHud.monthlyRateLabel}</div>
                <div className="mt-0.5 font-mono font-semibold text-emerald-300 tabular-nums">
                  {formatUsdFromCents(occupant.monthly_rate_cents)}/mo
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">
                  {clinicalEnabled ? t.censusHud.payerTypeLabel : t.censusHud.leaseTypeLabel}
                </div>
                <div className="mt-0.5 text-slate-200">
                  {clinicalEnabled
                    ? occupant.payer_type ?? '—'
                    : occupant.lease_or_residency_type ?? occupant.payer_type ?? '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">
                  {t.censusHud.responsiblePartyLabel}
                </div>
                <div className="mt-0.5 text-slate-200">
                  {occupant.responsible_party?.name
                    ? `${String(occupant.responsible_party.name)}${
                        occupant.responsible_party.relation
                          ? ` (${String(occupant.responsible_party.relation)})`
                          : ''
                      }`
                    : '—'}
                </div>
                {occupant.responsible_party?.phone ? (
                  <div className="font-mono text-[10.5px] text-slate-400">
                    {String(occupant.responsible_party.phone)}
                  </div>
                ) : null}
              </div>
            </div>
          </section>

          {/* Conditional Clinical Summary — STRICTLY OMITTED FROM DOM when clinicalEnabled === false */}
          {clinicalEnabled && (
            <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  <HeartPulse className="h-3.5 w-3.5 text-emerald-300" />
                  {t.censusHud.clinicalSummaryTitle}
                </div>
                {occupant.code_status && (
                  <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 font-mono text-[10.5px] text-slate-200">
                    {occupant.code_status}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4 text-xs">
                <div>
                  <div className="text-[11px] text-slate-500">{t.censusHud.careTierLabel}</div>
                  <div className="mt-0.5 text-slate-200">{occupant.care_level_tier ?? '—'}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">{t.censusHud.physicianLabel}</div>
                  <div className="mt-0.5 text-slate-200">{occupant.primary_physician ?? '—'}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">{t.censusHud.allergiesLabel}</div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {allergyEntries.length === 0 ? (
                      <span className="text-slate-400">NKDA</span>
                    ) : (
                      allergyEntries.map(([name, reaction]) => (
                        <span
                          key={name}
                          className="rounded-full border border-rose-400/30 bg-rose-500/10 px-2 py-0.5 text-[10.5px] text-rose-200"
                        >
                          {name}
                          {typeof reaction === 'string' ? ` · ${reaction}` : ''}
                        </span>
                      ))
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">{t.censusHud.diagnosesLabel}</div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {diagnosisEntries.length === 0 ? (
                      <span className="text-slate-400">—</span>
                    ) : (
                      diagnosisEntries.map(([dx]) => (
                        <span
                          key={dx}
                          className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10.5px] text-slate-200"
                        >
                          {dx}
                        </span>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* Chronological Occupancy / ADT Timeline */}
          <section className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <Clock className="h-3.5 w-3.5 text-amber-300" />
              {clinicalEnabled ? t.censusHud.timelineTitleClinical : t.censusHud.timelineTitleResidential}
            </div>

            {events.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/10 p-5 text-center text-xs text-slate-500">
                {t.censusHud.emptyTimeline}
              </div>
            ) : (
              <ol className="space-y-3 border-l border-white/10 pl-4 ml-1.5">
                {events.map((evt) => (
                  <li
                    key={evt.id}
                    className="relative rounded-xl border border-white/10 bg-white/[0.02] p-3.5 space-y-1"
                  >
                    <span className="absolute -left-[21px] top-4 h-2.5 w-2.5 rounded-full bg-indigo-400 ring-4 ring-[#0B0F17]" />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-slate-100">
                          {formatEventCategory(evt.event_category, clinicalEnabled)}
                        </span>
                        {/* HL7 ADT badge strictly rendered ONLY when clinicalEnabled === true */}
                        {clinicalEnabled && evt.hl7_adt_trigger && (
                          <span className="rounded bg-indigo-500/15 border border-indigo-400/25 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                            ADT^{evt.hl7_adt_trigger}
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[10.5px] text-slate-500 tabular-nums">
                        {formatIsoDateTime(evt.effective_at)}
                      </span>
                    </div>
                    {evt.reason && <div className="text-xs text-slate-300">{evt.reason}</div>}
                    {evt.notes && <div className="text-[11px] text-slate-400">{evt.notes}</div>}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
};
