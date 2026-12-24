import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  BedDouble,
  Camera,
  Check,
  ChevronDown,
  ClipboardCheck,
  Copy,
  Edit3,
  FileText,
  Flag,
  HeartPulse,
  Link2,
  Loader2,
  LogOut,
  MoreHorizontal,
  Pill,
  Plus,
  ShieldCheck,
  Stethoscope,
  Trash2,
  User,
} from 'lucide-react';
import {
  assignResidentMedCart,
  deleteResidentPhoto,
  fetchEmarBoard,
  fetchReceiveMedsQueue,
  formatFriendlyApiError,
  updateCensusResident,
  uploadResidentPhoto,
  type InboundPharmacyOrderRead,
  type MarBoardOrder,
  type ResidentRead,
} from '../../api';
import { ResidentAvatar } from '../../components/ResidentAvatar';
import { SearchableResidentCombobox } from '../../components/SearchableResidentCombobox';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';
import { formatClinicalDate, formatClinicalTime } from '../../i18n';
import { OrderCardFooterTabs } from '../emar/OrderCardFooterTabs';
import { medicationStatusBadge } from '../emar/EmarWorkspace';
import { EmarReportsPanel } from '../emar/EmarReportsPanel';
import { ResidentPulseAndRadar } from './ResidentPulseAndRadar';
import {
  AdministerMedModal,
  LinkAndAcceptDrawer,
  ModalErrorBoundary,
  OrderScheduleModal,
} from '../emar/EmarModals';
import { OrderDetailModal } from '../emar/OrderDetailModal';
import { LyricErrorBoundary } from '../emar/LyricErrorBoundary';

type ChartTabId = 'overview' | 'stay' | 'medications' | 'vitals' | 'assessments' | 'notes';

const CHART_TABS: Array<{ id: ChartTabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview (Face Sheet)', icon: User },
  { id: 'stay', label: 'Room & Stay', icon: BedDouble },
  { id: 'medications', label: 'Medications (eMAR)', icon: Pill },
  { id: 'vitals', label: 'Vitals & PRN Follow-Ups', icon: HeartPulse },
  { id: 'assessments', label: 'Assessments & Care Plan', icon: ClipboardCheck },
  { id: 'notes', label: 'Notes & Documents', icon: FileText },
];

const BILLING_AND_ADMIN_ROLES = new Set([
  'platform_super_admin',
  'platform_impl',
  'corp_admin',
  'org_admin',
  'super_admin',
  'executive_director',
  'facility_admin',
  'billing',
  'corp_billing',
  'property_manager',
  'property',
]);

const FLOOR_CLINICAL_ROLES = new Set(['rn', 'lpn', 'med_tech', 'med_aide', 'qma', 'cna']);

