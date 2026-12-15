import React, { useState } from 'react';
import { AlertTriangle, ArrowRightLeft, Building2, LogOut, UserPlus, X } from 'lucide-react';
import {
  adtAdmit,
  adtDischarge,
  adtTransfer,
  createProperty,
  SymphonyApiError,
  type BedRead,
  type PropertyRead,
  type PropertyType,
  type ResidentRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

function formatUnitLabel(bed: BedRead): string {
  return bed.bed_label ? `${bed.room_number}-${bed.bed_label}` : bed.room_number;
}

// ============================================================================
// 1. + Add Property Modal (5–6 essential fields)
// ============================================================================

interface AddPropertyModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (prop: PropertyRead) => void;
}

const PROPERTY_TYPE_OPTIONS: Array<{ value: PropertyType; label: string; clinicalDefault: boolean }> =
  [
    { value: 'assisted_living', label: 'Assisted Living (Clinical + Property)', clinicalDefault: true },
    { value: 'memory_care', label: 'Memory Care (Clinical + Property)', clinicalDefault: true },
    { value: 'skilled_nursing', label: 'Skilled Nursing / SNF (Clinical)', clinicalDefault: true },
    { value: 'ccrc', label: 'CCRC Campus (Clinical + Property)', clinicalDefault: true },
    { value: 'independent_living', label: 'Independent Living (Residential)', clinicalDefault: false },
    { value: 'multifamily', label: 'Multifamily Apartments (Residential Only)', clinicalDefault: false },
    { value: 'residential_portfolio', label: 'Residential Portfolio (Residential Only)', clinicalDefault: false },
  ];

