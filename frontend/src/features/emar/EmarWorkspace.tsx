import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { OrderCardFooterTabs } from './OrderCardFooterTabs';
import { EmarReportsPanel } from './EmarReportsPanel';
import { SearchableResidentCombobox } from '../../components/SearchableResidentCombobox';
import { OrderDetailModal } from './OrderDetailModal';
import {
  Activity,
  AlertTriangle,
  ArrowUpDown,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Inbox,
  Info,
  Link2,
  Pill,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import {
  checkoutMedCart,
  fetchCensusResidents,
  fetchDuePrnFollowups,
  fetchEmarBoard,
  fetchReceiveMedsQueue,
  fetchRelatedMedications,
  fetchWings,
  formatFriendlyApiError,
  formatVitalsHoldRule,
  ingestReceiveMedOrder,
  recordEmarPrnFollowup,
  releaseMedCart,
  dedupeTimes,
  type DuePrnFollowupRead,
  type InboundPharmacyOrderRead,
  type MarBoardOrder,
  type MarBoardRead,
  type MedAdministrationRead,
  type MedicationOrderPartRead,
  type MedicationOrderRead,
  type PrnFollowupOutcome,
  type RelatedMedicationRead,
  type ResidentRead,
  type WingWithBeds,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';
import {
  cleanPartSublabel,
  formatClinicalPartBadge,
  LinkAndAcceptDrawer,
  ManualOrderModal,
  MedNdcDeaMicroBadges,
  OrderScheduleModal,
  QuickAdmitModal,
  TaperStepper,
} from './EmarModals';
import { LyricErrorBoundary } from './LyricErrorBoundary';

type EmarOrderFilter =
  | 'ALL'
  | 'due_now'
  | 'scheduled'
  | 'prn'
  | 'sliding_scale'
  | 'controlled'
  | 'held'
  | 'prn_followup'
  | 'related'
  | 'discontinued';

type EmarSortMode = 'due_time' | 'room_wing' | 'resident_name';

const VALID_ORDER_FILTERS = new Set<EmarOrderFilter>([
  'ALL',
  'due_now',
  'scheduled',
  'prn',
  'sliding_scale',
  'controlled',
  'held',
  'prn_followup',
  'related',
  'discontinued',
]);

const VALID_SORT_MODES = new Set<EmarSortMode>(['due_time', 'room_wing', 'resident_name']);

const SIMULATED_HL7_TEMPLATES = [
  {
    pharmacy_source: 'FrameworkLTC',
    hl7_message_type: 'OMP^O09',
    external_patient_id: 'FW-99412',
    patient_name_raw: 'Holloway, M.',
    medication_name: 'Tramadol HCl',
    ndc: '00093-0058-01',
    strength: '50 mg',
    dosage: '1 tablet',
    route: 'PO',
    frequency: 'twice daily',
    raw_sig: 'Take 1 tablet (50 mg) PO twice daily and 1 tablet PO q6h PRN breakthrough pain',
    structured_schedules: ['08:00', '20:00'],
    is_controlled: true,
    dea_schedule: 'C-IV',
  },
  {
    pharmacy_source: 'FrameworkLTC',
    hl7_message_type: 'RDE^O11',
    external_patient_id: 'SYNTH-0001',
    patient_name_raw: 'Vance, Eleanor',
    medication_name: 'Prednisone',
    ndc: '00054-0018-25',
    strength: '10 mg',
    dosage: '1-3 tablets',
    route: 'PO',
    frequency: 'daily',
    raw_sig:
      'Titration schedule: 30 mg daily days 1-5, 20 mg daily days 6-10, 10 mg daily days 11-15',
    structured_schedules: ['08:00'],
    is_controlled: false,
    dea_schedule: null,
  },
] as const;

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatShortTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function resolvePartLifecycle(part: MedicationOrderPartRead): 'active' | 'upcoming' | 'completed' {
  const today = todayIsoDate();
  if (part.status === 'completed' || part.status === 'discontinued') return 'completed';
  if (part.end_date && part.end_date < today) return 'completed';
  if (part.status === 'upcoming') return 'upcoming';
  if (part.start_date && part.start_date > today) return 'upcoming';
  return 'active';
}

function isDiscontinuedOrder(order: MarBoardOrder): boolean {
  if (order.status === 'discontinued') return true;
  const parts = order.parts ?? [];
  return parts.length > 0 && parts.every((p) => p.status === 'discontinued');
}

export function medicationStatusBadge(order: MarBoardOrder): { label: string; cls: string } | null {
  const today = new Date().toISOString().slice(0, 10);
  const sevenDaysLater = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const expiring = (order.parts ?? []).some(
    (p) =>
      p.end_date &&
      p.end_date >= today &&
      p.end_date <= sevenDaysLater &&
      (p.status === 'active' || p.status === 'upcoming')
  );
  if (expiring) {
    return { label: 'Expiring Soon', cls: 'border-amber-500/35 bg-amber-500/15 text-amber-300' };
  }
  return null;
}

function resolveOverallDateSpan(order: MarBoardOrder): { start: string | null; end: string | null } {
  const partStarts = (order.parts ?? []).map((p) => p.start_date).filter(Boolean) as string[];
  const partEnds = (order.parts ?? []).map((p) => p.end_date).filter(Boolean) as string[];
  const start = order.start_date ?? (partStarts.length > 0 ? [...partStarts].sort()[0] : null);
  const end =
    order.end_date ??
    (order.parts.length > 0 && partEnds.length === order.parts.length
      ? [...partEnds].sort()[partEnds.length - 1]
      : null);
  return { start, end };
}

function getEarliestScheduleKey(order: MarBoardOrder): string {
  const activePartTimes = (order.parts ?? [])
    .filter((p) => resolvePartLifecycle(p) === 'active')
    .flatMap((p) => p.scheduled_times ?? []);
  const allTimes = activePartTimes.length > 0 ? activePartTimes : order.schedules ?? [];
  if (allTimes.length > 0) {
    const sorted = [...allTimes].sort();
    return `0-${sorted[0]}`;
  }
  if (order.order_type === 'sliding_scale') return '1-sliding';
  if (order.order_type === 'prn') return '2-prn';
  return '3-other';
}

function readSavedEmarPrefs(userScopeId: string): {
  sortBy: EmarSortMode;
  orderFilter: EmarOrderFilter;
} {
  try {
    const raw = window.localStorage.getItem(`symphony:emar:prefs:${userScopeId}`);
    if (!raw) return { sortBy: 'due_time', orderFilter: 'ALL' };
    const parsed = JSON.parse(raw) as { sortBy?: string; orderFilter?: string };
    const sortBy = VALID_SORT_MODES.has(parsed.sortBy as EmarSortMode)
      ? (parsed.sortBy as EmarSortMode)
      : 'due_time';
    const orderFilter = VALID_ORDER_FILTERS.has(parsed.orderFilter as EmarOrderFilter)
      ? (parsed.orderFilter as EmarOrderFilter)
      : 'ALL';
    return { sortBy, orderFilter };
  } catch {
    return { sortBy: 'due_time', orderFilter: 'ALL' };
  }
}

function writeSavedEmarPrefs(
  userScopeId: string,
  prefs: { sortBy: EmarSortMode; orderFilter: EmarOrderFilter }
): void {
  try {
    window.localStorage.setItem(`symphony:emar:prefs:${userScopeId}`, JSON.stringify(prefs));
  } catch {
    // ignore storage quota / private mode failures
  }
}

export const EmarWorkspace: React.FC = () => {
  const {
    activeProperty,
    activePropertyId,
    isActivePropertyClinical,
    facilityShiftConfig,
    stationsAndCarts,
    refreshStationsAndCarts,
    selectedMedCartId,
    setSelectedMedCartId,
    selectedStationId,
    setSelectedStationId,
    activeStaff,
    setActiveWorkspace,
    openResidentChart,
    emarActiveTab: activeTab,
    setEmarActiveTab: setActiveTab,
    getApiClientContext,
    emarsTargetResidentId,
    setEmarsTargetResidentId,
    emarsSearchTerm,
    setEmarsSearchTerm,
    emarsScheduleOrderId,
    setEmarsScheduleOrderId,
    emarsPendingOrderId,
    setEmarsPendingOrderId,
    pushToast,
    t,
  } = useSymphony();
  const { profile: liveProfile, facilityId: liveFacilityId } = useLiveAuth();
  const eh = t.emarHub;

  // No hardcoded fallback facility: when no facility resolves, the workspace clears
  // its board and skips fetches instead of querying a seeded demo facility UUID.
  const resolvedFacilityId = useMemo<string | null>(() => {
    if (activePropertyId && activePropertyId !== 'all') return activePropertyId;
    if (activeProperty?.id) return activeProperty.id;
    if (liveFacilityId) return liveFacilityId;
    return null;
  }, [activeProperty?.id, activePropertyId, liveFacilityId]);

  const actorId = liveProfile?.id ?? null;
  const userScopeId = liveProfile?.id || activeStaff.id || 'default';

  const [board, setBoard] = useState<MarBoardRead | null>(null);
  const hasOverdue = useMemo(
    () =>
      (board?.orders ?? []).some((order) =>
        (order.parts ?? []).some((part) => part.due_bucket === 'overdue')
      ),
    [board?.orders]
  );
  const [inboundQueue, setInboundQueue] = useState<InboundPharmacyOrderRead[]>([]);
  const [recvTab, setRecvTab] = useState<'pending' | 'rejected'>('pending');
  const [rejectedQueue, setRejectedQueue] = useState<InboundPharmacyOrderRead[]>([]);
  const [recvResidentFilter, setRecvResidentFilter] = useState<string>('');
  const [recvCartFilter, setRecvCartFilter] = useState<string>('');
  const [recvStationFilter, setRecvStationFilter] = useState<string>('');
  const [recvRoomFilter, setRecvRoomFilter] = useState<string>('');
  const [recvControlledOnly, setRecvControlledOnly] = useState<boolean>(false);
  const [recvSortBy, setRecvSortBy] = useState<'received' | 'resident' | 'room' | 'cart'>('received');
  const [residents, setResidents] = useState<ResidentRead[]>([]);
  const [wings, setWings] = useState<WingWithBeds[]>([]);
  const [dataSource, setDataSource] = useState<'live' | 'fallback'>('live');
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters & nurse view preferences persisted per user.id
  const [selectedResidentFilter, setSelectedResidentFilter] = useState<string>('ALL');
  const [orderFilter, setOrderFilter] = useState<EmarOrderFilter>(
    () => readSavedEmarPrefs(userScopeId).orderFilter
  );
  const [sortBy, setSortBy] = useState<EmarSortMode>(
    () => readSavedEmarPrefs(userScopeId).sortBy
  );
  const [searchTerm, setSearchTerm] = useState<string>('');

  useEffect(() => {
    const saved = readSavedEmarPrefs(userScopeId);
    setSortBy(saved.sortBy);
    setOrderFilter(saved.orderFilter);
  }, [userScopeId]);

  useEffect(() => {
    writeSavedEmarPrefs(userScopeId, { sortBy, orderFilter });
  }, [userScopeId, sortBy, orderFilter]);

  // Related-medication links per resident (for the 'Related' filter + linked-Rx badges).
  const [relatedLinksByResident, setRelatedLinksByResident] = useState<
    Map<string, RelatedMedicationRead[]>
  >(new Map());

  useEffect(() => {
    const residentIds = [...new Set((board?.orders ?? []).map((o) => o.resident_id))];
    const ctx = getApiClientContext();
    if (!ctx?.authToken || residentIds.length === 0) return;
    let cancelled = false;
    Promise.all(
      residentIds.map((rid) =>
        fetchRelatedMedications(rid, ctx).then((r) => ({
          rid,
          links: r.source === 'live' ? (r.data ?? []) : [],
        }))
      )
    ).then((results) => {
      if (cancelled) return;
      const m = new Map<string, RelatedMedicationRead[]>();
      results.forEach(({ rid, links }) => m.set(rid, links));
      setRelatedLinksByResident(m);
    });
    return () => {
      cancelled = true;
    };
  }, [board?.orders, getApiClientContext]);

  const linkedOrderIds = useMemo(() => {
    const ids = new Set<string>();
    relatedLinksByResident.forEach((links) => {
      links.filter((l) => l.is_active).forEach((l) => {
        ids.add(l.primary_order_id);
        ids.add(l.related_order_id);
      });
    });
    return ids;
  }, [relatedLinksByResident]);

  // Active modals & drawers
  const [linkingInbound, setLinkingInbound] = useState<InboundPharmacyOrderRead | null>(null);
  const [quickAdmitModalOpen, setQuickAdmitModalOpen] = useState(false);
  const [quickAdmitNewResident, setQuickAdmitNewResident] = useState<ResidentRead | null>(null);
  const [isManualModalOpen, setIsManualModalOpen] = useState<boolean>(false);
  const [scheduleModalOpen, setScheduleModalOpen] = useState<boolean>(false);
  const [scheduleModalOrder, setScheduleModalOrder] = useState<MarBoardOrder | null>(null);
  const [scheduleModalResidentName, setScheduleModalResidentName] = useState<string>('');
  const [detailModalTarget, setDetailModalTarget] = useState<{
    order: MarBoardOrder;
    residentName: string;
  } | null>(null);
  const [simulatingHl7, setSimulatingHl7] = useState<boolean>(false);
  const [simCounter, setSimCounter] = useState<number>(0);

  // Session-tracked latest administration per partId (or orderId)
  const [sessionPartAdmins, setSessionPartAdmins] = useState<
    Record<string, MedAdministrationRead>
  >({});
  const [shiftWindow, setShiftWindow] = useState<string>('all');

  const configuredShifts = useMemo(
    () =>
      facilityShiftConfig?.shifts?.length
        ? facilityShiftConfig.shifts
        : [
            { code: 'DAY', name: 'Day', start_time: '06:00', end_time: '14:00', crosses_midnight: false, display_order: 1 },
            { code: 'EVENING', name: 'Evening', start_time: '14:00', end_time: '22:00', crosses_midnight: false, display_order: 2 },
            { code: 'NIGHT', name: 'Night', start_time: '22:00', end_time: '06:00', crosses_midnight: true, display_order: 3 },
          ],
    [facilityShiftConfig?.shifts]
  );
  const [duePrnFollowups, setDuePrnFollowups] = useState<DuePrnFollowupRead[]>([]);
  // Live clock that ticks every minute so overdue duration counters keep counting
  // up on overdue medication cards and overdue PRN effectiveness follow-ups.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 60_000);
    return () => clearInterval(id);
  }, []);
  const [prnFollowupNotes, setPrnFollowupNotes] = useState<Record<string, string>>({});
  const [prnFollowupOutcomes, setPrnFollowupOutcomes] = useState<Record<string, PrnFollowupOutcome>>({});
  const [prnFollowupScores, setPrnFollowupScores] = useState<Record<string, string>>({});
  const [savingFollowupId, setSavingFollowupId] = useState<string | null>(null);
  const [cartClaimBusy, setCartClaimBusy] = useState(false);

  const allFacilityCarts = useMemo(() => {
    if (!stationsAndCarts) return [];
    return [
      ...stationsAndCarts.stations.flatMap((s) => s.carts),
      ...stationsAndCarts.unassigned_carts,
    ];
  }, [stationsAndCarts]);

  const activeCartObj = useMemo(
    () => (selectedMedCartId ? allFacilityCarts.find((c) => c.id === selectedMedCartId) ?? null : null),
    [allFacilityCarts, selectedMedCartId]
  );

  const handleToggleCartClaim = async () => {
    if (!activeCartObj) return;
    setCartClaimBusy(true);
    try {
      const isHeldByMe =
        Boolean(liveProfile?.id) && activeCartObj.assigned_nurse_user_id === liveProfile?.id;
      if (isHeldByMe) {
        await releaseMedCart(activeCartObj.id, getApiClientContext());
        pushToast({
          title: 'Med Cart Released',
          detail: `${activeCartObj.name} is now available for handoff.`,
          tone: 'indigo',
        });
      } else {
        await checkoutMedCart(activeCartObj.id, getApiClientContext());
        pushToast({
          title: 'Med Cart Claimed for Shift',
          detail: `You are now checked out on ${activeCartObj.name}.`,
          tone: 'matcha',
        });
      }
      await refreshStationsAndCarts();
    } catch (err) {
      pushToast({
        title: 'Cart checkout failed',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setCartClaimBusy(false);
    }
  };

  const loadWorkspaceData = useCallback(async () => {
    if (!isActivePropertyClinical) {
      setLoading(false);
      return;
    }
    if (!resolvedFacilityId) {
      setBoard(null);
      setInboundQueue([]);
      setRejectedQueue([]);
      setDuePrnFollowups([]);
      setWings([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    const ctx = getApiClientContext();
    try {
      // Omit narrow single-building filter on residents so Link & Review always sees all active residents across the facility/org
      const [boardRes, inboundRes, orgResidentsRes, wingsRes, duePrnRes] = await Promise.all([
        fetchEmarBoard(
          {
            facility_id: resolvedFacilityId,
            med_cart_id: selectedMedCartId,
            station_id: selectedMedCartId ? null : selectedStationId,
            shift_window: 'all',
          },
          ctx
        ),
        fetchReceiveMedsQueue(resolvedFacilityId, ctx),
        fetchCensusResidents({}, ctx),
        fetchWings(resolvedFacilityId, ctx),
        fetchDuePrnFollowups(resolvedFacilityId, ctx).catch(() => ({ data: [] as DuePrnFollowupRead[] })),
      ]);
      const activeResidents = orgResidentsRes.data.filter(
        (r) => r.status !== 'discharged' && r.status !== 'archived'
      );
      setBoard(boardRes.data);
      setInboundQueue(inboundRes.data);
      setResidents(Array.isArray(orgResidentsRes.data) ? orgResidentsRes.data : activeResidents.length > 0 ? activeResidents : []);
      setWings(wingsRes.data);
      setDuePrnFollowups(duePrnRes.data ?? []);
      setDataSource(boardRes.source);
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setLoading(false);
    }
  }, [
    getApiClientContext,
    isActivePropertyClinical,
    resolvedFacilityId,
    selectedMedCartId,
    selectedStationId,
  ]);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  // Rejected inbound orders for the Receive Meds "Rejected" sub-tab.
  useEffect(() => {
    if (recvTab !== 'rejected' || !resolvedFacilityId) return;
    let cancelled = false;
    const ctx = getApiClientContext();
    if (!ctx?.authToken) return;
    void fetchReceiveMedsQueue(resolvedFacilityId, ctx, 'rejected').then((res) => {
      if (!cancelled) setRejectedQueue(res.data ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [getApiClientContext, resolvedFacilityId, recvTab]);

  const residentMap = useMemo(() => {
    const map = new Map<string, ResidentRead>();
    residents.forEach((r) => map.set(r.id, r));
    return map;
  }, [residents]);

  const bedLocationMap = useMemo(() => {
    const map = new Map<string, { wingName: string; roomLabel: string; sortKey: string }>();
    wings.forEach((wing) => {
      wing.beds.forEach((bed) => {
        const roomLabel = bed.bed_label ? `${bed.room_number}-${bed.bed_label}` : bed.room_number;
        map.set(bed.id, {
          wingName: wing.name,
          roomLabel,
          sortKey: `${wing.name.toLowerCase()}::${roomLabel.toLowerCase()}`,
        });
      });
    });
    return map;
  }, [wings]);

  // Fast residentId -> "Wing · Room" lookup for resident pickers in modals
  const residentRoomLookup = useMemo(() => {
    const map = new Map<string, string>();
    residents.forEach((r) => {
      if (!r.current_bed_id) return;
      const loc = bedLocationMap.get(r.current_bed_id);
      if (loc) {
        map.set(r.id, loc.roomLabel);
      }
    });
    return map;
  }, [bedLocationMap, residents]);

  const resolveResidentIdentity = useCallback(
    (residentId: string, mrn?: string | null) => {
      const found = residentMap.get(residentId);
      const resolvedMrn = mrn ?? found?.mrn ?? 'SYNTH';
      const legalName = found ? `${found.first_name} ${found.last_name}`.trim() : resolvedMrn;
      const preferred =
        found?.preferred_name &&
        found.preferred_name.trim() &&
        found.preferred_name.trim().toLowerCase() !== found.first_name.trim().toLowerCase()
          ? found.preferred_name.trim()
          : null;
      const formattedName = preferred ? `"${preferred}" ${legalName}` : legalName;
      const loc = found?.current_bed_id ? bedLocationMap.get(found.current_bed_id) ?? null : null;
      return {
        mrn: resolvedMrn,
        legalName,
        preferredName: preferred,
        formattedName,
        wingName: loc?.wingName ?? null,
        roomLabel: loc?.roomLabel ?? null,
        roomSortKey: loc?.sortKey ?? `zzz::${resolvedMrn.toLowerCase()}`,
        nameSortKey: (preferred ?? found?.last_name ?? legalName).toLowerCase(),
      };
    },
    [bedLocationMap, residentMap]
  );

  // Derived telemetry
  const telemetry = useMemo(() => {
    const orders = board?.orders ?? [];
    const dueNowCount = orders.filter((o) => o.last_status !== 'given').length;
    const heldOrdersCount = orders.filter((o) => o.last_status === 'held').length;
    const prnPendingCount = Object.values(sessionPartAdmins).filter(
      (a) => a.prn_followup_due_at && !a.prn_followup_at
    ).length;

    const givenOrders = orders.filter((o) => o.last_status === 'given').length;
    const attemptedOrders = orders.filter((o) => Boolean(o.last_status)).length;
    const onTimePct =
      attemptedOrders > 0 ? Math.round((givenOrders / attemptedOrders) * 100) : 100;

    return {
      onTimePct,
      dueNow: orders.length > 0 ? dueNowCount : (board?.summary.due_now ?? 0),
      holdsActive: Math.max(board?.summary.holds_active ?? 0, heldOrdersCount),
      prnFollowupsDue: Math.max(board?.summary.prn_followups_due ?? 0, prnPendingCount),
      receiveMedsPending: inboundQueue.length,
      controlledCount:
        board?.summary.controlled_count ?? orders.filter((o) => o.is_controlled).length,
    };
  }, [board, inboundQueue.length, sessionPartAdmins]);

  const toggleHudFilter = (target: EmarOrderFilter) => {
    setActiveTab('orders');
    setOrderFilter((prev) => (prev === target ? 'ALL' : target));
  };

  const boardResidents = useMemo(() => {
    const seen = new Map<
      string,
      {
        id: string;
        mrn: string;
        preferredName: string | null;
        legalName: string;
        formattedName: string;
        count: number;
      }
    >();
    (board?.orders ?? []).forEach((o) => {
      const existing = seen.get(o.resident_id);
      if (existing) {
        existing.count += 1;
      } else {
        const idInfo = resolveResidentIdentity(o.resident_id, o.resident_mrn);
        seen.set(o.resident_id, {
          id: o.resident_id,
          mrn: idInfo.mrn,
          preferredName: idInfo.preferredName,
          legalName: idInfo.legalName,
          formattedName: idInfo.formattedName,
          count: 1,
        });
      }
    });
    return Array.from(seen.values()).sort((a, b) => a.mrn.localeCompare(b.mrn));
  }, [board?.orders, resolveResidentIdentity]);

  const filteredOrders = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return (board?.orders ?? []).filter((o) => {
      const parts = o.parts ?? [];
      if (selectedResidentFilter !== 'ALL' && o.resident_id !== selectedResidentFilter) return false;
      if (orderFilter === 'due_now' && o.last_status === 'given') return false;
      if (
        orderFilter === 'scheduled' &&
        o.order_type !== 'scheduled' &&
        !parts.some((p) => p.part_type === 'scheduled' || p.part_type === 'titration')
      ) {
        return false;
      }
      if (
        orderFilter === 'prn' &&
        o.order_type !== 'prn' &&
        !parts.some((p) => p.part_type === 'prn')
      ) {
        return false;
      }
      if (
        orderFilter === 'sliding_scale' &&
        o.order_type !== 'sliding_scale' &&
        !parts.some((p) => p.part_type === 'sliding_scale')
      ) {
        return false;
      }
      if (orderFilter === 'controlled' && !o.is_controlled) return false;
      if (orderFilter === 'held' && o.last_status !== 'held') return false;
      if (orderFilter === 'prn_followup') {
        const hasPendingForOrder =
          Boolean(
            sessionPartAdmins[o.order_id]?.prn_followup_due_at &&
              !sessionPartAdmins[o.order_id]?.prn_followup_at
          ) ||
          parts.some((p) => {
            const adm = sessionPartAdmins[p.id] ?? p.last_administration;
            return Boolean(adm?.prn_followup_due_at && !adm?.prn_followup_at);
          });
        if (!hasPendingForOrder) return false;
      }
      if (orderFilter === 'related' && !linkedOrderIds.has(o.order_id)) return false;
      if (orderFilter === 'discontinued' && !isDiscontinuedOrder(o)) return false;
      if (shiftWindow !== 'all') {
        const allTimes = [
          ...(o.schedules ?? []),
          ...parts.flatMap((p) => p.scheduled_times ?? []),
        ];
        const buckets = parts.map((p) => p.due_bucket).filter(Boolean);
        const toMin = (tm: string): number | null => {
          const [h, m] = String(tm).split(':').map(Number);
          if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
          return h * 60 + m;
        };
        const matchesShift = (startStr: string, endStr: string, crossesMidnight: boolean) => {
          const sMin = toMin(startStr);
          const eMin = toMin(endStr);
          if (sMin === null || eMin === null) return true;
          const overnight = crossesMidnight || eMin <= sMin;
          return allTimes.some((tm) => {
            const slotMin = toMin(tm);
            if (slotMin === null) return false;
            return overnight ? slotMin >= sMin || slotMin < eMin : slotMin >= sMin && slotMin < eMin;
          });
        };
        if (shiftWindow === 'due_now') {
          if (!buckets.includes('due_now')) return false;
        } else if (shiftWindow === 'overdue') {
          if (!buckets.includes('overdue')) return false;
        } else {
          const matchedShift = configuredShifts.find(
            (s) => s.code.toLowerCase() === shiftWindow.toLowerCase()
          );
          if (matchedShift) {
            if (o.order_type !== 'prn' && !matchesShift(matchedShift.start_time, matchedShift.end_time, matchedShift.crosses_midnight)) {
              return false;
            }
          }
        }
      }
      if (q) {
        const idInfo = resolveResidentIdentity(o.resident_id, o.resident_mrn);
        const partsHay = parts
          .map((p) => `${p.part_label} ${p.part_instructions} ${p.dose}`)
          .join(' ');
        const hay = `${o.medication_name} ${o.strength} ${o.rx_number ?? ''} ${o.ndc ?? ''} ${idInfo.mrn} ${idInfo.formattedName} ${idInfo.roomLabel ?? ''} ${o.frequency} ${partsHay}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    board?.orders,
    orderFilter,
    resolveResidentIdentity,
    searchTerm,
    selectedResidentFilter,
    sessionPartAdmins,
    shiftWindow,
    configuredShifts,
  ]);

  const groupedByResident = useMemo(() => {
    const groups = new Map<
      string,
      {
        residentId: string;
        mrn: string;
        preferredName: string | null;
        legalName: string;
        formattedName: string;
        wingName: string | null;
        roomLabel: string | null;
        roomSortKey: string;
        nameSortKey: string;
        orders: MarBoardOrder[];
      }
    >();

    filteredOrders.forEach((o) => {
      const existing = groups.get(o.resident_id);
      if (existing) {
        existing.orders.push(o);
      } else {
        const idInfo = resolveResidentIdentity(o.resident_id, o.resident_mrn);
        groups.set(o.resident_id, {
          residentId: o.resident_id,
          mrn: idInfo.mrn,
          preferredName: idInfo.preferredName,
          legalName: idInfo.legalName,
          formattedName: idInfo.formattedName,
          wingName: idInfo.wingName,
          roomLabel: idInfo.roomLabel,
          roomSortKey: idInfo.roomSortKey,
          nameSortKey: idInfo.nameSortKey,
          orders: [o],
        });
      }
    });

    const list = Array.from(groups.values());
    list.forEach((g) => {
      g.orders.sort((a, b) => {
        if (sortBy === 'due_time') {
          return getEarliestScheduleKey(a).localeCompare(getEarliestScheduleKey(b));
        }
        return a.medication_name.localeCompare(b.medication_name);
      });
    });

    list.sort((a, b) => {
      if (sortBy === 'room_wing') return a.roomSortKey.localeCompare(b.roomSortKey);
      if (sortBy === 'resident_name') return a.nameSortKey.localeCompare(b.nameSortKey);
      const aKey = a.orders[0] ? getEarliestScheduleKey(a.orders[0]) : '9';
      const bKey = b.orders[0] ? getEarliestScheduleKey(b.orders[0]) : '9';
      const cmp = aKey.localeCompare(bKey);
      return cmp !== 0 ? cmp : a.mrn.localeCompare(b.mrn);
    });

    return list;
  }, [filteredOrders, resolveResidentIdentity, sortBy]);

  const handleSimulateHl7 = async () => {
    setSimulatingHl7(true);
    try {
      const tpl = SIMULATED_HL7_TEMPLATES[simCounter % SIMULATED_HL7_TEMPLATES.length];
      setSimCounter((c) => c + 1);
      const extOrderId = `FW-SIM-${Date.now().toString().slice(-5)}`;
      const res = await ingestReceiveMedOrder(
        {
          ...tpl,
          structured_schedules: [...tpl.structured_schedules],
          external_order_id: extOrderId,
          raw_hl7_payload: `MSH|^~\\&|FWPHARM|FWLTC|SYMPHONY|SYMPHONY|202612160930||${tpl.hl7_message_type}|${extOrderId}|P|2.3|||AL|NE`,
        },
        getApiClientContext()
      );
      pushToast({
        title: eh.simulatedHl7ToastTitle,
        detail:
          res.data.status === 'pending_review'
            ? eh.simulatedAutoMatchedDetail
            : eh.simulatedUnmatchedDetail,
        tone: res.data.status === 'pending_review' ? 'matcha' : 'amber',
      });
      await loadWorkspaceData();
    } catch (err) {
      pushToast({
        title: eh.actionFailedTitle,
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setSimulatingHl7(false);
    }
  };

  const handleDuePrnQuickSubmit = async (item: DuePrnFollowupRead) => {
    const note = (prnFollowupNotes[item.administration_id] ?? '').trim();
    if (!note) return;
    const outcome: PrnFollowupOutcome =
      prnFollowupOutcomes[item.administration_id] ?? 'effective';
    const rawScore = (prnFollowupScores[item.administration_id] ?? '').trim();
    const scoreNum = rawScore ? Number(rawScore) : null;
    setSavingFollowupId(item.administration_id);
    try {
      await recordEmarPrnFollowup(
        item.administration_id,
        {
          prn_followup_outcome: outcome,
          prn_followup_score:
            scoreNum !== null && Number.isFinite(scoreNum)
              ? Math.max(0, Math.min(10, Math.round(scoreNum)))
              : null,
          prn_followup_note: note,
          prn_followup_at: new Date().toISOString(),
        },
        getApiClientContext()
      );
      setDuePrnFollowups((prev) =>
        prev.filter((d) => d.administration_id !== item.administration_id)
      );
      setPrnFollowupNotes((prev) => ({ ...prev, [item.administration_id]: '' }));
      pushToast({
        title: eh.prnFollowupSavedToast,
        detail: `${item.resident_name} · ${item.medication_name} (${outcome.replace('_', ' ')})`,
        tone: 'matcha',
      });
    } catch (err) {
      pushToast({
        title: 'Failed to save PRN follow-up',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setSavingFollowupId(null);
    }
  };

  const handlePrnFollowupSubmit = async (trackingKey: string, admin: MedAdministrationRead) => {
    const note = (prnFollowupNotes[admin.id] ?? '').trim();
    if (!note) return;
    const outcome: PrnFollowupOutcome = prnFollowupOutcomes[admin.id] ?? 'effective';
    const rawScore = (prnFollowupScores[admin.id] ?? '').trim();
    const scoreNum = rawScore ? Number(rawScore) : null;
    setSavingFollowupId(admin.id);
    try {
      const res = await recordEmarPrnFollowup(
        admin.id,
        {
          prn_followup_outcome: outcome,
          prn_followup_score:
            scoreNum !== null && Number.isFinite(scoreNum)
              ? Math.max(0, Math.min(10, Math.round(scoreNum)))
              : null,
          prn_followup_note: note,
          prn_followup_at: new Date().toISOString(),
        },
        getApiClientContext()
      );
      setSessionPartAdmins((prev) => ({
        ...prev,
        [trackingKey]: res.data,
      }));
      setDuePrnFollowups((prev) => prev.filter((d) => d.administration_id !== admin.id));
      setPrnFollowupNotes((prev) => ({ ...prev, [admin.id]: '' }));
      pushToast({
        title: eh.prnFollowupSavedToast,
        detail: note,
        tone: 'matcha',
      });
      await loadWorkspaceData();
    } catch (err) {
      pushToast({
        title: eh.actionFailedTitle,
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setSavingFollowupId(null);
    }
  };

  const handleOpenScheduleEditor = (order: MarBoardOrder, residentName: string) => {
    setScheduleModalOrder(order);
    setScheduleModalResidentName(residentName);
    setScheduleModalOpen(true);
  };

  const handleScheduleSave = async (updated: MedicationOrderRead) => {
    pushToast({
      title: eh.orderScheduleSavedToast,
      detail: `${updated.medication_name} ${updated.strength}`,
      tone: 'matcha',
    });
    setScheduleModalOpen(false);
    setScheduleModalOrder(null);
    void loadWorkspaceData();
  };

  // Command Palette: jump to a resident on the eMAR board
  useEffect(() => {
    if (emarsTargetResidentId) {
      setSelectedResidentFilter(emarsTargetResidentId);
      setEmarsTargetResidentId(null);
    }
  }, [emarsTargetResidentId, setEmarsTargetResidentId, setSelectedResidentFilter]);

  // Command Palette: surface a medication by name on the board
  useEffect(() => {
    if (emarsSearchTerm && activeTab === 'orders') {
      setSearchTerm(emarsSearchTerm);
      setEmarsSearchTerm('');
    }
  }, [emarsSearchTerm, activeTab, setEmarsSearchTerm, setSearchTerm]);

  // Command Palette: open an order's schedule drawer
  useEffect(() => {
    if (!emarsScheduleOrderId || !board) return;
    const order = board.orders.find((o) => o.order_id === emarsScheduleOrderId);
    if (!order) return;
    const idInfo = resolveResidentIdentity(order.resident_id, order.resident_mrn);
    setSelectedResidentFilter(order.resident_id);
    handleOpenScheduleEditor(order, idInfo.formattedName);
    setEmarsScheduleOrderId(null);
  }, [emarsScheduleOrderId, board, handleOpenScheduleEditor, setEmarsScheduleOrderId, setSelectedResidentFilter]);

  // Command Palette: deep-link to an unreviewed / pending inbound order and open LinkAndAcceptDrawer
  useEffect(() => {
    if (!emarsPendingOrderId) return;
    if (activeTab !== 'receive-meds') {
      setActiveTab('receive-meds');
    }
    const match = inboundQueue.find((o) => o.id === emarsPendingOrderId);
    if (!match) return;
    setLinkingInbound(match);
    setEmarsPendingOrderId(null);
  }, [emarsPendingOrderId, inboundQueue, activeTab, setActiveTab, setEmarsPendingOrderId]);

  const statusBadge = (st?: string | null) => {
    switch (st) {
      case 'given':
        return {
          label: eh.statusGiven,
          cls: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
        };
      case 'held':
        return {
          label: eh.statusHold,
          cls: 'border-amber-500/35 bg-amber-500/15 text-amber-300',
        };
      case 'refused':
        return {
          label: eh.statusRefused,
          cls: 'border-rose-500/35 bg-rose-500/15 text-rose-300',
        };
      case 'missed':
        return {
          label: eh.statusMissed,
          cls: 'border-slate-500/35 bg-slate-500/15 text-slate-300',
        };
      default:
        return null;
    }
  };

  const partBadgeTextStyle = (partType: string): string => {
    switch (partType) {
      case 'prn':
        return 'text-sky-200';
      case 'titration':
        return 'text-violet-200';
      case 'sliding_scale':
        return 'text-amber-200';
      default:
        return 'text-indigo-200';
    }
  };

  // Strict clinical gate
  if (!isActivePropertyClinical) {
    return (
      <div className="mx-auto max-w-4xl p-8">
        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-8 text-center space-y-2">
          <Pill className="mx-auto h-7 w-7 text-[var(--text-muted)] opacity-60" />
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            {eh.nonClinicalTitle}
          </h2>
          <p className="text-[13px] text-[var(--text-secondary)] max-w-md mx-auto">
            {eh.nonClinicalSubtitle}
          </p>
        </div>
      </div>
    );
  }

  // Zero-facility / no active property: never run the med pass against a demo facility.
  if (!resolvedFacilityId) {
    return (
      <div className="mx-auto max-w-4xl p-8">
        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-8 text-center space-y-2">
          <Pill className="mx-auto h-7 w-7 text-[var(--text-muted)] opacity-60" />
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            No facility selected
          </h2>
          <p className="text-[13px] text-[var(--text-secondary)] max-w-md mx-auto">
            Select an assigned facility in the top switcher to open the Shift Med Pass.
          </p>
        </div>
      </div>
    );
  }

  const gaugeRadius = 15;
  const gaugeCircumference = 2 * Math.PI * gaugeRadius;
  const gaugeOffset = gaugeCircumference * (1 - telemetry.onTimePct / 100);
  const gaugeStrokeColor =
    telemetry.onTimePct >= 90 ? '#10B981' : telemetry.onTimePct >= 75 ? '#F59E0B' : '#F43F5E';

  return (
    <div className="mx-auto max-w-7xl px-5 py-6 sm:px-8 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)] flex items-center gap-2.5">
              <ClipboardCheck className="h-5 w-5 text-indigo-400" />
              {eh.title}
            </h1>
            {activeProperty && (
              <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[13px] font-medium text-[var(--text-secondary)]">
                {activeProperty.name}
              </span>
            )}
            {dataSource === 'fallback' && (
              <span className="rounded-full border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[13px] font-medium text-amber-300">
                {eh.offlinePreviewBadge}
              </span>
            )}
          </div>
          <p className="text-[13px] text-[var(--text-secondary)] max-w-2xl">{t.medPass.hubSubtitle}</p>
          <button
            type="button"
            onClick={() => setActiveWorkspace('today')}
            className="text-[13px] font-medium text-indigo-300 hover:text-indigo-200 underline underline-offset-4 cursor-pointer"
          >
            {t.medPass.passDueOnToday}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadWorkspaceData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[var(--bg-card)] px-3 py-2 text-[13px] font-medium text-[var(--text-secondary)] hover:text-white hover:border-white/20 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {eh.refreshBtn}
          </button>

          <button
            type="button"
            onClick={() => setIsManualModalOpen(true)}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-semibold text-white hover:opacity-90 transition cursor-pointer shadow-sm"
          >
            <Plus className="h-3.5 w-3.5" />
            {eh.manualOrderBtn}
          </button>
        </div>
      </div>

      {/* Interactive 6-Card HUD Telemetry Strip + On-Time Pass % Gauge */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {/* On-Time Pass % Gauge */}
        <button
          type="button"
          onClick={() => {
            setActiveTab('orders');
            setOrderFilter('ALL');
          }}
          className={`rounded-2xl border p-3.5 text-left transition cursor-pointer ${
            activeTab === 'orders' && orderFilter === 'ALL'
              ? 'border-emerald-400/45 bg-emerald-500/[0.06] ring-1 ring-emerald-400/40'
              : 'border-white/10 bg-[var(--bg-card)] hover:border-white/20'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--text-muted)] truncate">
                {eh.kpiOnTimePass}
              </div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-emerald-300">
                {telemetry.onTimePct}%
              </div>
              <div className="text-[13px] text-[var(--text-muted)] truncate">
                {eh.kpiOnTimePassSub}
              </div>
            </div>
            <svg className="h-10 w-10 shrink-0 -rotate-90" viewBox="0 0 38 38" aria-hidden="true">
              <circle
                cx="19"
                cy="19"
                r={gaugeRadius}
                fill="none"
                stroke="rgba(255,255,255,0.08)"
                strokeWidth="3.5"
              />
              <circle
                cx="19"
                cy="19"
                r={gaugeRadius}
                fill="none"
                stroke={gaugeStrokeColor}
                strokeWidth="3.5"
                strokeLinecap="round"
                strokeDasharray={gaugeCircumference}
                strokeDashoffset={gaugeOffset}
              />
            </svg>
          </div>
        </button>

        {/* Due Now */}
        <button
          type="button"
          onClick={() => toggleHudFilter('due_now')}
          aria-pressed={activeTab === 'orders' && orderFilter === 'due_now'}
          className={`rounded-2xl border p-3.5 text-left transition cursor-pointer ${
            activeTab === 'orders' && orderFilter === 'due_now'
              ? 'border-indigo-400/60 bg-indigo-500/[0.12] ring-2 ring-indigo-400/40'
              : 'border-white/10 bg-[var(--bg-card)] hover:border-indigo-400/40'
          }`}
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiDueNow}</span>
            <Clock className="h-3.5 w-3.5 text-indigo-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {telemetry.dueNow}
          </div>
          <div className="mt-0.5 text-[13px] text-[var(--text-muted)]">
            {activeTab === 'orders' && orderFilter === 'due_now'
              ? eh.hudFilterActiveHint
              : eh.hudFilterClickHint}
          </div>
        </button>

        {/* Active Holds */}
        <button
          type="button"
          onClick={() => toggleHudFilter('held')}
          aria-pressed={activeTab === 'orders' && orderFilter === 'held'}
          className={`rounded-2xl border p-3.5 text-left transition cursor-pointer ${
            activeTab === 'orders' && orderFilter === 'held'
              ? 'border-amber-400/60 bg-amber-500/[0.12] ring-2 ring-amber-400/40'
              : 'border-white/10 bg-[var(--bg-card)] hover:border-amber-400/40'
          }`}
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiActiveHolds}</span>
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-amber-300">
            {telemetry.holdsActive}
          </div>
          <div className="mt-0.5 text-[13px] text-[var(--text-muted)]">
            {activeTab === 'orders' && orderFilter === 'held'
              ? eh.hudFilterActiveHint
              : eh.hudFilterClickHint}
          </div>
        </button>

        {/* PRN Follow-Ups Due */}
        <button
          type="button"
          onClick={() => toggleHudFilter('prn_followup')}
          aria-pressed={activeTab === 'orders' && orderFilter === 'prn_followup'}
          className={`rounded-2xl border p-3.5 text-left transition cursor-pointer ${
            activeTab === 'orders' && orderFilter === 'prn_followup'
              ? 'border-sky-400/60 bg-sky-500/[0.12] ring-2 ring-sky-400/40'
              : 'border-white/10 bg-[var(--bg-card)] hover:border-sky-400/40'
          }`}
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiPrnFollowups}</span>
            <Activity className="h-3.5 w-3.5 text-sky-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-sky-300">
            {telemetry.prnFollowupsDue}
          </div>
          <div className="mt-0.5 text-[13px] text-[var(--text-muted)]">
            {activeTab === 'orders' && orderFilter === 'prn_followup'
              ? eh.hudFilterActiveHint
              : eh.hudFilterClickHint}
          </div>
        </button>

        {/* Receive Meds Pending */}
        <button
          type="button"
          onClick={() => setActiveTab('receive-meds')}
          aria-pressed={activeTab === 'receive-meds'}
          className={`rounded-2xl border p-3.5 text-left transition cursor-pointer ${
            activeTab === 'receive-meds'
              ? 'border-emerald-400/60 bg-emerald-500/[0.12] ring-2 ring-emerald-400/40'
              : 'border-white/10 bg-[var(--bg-card)] hover:border-emerald-400/40'
          }`}
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiReceiveMeds}</span>
            <Inbox className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-emerald-300">
            {telemetry.receiveMedsPending}
          </div>
          <div className="mt-0.5 text-[13px] text-[var(--text-muted)]">{eh.tabReceiveMeds}</div>
        </button>

        {/* Controlled (C-II–V) */}
        <button
          type="button"
          onClick={() => toggleHudFilter('controlled')}
          aria-pressed={activeTab === 'orders' && orderFilter === 'controlled'}
          className={`rounded-2xl border p-3.5 text-left transition cursor-pointer ${
            activeTab === 'orders' && orderFilter === 'controlled'
              ? 'border-rose-400/60 bg-rose-500/[0.12] ring-2 ring-rose-400/40'
              : 'border-white/10 bg-[var(--bg-card)] hover:border-rose-400/40'
          }`}
        >
          <div className="flex items-center justify-between text-[13px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiControlled}</span>
            <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-rose-300">
            {telemetry.controlledCount}
          </div>
          <div className="mt-0.5 text-[13px] text-[var(--text-muted)]">
            {activeTab === 'orders' && orderFilter === 'controlled'
              ? eh.hudFilterActiveHint
              : eh.hudFilterClickHint}
          </div>
        </button>
      </div>

      {/* Primary 2-Tab Switcher + Sort Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-[var(--bg-card)] p-1">
          <button
            type="button"
            onClick={() => setActiveTab('orders')}
            style={
              activeTab === 'orders'
                ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                : undefined
            }
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-[13px] font-semibold transition cursor-pointer ${
              activeTab === 'orders'
                ? ''
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ClipboardCheck className="h-3.5 w-3.5" />
            {t.medPass.hubTabOrders}
            <span className="rounded-full bg-black/20 px-1.5 py-0.5 text-[13px] tabular-nums">
              {board?.orders.length ?? 0}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('receive-meds')}
            style={
              activeTab === 'receive-meds'
                ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                : undefined
            }
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-[13px] font-semibold transition cursor-pointer ${
              activeTab === 'receive-meds'
                ? ''
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Inbox className="h-3.5 w-3.5" />
            {eh.tabReceiveMeds}
            {inboundQueue.length > 0 && (
              <span className="rounded-full bg-amber-500 border-amber-500 px-1.5 py-0.5 text-[13px] font-semibold tabular-nums text-white">
                {inboundQueue.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('mar-grid')}
            style={
              activeTab === 'mar-grid'
                ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                : undefined
            }
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-[13px] font-semibold transition cursor-pointer ${
              activeTab === 'mar-grid'
                ? ''
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Calendar className="h-3.5 w-3.5" />
            {t.medPass.hubTabMarGrid}
          </button>
        </div>

        {/* Saved Nurse View Sort Selector */}
        {activeTab === 'orders' && (
          <div className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-[var(--bg-card)] px-3 py-1.5 text-[13px]">
            <ArrowUpDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <label htmlFor="emar-sort-select" className="text-[13px] text-[var(--text-muted)]">
              {eh.sortByLabel}
            </label>
            <select
              id="emar-sort-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as EmarSortMode)}
              className="bg-transparent text-[13px] font-medium text-white focus:outline-none cursor-pointer"
            >
              <option value="due_time">
                {eh.sortDueTime}
              </option>
              <option value="room_wing">
                {eh.sortRoomWing}
              </option>
              <option value="resident_name">
                {eh.sortResidentName}
              </option>
            </select>
          </div>
        )}
      </div>

      {/* Calm Error Banner */}
      {errorMsg && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-[13px] text-rose-200 flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => void loadWorkspaceData()}
            className="text-[13px] font-semibold underline hover:text-white cursor-pointer"
          >
            {eh.retryBtn}
          </button>
        </div>
      )}

      {/* TAB 1: SHIFT MAR PASS BOARD */}
      {activeTab === 'orders' && (
        <div className="space-y-4">
          {/* Quiet Filter Bar */}
          <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={selectedResidentFilter}
                  onChange={(e) => setSelectedResidentFilter(e.target.value)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[13px] font-medium text-[var(--text-primary)] max-w-[260px]"
                  title="Filter by resident"
                >
                  <option value="ALL">{eh.allResidentsFilter}</option>
                  {boardResidents.map((res) => (
                    <option key={res.id} value={res.id}>
                      {res.preferredName ? `"${res.preferredName}" ` : ''}
                      {res.legalName !== res.mrn ? `${res.legalName} ` : ''}({res.mrn})
                    </option>
                  ))}
                </select>
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={eh.searchPlaceholder}
                  className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] pl-8 pr-3 py-1.5 text-[13px] text-white placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'ALL', label: eh.filterAllOrders },
                    { id: 'scheduled', label: eh.typeScheduled },
                    { id: 'prn', label: eh.typePrn },
                    { id: 'sliding_scale', label: eh.typeSlidingScale },
                    { id: 'controlled', label: eh.filterControlled },
                    { id: 'held', label: eh.filterHeld },
                    { id: 'prn_followup', label: eh.kpiPrnFollowups },
                    { id: 'related', label: 'Related' },
                    { id: 'discontinued', label: 'Discontinued' },
                  ] as const
                ).map((pill) => (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setOrderFilter(pill.id)}
                    className={`rounded-lg border px-2.5 py-1 text-[13px] font-medium transition cursor-pointer ${
                      orderFilter === pill.id
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}>
                  {pill.label}
                  </button>
                ))}
              </div>

              {(orderFilter !== 'ALL' || shiftWindow !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setOrderFilter('ALL');
                    setShiftWindow('all');
                  }}
                  className="text-[13px] font-medium text-indigo-300 hover:text-indigo-200 underline underline-offset-4 cursor-pointer"
                >
                  {eh.resetFilterBtn}
                </button>
              )}
            </div>

            {/* Dynamic Shift-Window Filter Bar (resolved from active FAC ID shift config) */}
            <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] pt-2.5">
              <span className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mr-1">
                Shift Window:
              </span>
              {[
                { id: 'all', label: 'All Shifts' },
                { id: 'due_now', label: 'Due Now' },
                { id: 'overdue', label: 'Late / Overdue' },
                ...configuredShifts.map((s) => ({
                  id: s.code.toLowerCase(),
                  label: `${s.name} (${s.start_time}–${s.end_time})`,
                })),
              ].map((win) => {
                const overdueUrgent = win.id === 'overdue' && hasOverdue;
                return (
                <button
                  key={win.id}
                  type="button"
                  onClick={() => setShiftWindow(win.id)}
                  data-status-signal={overdueUrgent ? 'true' : undefined}
                  className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition cursor-pointer ${
                    shiftWindow === win.id
                      ? win.id === 'overdue'
                        ? 'border-2 border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                        : 'border-[var(--accent-success)] bg-[var(--accent-success-soft)] text-[var(--accent-success)]'
                      : overdueUrgent
                        ? 'border-2 border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}>
                  {overdueUrgent && <AlertTriangle className="h-4 w-4" aria-hidden="true" />}
                  {win.label}
                </button>
                );
              })}

              {/* Active Med Cart Selector & Shift Claim Pill (Priority 3) */}
              {allFacilityCarts.length > 0 && (
                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                  <select
                    value={selectedMedCartId ?? (selectedStationId ? `station:${selectedStationId}` : '')}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) {
                        setSelectedMedCartId(null);
                        setSelectedStationId(null);
                      } else if (val.startsWith('station:')) {
                        setSelectedStationId(val.slice(8));
                        setSelectedMedCartId(null);
                      } else {
                        const cart = allFacilityCarts.find((c) => c.id === val);
                        setSelectedMedCartId(val);
                        setSelectedStationId(cart?.station_id ?? null);
                      }
                    }}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1 text-[13px] font-medium text-[var(--text-primary)]"
                    title="Filter Med Pass by Nursing Station or Med Cart"
                  >
                    <option value="">All Carts &amp; Stations</option>
                    {stationsAndCarts?.stations.map((st) => {
                      const activeCarts = st.carts.filter((c) => c.resident_count > 0);
                      const emptyCarts = st.carts.filter((c) => c.resident_count === 0);
                      return (
                        <optgroup key={st.id} label={`${st.name} (${st.care_level})`}>
                          {st.carts.length >= 2 && (
                            <option value={`station:${st.id}`}>All of {st.name}</option>
                          )}
                          {[...activeCarts, ...emptyCarts].map((c) => (
                            <option key={c.id} value={c.id}>
                              ↳ {c.name} ({c.resident_count} res)
                            </option>
                          ))}
                        </optgroup>
                      );
                    })}
                    {stationsAndCarts?.unassigned_carts
                      .slice()
                      .sort((a, b) => (a.resident_count === 0 ? 1 : 0) - (b.resident_count === 0 ? 1 : 0))
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.resident_count} res)
                        </option>
                      ))}
                  </select>

                  {activeCartObj && (
                    <button
                      type="button"
                      disabled={cartClaimBusy}
                      onClick={() => void handleToggleCartClaim()}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[13px] font-semibold transition cursor-pointer ${
                        activeCartObj.assigned_nurse_user_id === liveProfile?.id
                          ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                          : 'border-sky-400/50 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
                      }`}
                      title={
                        activeCartObj.assigned_nurse_name
                          ? `Currently held by ${activeCartObj.assigned_nurse_name}`
                          : 'Claim this med cart for your current shift'
                      }
                    >
                      {cartClaimBusy
                        ? 'Updating…'
                        : activeCartObj.assigned_nurse_user_id === liveProfile?.id
                          ? `Release Cart (${activeCartObj.assigned_nurse_name ?? 'You'})`
                          : activeCartObj.assigned_nurse_name
                            ? `Take Over Cart (Held by ${activeCartObj.assigned_nurse_name})`
                            : 'Claim Cart for Shift'}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Due / Overdue PRN Effectiveness Follow-Ups Banner */}
            {duePrnFollowups.length > 0 && (
              <div className="rounded-xl border border-amber-400/35 bg-amber-500/[0.07] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-amber-200">
                    <Clock className="h-3.5 w-3.5 text-amber-300" />
                    PRN Effectiveness Follow-Ups Due ({duePrnFollowups.length})
                  </span>
                </div>
                <div className="space-y-2">
                  {duePrnFollowups.map((item) => (
                    <div
                      key={item.administration_id}
                      className="flex flex-col gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 p-2.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-0.5 text-[13px]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-white">{item.resident_name}</span>
                          {item.resident_mrn && (
                            <span className="font-mono text-[13px] text-[var(--text-muted)]">
                              {item.resident_mrn}
                            </span>
                          )}
                          <span className="text-indigo-200 font-medium">{item.medication_name}</span>
                          {item.is_overdue ? (
                            <span
                              data-status-signal="true"
                              className="inline-flex items-center gap-1 rounded-full border-2 border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-2.5 py-1 text-[13px] font-semibold text-[var(--accent-danger)]"
                            >
                              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                              Overdue {item.overdue_minutes + tick}m
                            </span>
                          ) : (
                            <span className="rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[13px] font-semibold text-amber-200">
                              Due Now
                            </span>
                          )}
                        </div>
                        <div className="text-[13px] text-[var(--text-secondary)]">
                          Reason: {item.prn_reason ?? 'PRN'}
                          {item.prn_baseline_score !== null && item.prn_baseline_score !== undefined
                            ? ` · Baseline ${item.prn_baseline_score}/10`
                            : ''}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          value={prnFollowupOutcomes[item.administration_id] ?? 'effective'}
                          onChange={(e) =>
                            setPrnFollowupOutcomes((prev) => ({
                              ...prev,
                              [item.administration_id]: e.target.value as PrnFollowupOutcome,
                            }))
                          }
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 text-[13px] text-[var(--text-primary)]"
                        >
                          <option value="effective">Effective</option>
                          <option value="partially_effective">Partially Effective</option>
                          <option value="ineffective">Ineffective</option>
                        </select>
                        <input
                          type="number"
                          min={0}
                          max={10}
                          value={prnFollowupScores[item.administration_id] ?? ''}
                          onChange={(e) =>
                            setPrnFollowupScores((prev) => ({
                              ...prev,
                              [item.administration_id]: e.target.value,
                            }))
                          }
                          placeholder="Score"
                          className="w-16 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 text-[13px] tabular-nums text-[var(--text-primary)]"
                        />
                        <input
                          type="text"
                          value={prnFollowupNotes[item.administration_id] ?? ''}
                          onChange={(e) =>
                            setPrnFollowupNotes((prev) => ({
                              ...prev,
                              [item.administration_id]: e.target.value,
                            }))
                          }
                          placeholder="Follow-up note..."
                          className="w-40 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1 text-[13px] text-[var(--text-primary)]"
                        />
                        <button
                          type="button"
                          disabled={
                            savingFollowupId === item.administration_id ||
                            !(prnFollowupNotes[item.administration_id] ?? '').trim()
                          }
                          onClick={() => void handleDuePrnQuickSubmit(item)}
                          className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[13px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
                        >
                          Complete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Resident-Grouped Parent Prescriptions + Plain Clinical Schedule Rows */}
          {loading ? (
            <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-8 text-center text-[13px] text-[var(--text-muted)]">
              {eh.loadingBoard}
            </div>
          ) : groupedByResident.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-10 text-center space-y-2.5">
              <Pill className="mx-auto h-6 w-6 text-[var(--text-muted)] opacity-60" />
              <p className="text-sm font-medium text-white">{eh.emptyOrdersTitle}</p>
              <p className="text-[13px] text-[var(--text-secondary)]">{eh.emptyOrdersSubtitle}</p>
              {orderFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setOrderFilter('ALL')}
                  className="mt-1 inline-flex items-center rounded-xl border border-indigo-400/40 bg-indigo-500/15 px-3 py-1.5 text-[13px] font-medium text-indigo-200 hover:bg-indigo-500/25 cursor-pointer"
                >
                  {eh.resetFilterBtn}
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              {groupedByResident.map((group) => (
                <section
                  key={group.residentId}
                  className="rounded-2xl border border-white/10 bg-[var(--bg-card)] overflow-visible"
                >
                  {/* Resident Group Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-2xl border-b border-white/[0.07] bg-white/[0.02] px-5 py-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => openResidentChart(group.residentId)}
                        className="text-sm font-semibold text-white hover:text-indigo-200 hover:underline flex items-center gap-1.5 cursor-pointer text-left"
                        title={`Open Face Sheet for ${group.legalName}`}
                      >
                        {group.preferredName ? (
                          <>
                            <span className="text-amber-200">
                              &ldquo;{group.preferredName}&rdquo;
                            </span>
                            <span>{group.legalName}</span>
                          </>
                        ) : (
                          <span>{group.legalName}</span>
                        )}
                      </button>
                      <span className="text-[var(--text-muted)]">·</span>
                      <span className="rounded-md border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[13px] font-semibold text-indigo-200">
                        {group.mrn}
                      </span>
                      {group.roomLabel && (
                        <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[13px] text-[var(--text-secondary)]">
                          {group.wingName ? `${group.wingName} · ` : ''}
                          {group.roomLabel}
                        </span>
                      )}
                    </div>
                    <span className="text-[13px] tabular-nums text-[var(--text-muted)]">
                      {group.orders.length} {eh.ordersCountSuffix}
                    </span>
                  </div>

                  {/* Parent Prescriptions (visually groups split/titration siblings sharing rx_number) */}
                  <div className="divide-y divide-white/[0.08]">
                    {(() => {
                      const rxCounts = new Map<string, number>();
                      for (const ord of group.orders) {
                        const k = (ord.rx_number ?? '').trim();
                        if (k) rxCounts.set(k, (rxCounts.get(k) ?? 0) + 1);
                      }
                      const groupedOrders: Array<{ groupKey: string | null; rxLabel: string | null; orders: typeof group.orders }> = [];
                      const groupIndexByKey = new Map<string, number>();
                      for (const o of group.orders) {
                        const parentId = (o as unknown as { parent_order_id?: string | null }).parent_order_id?.trim() ?? '';
                        const rk = (o.rx_number ?? '').trim();
                        const gk = parentId || (rk && (rxCounts.get(rk) ?? 0) > 1 ? `rx:${rk}` : '');
                        if (gk && groupIndexByKey.has(gk)) {
                          groupedOrders[groupIndexByKey.get(gk)!].orders.push(o);
                        } else if (gk) {
                          groupIndexByKey.set(gk, groupedOrders.length);
                          groupedOrders.push({ groupKey: gk, rxLabel: rk || parentId, orders: [o] });
                        } else {
                          groupedOrders.push({ groupKey: null, rxLabel: null, orders: [o] });
                        }
                      }
                      return groupedOrders.map((oGroup, ogIdx) => {
                        const isCohesiveSplit = Boolean(oGroup.groupKey && oGroup.orders.length > 1);
                        const renderOrderCard = (order: (typeof group.orders)[number]) => {
                      const overallDates = resolveOverallDateSpan(order);
                      const orderResidentName = resolveResidentIdentity(
                        order.resident_id,
                        order.resident_mrn
                      ).formattedName;
                      const hasParts = order.parts && order.parts.length > 0;
                      const displayParts: Array<{
                        part: MedicationOrderPartRead | null;
                        key: string;
                        tq1Sequence: number;
                        rawLabel: string;
                        partType: string;
                        dose: string;
                        frequency: string;
                        times: string[];
                        instructions: string;
                        startDate?: string | null;
                        endDate?: string | null;
                        lifecycle: 'active' | 'upcoming' | 'completed';
                        lastAdmin: MedAdministrationRead | null;
                      }> = hasParts
                        ? order.parts.map((p) => {
                            const lastAdmin =
                              sessionPartAdmins[p.id] ?? p.last_administration ?? null;
                            return {
                              part: p,
                              key: p.id,
                              tq1Sequence: p.tq1_sequence || p.part_number,
                              rawLabel: p.part_label,
                              partType: p.part_type,
                              dose: p.dose,
                              frequency: p.frequency,
                              times: dedupeTimes(p.scheduled_times ?? []),
                              instructions: p.part_instructions,
                              startDate: p.start_date,
                              endDate: p.end_date,
                              lifecycle: resolvePartLifecycle(p),
                              lastAdmin,
                            };
                          })
                        : [
                            {
                              part: null,
                              key: order.order_id,
                              tq1Sequence: 1,
                              rawLabel: '',
                              partType: order.order_type,
                              dose: order.dosage,
                              frequency: order.frequency,
                              times: dedupeTimes(order.schedules ?? []),
                              instructions: `${order.dosage} · ${order.route} · ${order.frequency}`,
                              startDate: overallDates.start,
                              endDate: overallDates.end,
                              lifecycle: 'active',
                              lastAdmin: sessionPartAdmins[order.order_id] ?? null,
                            },
                          ];

                      return (
                        <div
                          key={order.order_id}
                          className="p-4 sm:px-5 space-y-3"
                        >
                          {/* Parent Rx Header */}
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-sm font-semibold text-white">
                                {order.medication_name}{' '}
                                <span className="font-normal tabular-nums text-[var(--text-secondary)]">
                                  · {order.strength} · {order.route}
                                </span>
                              </h3>
                              {order.rx_number && (
                                <span className="font-mono text-[13px] text-[var(--text-muted)]">
                                  Rx {order.rx_number}
                                </span>
                              )}
                              <MedNdcDeaMicroBadges
                                medicationName={order.medication_name}
                                ndc={order.ndc}
                                route={order.route}
                                orderSource={order.order_source}
                                isControlled={order.is_controlled}
                                deaSchedule={order.dea_schedule}
                              />
                              {order.is_stat && (
                                <span className="inline-flex items-center gap-1 text-[13px] font-semibold text-rose-200">
                                  <AlertTriangle className="h-3 w-3" />
                                  STAT
                                </span>
                              )}
                              {order.timing_mode === 'liberal' && (
                                <span className="font-mono text-[13px] font-semibold text-emerald-200">
                                  Liberal ±{order.liberal_window_after_min ?? order.liberal_window_before_min ?? 120}m
                                </span>
                              )}
                              {order.timing_mode === 'strict_time_critical' && (
                                <span className="font-mono text-[13px] font-semibold text-rose-200">
                                  Time-Critical ±{order.liberal_window_after_min ?? order.liberal_window_before_min ?? 30}m
                                </span>
                              )}
                              {order.vitals_hold_rule && (
                                <span className="inline-flex items-center gap-1 text-[13px] font-medium text-amber-200">
                                  <AlertTriangle className="h-3 w-3" />
                                  {formatVitalsHoldRule(order.vitals_hold_rule)}
                                </span>
                              )}
                              {linkedOrderIds.has(order.order_id) && (
                                <span className="inline-flex items-center gap-1 text-[13px] font-medium text-indigo-200">
                                  <Link2 className="h-3 w-3" />
                                  Related
                                </span>
                              )}
                              {medicationStatusBadge(order) && (
                                <span className="inline-flex items-center gap-1 text-[13px] font-medium text-amber-200">
                                  <AlertTriangle className="h-3 w-3" />
                                  {medicationStatusBadge(order)!.label}
                                </span>
                              )}
                            </div>

                            {(overallDates.start || overallDates.end) && (
                              <span className="inline-flex items-center gap-1 text-[13px] tabular-nums text-[var(--text-muted)]">
                                <Calendar className="h-3 w-3" />
                                {formatShortDate(overallDates.start)} →{' '}
                                {overallDates.end
                                  ? formatShortDate(overallDates.end)
                                  : eh.ongoingDateLabel}
                              </span>
                            )}
                          </div>

                          {/* Independent Plain-Clinical Schedule / Step Rows */}
                          <div className="space-y-2 pl-0 sm:pl-3 border-l-0 sm:border-l sm:border-white/10">
                            {displayParts.map((row) => {
                              const clinicalBadge = formatClinicalPartBadge(
                                row.partType,
                                row.tq1Sequence,
                                displayParts.length,
                                {
                                  schedulePrefix: eh.schedulePrefix,
                                  stepOfTemplate: eh.stepOfTemplate,
                                  routineShort: eh.partTypeRoutineShort,
                                  prnShort: eh.typePrn,
                                  slidingScaleShort: eh.typeSlidingScale,
                                }
                              );
                              const subLabel = cleanPartSublabel(row.rawLabel);
                              const isFuture = row.lifecycle === 'upcoming';
                              const isCompleted = row.lifecycle === 'completed';
                              const effectiveLastStatus =
                                row.lastAdmin?.status ??
                                (!hasParts || displayParts.length === 1
                                  ? order.last_status
                                  : null);
                              const effectiveLastAt =
                                row.lastAdmin?.administered_at ??
                                (!hasParts || displayParts.length === 1
                                  ? order.last_administered_at
                                  : null);
                              const latestBadge = statusBadge(effectiveLastStatus);
                              const needsPrnFollowup = Boolean(
                                row.lastAdmin &&
                                  row.lastAdmin.prn_followup_due_at &&
                                  !row.lastAdmin.prn_followup_at
                              );

                              return (
                                <div
                                  key={row.key}
                                  className={`rounded-xl border p-3.5 space-y-2.5 transition ${
                                    row.part?.due_bucket === 'overdue'
                                      ? 'border-2 border-[var(--accent-danger)] bg-[var(--accent-danger-soft)]/25'
                                      : isFuture || isCompleted
                                      ? 'border-white/[0.06] bg-white/[0.015] opacity-75'
                                      : 'border-white/10 bg-white/[0.025] hover:border-white/20'
                                  }`}
                                >
                                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                    <div className="min-w-0 space-y-1.5">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span
                                          className={`text-[13px] font-semibold ${partBadgeTextStyle(
                                            row.partType
                                          )}`}
                                        >
                                          {clinicalBadge}
                                        </span>
                                        {row.part?.due_bucket === 'due_now' && (
                                          <span className="rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[13px] font-semibold text-emerald-200">
                                            Due
                                          </span>
                                        )}
                                        {row.part?.due_bucket === 'overdue' && (
                                          <span
                                            data-status-signal="true"
                                            className="inline-flex items-center gap-1 rounded-full border-2 border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-2.5 py-1 text-[13px] font-semibold text-[var(--accent-danger)]"
                                          >
                                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                                            Late / Overdue
                                          </span>
                                        )}
                                        {subLabel && (
                                          <span className="text-[13px] font-semibold text-white">
                                            {subLabel}
                                          </span>
                                        )}
                                        <span className="text-[13px] tabular-nums text-[var(--text-secondary)]">
                                          {row.dose} · {row.frequency}
                                        </span>
                                        {row.times.length > 0 ? (
                                          <span className="inline-flex flex-wrap items-center gap-1">
                                            {row.times.map((slot) => (
                                              <span
                                                key={slot}
                                                className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[13px] tabular-nums text-[var(--text-primary)]"
                                              >
                                                {slot}
                                              </span>
                                            ))}
                                          </span>
                                        ) : (
                                          <span className="rounded border border-sky-400/30 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[13px] font-semibold text-sky-200">
                                            {row.partType === 'sliding_scale' ||
                                            /insulin/i.test(order.medication_name)
                                              ? 'AC Meals · BG Check'
                                              : row.partType === 'prn'
                                                ? 'PRN · As Needed'
                                                : row.frequency || 'Scheduled'}
                                          </span>
                                        )}
                                        {/* Clinical / Lab Hold badge — non-vital holds on this part */}
                                        {(row.part as any)?.hold_rules && (row.part as any).hold_rules.length > 0 && (
                                          <span className="inline-flex items-center gap-1 text-[13px] font-medium text-amber-200">
                                            <AlertTriangle className="h-3 w-3" />
                                            Clinical / Lab Hold
                                          </span>
                                        )}
                                      </div>

                                      {/* Part-Specific Instructions */}
                                      <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
                                        {row.instructions}
                                      </p>

                                      {/* Part Start -> End Date Range */}
                                      {(row.startDate || row.endDate) && (
                                        <div className="flex flex-wrap items-center gap-2 text-[13px] tabular-nums text-[var(--text-muted)]">
                                          <span>
                                            {formatShortDate(row.startDate)} →{' '}
                                            {row.endDate
                                              ? formatShortDate(row.endDate)
                                              : eh.ongoingDateLabel}
                                          </span>
                                          {isFuture && row.startDate && (
                                            <span className="text-[13px] font-medium text-indigo-200">
                                              {eh.startsOnPrefix.replace(
                                                '{date}',
                                                formatShortDate(row.startDate)
                                              )}
                                            </span>
                                          )}
                                          {isCompleted && (
                                            <span className="text-[13px] font-medium text-emerald-300">
                                              {eh.partCompletedBadge}
                                            </span>
                                          )}
                                        </div>
                                      )}
                                      {row.partType === 'titration' && (
                                        <div className="mt-2">
                                          <TaperStepper
                                            part={{
                                              start_date: row.startDate ?? undefined,
                                              end_date: row.endDate ?? undefined,
                                              part_instructions: row.instructions,
                                              dose: row.dose,
                                            }}
                                            partIndex={
                                              displayParts.filter(
                                                (p) => p.partType === 'titration'
                                              ).findIndex((p) => p.key === row.key)
                                            }
                                            totalParts={
                                              displayParts.filter(
                                                (p) => p.partType === 'titration'
                                              ).length
                                            }
                                          />
                                        </div>
                                      )}
                                    </div>

                                    {/* Per-Part Status & Administer Action */}
                                    <div className="flex shrink-0 flex-wrap items-center gap-2.5 sm:justify-end">
                                      {latestBadge && (
                                        <div className="text-right">
                                          <span
                                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[13px] font-medium ${latestBadge.cls}`}
                                          >
                                            {latestBadge.label}
                                          </span>
                                          {effectiveLastAt && (
                                            <div className="mt-0.5 text-[13px] tabular-nums text-[var(--text-muted)]">
                                              {formatShortTime(effectiveLastAt)}
                                            </div>
                                          )}
                                        </div>
                                      )}

                                      {isFuture ? (
                                        <span className="text-[13px] font-medium text-[var(--text-muted)]">
                                          {row.startDate
                                            ? eh.startsOnPrefix.replace(
                                                '{date}',
                                                formatShortDate(row.startDate)
                                              )
                                            : eh.partUpcomingBadge}
                                        </span>
                                      ) : isCompleted ? (
                                        <span className="text-[13px] font-medium text-emerald-300">
                                          {eh.partCompletedBadge}
                                        </span>
                                      ) : row.partType === 'prn' ||
                                        row.part?.due_bucket === 'due_now' ||
                                        row.part?.due_bucket === 'overdue' ? (
                                        <span className="text-[13px] font-medium text-[var(--text-muted)]">
                                          Administer on Med Pass Today
                                        </span>
                                      ) : (
                                        <span className="text-[13px] font-medium text-[var(--text-muted)]">
                                          Scheduled · Pass in Today
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  {/* Inline PRN Effectiveness Follow-Up */}
                                  {needsPrnFollowup && row.lastAdmin && (
                                    <div className="rounded-xl border border-sky-500/30 bg-sky-500/[0.07] p-3 space-y-2">
                                      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                                        <span className="font-semibold text-sky-200 flex items-center gap-1.5">
                                          <Activity className="h-3.5 w-3.5 text-sky-400" />
                                          {eh.prnFollowupDueBanner}
                                        </span>
                                        <span className="text-[13px] tabular-nums text-sky-200/80">
                                          {row.lastAdmin.dose_given} · {row.lastAdmin.prn_reason}
                                        </span>
                                      </div>
                                      <div className="flex flex-col gap-2 sm:flex-row">
                                        <input
                                          type="text"
                                          value={prnFollowupNotes[row.lastAdmin.id] ?? ''}
                                          onChange={(e) =>
                                            setPrnFollowupNotes((prev) => ({
                                              ...prev,
                                              [row.lastAdmin!.id]: e.target.value,
                                            }))
                                          }
                                          placeholder={eh.prnFollowupNotePlaceholder}
                                          className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                                        />
                                        <button
                                          type="button"
                                          disabled={
                                            savingFollowupId === row.lastAdmin.id ||
                                            !(prnFollowupNotes[row.lastAdmin.id] ?? '').trim()
                                          }
                                          onClick={() =>
                                            void handlePrnFollowupSubmit(row.key, row.lastAdmin!)
                                          }
                                          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-1.5 text-[13px] font-semibold text-white hover:bg-sky-500 transition cursor-pointer disabled:opacity-50"
                                        >
                                          <Send className="h-3.5 w-3.5" />
                                          {eh.signOffPrnFollowupBtn}
                                        </button>
                                      </div>
                                    </div>
                                  )}

                                  {row.lastAdmin && row.lastAdmin.prn_followup_at && (
                                    <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] px-3 py-2 text-[13px] text-emerald-200 flex items-center justify-between gap-2">
                                      <span>
                                        <strong>{eh.prnFollowupDoneLabel}:</strong>{' '}
                                        {row.lastAdmin.prn_followup_note}
                                      </span>
                                      <span className="tabular-nums text-emerald-300/80">
                                        {formatShortTime(row.lastAdmin.prn_followup_at)}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>

                          {/* 3-Tab Medication Card Footer: Admin History · Change Log · Technical / HL7 */}
                          <OrderCardFooterTabs orderId={order.order_id} />
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                setDetailModalTarget({ order, residentName: orderResidentName })
                              }
                              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/30 bg-indigo-500/10 px-2.5 py-1 text-[13px] font-medium text-indigo-200 hover:border-indigo-400/50 hover:bg-indigo-500/20 transition cursor-pointer"
                            >
                              <ClipboardCheck className="h-3.5 w-3.5" />
                              View Details
                            </button>
                          </div>
                        </div>
                      );
                        };
                        if (isCohesiveSplit) {
                          return (
                            <div
                              key={oGroup.groupKey ?? `split-${ogIdx}`}
                              className="mx-3 my-3 overflow-hidden rounded-xl border border-indigo-400/30 bg-indigo-500/[0.03] divide-y divide-indigo-400/15"
                            >
                              <div className="flex items-center justify-between gap-2 bg-indigo-500/10 px-4 py-2 text-[13px] font-medium text-indigo-200">
                                <span className="inline-flex items-center gap-1.5">
                                  <Link2 className="h-3.5 w-3.5 shrink-0" />
                                  Linked Split / Titration Prescription
                                  {oGroup.rxLabel ? ` · Rx ${oGroup.rxLabel}` : ''}
                                </span>
                                <span className="rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 text-[13px] font-semibold">
                                  {oGroup.orders.length} linked orders
                                </span>
                              </div>
                              {oGroup.orders.map((order) => renderOrderCard(order))}
                            </div>
                          );
                        }
                        return renderOrderCard(oGroup.orders[0]);
                      });
                    })()}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: MAR HISTORY GRID & MEDICATION REPORTS */}
      {activeTab === 'mar-grid' && (
        <EmarReportsPanel facilityId={resolvedFacilityId} residents={residents} />
      )}

      {/* TAB 2: RECEIVE MEDS STAGING QUEUE */}
      {activeTab === 'receive-meds' && (
        <div className="space-y-4">
          {/* Plain-Language Staging Guardrail Banner */}
          <div className="flex items-start gap-3 rounded-2xl border border-amber-400/25 bg-amber-500/[0.06] px-4 py-3.5 text-[13px] text-amber-100">
            <Info className="h-4 w-4 text-amber-300 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-semibold text-amber-200">{eh.receiveMedsHeaderTitle}</div>
              <p className="text-amber-100/85">{eh.receiveMedsStagingBanner}</p>
              </div>
            </div>

            {/* Pending / Rejected sub-tabs */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-[var(--bg-card)] p-1">
            <button
              type="button"
              onClick={() => setRecvTab('pending')}
              className={`rounded-lg px-3 py-1.5 text-[13px] font-medium transition cursor-pointer ${
                recvTab === 'pending'
                  ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                  : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Pending ({inboundQueue.length})
            </button>
            <button
              type="button"
              onClick={() => setRecvTab('rejected')}
              className={`rounded-lg px-3 py-1.5 text-[13px] font-medium transition cursor-pointer ${
                recvTab === 'rejected'
                  ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                  : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Rejected ({rejectedQueue.length})
            </button>
          </div>

          {loading ? (
            <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-8 text-center text-[13px] text-[var(--text-muted)]">
              {eh.loadingQueue}
            </div>
          ) : recvTab === 'rejected' ? (
            <div className="space-y-3">
              {rejectedQueue.length === 0 ? (
                <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-10 text-center space-y-2">
                  <CheckCircle2 className="mx-auto h-6 w-6 text-emerald-400 opacity-80" />
                  <p className="text-sm font-medium text-white">No rejected orders</p>
                  <p className="text-[13px] text-[var(--text-secondary)]">
                    Rejected inbound orders appear here with their rejection reason, reviewing nurse, and timestamp.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {rejectedQueue
                    .slice()
                    .sort((a, b) => String(b.reviewed_at ?? b.created_at).localeCompare(String(a.reviewed_at ?? a.created_at)))
                    .map((item) => {
                      return (
                        <div
                          key={item.id}
                          className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4 sm:p-5 space-y-3 overflow-visible"
                        >
                          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                            <div className="min-w-0 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="rounded-full border border-rose-500/35 bg-rose-500/15 px-2.5 py-0.5 text-[13px] font-semibold text-rose-200">
                                  {eh.badgeRejected ?? 'Rejected'}
                                </span>
                                <span className="text-[13px] text-[var(--text-secondary)]">
                                  {item.pharmacy_source}
                                </span>
                              </div>
                              <h3 className="text-sm font-semibold text-white">
                                {item.medication_name}{' '}
                                <span className="font-normal tabular-nums text-[var(--text-secondary)]">
                                  {item.strength} · {item.dosage} · {item.route} · {item.frequency}
                                </span>
                              </h3>
                              {item.rx_number && (
                                <span className="font-mono text-[13px] text-[var(--text-muted)]">
                                  Rx {item.rx_number}
                                </span>
                              )}
                              <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
                                {item.raw_sig}
                              </p>
                              {item.matched_resident_name && (
                                <div className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)]">
                                  <span>{item.matched_resident_name}</span>
                                  {item.matched_resident_mrn && <span>· {item.matched_resident_mrn}</span>}
                                </div>
                              )}
                              <div className="flex items-center gap-3 text-[13px] text-[var(--text-muted)]">
                                <span>
                                  <span className="font-semibold text-[var(--text-primary)]">Rejected:</span>{' '}
                                  {item.rejection_reason ?? 'No reason recorded'}
                                </span>
                                <span>
                                  {item.reviewed_by_name && (
                                    <>
                                      by <span className="font-medium text-[var(--text-primary)]">{item.reviewed_by_name}</span>
                                    </>
                                  )}
                                  {item.reviewed_at && (
                                    <>
                                      ·{' '}
                                      <span className="font-mono text-[var(--text-secondary)]">
                                        {new Date(item.reviewed_at).toLocaleString()}
                                      </span>
                                    </>
                                  )}
                                </span>
                              </div>
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setLinkingInbound(item)}
                                disabled={true}
                                aria-label="Rejected order"
                                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-[13px] font-medium text-rose-200 hover:bg-rose-500/20 transition cursor-not-allowed"
                              >
                                <X className="h-3.5 w-3.5" />
                                {eh.reviewAndRejectBtn ?? 'Rejected'}
                              </button>
                            </div>
                          {/* Collapsed Technical / HL7 Details */}
                          <details className="text-[13px] text-[var(--text-muted)] pt-1 border-t border-white/[0.05]">
                            <summary className="cursor-pointer select-none hover:text-[var(--text-secondary)] w-fit">
                              {eh.technicalDetailsToggle}
                            </summary>
                            <div className="mt-1.5 rounded-lg border border-white/[0.06] bg-white/[0.015] px-3 py-2 font-mono text-[13px] space-y-0.5 break-all">
                              <div>
                                HL7 Type: {item.hl7_message_type} · External Order: {item.external_order_id}
                              </div>
                              <div>
                                PID-3 (External Patient ID): {item.external_patient_id}
                                {item.matched_resident_mrn ? ` · MRN: ${item.matched_resident_mrn}` : ''}
                              </div>
                              {item.raw_hl7_payload && <div className="opacity-75">{item.raw_hl7_payload}</div>}
                            </div>
                          </details>
                        </div>
                      );
                    })}

            </div>
              )}
            </div>
          ) : inboundQueue.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-10 text-center space-y-2">
              <CheckCircle2 className="mx-auto h-6 w-6 text-emerald-400 opacity-80" />
              <p className="text-sm font-medium text-white">{eh.emptyQueueTitle}</p>
              <p className="text-[13px] text-[var(--text-secondary)]">{eh.emptyQueueSubtitle}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Compact Receive Meds Filter & Sort Bar */}
              <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/10 bg-[var(--bg-card)] px-3.5 py-2.5 text-[13px]">
                <SearchableResidentCombobox
                  value={recvResidentFilter}
                  onChange={setRecvResidentFilter}
                  allLabel="All Residents"
                  options={residents.map((r) => ({
                    id: r.id,
                    label: `${r.first_name} ${r.last_name}`.trim(),
                    sublabel: r.mrn ?? undefined,
                    searchText: `${r.first_name} ${r.last_name} ${r.preferred_name ?? ''} ${r.mrn ?? ''}`,
                  }))}
                />
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[13px] text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={recvControlledOnly}
                    onChange={(e) => setRecvControlledOnly(e.target.checked)}
                    className="h-3.5 w-3.5 accent-rose-500"
                  />
                  Controlled only
                </label>
                <select
                  value={recvStationFilter}
                  onChange={(e) => setRecvStationFilter(e.target.value)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[13px] text-[var(--text-primary)]"
                  aria-label="Filter by nursing station"
                >
                  <option value="">All Stations</option>
                  {(stationsAndCarts?.stations ?? []).map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
                <select
                  value={recvCartFilter}
                  onChange={(e) => setRecvCartFilter(e.target.value)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[13px] text-[var(--text-primary)]"
                  aria-label="Filter by med cart"
                >
                  <option value="">All Med Carts</option>
                  {allFacilityCarts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={recvRoomFilter}
                  onChange={(e) => setRecvRoomFilter(e.target.value)}
                  placeholder="Room…"
                  className="w-24 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[13px] text-[var(--text-primary)] placeholder-slate-500"
                />
                <select
                  value={recvSortBy}
                  onChange={(e) => setRecvSortBy(e.target.value as 'received' | 'resident' | 'room' | 'cart')}
                  className="ml-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[13px] text-[var(--text-primary)]"
                  aria-label="Sort pending orders"
                >
                  <option value="received">Sort: Received / Urgency</option>
                  <option value="resident">Sort: Resident</option>
                  <option value="room">Sort: Room</option>
                  <option value="cart">Sort: Med Cart</option>
                </select>
              </div>
              {inboundQueue
                .filter((item) => {
                  const resObj = item.resident_id ? residentMap.get(item.resident_id) : null;
                  if (recvResidentFilter && item.resident_id !== recvResidentFilter) return false;
                  if (recvControlledOnly && !item.is_controlled) return false;
                  if (recvCartFilter && resObj?.med_cart_id !== recvCartFilter) return false;
                  if (recvStationFilter) {
                    const st = stationsAndCarts?.stations.find((s) => s.id === recvStationFilter);
                    const stCartIds = new Set((st?.carts ?? []).map((c) => c.id));
                    if (!resObj?.med_cart_id || !stCartIds.has(resObj.med_cart_id)) return false;
                  }
                  if (recvRoomFilter.trim()) {
                    const q = recvRoomFilter.trim().toLowerCase();
                    const resolvedRoom =
                      item.matched_room_label ??
                      (resObj ? resolveResidentIdentity(resObj.id, resObj.mrn).roomLabel : null) ??
                      '';
                    if (!resolvedRoom.toLowerCase().includes(q)) return false;
                  }
                  return true;
                })
                .slice()
                .sort((a, b) => {
                  const resA = a.resident_id ? residentMap.get(a.resident_id) : null;
                  const resB = b.resident_id ? residentMap.get(b.resident_id) : null;
                  if (recvSortBy === 'resident') {
                    return String(a.patient_name_raw ?? '').localeCompare(String(b.patient_name_raw ?? ''));
                  }
                  if (recvSortBy === 'room') {
                    const rmA =
                      a.matched_room_label ??
                      (resA ? resolveResidentIdentity(resA.id, resA.mrn).roomLabel : null) ??
                      '';
                    const rmB =
                      b.matched_room_label ??
                      (resB ? resolveResidentIdentity(resB.id, resB.mrn).roomLabel : null) ??
                      '';
                    return rmA.localeCompare(rmB);
                  }
                  if (recvSortBy === 'cart') {
                    return String(resA?.med_cart_id ?? '').localeCompare(String(resB?.med_cart_id ?? ''));
                  }
                  return 0;
                })
                .map((item) => {
                const isUnmatched = item.status === 'unmatched' || !item.resident_id;
                const matchedResident = item.resident_id ? residentMap.get(item.resident_id) : null;
                const matchedIdInfo = matchedResident
                  ? resolveResidentIdentity(matchedResident.id, matchedResident.mrn)
                  : null;

                // Build truthful Matched Resident Name & Room string from backend Step 10E-A fields or local map
                const matchedNameDisplay = (() => {
                  const pref = item.matched_resident_preferred_name?.trim();
                  const full =
                    item.matched_resident_name?.trim() ??
                    matchedIdInfo?.legalName ??
                    item.patient_name_raw;
                  const room = item.matched_room_label ?? matchedIdInfo?.roomLabel ?? null;
                  const nameWithPref =
                    pref && !full.toLowerCase().startsWith(pref.toLowerCase())
                      ? `"${pref}" ${full}`
                      : full;
                  return room ? `${nameWithPref} · ${room}` : nameWithPref;
                })();

                return (
                  <div
                    key={item.id}
                    className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4 sm:p-5 space-y-3 overflow-visible"
                  >
                    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[13px] font-semibold ${
                              isUnmatched
                                ? 'border-amber-500/35 bg-amber-500/15 text-amber-200'
                                : 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200'
                            }`}
                          >
                            {isUnmatched
                              ? eh.badgeUnmatched
                              : eh.badgeMatchedTemplate.replace('{resident}', matchedNameDisplay)}
                          </span>
                          <span className="text-[13px] text-[var(--text-secondary)]">
                            {item.pharmacy_source}
                          </span>
                          {isUnmatched && (
                            <span className="text-[13px] text-[var(--text-secondary)]">
                              {eh.pharmacyPatientLabel}: <strong className="text-white">{item.patient_name_raw}</strong>
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-white">
                            {item.medication_name}{' '}
                            <span className="font-normal tabular-nums text-[var(--text-secondary)]">
                              {item.strength} · {item.dosage} · {item.route} · {item.frequency}
                            </span>
                          </h3>
                          {item.rx_number && (
                            <span className="font-mono text-[13px] text-[var(--text-muted)]">
                              Rx {item.rx_number}
                            </span>
                          )}
                          <MedNdcDeaMicroBadges
                            medicationName={item.medication_name}
                            ndc={item.ndc}
                            route={item.route}
                            orderSource={item.pharmacy_source}
                            isControlled={item.is_controlled}
                            deaSchedule={item.dea_schedule}
                          />
                        </div>

                        <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
                          {item.raw_sig}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setLinkingInbound(item)}
                          style={{ backgroundColor: 'var(--accent-primary)' }}
                          className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[13px] font-semibold text-white hover:opacity-90 transition cursor-pointer"
                        >
                          {isUnmatched ? (
                            <Link2 className="h-3.5 w-3.5" />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          )}
                          {isUnmatched ? eh.linkAndReviewBtn : eh.reviewAndApproveBtn}
                        </button>
                      </div>
                    </div>

                    {/* Collapsed Technical / HL7 Details */}
                    <details className="text-[13px] text-[var(--text-muted)] pt-1 border-t border-white/[0.05]">
                      <summary className="cursor-pointer select-none hover:text-[var(--text-secondary)] w-fit">
                        {eh.technicalDetailsToggle}
                      </summary>
                      <div className="mt-1.5 rounded-lg border border-white/[0.06] bg-white/[0.015] px-3 py-2 font-mono text-[13px] space-y-0.5 break-all">
                        <div>
                          HL7 Type: {item.hl7_message_type} · External Order: {item.external_order_id}
                        </div>
                        <div>
                          PID-3 (External Patient ID): {item.external_patient_id}
                          {item.matched_resident_mrn ? ` · MRN: ${item.matched_resident_mrn}` : ''}
                        </div>
                        {item.raw_hl7_payload && <div className="opacity-75">{item.raw_hl7_payload}</div>}
                      </div>
                    </details>
                  </div>
                );
              })}
            </div>
          )}

          {/* Subtle Collapsed Sandbox / Test Tools Footer (Kept Out of Primary Nurse Bar) */}
          <details className="rounded-2xl border border-white/[0.06] bg-white/[0.015] px-4 py-3 text-[13px] text-[var(--text-muted)]">
            <summary className="flex items-center gap-2 cursor-pointer select-none font-medium text-[var(--text-muted)] hover:text-[var(--text-secondary)] w-fit">
              <Wrench className="h-3.5 w-3.5" />
              {eh.sandboxTestToolsFooter}
            </summary>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
              <p className="text-[13px] text-[var(--text-secondary)]">
                {eh.sandboxTestToolsDesc}
              </p>
              <button
                type="button"
                disabled={simulatingHl7}
                onClick={() => void handleSimulateHl7()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/35 bg-indigo-500/15 px-3 py-1.5 text-[13px] font-semibold text-indigo-200 hover:bg-indigo-500/25 transition cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {simulatingHl7 ? eh.simulatingHl7Btn : eh.simulateHl7Btn}
              </button>
            </div>
          </details>
        </div>
      )}

      {/* Portaled Modals & Drawers */}
      {linkingInbound && (
        <LyricErrorBoundary
          fallback={
            <div className="fixed inset-0 z-[100] flex justify-end bg-black/60 backdrop-blur-sm">
              <div className="fixed inset-0" aria-hidden="true" onClick={() => setLinkingInbound(null)} />
              <aside
                role="dialog"
                aria-modal="true"
                className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl"
              >
                <div className="flex flex-col items-center justify-center p-6 rounded-xl border border-rose-500/30 bg-rose-500/10">
                  <div className="text-rose-400 text-[13px] font-semibold mb-1">
                    Review drawer encountered an error
                  </div>
                  <div className="text-[13px] text-rose-200/90 text-center max-w-xs">
                    Unable to render the order review form. Please close and reopen the drawer.
                  </div>
                  <button
                    type="button"
                    onClick={() => setLinkingInbound(null)}
                    className="mt-4 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[13px] text-[var(--text-secondary)] hover:text-white cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </aside>
            </div>
          }
        >
          <LinkAndAcceptDrawer
            inbound={linkingInbound}
            residents={residents}
            residentRoomLookup={residentRoomLookup}
            facilityId={resolvedFacilityId}
            actorId={actorId}
            defaultResidentId={quickAdmitNewResident?.id ?? undefined}
            onClose={() => setLinkingInbound(null)}
            onAdmitResident={() => {
              setQuickAdmitModalOpen(true);
            }}
            onAccepted={(createdOrder) => {
              setLinkingInbound(null);
              pushToast({
                title: eh.orderPromotedToastTitle,
                detail: `${createdOrder.medication_name} ${createdOrder.strength}`,
                tone: 'matcha',
              });
              void loadWorkspaceData();
            }}
            onRejected={() => {
              setLinkingInbound(null);
              void loadWorkspaceData();
            }}
          />
        </LyricErrorBoundary>
      )}

      {quickAdmitModalOpen && (
        <QuickAdmitModal
          facilityId={resolvedFacilityId}
          onClose={() => {
            setQuickAdmitModalOpen(false);
            setQuickAdmitNewResident(null);
          }}
          onResidentCreated={(newResident) => {
            setResidents((prev) => [...prev, newResident]);
            setQuickAdmitNewResident(newResident);
            setQuickAdmitModalOpen(false);
            pushToast({
              title: eh.quickAdmitSuccessTitle ?? 'Resident Admitted',
              detail: `${newResident.first_name} ${newResident.last_name} (${newResident.mrn})`,
              tone: 'matcha',
            });
          }}
        />
      )}

      {isManualModalOpen && (
        <LyricErrorBoundary
          fallback={
            <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm">
              <div className="fixed inset-0" aria-hidden="true" onClick={() => setIsManualModalOpen(false)} />
              <div
                role="dialog"
                aria-modal="true"
                className="relative z-10 w-full max-w-3xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-[var(--text-primary)] shadow-2xl"
              >
                <div className="flex flex-col items-center justify-center p-6 rounded-xl border border-rose-500/30 bg-rose-500/10">
                  <div className="text-rose-400 text-[13px] font-semibold mb-1">
                    Manual order form encountered an error
                  </div>
                  <div className="text-[13px] text-rose-200/90 text-center max-w-xs">
                    Unable to render the manual order form. Please close and reopen it.
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsManualModalOpen(false)}
                    className="mt-4 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[13px] text-[var(--text-secondary)] hover:text-white cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          }
        >
          <ManualOrderModal
            residents={residents}
            residentRoomLookup={residentRoomLookup}
            facilityId={resolvedFacilityId}
            onClose={() => setIsManualModalOpen(false)}
            onCreated={(createdOrder) => {
              setIsManualModalOpen(false);
              pushToast({
                title: eh.manualOrderCreatedToast,
                detail: `${createdOrder.medication_name} ${createdOrder.strength}`,
                tone: 'matcha',
              });
              void loadWorkspaceData();
            }}
          />
        </LyricErrorBoundary>
      )}

      {detailModalTarget && (
        <OrderDetailModal
          orderId={detailModalTarget.order.order_id}
          residentName={detailModalTarget.residentName}
          onClose={() => setDetailModalTarget(null)}
          onEditSchedule={() =>
            handleOpenScheduleEditor(detailModalTarget.order, detailModalTarget.residentName)
          }
          onUpdated={() => void loadWorkspaceData()}
        />
      )}

      {scheduleModalOpen && scheduleModalOrder && (
        <OrderScheduleModal
          order={scheduleModalOrder}
          residentName={scheduleModalResidentName}
          onClose={() => setScheduleModalOpen(false)}
          onSaved={handleScheduleSave}
        />
      )}
    </div>
  );
};