export const ResidentChartView: React.FC = () => {
  const {
    scopedResidents,
    selectedResidentId,
    setSelectedResidentId,
    activeEhrTab,
    setActiveWorkspace,
    activeProperty,
    activePropertyId,
    stationsAndCarts,
    refreshStationsAndCarts,
    recordVitals,
    addClinicalNote,
    openTicketModal,
    getApiClientContext,
    locale,
    use24hClock,
    pushToast,
    activeStaff,
    t,
  } = useSymphony();
  const { profile: liveProfile, facilityId: liveFacilityId } = useLiveAuth();

  const effectiveRole = String(liveProfile?.platform_role || liveProfile?.active_role || '').trim().toLowerCase();
  const canViewBillingAndManage =
    BILLING_AND_ADMIN_ROLES.has(effectiveRole) && !FLOOR_CLINICAL_ROLES.has(effectiveRole);

  const initialTab: ChartTabId =
    activeEhrTab === 'emar'
      ? 'medications'
      : activeEhrTab === 'vitals'
        ? 'vitals'
        : activeEhrTab === 'notes'
          ? 'notes'
          : activeEhrTab === 'care-plan'
            ? 'assessments'
            : 'overview';

  const [tab, setTab] = useState<ChartTabId>(initialTab);
  const [quickOpen, setQuickOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);

  // Real DB resident state (loaded from GET /api/v1/residents/{id})
  const [liveResident, setLiveResident] = useState<ResidentRead | null>(null);
  const [loadingLive, setLoadingLive] = useState(false);
  const [hasPhoto, setHasPhoto] = useState(false);
  const [photoVersion, setPhotoVersion] = useState(0);
  const [photoBusy, setPhotoBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Inline Edit Profile state
  const [editing, setEditing] = useState(false);
  const [editPrefName, setEditPrefName] = useState('');
  const [editCodeStatus, setEditCodeStatus] = useState('');
  const [editCareTier, setEditCareTier] = useState('');
  const [editRpName, setEditRpName] = useState('');
  const [editRpPhone, setEditRpPhone] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [savingCart, setSavingCart] = useState(false);

  // Live medication orders scoped strictly to this resident (Active + Pending Review)
  const [liveOrders, setLiveOrders] = useState<MarBoardOrder[]>([]);
  const [pendingOrders, setPendingOrders] = useState<InboundPharmacyOrderRead[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [adminTarget, setAdminTarget] = useState<MarBoardOrder | null>(null);
  const [detailModalTarget, setDetailModalTarget] = useState<{ order: MarBoardOrder; residentName: string } | null>(null);
  const [scheduleEditorOrder, setScheduleEditorOrder] = useState<{ order: MarBoardOrder; residentName: string } | null>(null);
  const [reviewInbound, setReviewInbound] = useState<InboundPharmacyOrderRead | null>(null);

  // Medications sub-tab (Active / Discontinued / resident-scoped MAR History) within the Resident Chart
  const [medSubTab, setMedSubTab] = useState<'active' | 'discontinued' | 'history'>('active');

  const isChartOrderDiscontinued = (o: MarBoardOrder): boolean => {
    if (o.status === 'discontinued') return true;
    const parts = o.parts ?? [];
    return parts.length > 0 && parts.every((p) => p.status === 'discontinued');
  };
  const activeOrders = useMemo(() => liveOrders.filter((o) => !isChartOrderDiscontinued(o)), [liveOrders]);
  const discontinuedOrders = useMemo(() => liveOrders.filter((o) => isChartOrderDiscontinued(o)), [liveOrders]);

  // Vitals inline composer state
  const [bpSys, setBpSys] = useState('');
  const [bpDia, setBpDia] = useState('');
  const [hr, setHr] = useState('');
  const [spo2, setSpo2] = useState('');
  const [showVitalsForm, setShowVitalsForm] = useState(false);

  // Clinical Note composer state
  const [noteTitle, setNoteTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [showNoteForm, setShowNoteForm] = useState(false);

  const fallbackResident = useMemo(
    () => scopedResidents.find((r) => r.id === selectedResidentId) ?? scopedResidents[0],
    [scopedResidents, selectedResidentId]
  );

  const targetId = selectedResidentId || fallbackResident?.id || '';
  const isUuid = /^[0-9a-f-]{36}$/i.test(targetId);

  const loadLiveResident = useCallback(async () => {
    if (!isUuid) {
      setLiveResident(null);
      return;
    }
    setLoadingLive(true);
    try {
      const ctx = getApiClientContext();
      const headers: Record<string, string> = {};
      if (ctx.authToken) headers.Authorization = `Bearer ${ctx.authToken}`;
      const res = await fetch(`/api/v1/residents/${encodeURIComponent(targetId)}`, { headers });
      if (!res.ok) {
        setLiveResident(null);
        return;
      }
      const data = (await res.json()) as ResidentRead;
      setLiveResident(data);
      setHasPhoto(Boolean(data.has_photo));
      setEditPrefName(data.preferred_name ?? '');
      setEditCodeStatus(data.code_status ?? '');
      setEditCareTier(data.care_level_tier ?? '');
      setEditRpName(String(data.responsible_party?.name ?? ''));
      setEditRpPhone(String(data.responsible_party?.phone ?? ''));
    } catch {
      setLiveResident(null);
    } finally {
      setLoadingLive(false);
    }
  }, [getApiClientContext, isUuid, targetId]);

  const loadLiveOrders = useCallback(async () => {
    const facId = liveResident?.facility_id || activeProperty?.id || activePropertyId || liveFacilityId;
    if (!isUuid || !facId || facId === 'all') {
      setLiveOrders([]);
      return;
    }
    setLoadingOrders(true);
    try {
      const [res, pendRes] = await Promise.all([
        fetchEmarBoard(
          {
            facility_id: facId,
            resident_id: targetId,
            shift_window: 'all',
            local_hour: new Date().getHours(),
          },
          getApiClientContext()
        ),
        fetchReceiveMedsQueue(facId, getApiClientContext()).catch(() => ({
          data: [] as InboundPharmacyOrderRead[],
        })),
      ]);
      setLiveOrders((res.data.orders ?? []).filter((o) => o.resident_id === targetId));
      setPendingOrders((pendRes.data ?? []).filter((o) => o.resident_id === targetId));
    } catch {
      setLiveOrders([]);
      setPendingOrders([]);
    } finally {
      setLoadingOrders(false);
    }
  }, [activeProperty?.id, activePropertyId, getApiClientContext, isUuid, liveFacilityId, liveResident?.facility_id, targetId]);

  useEffect(() => {
    void loadLiveResident();
  }, [loadLiveResident]);

  useEffect(() => {
    if (tab === 'medications') void loadLiveOrders();
  }, [loadLiveOrders, tab]);

  const copyBadgeValue = (label: string, value: string) => {
    void navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedToken(value);
    pushToast({ title: `${label}: ${value}`, detail: t.censusHud.idCopiedToast, tone: 'indigo' });
    window.setTimeout(() => setCopiedToken((curr) => (curr === value ? null : curr)), 1800);
  };

  const handlePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !liveResident) return;
    if (!file.type.startsWith('image/') || file.size > 5 * 1024 * 1024) {
      pushToast({ title: t.medPass.photoUpload, detail: 'Please choose an image under 5 MB.', tone: 'amber' });
      return;
    }
    setPhotoBusy(true);
    try {
      await uploadResidentPhoto(liveResident.id, file, getApiClientContext());
      setHasPhoto(true);
      setPhotoVersion((v) => v + 1);
      pushToast({ title: t.medPass.photoSavedToast, detail: liveResident.mrn, tone: 'matcha' });
    } catch (err) {
      pushToast({ title: t.medPass.photoUpload, detail: formatFriendlyApiError(err), tone: 'coral' });
    } finally {
      setPhotoBusy(false);
    }
  };

  const handlePhotoRemove = async () => {
    if (!liveResident) return;
    setPhotoBusy(true);
    try {
      await deleteResidentPhoto(liveResident.id, getApiClientContext());
      setHasPhoto(false);
      setPhotoVersion((v) => v + 1);
      pushToast({ title: t.medPass.photoRemovedToast, detail: liveResident.mrn, tone: 'indigo' });
    } catch (err) {
      pushToast({ title: t.medPass.photoRemove, detail: formatFriendlyApiError(err), tone: 'coral' });
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveResident) return;
    setSavingEdit(true);
    try {
      const res = await updateCensusResident(
        liveResident.id,
        {
          preferred_name: editPrefName.trim() || null,
          code_status: editCodeStatus.trim() || null,
          care_level_tier: editCareTier.trim() || null,
          responsible_party: {
            ...(liveResident.responsible_party ?? {}),
            name: editRpName.trim() || undefined,
            phone: editRpPhone.trim() || undefined,
          },
        },
        getApiClientContext()
      );
      setLiveResident(res.data);
      setEditing(false);
      pushToast({ title: t.censusHud.profileSavedToast, detail: `${res.data.first_name} ${res.data.last_name}`, tone: 'matcha' });
    } catch (err) {
      pushToast({ title: 'Unable to save profile', detail: formatFriendlyApiError(err), tone: 'coral' });
    } finally {
      setSavingEdit(false);
    }
  };

  const allCarts = useMemo(
    () => [
      ...(stationsAndCarts?.stations.flatMap((s) => s.carts ?? []) ?? []),
      ...(stationsAndCarts?.unassigned_carts ?? []),
    ],
    [stationsAndCarts]
  );

  const handleAssignCart = async (nextCartId: string) => {
    if (!liveResident) return;
    setSavingCart(true);
    try {
      await assignResidentMedCart(liveResident.id, nextCartId || null, getApiClientContext());
      setLiveResident((prev) => (prev ? { ...prev, med_cart_id: nextCartId || null } : prev));
      void refreshStationsAndCarts();
      pushToast({ title: 'Med Cart Assignment Updated', detail: nextCartId ? 'Cart assigned' : 'Cleared cart assignment', tone: 'matcha' });
    } catch (err) {
      pushToast({ title: 'Unable to assign cart', detail: formatFriendlyApiError(err), tone: 'coral' });
    } finally {
      setSavingCart(false);
    }
  };

  const handleSaveVitals = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fallbackResident) return;
    const v = fallbackResident.vitals ?? {};
    recordVitals(fallbackResident.id, {
      systolic: Number(bpSys) || v.systolic,
      diastolic: Number(bpDia) || v.diastolic,
      heartRate: Number(hr) || v.heartRate,
      spo2: Number(spo2) || v.spo2,
    });
    setBpSys('');
    setBpDia('');
    setHr('');
    setSpo2('');
    setShowVitalsForm(false);
    pushToast({ title: 'Vitals Recorded', detail: displayName, tone: 'matcha' });
  };

  const handleAddNote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteBody.trim() || !fallbackResident) return;
    addClinicalNote(fallbackResident.id, {
      type: 'soap',
      title: noteTitle.trim() || 'Clinical Progress Note',
      content: noteBody.trim(),
    });
    setNoteTitle('');
    setNoteBody('');
    setShowNoteForm(false);
    pushToast({ title: 'Clinical Note Saved', detail: displayName, tone: 'matcha' });
  };

  // Derive strictly real DB-backed display fields (never hardcoded A. Mercer / Dr. R. Patel placeholders)
  const displayName = liveResident
    ? `${liveResident.first_name} ${liveResident.last_name}`.trim()
    : fallbackResident?.displayName || 'Loading resident…';
  const chartFacilityId =
    liveResident?.facility_id || activeProperty?.id || activePropertyId || liveFacilityId || '';
  const modalResidents = useMemo(
    () => (liveResident ? [liveResident] : []),
    [liveResident]
  );
  const residentRoomLookup = useMemo(() => {
    const map = new Map<string, string>();
    if (liveResident?.id && fallbackResident?.room) {
      map.set(liveResident.id, fallbackResident.room);
    }
    return map;
  }, [fallbackResident?.room, liveResident?.id]);
  const mrn = liveResident?.mrn || (isUuid ? targetId.slice(0, 8) : fallbackResident?.id || '—');
  const preferredName = liveResident?.preferred_name ?? null;
  const codeStatus = liveResident?.code_status || 'None recorded';
  const careTier = liveResident?.care_level_tier || 'None recorded';
  const allergiesEntries = liveResident ? Object.entries(liveResident.allergies ?? {}) : [];
  const diagnosisEntries = liveResident ? Object.entries(liveResident.diagnoses ?? {}) : [];
  const rpName = liveResident?.responsible_party?.name ? String(liveResident.responsible_party.name) : null;
  const rpRelation = liveResident?.responsible_party?.relation ? String(liveResident.responsible_party.relation) : null;
  const rpPhone = liveResident?.responsible_party?.phone ? String(liveResident.responsible_party.phone) : null;

  return (
    <LyricErrorBoundary
      fallback={
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-[var(--text-muted)]">
          Unable to render Assessments &amp; Notes for this resident.
        </div>
      }
    >
      <div className="h-full overflow-y-auto bg-[var(--bg-canvas)]">
      <div className="mx-auto max-w-6xl space-y-5 p-5 sm:p-6">
        {/* Top Breadcrumb + Searchable Resident Switcher + Quiet Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setActiveWorkspace('census')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--accent-primary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back
            </button>
            <SearchableResidentCombobox
              value={targetId}
              allLabel=""
              onChange={(nextId) => {
                if (nextId) setSelectedResidentId(nextId);
              }}
              options={(scopedResidents ?? []).map((r) => ({
                id: r.id,
                label: r.displayName,
                sublabel: `${r.room} · ${r.id}`,
                searchText: `${r.displayName} ${r.room} ${r.id}`,
              }))}
            />
            {loadingLive && <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--text-muted)]" />}
          </div>

          <div className="flex items-center gap-2">
            {/* + Quick Action */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setQuickOpen((o) => !o);
                  setActionsOpen(false);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                Quick Action
                <ChevronDown className="h-3.5 w-3.5 opacity-70" />
              </button>
              {quickOpen && (
                <div className="absolute right-0 top-full z-30 mt-1.5 w-48 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 shadow-xl text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setTab('vitals');
                      setShowVitalsForm(true);
                      setQuickOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <HeartPulse className="h-3.5 w-3.5 text-rose-400" />
                    Record Vitals
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTab('notes');
                      setShowNoteForm(true);
                      setQuickOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <FileText className="h-3.5 w-3.5 text-indigo-400" />
                    Log Clinical Note
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickOpen(false);
                      openTicketModal({
                        defaultModule: 'pharmacy',
                        linkedResidentId: targetId,
                        linkedRoom: fallbackResident?.room ?? '',
                        prefillTitle: `Pharmacy request: ${displayName} (${mrn})`,
                      });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <Flag className="h-3.5 w-3.5 text-amber-400" />
                    Flag Pharmacy
                  </button>
                </div>
              )}
            </div>

            {/* ⋯ Actions (role-gated to Admin / ED / Property roles) */}
            {canViewBillingAndManage && liveResident && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setActionsOpen((o) => !o);
                    setQuickOpen(false);
                  }}
                  className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  aria-label="More actions"
                >
                  <MoreHorizontal className="h-4 w-4" />
                  Actions
                </button>
                {actionsOpen && (
                  <div className="absolute right-0 top-full z-30 mt-1.5 w-48 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 shadow-xl text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setTab('overview');
                        setEditing(true);
                        setActionsOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                    >
                      <Edit3 className="h-3.5 w-3.5 text-indigo-300" />
                      {t.censusHud.editProfileBtn}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActionsOpen(false);
                        setTab('stay');
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                    >
                      <BedDouble className="h-3.5 w-3.5 text-emerald-300" />
                      Room &amp; Stay / Transfer
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActionsOpen(false);
                        setActiveWorkspace('census');
                        pushToast({
                          title: 'Open Census to Discharge / Move Out',
                          detail: `${displayName} (${mrn})`,
                          tone: 'amber',
                        });
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-amber-200 hover:bg-[var(--bg-subtle)] cursor-pointer"
                    >
                      <LogOut className="h-3.5 w-3.5 text-amber-300" />
                      {t.medPass.dischargeMoveOutBtn}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Pinned Calm Clinical Identity Header */}
        <header className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-4 min-w-0">
              <div className="flex shrink-0 flex-col items-center gap-1.5">
                <ResidentAvatar
                  residentId={liveResident?.id ?? targetId}
                  name={displayName}
                  hasPhoto={hasPhoto}
                  photoVersion={photoVersion}
                  size="xl"
                />
                {liveResident && (
                  <>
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
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-50"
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
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1 text-[var(--text-muted)] hover:text-rose-300 cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>

              <div className="space-y-1.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="font-serif text-2xl text-[var(--text-primary)] truncate">
                    {displayName}
                    {preferredName && (
                      <span className="ml-2 font-sans text-sm font-normal text-[var(--text-secondary)]">
                        “{preferredName}”
                      </span>
                    )}
                  </h1>
                  <button
                    type="button"
                    onClick={() => copyBadgeValue('MRN', mrn)}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)] hover:border-indigo-400/50 cursor-pointer"
                  >
                    {mrn}
                    {copiedToken === mrn ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3 opacity-60" />}
                  </button>
                  {liveResident?.external_pharmacy_id ? (
                    <button
                      type="button"
                      onClick={() => copyBadgeValue('PID-3', liveResident.external_pharmacy_id!)}
                      className="inline-flex items-center gap-1 rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[10.5px] text-indigo-200 hover:border-indigo-400/60 cursor-pointer"
                    >
                      <Link2 className="h-3 w-3" />
                      PID-3: {liveResident.external_pharmacy_id}
                      {copiedToken === liveResident.external_pharmacy_id ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3 opacity-60" />}
                    </button>
                  ) : liveResident ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                      <Link2 className="h-3 w-3" />
                      PID-3: Unlinked
                    </span>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-secondary)]">
                  <span>Status: <strong className="text-emerald-300">{liveResident?.status ?? 'active'}</strong></span>
                  <span>·</span>
                  <span>Care Tier: <strong className="text-[var(--text-primary)]">{careTier}</strong></span>
                  <span>·</span>
                  <span>Code Status: <strong className="text-[var(--text-primary)]">{codeStatus}</strong></span>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {allergiesEntries.length > 0 ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-rose-200">
                      <AlertTriangle className="h-3 w-3" />
                      Allergies: {allergiesEntries.map(([k, v]) => `${k}${v ? ` (${String(v)})` : ''}`).join(', ')}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] text-emerald-200">
                      <ShieldCheck className="h-3 w-3" />
                      No allergies recorded
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* 6 Clean Clinical-Workflow Tabs */}
          <div className="flex flex-wrap gap-1.5 border-t border-[var(--border-subtle)] pt-3">
            {CHART_TABS.map((tItem) => {
              const Icon = tItem.icon;
              const active = tab === tItem.id;
              return (
                <button
                  key={tItem.id}
                  type="button"
                  onClick={() => setTab(tItem.id)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                    active
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                      : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tItem.label}
                </button>
              );
            })}
          </div>
        </header>

        {/* TAB 1: Overview (Face Sheet) */}
        {tab === 'overview' && (
          <div className="space-y-4">
            <ResidentPulseAndRadar residentId={targetId} />

            {editing && liveResident ? (
              <form
                onSubmit={(e) => void handleSaveProfile(e)}
                className="rounded-2xl border border-[var(--accent-primary)]/40 bg-[var(--bg-card)] p-5 space-y-4 text-xs"
              >
                <div className="text-sm font-semibold text-[var(--text-primary)]">Edit Resident Profile</div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input type="text" value={editPrefName} onChange={(e) => setEditPrefName(e.target.value)} placeholder="Preferred name" className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-[var(--text-primary)]" />
                  <input type="text" value={editCodeStatus} onChange={(e) => setEditCodeStatus(e.target.value)} placeholder="Code status (e.g., Full Code, DNR)" className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-[var(--text-primary)]" />
                  <input type="text" value={editCareTier} onChange={(e) => setEditCareTier(e.target.value)} placeholder="Care level tier" className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-[var(--text-primary)]" />
                  <input type="text" value={editRpName} onChange={(e) => setEditRpName(e.target.value)} placeholder="Responsible party / POA name" className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-[var(--text-primary)]" />
                  <input type="text" value={editRpPhone} onChange={(e) => setEditRpPhone(e.target.value)} placeholder="Responsible party phone" className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-[var(--text-primary)]" />
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setEditing(false)} className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[var(--text-secondary)] cursor-pointer">
                    Cancel
                  </button>
                  <button type="submit" disabled={savingEdit} style={{ backgroundColor: 'var(--accent-primary)' }} className="rounded-lg px-4 py-1.5 font-semibold text-white cursor-pointer disabled:opacity-50">
                    {savingEdit ? 'Saving…' : 'Save Changes'}
                  </button>
                </div>
              </form>
            ) : null}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
                <h2 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                  <User className="h-4 w-4 text-[var(--accent-primary)]" />
                  Identity, Diagnoses &amp; Advance Directives
                </h2>
                <dl className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <dt className="text-[var(--text-muted)]">Legal Name</dt>
                    <dd className="font-medium text-[var(--text-primary)]">{displayName}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-muted)]">MRN / Chart ID</dt>
                    <dd className="font-mono text-[var(--text-primary)]">{mrn}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-muted)]">Date of Birth</dt>
                    <dd className="font-medium text-[var(--text-primary)]">
                      {liveResident?.date_of_birth ? formatClinicalDate(liveResident.date_of_birth, locale) : 'None recorded'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-muted)]">Code Status</dt>
                    <dd className="font-medium text-[var(--text-primary)]">{codeStatus}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-muted)]">Care Level Tier</dt>
                    <dd className="font-medium text-[var(--text-primary)]">{careTier}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-muted)]">Diagnoses</dt>
                    <dd className="font-medium text-[var(--text-primary)]">
                      <Stethoscope className="inline h-3 w-3 mr-1 text-[var(--text-muted)]" />
                      {diagnosisEntries.length > 0
                        ? diagnosisEntries.map(([k]) => k).join(', ')
                        : 'None recorded'}
                    </dd>
                  </div>
                </dl>
              </section>

              <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
                <h2 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  Responsible Party / Contacts
                </h2>
                <div className="space-y-2.5 text-xs">
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-indigo-300">
                      Responsible Party / POA
                    </div>
                    <div className="mt-0.5 text-[var(--text-primary)] font-medium">
                      {rpName ? `${rpName}${rpRelation ? ` · ${rpRelation}` : ''}` : 'None recorded'}
                    </div>
                    {rpPhone && <div className="font-mono text-[11px] text-[var(--text-secondary)]">{rpPhone}</div>}
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-amber-300">
                      Legal Guardian
                    </div>
                    <div className="mt-0.5 text-[var(--text-secondary)]">None recorded</div>
                  </div>
                </div>
              </section>
            </div>
          </div>
        )}

        {/* TAB 2: Room & Stay + Role-Gated Payer / Billing */}
        {tab === 'stay' && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3 text-xs">
              <h2 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                <BedDouble className="h-4 w-4 text-emerald-400" />
                Room, Stay &amp; Med Cart Assignment
              </h2>
              <dl className="grid grid-cols-2 gap-3">
                <div>
                  <dt className="text-[var(--text-muted)]">Admit Date</dt>
                  <dd className="font-medium text-[var(--text-primary)]">
                    {liveResident?.admitted_at ? formatClinicalDate(liveResident.admitted_at, locale) : 'None recorded'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[var(--text-muted)]">Status</dt>
                  <dd className="font-medium text-[var(--text-primary)]">{liveResident?.status ?? 'None recorded'}</dd>
                </div>
              </dl>
              <div className="space-y-1.5 pt-2 border-t border-[var(--border-subtle)]">
                <label className="block text-[11px] text-[var(--text-muted)]">Assigned Med Cart</label>
                <select
                  disabled={savingCart || !liveResident}
                  value={liveResident?.med_cart_id ?? ''}
                  onChange={(e) => void handleAssignCart(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                >
                  <option value="">Unassigned</option>
                  {allCarts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.code})
                    </option>
                  ))}
                </select>
              </div>
            </section>

            {/* Role-Gated Payer / Billing — hidden from clinical floor roles (rn, lpn, med_tech, cna) */}
            {canViewBillingAndManage && (
              <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3 text-xs">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Payer &amp; Billing (Admin / Billing Only)
                </h2>
                <dl className="grid grid-cols-2 gap-3">
                  <div>
                    <dt className="text-[var(--text-muted)]">Account #</dt>
                    <dd className="font-mono text-[var(--text-primary)]">{liveResident?.account_number || 'None recorded'}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-muted)]">Payer Type</dt>
                    <dd className="font-medium text-[var(--text-primary)]">{liveResident?.payer_type || 'None recorded'}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-muted)]">Monthly Rate</dt>
                    <dd className="font-mono font-semibold text-emerald-300">
                      {liveResident?.monthly_rate_cents
                        ? `$${Math.round(liveResident.monthly_rate_cents / 100).toLocaleString()}/mo`
                        : 'None recorded'}
                    </dd>
                  </div>
                </dl>
              </section>
            )}
          </div>
        )}

        {/* TAB 3: Medications (eMAR) — Active + Pending Review Orders */}
                {tab === 'medications' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  {medSubTab === 'history'
                    ? `MAR History · ${displayName}`
                    : `Active Medications (${activeOrders.length})`}
                </h2>
                {medSubTab !== 'history' && discontinuedOrders.length > 0 && (
                  <span className="rounded-full border border-[var(--accent-danger)]/40 bg-[var(--accent-danger-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-danger)]">
                    {discontinuedOrders.length} Discontinued
                  </span>
                )}
                {pendingOrders.length > 0 && (
                  <span className="rounded-full border border-[var(--accent-warm)]/40 bg-[var(--accent-warm-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-warm)]">
                    {pendingOrders.length} Pending Review
                  </span>
                )}
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    aria-pressed={medSubTab === 'active'}
                    onClick={() => setMedSubTab('active')}
                    className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] ${
                      medSubTab === 'active'
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    Active
                  </button>
                  <button
                    type="button"
                    aria-pressed={medSubTab === 'discontinued'}
                    onClick={() => setMedSubTab('discontinued')}
                    className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] ${
                      medSubTab === 'discontinued'
                        ? 'border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    Discontinued
                  </button>
                  <button
                    type="button"
                    aria-pressed={medSubTab === 'history'}
                    onClick={() => setMedSubTab('history')}
                    className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] ${
                      medSubTab === 'history'
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    MAR History
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveWorkspace('emar')}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
              >
                Open Full eMAR &amp; Monthly MAR →
              </button>
            </div>

            {/* Pending Review Orders — inline clinical review (no redirect) */}
            {pendingOrders.length > 0 && (
              <div className="rounded-2xl border border-[var(--accent-warm)]/30 bg-[var(--accent-warm-soft)] p-4 space-y-2">
                <div className="text-xs font-semibold text-[var(--accent-warm)]">
                  Pending Review Orders ({pendingOrders.length})
                </div>
                <div className="space-y-2">
                  {pendingOrders.map((po) => (
                    <div
                      key={po.id}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <div className="font-semibold text-[var(--text-primary)]">
                          {po.medication_name}{' '}
                          <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                            {po.strength} {po.dosage}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          {po.route} · {po.frequency} · {po.pharmacy_source}
                          {po.rx_number ? ` · Rx ${po.rx_number}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`inline-review-approve-${po.id}`}
                        onClick={() => setReviewInbound(po)}
                        className="rounded-lg border border-[var(--accent-warm)]/50 bg-[var(--bg-card)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-warm)] hover:border-[var(--accent-warm)] hover:bg-[var(--bg-subtle)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
                      >
                        Review &amp; Approve
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Active / Discontinued list OR resident-locked MAR History */}
            {medSubTab === 'history' ? (
              liveResident && chartFacilityId ? (
                <EmarReportsPanel
                  facilityId={chartFacilityId}
                  residents={modalResidents}
                  lockedResidentId={liveResident.id}
                  lockedResidentName={displayName}
                />
              ) : (
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-xs text-[var(--text-muted)]">
                  {loadingLive ? (
                    <>
                      <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" /> Loading resident
                      MAR history…
                    </>
                  ) : (
                    'MAR history is available once this resident has a charted record.'
                  )}
                </div>
              )
            ) : loadingOrders ? (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-xs text-[var(--text-muted)]">
                <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" /> Loading resident medications…
              </div>
            ) : medSubTab === 'discontinued' && discontinuedOrders.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-xs text-[var(--text-muted)]">
                No discontinued medication orders recorded for {displayName}.
              </div>
            ) : (
              (medSubTab === 'discontinued' ? discontinuedOrders : activeOrders).map((ord) => (
                <div
                  key={ord.order_id}
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                        <span>{ord.medication_name}</span>
                        <span className="font-mono text-xs text-[var(--text-secondary)]">{ord.strength} {ord.dosage}</span>
                        <span className="rounded bg-white/10 px-1.5 py-px font-mono text-[10px] uppercase text-slate-300">
                          {ord.status}
                        </span>
                        {medicationStatusBadge(ord) && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-200 ml-1">
                            <AlertTriangle className="h-3 w-3" />
                            {medicationStatusBadge(ord)!.label}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-[var(--text-secondary)]">
                        {ord.route} · {ord.frequency}
                        {ord.rx_number ? ` · Rx ${ord.rx_number}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-solid-cta
                      onClick={() => setAdminTarget(ord)}
                      style={{ backgroundColor: 'var(--accent-primary)' }}
                      className="rounded-xl px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                    >
                      Administer / Pass Med
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailModalTarget({ order: ord, residentName: displayName })}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-card)] cursor-pointer"
                    >
                      View Order
                    </button>
                    <button
                      type="button"
                      onClick={() => setScheduleEditorOrder({ order: ord, residentName: displayName })}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-card)] cursor-pointer"
                    >
                      Edit Schedule
                    </button>
                  </div>
                  <OrderCardFooterTabs orderId={ord.order_id} />
                </div>
              ))
            )}
          </div>
        )}


        {/* TAB 4: Vitals & PRN Follow-Ups */}
        {tab === 'vitals' && (
          <LyricErrorBoundary fallback={<div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-[var(--text-muted)]">Unable to render Vitals &amp; PRN Follow-Ups for this resident.</div>}>
            <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
                <Activity className="h-4 w-4 text-[var(--accent-primary)]" />
                Vitals &amp; PRN Follow-Ups
              </h2>
              <button
                type="button"
                onClick={() => setShowVitalsForm((v) => !v)}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Record Vitals
              </button>
            </div>
            {showVitalsForm && (
              <form
                onSubmit={handleSaveVitals}
                className="rounded-2xl border border-[var(--accent-primary)]/40 bg-[var(--bg-card)] p-4 grid grid-cols-2 gap-3 sm:grid-cols-5"
              >
                <input type="number" placeholder="BP Sys" value={bpSys} onChange={(e) => setBpSys(e.target.value)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]" />
                <input type="number" placeholder="BP Dia" value={bpDia} onChange={(e) => setBpDia(e.target.value)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]" />
                <input type="number" placeholder="HR (bpm)" value={hr} onChange={(e) => setHr(e.target.value)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]" />
                <input type="number" placeholder="SpO₂ (%)" value={spo2} onChange={(e) => setSpo2(e.target.value)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]" />
                <button type="submit" style={{ backgroundColor: 'var(--accent-primary)' }} className="rounded-lg px-3 py-2 text-xs font-semibold text-white cursor-pointer">
                  Save Vitals
                </button>
              </form>
            )}
            <ResidentPulseAndRadar residentId={targetId} />
            </div>
          </LyricErrorBoundary>
        )}

        {/* TAB 5: Assessments & Care Plan */}
        {tab === 'assessments' && (
          <LyricErrorBoundary fallback={<div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-[var(--text-muted)]">Unable to render Assessments &amp; Care Plan for this resident.</div>}>
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center space-y-2">
            <ClipboardCheck className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Assessments &amp; Care Plan · {displayName}
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              No completed Morse Fall, Katz ADL, or Care Plan goals recorded for this resident yet.
            </p>
          </div>
          </LyricErrorBoundary>
        )}

        {/* TAB 6: Notes & Documents */}
        {tab === 'notes' && (
          <LyricErrorBoundary fallback={<div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-[var(--text-muted)]">Unable to render Notes &amp; Documents for this resident.</div>}>
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Notes &amp; Documents ({fallbackResident?.notes?.length ?? 0})
                </h2>
              <button
                type="button"
                onClick={() => setShowNoteForm((v) => !v)}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Note
              </button>
            </div>
            {showNoteForm && (
              <form
                onSubmit={handleAddNote}
                className="rounded-2xl border border-[var(--accent-primary)]/40 bg-[var(--bg-card)] p-4 space-y-3"
              >
                <input type="text" value={noteTitle} onChange={(e) => setNoteTitle(e.target.value)} placeholder="Note title (e.g., Evening Shift Progress Note)" className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]" />
                <textarea rows={3} required value={noteBody} onChange={(e) => setNoteBody(e.target.value)} placeholder="Enter objective clinical observation or shift handoff note…" className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]" />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setShowNoteForm(false)} className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer">
                    Cancel
                  </button>
                  <button type="submit" style={{ backgroundColor: 'var(--accent-primary)' }} className="rounded-lg px-4 py-1.5 text-xs font-semibold text-white cursor-pointer">
                    Save Note
                  </button>
                </div>
              </form>
            )}
            {!fallbackResident || fallbackResident?.notes?.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-xs text-[var(--text-muted)]">
                No clinical notes recorded for {displayName} yet.
              </div>
            ) : (
              fallbackResident?.notes?.map((n) => (
                <article key={n.id} className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">{n.title}</div>
                    <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                      {formatClinicalDate(n.timestamp, locale)} · {formatClinicalTime(n.timestamp, locale, use24hClock)}
                    </div>
                  </div>
                  <div className="text-xs text-[var(--text-secondary)] whitespace-pre-wrap">{n.content}</div>
                </article>
              ))
            )}
          </div>
          </LyricErrorBoundary>
        )}
      </div>

      {/* Unified AdministerMedModal */}
      {adminTarget && (
        <ModalErrorBoundary onClose={() => setAdminTarget(null)} title="Unable to open Pass Med modal">
          <AdministerMedModal
            order={adminTarget}
            part={adminTarget.parts?.[0] ?? null}
            totalParts={adminTarget.parts?.length ?? 1}
            residentName={displayName}
            actorId={liveProfile?.id ?? null}
            actorName={liveProfile?.full_name || activeStaff.name}
            onClose={() => setAdminTarget(null)}
            onRecorded={(admin) => {
              const medName = adminTarget.medication_name;
              setAdminTarget(null);
              pushToast({
                title: 'Med Recorded',
                detail: `${medName} (${admin.status.toUpperCase()})`,
                tone: admin.status === 'held' ? 'amber' : 'matcha',
              });
              void loadLiveOrders();
            }}
          />
        </ModalErrorBoundary>
      )}
      {detailModalTarget && (
        <ModalErrorBoundary onClose={() => setDetailModalTarget(null)} title="Unable to open Order Details modal">
          <OrderDetailModal
            orderId={detailModalTarget.order.order_id}
            residentName={detailModalTarget.residentName}
            onClose={() => setDetailModalTarget(null)}
            onEditSchedule={() => {
              const { order, residentName } = detailModalTarget;
              setDetailModalTarget(null);
              setScheduleEditorOrder({ order, residentName });
            }}
            onUpdated={() => {
              void loadLiveOrders();
            }}
          />
        </ModalErrorBoundary>
      )}
      {/* Inline Pending Order Review (existing inbound/manual order review drawer) */}
      {reviewInbound && liveResident && (
        <LinkAndAcceptDrawer
          inbound={reviewInbound}
          residents={modalResidents}
          residentRoomLookup={residentRoomLookup}
          facilityId={chartFacilityId}
          actorId={liveProfile?.id ?? null}
          defaultResidentId={liveResident.id}
          onClose={() => setReviewInbound(null)}
          onAdmitResident={() => {
            const med = reviewInbound.medication_name;
            setReviewInbound(null);
            pushToast({
              title: 'Admit new resident',
              detail: `Use Full eMAR → Receive Meds to admit a resident and link ${med}.`,
              tone: 'indigo',
            });
          }}
          onAccepted={(createdOrder) => {
            setReviewInbound(null);
            setMedSubTab('active');
            pushToast({
              title: 'Order Approved',
              detail: `${createdOrder.medication_name} ${createdOrder.strength} moved to Active Medications`,
              tone: 'matcha',
            });
            void loadLiveOrders();
          }}
          onRejected={() => {
            const med = reviewInbound.medication_name;
            setReviewInbound(null);
            pushToast({
              title: 'Order Rejected',
              detail: `${med} rejected — pharmacy notified`,
              tone: 'coral',
            });
            void loadLiveOrders();
          }}
        />
      )}
      {scheduleEditorOrder && (
        <ModalErrorBoundary onClose={() => setScheduleEditorOrder(null)} title="Unable to open Schedule Editor">
          <OrderScheduleModal
            order={scheduleEditorOrder.order}
            residentName={scheduleEditorOrder.residentName}
            onClose={() => setScheduleEditorOrder(null)}
            onSaved={(updated) => {
              setScheduleEditorOrder(null);
              pushToast({
                title: 'Schedule Updated',
                detail: `${updated.medication_name} · Schedule saved to core_audit`,
                tone: 'matcha',
              });
              void loadLiveOrders();
            }}
          />
        </ModalErrorBoundary>
      )}
    </div>
    </LyricErrorBoundary>
  );
};