export const AddPropertyModal: React.FC<AddPropertyModalProps> = ({
  open,
  onClose,
  onCreated,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [name, setName] = useState('');
  const [propertyType, setPropertyType] = useState<PropertyType>('assisted_living');
  const [clinicalEnabled, setClinicalEnabled] = useState(true);
  const [city, setCity] = useState('');
  const [state, setState] = useState('ID');
  const [timezone, setTimezone] = useState('America/Denver');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await createProperty(
        {
          name: name.trim(),
          property_type: propertyType,
          clinical_enabled: clinicalEnabled,
          city: city.trim() || null,
          state: state.trim().toUpperCase() || null,
          timezone,
        },
        getApiClientContext()
      );
      pushToast({
        title: `${t.censusHud.addPropertyBtn}: ${res.data.name}`,
        detail: res.data.clinical_enabled
          ? t.censusHud.clinicalModeBadge
          : t.censusHud.residentialModeBadge,
        tone: 'matcha',
      });
      setName('');
      setCity('');
      onCreated(res.data);
      onClose();
    } catch (err) {
      setError(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : err instanceof Error
            ? err.message
            : 'Unable to create property.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-indigo-500/15 text-indigo-300">
              <Building2 className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-slate-50">{t.censusHud.addPropertyTitle}</h2>
              <p className="text-xs text-slate-400">{t.censusHud.addPropertySubtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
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
              {t.censusHud.propertyNameLabel}
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Meadowbrook Residence or Oakwood Flats"
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.propertyTypeLabel}
            </label>
            <select
              value={propertyType}
              onChange={(e) => {
                const next = e.target.value as PropertyType;
                setPropertyType(next);
                const opt = PROPERTY_TYPE_OPTIONS.find((o) => o.value === next);
                if (opt) setClinicalEnabled(opt.clinicalDefault);
              }}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
            >
              {PROPERTY_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0B0F17]/70 px-4 py-3 cursor-pointer">
            <div>
              <div className="text-xs font-medium text-slate-100">
                {t.censusHud.clinicalEnabledToggle}
              </div>
              <div className="text-[11px] text-slate-400">
                {t.censusHud.clinicalEnabledHint}
              </div>
            </div>
            <input
              type="checkbox"
              checked={clinicalEnabled}
              onChange={(e) => setClinicalEnabled(e.target.checked)}
              className="h-4 w-4 accent-emerald-500"
            />
          </label>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                {t.censusHud.cityLabel}
              </label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="Boise"
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                {t.censusHud.stateLabel}
              </label>
              <input
                type="text"
                maxLength={2}
                value={state}
                onChange={(e) => setState(e.target.value)}
                placeholder="ID"
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 font-mono text-xs uppercase text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                {t.censusHud.timezoneLabel}
              </label>
              <select
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-2.5 py-2 text-xs text-slate-100"
              >
                <option value="America/Denver">Mountain</option>
                <option value="America/Los_Angeles">Pacific</option>
                <option value="America/Chicago">Central</option>
                <option value="America/New_York">Eastern</option>
              </select>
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
            disabled={submitting || !name.trim()}
            className="rounded-xl bg-indigo-500 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : t.censusHud.createPropertyBtn}
          </button>
        </div>
      </form>
    </div>
  );
};

// ============================================================================
// 2. 30-Second Guided Move-In / Admit (A01) Modal
// ============================================================================

interface MoveInAdmitModalProps {
  open: boolean;
  facilityId: string;
  clinicalEnabled: boolean;
  targetBed: BedRead | null;
  availableBeds: BedRead[];
  unassignedOccupants: ResidentRead[];
  onClose: () => void;
  onCompleted: () => void;
}

export const MoveInAdmitModal: React.FC<MoveInAdmitModalProps> = ({
  open,
  facilityId,
  clinicalEnabled,
  targetBed,
  availableBeds,
  unassignedOccupants,
  onClose,
  onCompleted,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [residentId, setResidentId] = useState(unassignedOccupants[0]?.id ?? '');
  const [bedId, setBedId] = useState(targetBed?.id ?? availableBeds[0]?.id ?? '');
  const [reason, setReason] = useState(
    clinicalEnabled ? 'New clinical admission' : 'Residential lease inception'
  );
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setResidentId(unassignedOccupants[0]?.id ?? '');
    setBedId(targetBed?.id ?? availableBeds[0]?.id ?? '');
    setReason(clinicalEnabled ? 'New clinical admission' : 'Residential lease inception');
    setNotes('');
    setError(null);
  }, [open, targetBed, availableBeds, unassignedOccupants, clinicalEnabled]);

  if (!open) return null;

  const title = clinicalEnabled ? t.censusHud.actionAdmit : t.censusHud.actionMoveIn;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!residentId) return;
    setSubmitting(true);
    setError(null);
    try {
      await adtAdmit(
        {
          resident_id: residentId,
          facility_id: facilityId,
          bed_id: bedId || null,
          reason: reason.trim() || null,
          notes: notes.trim() || null,
        },
        getApiClientContext()
      );
      pushToast({
        title,
        detail: clinicalEnabled ? 'Occupancy updated · ADT^A01 logged' : 'Tenant moved into unit',
        tone: 'matcha',
      });
      onCompleted();
      onClose();
    } catch (err) {
      setError(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : err instanceof Error
            ? err.message
            : 'Operation failed.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-400/20 bg-emerald-500/15 text-emerald-300">
              <UserPlus className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-slate-50">{title}</h2>
              <p className="text-xs text-slate-400">
                {clinicalEnabled
                  ? t.censusHud.admitSubtitle
                  : t.censusHud.moveInSubtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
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
              {clinicalEnabled ? t.censusHud.selectResidentLabel : t.censusHud.selectTenantLabel}
            </label>
            <select
              required
              value={residentId}
              onChange={(e) => setResidentId(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100"
            >
              {unassignedOccupants.length === 0 ? (
                <option value="">{t.censusHud.noUnassignedOccupants}</option>
              ) : (
                unassignedOccupants.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.first_name} {r.last_name} ({r.mrn})
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {clinicalEnabled ? t.censusHud.targetBedLabel : t.censusHud.targetUnitLabel}
            </label>
            <select
              required
              value={bedId}
              onChange={(e) => setBedId(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100"
            >
              {availableBeds.map((b) => (
                <option key={b.id} value={b.id}>
                  {formatUnitLabel(b)} · {b.unit_type}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.reasonLabel}
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.notesLabel}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t.censusHud.notesPlaceholder}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-100"
            />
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
            disabled={submitting || !residentId || !bedId}
            className="rounded-xl bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : title}
          </button>
        </div>
      </form>
    </div>
  );
};

// ============================================================================
// 3. 30-Second Guided Transfer Modal (Bed Transfer A02 / Unit Transfer)
// ============================================================================

interface TransferModalProps {
  open: boolean;
  occupant: ResidentRead | null;
  currentBed: BedRead | null;
  availableBeds: BedRead[];
  clinicalEnabled: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

export const TransferModal: React.FC<TransferModalProps> = ({
  open,
  occupant,
  currentBed,
  availableBeds,
  clinicalEnabled,
  onClose,
  onCompleted,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [toBedId, setToBedId] = useState(availableBeds[0]?.id ?? '');
  const [reason, setReason] = useState(
    clinicalEnabled ? 'Care acuity / room preference' : 'Unit upgrade / lease transfer'
  );
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setToBedId(availableBeds[0]?.id ?? '');
    setReason(clinicalEnabled ? 'Care acuity / room preference' : 'Unit upgrade / lease transfer');
    setNotes('');
    setError(null);
  }, [open, availableBeds, clinicalEnabled]);

  if (!open || !occupant) return null;

  const title = clinicalEnabled ? t.censusHud.actionTransferClinical : t.censusHud.actionTransferResidential;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!toBedId) return;
    setSubmitting(true);
    setError(null);
    try {
      await adtTransfer(
        {
          resident_id: occupant.id,
          from_bed_id: currentBed?.id ?? occupant.current_bed_id ?? null,
          to_bed_id: toBedId,
          reason: reason.trim() || null,
          notes: notes.trim() || null,
        },
        getApiClientContext()
      );
      pushToast({
        title,
        detail: `${occupant.first_name} ${occupant.last_name}`,
        tone: 'indigo',
      });
      onCompleted();
      onClose();
    } catch (err) {
      setError(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : err instanceof Error
            ? err.message
            : 'Transfer failed.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-indigo-400/20 bg-indigo-500/15 text-indigo-300">
              <ArrowRightLeft className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-slate-50">{title}</h2>
              <p className="text-xs text-slate-400">
                {occupant.first_name} {occupant.last_name} ·{' '}
                {currentBed ? formatUnitLabel(currentBed) : 'Unassigned'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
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
              {clinicalEnabled ? t.censusHud.targetBedLabel : t.censusHud.targetUnitLabel}
            </label>
            <select
              required
              value={toBedId}
              onChange={(e) => setToBedId(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100"
            >
              {availableBeds.length === 0 ? (
                <option value="">{t.censusHud.noAvailableUnits}</option>
              ) : (
                availableBeds.map((b) => (
                  <option key={b.id} value={b.id}>
                    {formatUnitLabel(b)} · {b.unit_type}
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.reasonLabel}
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.notesLabel}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t.censusHud.notesPlaceholder}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-100"
            />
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
            disabled={submitting || !toBedId}
            className="rounded-xl bg-indigo-500 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : title}
          </button>
        </div>
      </form>
    </div>
  );
};

// ============================================================================
// 4. 30-Second Guided Move-Out / Discharge (A03/A04) Modal
// ============================================================================

interface DischargeMoveOutModalProps {
  open: boolean;
  occupant: ResidentRead | null;
  facilityId: string;
  clinicalEnabled: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

export const DischargeMoveOutModal: React.FC<DischargeMoveOutModalProps> = ({
  open,
  occupant,
  facilityId,
  clinicalEnabled,
  onClose,
  onCompleted,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [requireMakeReady, setRequireMakeReady] = useState(true);
  const [hospitalOrLoa, setHospitalOrLoa] = useState(false);
  const [reason, setReason] = useState(
    clinicalEnabled ? 'Planned discharge / transition' : 'End of lease term'
  );
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setRequireMakeReady(true);
    setHospitalOrLoa(false);
    setReason(clinicalEnabled ? 'Planned discharge / transition' : 'End of lease term');
    setNotes('');
    setError(null);
  }, [open, clinicalEnabled]);

  if (!open || !occupant) return null;

  const title = clinicalEnabled
    ? t.censusHud.actionDischargeClinical
    : t.censusHud.actionMoveOutResidential;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await adtDischarge(
        {
          resident_id: occupant.id,
          facility_id: facilityId,
          require_make_ready: requireMakeReady,
          hospital_or_loa: clinicalEnabled ? hospitalOrLoa : false,
          reason: reason.trim() || null,
          notes: notes.trim() || null,
        },
        getApiClientContext()
      );
      pushToast({
        title,
        detail: requireMakeReady
          ? t.censusHud.unitQueuedMakeReadyToast
          : `${occupant.first_name} ${occupant.last_name}`,
        tone: 'amber',
      });
      onCompleted();
      onClose();
    } catch (err) {
      setError(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : err instanceof Error
            ? err.message
            : 'Operation failed.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-400/20 bg-amber-500/15 text-amber-300">
              <LogOut className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-serif text-xl text-slate-50">{title}</h2>
              <p className="text-xs text-slate-400">
                {occupant.first_name} {occupant.last_name} ({occupant.mrn})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-4">
          {clinicalEnabled && (
            <label className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0B0F17]/70 px-4 py-3 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-slate-100">
                  {t.censusHud.hospitalLoaToggle}
                </div>
                <div className="text-[11px] text-slate-400">
                  {t.censusHud.hospitalLoaHint}
                </div>
              </div>
              <input
                type="checkbox"
                checked={hospitalOrLoa}
                onChange={(e) => setHospitalOrLoa(e.target.checked)}
                className="h-4 w-4 accent-amber-500"
              />
            </label>
          )}

          <label className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0B0F17]/70 px-4 py-3 cursor-pointer">
            <div>
              <div className="text-xs font-medium text-slate-100">
                {t.censusHud.makeReadyTurnToggle}
              </div>
              <div className="text-[11px] text-slate-400">
                {t.censusHud.makeReadyTurnHint}
              </div>
            </div>
            <input
              type="checkbox"
              checked={requireMakeReady}
              onChange={(e) => setRequireMakeReady(e.target.checked)}
              className="h-4 w-4 accent-amber-500"
            />
          </label>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.reasonLabel}
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-100"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              {t.censusHud.notesLabel}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t.censusHud.notesPlaceholder}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2 text-xs text-slate-100"
            />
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
            disabled={submitting}
            className="rounded-xl bg-amber-600 px-5 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : title}
          </button>
        </div>
      </form>
    </div>
  );
};
