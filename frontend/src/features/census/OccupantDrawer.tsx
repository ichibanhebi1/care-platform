import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Camera,
  Check,
  Clock,
  Copy,
  Edit3,
  HeartPulse,
  Link2,
  LogOut,
  Pill,
  Save,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  assignResidentMedCart,
  deleteResidentPhoto,
  fetchEmarBoard,
  formatFriendlyApiError,
  getRecordedOccupantEvents,
  updateCensusResident,
  uploadResidentPhoto,
  type AdtEventRead,
  type BedRead,
  type MarBoardOrder,
  type ResidentRead,
} from '../../api';
import { ResidentAvatar } from '../../components/ResidentAvatar';
import { useSymphony } from '../../context/SymphonyContext';
import { formatClinicalDate } from '../../i18n';
import { ManualOrderModal } from '../emar/EmarModals';
import { ResidentPharmaciesSection } from './ResidentPharmaciesSection';

type DrawerTab = 'overview' | 'stay' | 'medications' | 'assessments';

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
  const {
    getApiClientContext,
    pushToast,
    locale,
    t,
    setActiveWorkspace,
    setSelectedResidentId,
    setActiveEhrTab,
    stationsAndCarts,
    refreshStationsAndCarts,
  } = useSymphony();

  const [savingCartAssign, setSavingCartAssign] = useState(false);

  const [tab, setTab] = useState<DrawerTab>('overview');
  const [hasPhoto, setHasPhoto] = useState(false);
  const [photoVersion, setPhotoVersion] = useState(0);
  const [photoBusy, setPhotoBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [medOrders, setMedOrders] = useState<MarBoardOrder[]>([]);
  const [medsLoading, setMedsLoading] = useState(false);
  const [newOrderOpen, setNewOrderOpen] = useState(false);

  const occupantId = occupant?.id ?? null;
  const occupantFacilityId = occupant?.facility_id ?? null;

  const loadMeds = useCallback(async () => {
    if (!occupantId || !occupantFacilityId) return;
    setMedsLoading(true);
    try {
      const res = await fetchEmarBoard(
        {
          facility_id: occupantFacilityId,
          resident_id: occupantId,
          shift_window: 'all',
          local_hour: new Date().getHours(),
        },
        getApiClientContext()
      );
      setMedOrders(res.data.orders.filter((o) => o.resident_id === occupantId));
    } catch {
      setMedOrders([]);
    } finally {
      setMedsLoading(false);
    }
  }, [getApiClientContext, occupantFacilityId, occupantId]);

  useEffect(() => {
    setTab('overview');
    setHasPhoto(Boolean(occupant?.has_photo));
    setPhotoVersion(0);
    setMedOrders([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [occupantId]);

  useEffect(() => {
    if (tab === 'medications' && clinicalEnabled) void loadMeds();
  }, [clinicalEnabled, loadMeds, tab]);

  const handlePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !occupant) return;
    if (!file.type.startsWith('image/') || file.size > 5 * 1024 * 1024) {
      pushToast({
        title: t.medPass.photoUpload,
        detail: 'Please choose an image under 5 MB.',
        tone: 'amber',
      });
      return;
    }
    setPhotoBusy(true);
    try {
      await uploadResidentPhoto(occupant.id, file, getApiClientContext());
      setHasPhoto(true);
      setPhotoVersion((v) => v + 1);
      onUpdated({ ...occupant, has_photo: true });
      pushToast({ title: t.medPass.photoSavedToast, detail: occupant.mrn, tone: 'matcha' });
    } catch (err) {
      pushToast({
        title: t.medPass.photoUpload,
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setPhotoBusy(false);
    }
  };

  const handlePhotoRemove = async () => {
    if (!occupant) return;
    setPhotoBusy(true);
    try {
      await deleteResidentPhoto(occupant.id, getApiClientContext());
      setHasPhoto(false);
      setPhotoVersion((v) => v + 1);
      onUpdated({ ...occupant, has_photo: false, photo_url: null });
      pushToast({ title: t.medPass.photoRemovedToast, detail: occupant.mrn, tone: 'indigo' });
    } catch (err) {
      pushToast({
        title: t.medPass.photoRemove,
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setPhotoBusy(false);
    }
  };

  const openAssessments = () => {
    if (!occupant) return;
    setSelectedResidentId(occupant.mrn);
    setActiveEhrTab('assessments');
    setActiveWorkspace('ehr');
    onClose();
  };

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
          <div className="flex min-w-0 items-start gap-4">
          <div className="flex shrink-0 flex-col items-center gap-1.5">
            <ResidentAvatar
              residentId={occupant.id}
              name={`${occupant.first_name} ${occupant.last_name}`}
              hasPhoto={hasPhoto}
              photoVersion={photoVersion}
              size="xl"
            />
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => void handlePhotoSelected(e)}
            />
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={photoBusy}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[10px] text-slate-300 hover:text-white cursor-pointer disabled:opacity-50"
              >
                <Camera className="h-3 w-3" />
                {hasPhoto ? t.medPass.photoReplace : t.medPass.photoUpload}
              </button>
              {hasPhoto && (
                <button
                  type="button"
                  disabled={photoBusy}
                  onClick={() => void handlePhotoRemove()}
                  aria-label={t.medPass.photoRemove}
                  title={t.medPass.photoRemove}
                  className="rounded-lg border border-white/10 bg-white/[0.04] p-1 text-slate-400 hover:text-rose-300 cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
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
            {t.medPass.transferRoomBtn}
          </button>

          <button
            type="button"
            onClick={() => onOpenDischarge(occupant)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:border-amber-400/50 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5 text-amber-300" />
            {t.medPass.dischargeMoveOutBtn}
          </button>

          <button
            type="button"
            onClick={() => {
              setTab('overview');
              setEditing((v) => !v);
            }}
            className="ml-auto inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-white/25 hover:text-white cursor-pointer"
          >
            <Edit3 className="h-3.5 w-3.5" />
            {t.censusHud.editProfileBtn}
          </button>
        </div>

        {/* Contextual Tabs */}
        <div className="flex flex-wrap items-center gap-1 border-b border-white/10 px-6 py-2">
          {(
            [
              { id: 'overview', label: t.medPass.drawerTabOverview, show: true },
              {
                id: 'stay',
                label: clinicalEnabled ? t.medPass.drawerTabStay : t.medPass.drawerTabLease,
                show: true,
              },
              { id: 'medications', label: t.medPass.drawerTabMedications, show: clinicalEnabled },
              { id: 'assessments', label: t.medPass.drawerTabAssessments, show: clinicalEnabled },
            ] as const
          )
            .filter((x) => x.show)
            .map((x) => (
              <button
                key={x.id}
                type="button"
                onClick={() => setTab(x.id)}
                aria-pressed={tab === x.id}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  tab === x.id
                    ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-400/40'
                    : 'border border-transparent text-slate-400 hover:text-slate-100'
                }`}
              >
                {x.label}
              </button>
            ))}
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {tab === 'overview' && editing ? (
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
          {tab === 'overview' && (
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
          )}

          {/* Conditional Clinical Summary — STRICTLY OMITTED FROM DOM when clinicalEnabled === false */}
          {tab === 'overview' && clinicalEnabled && (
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

          {/* Room & Stay / Unit & Lease summary */}
          {tab === 'stay' && (
            <>
            <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 grid grid-cols-2 gap-4 text-xs">
              <div>
                <div className="text-[11px] text-slate-500">
                  {clinicalEnabled ? t.medPass.stayRoomLabel : t.medPass.leaseUnitLabel}
                </div>
                <div className="mt-0.5 font-mono text-slate-200">{unitLabel}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">
                  {clinicalEnabled ? t.medPass.stayAdmittedLabel : t.medPass.leaseSinceLabel}
                </div>
                <div className="mt-0.5 font-mono text-slate-200 tabular-nums">
                  {occupant.admitted_at ? formatClinicalDate(occupant.admitted_at, locale) : '—'}
                </div>
              </div>
              {clinicalEnabled && (
                <div>
                  <div className="text-[11px] text-slate-500">{t.medPass.stayCareTierLabel}</div>
                  <div className="mt-0.5 text-slate-200">{occupant.care_level_tier ?? '—'}</div>
                </div>
              )}
              <div>
                <div className="text-[11px] text-slate-500">{t.censusHud.monthlyRateLabel}</div>
                <div className="mt-0.5 font-mono text-emerald-300 tabular-nums">
                  {formatUsdFromCents(occupant.monthly_rate_cents)}/mo
                </div>
              </div>
            </section>
            {clinicalEnabled && (
              <>
                {/* Assigned Med Cart Selector (Priority 3) */}
                {stationsAndCarts &&
                  (stationsAndCarts.stations.some((s) => s.carts.length > 0) ||
                    stationsAndCarts.unassigned_carts.length > 0) && (
                    <section className="rounded-xl border border-white/10 bg-white/[0.03] p-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                          <Pill className="h-3.5 w-3.5 text-sky-400" />
                          Assigned Med Cart
                        </div>
                        {savingCartAssign && (
                          <span className="text-[10.5px] text-slate-400">Saving…</span>
                        )}
                      </div>
                      <select
                        value={occupant.med_cart_id ?? ''}
                        disabled={savingCartAssign}
                        onChange={(e) => {
                          const nextCartId = e.target.value || null;
                          setSavingCartAssign(true);
                          void assignResidentMedCart(
                            occupant.id,
                            nextCartId,
                            getApiClientContext()
                          )
                            .then((res) => {
                              onUpdated({ ...occupant, med_cart_id: res.data.med_cart_id });
                              void refreshStationsAndCarts();
                              pushToast({
                                title: 'Med Cart Updated',
                                detail: res.data.med_cart_name
                                  ? `Assigned to ${res.data.med_cart_name}`
                                  : 'Unassigned from med cart',
                                tone: 'matcha',
                              });
                            })
                            .catch((err) => {
                              pushToast({
                                title: 'Unable to update med cart',
                                detail: formatFriendlyApiError(err),
                                tone: 'coral',
                              });
                            })
                            .finally(() => setSavingCartAssign(false));
                        }}
                        className="w-full rounded-lg border border-white/15 bg-[#121826] px-3 py-2 text-xs text-slate-100"
                      >
                        <option value="">Unassigned (Campus-Wide)</option>
                        {stationsAndCarts.stations.map((st) =>
                          st.carts.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} — {st.name} ({st.care_level})
                            </option>
                          ))
                        )}
                        {stationsAndCarts.unassigned_carts.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} (Campus Rover)
                          </option>
                        ))}
                      </select>
                    </section>
                  )}

                <ResidentPharmaciesSection
                  residentId={occupant.id}
                  facilityId={occupant.facility_id}
                />
              </>
            )}
            </>
          )}

          {/* Medications (clinical only) */}
          {tab === 'medications' && clinicalEnabled && (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  <Pill className="h-3.5 w-3.5 text-indigo-300" />
                  {t.medPass.drawerTabMedications}
                </div>
                <button
                  type="button"
                  onClick={() => setNewOrderOpen(true)}
                  className="inline-flex items-center gap-1 rounded-xl border border-indigo-400/40 bg-indigo-500/20 px-3 py-1.5 text-xs font-semibold text-indigo-100 hover:bg-indigo-500/30 cursor-pointer"
                >
                  {t.medPass.newOrderBtn}
                </button>
              </div>
              {medsLoading ? (
                <div className="rounded-2xl border border-white/10 p-5 text-center text-xs text-slate-500">
                  {t.common.loading}
                </div>
              ) : medOrders.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/10 p-5 text-center text-xs text-slate-500">
                  {t.medPass.noOrdersForResident}
                </div>
              ) : (
                <ul className="space-y-2">
                  {medOrders.map((o) => (
                    <li
                      key={o.order_id}
                      className="rounded-xl border border-white/10 bg-white/[0.02] p-3.5 space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-100">
                        {o.medication_name}
                        <span className="font-normal text-slate-400">
                          {o.strength} · {o.route}
                        </span>
                        {o.is_controlled && (
                          <span className="rounded-full border border-rose-400/35 bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-200">
                            {o.dea_schedule ?? 'DEA'}
                          </span>
                        )}
                      </div>
                      {(o.parts ?? []).map((p) => (
                        <div
                          key={p.id}
                          className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400"
                        >
                          <span className="rounded border border-white/10 px-1.5 py-0.5 text-[10px] text-indigo-200">
                            {p.part_type} · {p.status}
                          </span>
                          <span>
                            {p.dose} · {p.frequency}
                          </span>
                          {(p.scheduled_times ?? []).map((s) => (
                            <span key={s} className="font-mono tabular-nums text-slate-300">
                              {s}
                            </span>
                          ))}
                        </div>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {/* Assessments & Notes bridge (clinical only) */}
          {tab === 'assessments' && clinicalEnabled && (
            <section className="rounded-2xl border border-white/10 bg-white/[0.02] p-5 space-y-3">
              <p className="text-xs text-slate-400">{t.medPass.assessmentsBridgeHint}</p>
              <button
                type="button"
                onClick={openAssessments}
                className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/40 bg-indigo-500/20 px-3.5 py-2 text-xs font-semibold text-indigo-100 hover:bg-indigo-500/30 cursor-pointer"
              >
                <HeartPulse className="h-3.5 w-3.5" />
                {t.medPass.openAssessmentsBtn}
              </button>
            </section>
          )}

          {/* Chronological Occupancy / ADT Timeline */}
          {tab === 'stay' && (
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
          )}
        </div>
      </aside>
      {newOrderOpen && clinicalEnabled && (
        <ManualOrderModal
          residents={[occupant]}
          residentRoomLookup={new Map([[occupant.id, unitLabel]])}
          facilityId={occupant.facility_id}
          onClose={() => setNewOrderOpen(false)}
          onCreated={(created) => {
            setNewOrderOpen(false);
            pushToast({
              title: t.emarHub.manualOrderCreatedToast,
              detail: `${created.medication_name} ${created.strength}`,
              tone: 'matcha',
            });
            void loadMeds();
          }}
        />
      )}
    </div>
  );
};
