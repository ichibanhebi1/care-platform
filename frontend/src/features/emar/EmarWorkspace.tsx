import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpDown,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Inbox,
  Link2,
  Pill,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import {
  fetchCensusResidents,
  fetchEmarBoard,
  fetchReceiveMedsQueue,
  fetchWings,
  formatFriendlyApiError,
  formatVitalsHoldRule,
  ingestReceiveMedOrder,
  recordEmarPrnFollowup,
  type InboundPharmacyOrderRead,
  type MarBoardOrder,
  type MarBoardRead,
  type MedAdministrationRead,
  type MedicationOrderPartRead,
  type ResidentRead,
  type WingWithBeds,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';
import {
  AdministerMedModal,
  LinkAndAcceptDrawer,
  ManualOrderModal,
  MedNdcDeaMicroBadges,
} from './EmarModals';

const FALLBACK_FACILITY_UUID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

type EmarOrderFilter =
  | 'ALL'
  | 'due_now'
  | 'scheduled'
  | 'prn'
  | 'sliding_scale'
  | 'controlled'
  | 'held'
  | 'prn_followup';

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
    raw_sig: 'Titration schedule: 30 mg daily days 1-5, 20 mg daily days 6-10, 10 mg daily days 11-15',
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
    activeStaff,
    getApiClientContext,
    pushToast,
    t,
  } = useSymphony();
  const { profile: liveProfile, facilityId: liveFacilityId } = useLiveAuth();
  const eh = t.emarHub;

  const resolvedFacilityId = useMemo(() => {
    if (activePropertyId && activePropertyId !== 'all') return activePropertyId;
    if (activeProperty?.id) return activeProperty.id;
    if (liveFacilityId) return liveFacilityId;
    return FALLBACK_FACILITY_UUID;
  }, [activeProperty?.id, activePropertyId, liveFacilityId]);

  const actorId = liveProfile?.id ?? null;
  const userScopeId = liveProfile?.id || activeStaff.id || 'default';
  const actorName = liveProfile?.full_name || activeStaff.name || 'Clinical Staff';

  const [activeTab, setActiveTab] = useState<'mar-pass' | 'receive-meds'>('mar-pass');
  const [board, setBoard] = useState<MarBoardRead | null>(null);
  const [inboundQueue, setInboundQueue] = useState<InboundPharmacyOrderRead[]>([]);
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

  // Re-hydrate saved preferences if active user changes
  useEffect(() => {
    const saved = readSavedEmarPrefs(userScopeId);
    setSortBy(saved.sortBy);
    setOrderFilter(saved.orderFilter);
  }, [userScopeId]);

  // Persist nurse preferences whenever sort or filter changes
  useEffect(() => {
    writeSavedEmarPrefs(userScopeId, { sortBy, orderFilter });
  }, [userScopeId, sortBy, orderFilter]);

  // Active modals & drawers (scoped to order + exact TQ1 part)
  const [adminTarget, setAdminTarget] = useState<{
    order: MarBoardOrder;
    part?: MedicationOrderPartRead | null;
  } | null>(null);
  const [linkingInbound, setLinkingInbound] = useState<InboundPharmacyOrderRead | null>(null);
  const [isManualModalOpen, setIsManualModalOpen] = useState<boolean>(false);
  const [simulatingHl7, setSimulatingHl7] = useState<boolean>(false);
  const [simCounter, setSimCounter] = useState<number>(0);

  // Session-tracked latest administration per partId (or orderId for single-part legacy orders)
  const [sessionPartAdmins, setSessionPartAdmins] = useState<
    Record<string, MedAdministrationRead>
  >({});
  const [prnFollowupNotes, setPrnFollowupNotes] = useState<Record<string, string>>({});
  const [savingFollowupId, setSavingFollowupId] = useState<string | null>(null);

  const loadWorkspaceData = useCallback(async () => {
    if (!isActivePropertyClinical) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    const ctx = getApiClientContext();
    try {
      const [boardRes, inboundRes, residentsRes, wingsRes] = await Promise.all([
        fetchEmarBoard(resolvedFacilityId, ctx),
        fetchReceiveMedsQueue(resolvedFacilityId, ctx),
        fetchCensusResidents({ facility_id: resolvedFacilityId }, ctx),
        fetchWings(resolvedFacilityId, ctx),
      ]);
      setBoard(boardRes.data);
      setInboundQueue(inboundRes.data);
      setResidents(residentsRes.data);
      setWings(wingsRes.data);
      setDataSource(boardRes.source);
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setLoading(false);
    }
  }, [getApiClientContext, isActivePropertyClinical, resolvedFacilityId]);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData]);

  const residentMap = useMemo(() => {
    const map = new Map<string, ResidentRead>();
    residents.forEach((r) => map.set(r.id, r));
    return map;
  }, [residents]);

  // Map bed_id -> { wingName, roomLabel } for Room/Wing display & sorting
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

  // Derived telemetry combining backend summary + live session updates + On-Time Pass %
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
      givenCount: givenOrders,
      attemptedCount: attemptedOrders,
      totalOrders: orders.length,
      dueNow: orders.length > 0 ? dueNowCount : (board?.summary.due_now ?? 0),
      holdsActive: Math.max(board?.summary.holds_active ?? 0, heldOrdersCount),
      prnFollowupsDue: Math.max(board?.summary.prn_followups_due ?? 0, prnPendingCount),
      receiveMedsPending: inboundQueue.length,
      controlledCount:
        board?.summary.controlled_count ?? orders.filter((o) => o.is_controlled).length,
    };
  }, [board, inboundQueue.length, sessionPartAdmins]);

  const toggleHudFilter = (target: EmarOrderFilter) => {
    setActiveTab('mar-pass');
    setOrderFilter((prev) => (prev === target ? 'ALL' : target));
  };

  // Distinct residents appearing on the MAR board for quick filter pills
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
      if (sortBy === 'room_wing') {
        return a.roomSortKey.localeCompare(b.roomSortKey);
      }
      if (sortBy === 'resident_name') {
        return a.nameSortKey.localeCompare(b.nameSortKey);
      }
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
            ? eh.simulatedAutoMatchedDetail.replace('{pid3}', res.data.external_patient_id)
            : eh.simulatedUnmatchedDetail.replace('{pid3}', res.data.external_patient_id),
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

  const handlePrnFollowupSubmit = async (trackingKey: string, admin: MedAdministrationRead) => {
    const note = (prnFollowupNotes[admin.id] ?? '').trim();
    if (!note) return;
    setSavingFollowupId(admin.id);
    try {
      const res = await recordEmarPrnFollowup(
        admin.id,
        { prn_followup_note: note, prn_followup_at: new Date().toISOString() },
        getApiClientContext()
      );
      setSessionPartAdmins((prev) => ({
        ...prev,
        [trackingKey]: res.data,
      }));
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

  const partTypeBadge = (partType: string) => {
    switch (partType) {
      case 'prn':
        return {
          label: eh.typePrn,
          cls: 'border-sky-400/35 bg-sky-500/15 text-sky-200',
        };
      case 'titration':
        return {
          label: eh.partTypeTitrationShort,
          cls: 'border-violet-400/35 bg-violet-500/15 text-violet-200',
        };
      case 'sliding_scale':
        return {
          label: eh.typeSlidingScale,
          cls: 'border-amber-400/35 bg-amber-500/15 text-amber-200',
        };
      default:
        return {
          label: eh.partTypeRoutineShort,
          cls: 'border-indigo-400/35 bg-indigo-500/15 text-indigo-200',
        };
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
          <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
            {eh.nonClinicalSubtitle}
          </p>
        </div>
      </div>
    );
  }

  // Circular gauge math for On-Time Pass %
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
              <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                {activeProperty.name}
              </span>
            )}
            {dataSource === 'fallback' && (
              <span className="rounded-full border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                {eh.offlinePreviewBadge}
              </span>
            )}
          </div>
          <p className="text-xs text-[var(--text-secondary)] max-w-2xl">{eh.subtitle}</p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadWorkspaceData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[var(--bg-card)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-white hover:border-white/20 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {eh.refreshBtn}
          </button>

          <button
            type="button"
            onClick={() => setIsManualModalOpen(true)}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 transition cursor-pointer shadow-sm"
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
            setActiveTab('mar-pass');
            setOrderFilter('ALL');
          }}
          className={`rounded-2xl border p-3.5 text-left transition cursor-pointer ${
            activeTab === 'mar-pass' && orderFilter === 'ALL'
              ? 'border-emerald-400/45 bg-emerald-500/[0.06] ring-1 ring-emerald-400/40'
              : 'border-white/10 bg-[var(--bg-card)] hover:border-white/20'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-[var(--text-muted)] truncate">
                {eh.kpiOnTimePass}
              </div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-emerald-300">
                {telemetry.onTimePct}%
              </div>
              <div className="text-[10px] text-[var(--text-muted)] truncate">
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

        {/* Due Now (Interactive Filter) */}
        <button
          type="button"
          onClick={() => toggleHudFilter('due_now')}
          aria-pressed={activeTab === 'mar-pass' && orderFilter === 'due_now'}
          className={`rounded-2xl border p-3.5 text-left transition cursor-pointer ${
            activeTab === 'mar-pass' && orderFilter === 'due_now'
              ? 'border-indigo-400/60 bg-indigo-500/[0.12] ring-2 ring-indigo-400/40'
              : 'border-white/10 bg-[var(--bg-card)] hover:border-indigo-400/40'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiDueNow}</span>
            <Clock className="h-3.5 w-3.5 text-indigo-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {telemetry.dueNow}
          </div>
          <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
            {activeTab === 'mar-pass' && orderFilter === 'due_now'
              ? eh.hudFilterActiveHint
              : eh.hudFilterClickHint}
          </div>
        </button>

        {/* Active Holds (Interactive Filter) */}
        <button
          type="button"
          onClick={() => toggleHudFilter('held')}
          aria-pressed={activeTab === 'mar-pass' && orderFilter === 'held'}
          className={`rounded-2xl border p-3.5 text-left transition cursor-pointer ${
            activeTab === 'mar-pass' && orderFilter === 'held'
              ? 'border-amber-400/60 bg-amber-500/[0.12] ring-2 ring-amber-400/40'
              : 'border-white/10 bg-[var(--bg-card)] hover:border-amber-400/40'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiActiveHolds}</span>
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-amber-300">
            {telemetry.holdsActive}
          </div>
          <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
            {activeTab === 'mar-pass' && orderFilter === 'held'
              ? eh.hudFilterActiveHint
              : eh.hudFilterClickHint}
          </div>
        </button>

        {/* PRN Follow-Ups Due (Interactive Filter) */}
        <button
          type="button"
          onClick={() => toggleHudFilter('prn_followup')}
          aria-pressed={activeTab === 'mar-pass' && orderFilter === 'prn_followup'}
          className={`rounded-2xl border p-3.5 text-left transition cursor-pointer ${
            activeTab === 'mar-pass' && orderFilter === 'prn_followup'
              ? 'border-sky-400/60 bg-sky-500/[0.12] ring-2 ring-sky-400/40'
              : 'border-white/10 bg-[var(--bg-card)] hover:border-sky-400/40'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiPrnFollowups}</span>
            <Activity className="h-3.5 w-3.5 text-sky-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-sky-300">
            {telemetry.prnFollowupsDue}
          </div>
          <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
            {activeTab === 'mar-pass' && orderFilter === 'prn_followup'
              ? eh.hudFilterActiveHint
              : eh.hudFilterClickHint}
          </div>
        </button>

        {/* Receive Meds Pending (Tab Switcher) */}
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
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiReceiveMeds}</span>
            <Inbox className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-emerald-300">
            {telemetry.receiveMedsPending}
          </div>
          <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">{eh.tabReceiveMeds}</div>
        </button>

        {/* Controlled (C-II–V) (Interactive Filter) */}
        <button
          type="button"
          onClick={() => toggleHudFilter('controlled')}
          aria-pressed={activeTab === 'mar-pass' && orderFilter === 'controlled'}
          className={`rounded-2xl border p-3.5 text-left transition cursor-pointer ${
            activeTab === 'mar-pass' && orderFilter === 'controlled'
              ? 'border-rose-400/60 bg-rose-500/[0.12] ring-2 ring-rose-400/40'
              : 'border-white/10 bg-[var(--bg-card)] hover:border-rose-400/40'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiControlled}</span>
            <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-rose-300">
            {telemetry.controlledCount}
          </div>
          <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
            {activeTab === 'mar-pass' && orderFilter === 'controlled'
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
            onClick={() => setActiveTab('mar-pass')}
            style={
              activeTab === 'mar-pass'
                ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                : undefined
            }
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
              activeTab === 'mar-pass'
                ? ''
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ClipboardCheck className="h-3.5 w-3.5" />
            {eh.tabShiftMar}
            <span className="rounded-full bg-black/20 px-1.5 py-0.5 text-[10px] tabular-nums">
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
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
              activeTab === 'receive-meds'
                ? ''
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Inbox className="h-3.5 w-3.5" />
            {eh.tabReceiveMeds}
            {inboundQueue.length > 0 && (
              <span className="rounded-full bg-amber-500/25 border border-amber-400/40 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-amber-200">
                {inboundQueue.length}
              </span>
            )}
          </button>
        </div>

        {/* Saved Nurse View Sort Selector */}
        {activeTab === 'mar-pass' && (
          <div className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-[var(--bg-card)] px-3 py-1.5 text-xs">
            <ArrowUpDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <label htmlFor="emar-sort-select" className="text-[11px] text-[var(--text-muted)]">
              {eh.sortByLabel}
            </label>
            <select
              id="emar-sort-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as EmarSortMode)}
              className="bg-transparent text-xs font-medium text-white focus:outline-none cursor-pointer"
            >
              <option value="due_time" className="bg-[#0B0F17]">
                {eh.sortDueTime}
              </option>
              <option value="room_wing" className="bg-[#0B0F17]">
                {eh.sortRoomWing}
              </option>
              <option value="resident_name" className="bg-[#0B0F17]">
                {eh.sortResidentName}
              </option>
            </select>
          </div>
        )}
      </div>

      {/* Calm Error Banner */}
      {errorMsg && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => void loadWorkspaceData()}
            className="text-[11px] font-semibold underline hover:text-white cursor-pointer"
          >
            {eh.retryBtn}
          </button>
        </div>
      )}

      {/* TAB 1: SHIFT MAR PASS BOARD */}
      {activeTab === 'mar-pass' && (
        <div className="space-y-4">
          {/* Quiet Filter Bar */}
          <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedResidentFilter('ALL')}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                    selectedResidentFilter === 'ALL'
                      ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                      : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-white'
                  }`}
                >
                  {eh.allResidentsFilter}
                </button>
                {boardResidents.map((res) => (
                  <button
                    key={res.id}
                    type="button"
                    onClick={() => setSelectedResidentFilter(res.id)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                      selectedResidentFilter === res.id
                        ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                        : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-white'
                    }`}
                  >
                    {res.preferredName ? (
                      <>
                        <span className="text-amber-200 font-semibold mr-1">
                          &ldquo;{res.preferredName}&rdquo;
                        </span>
                        <span className="mr-1.5">{res.legalName}</span>
                      </>
                    ) : (
                      res.legalName !== res.mrn && <span className="mr-1.5">{res.legalName}</span>
                    )}
                    <span className="font-mono text-[10px] opacity-80">{res.mrn}</span>
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={eh.searchPlaceholder}
                  className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'ALL', label: eh.filterAllOrders },
                    { id: 'due_now', label: eh.kpiDueNow },
                    { id: 'scheduled', label: eh.typeScheduled },
                    { id: 'prn', label: eh.typePrn },
                    { id: 'sliding_scale', label: eh.typeSlidingScale },
                    { id: 'controlled', label: eh.filterControlled },
                    { id: 'held', label: eh.filterHeld },
                    { id: 'prn_followup', label: eh.kpiPrnFollowups },
                  ] as const
                ).map((pill) => (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setOrderFilter(pill.id)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                      orderFilter === pill.id
                        ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                        : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-white'
                    }`}
                  >
                    {pill.label}
                  </button>
                ))}
              </div>

              {orderFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setOrderFilter('ALL')}
                  className="text-[11px] font-medium text-indigo-300 hover:text-indigo-200 underline underline-offset-4 cursor-pointer"
                >
                  {eh.resetFilterBtn}
                </button>
              )}
            </div>
          </div>

          {/* Resident-Grouped Parent Prescriptions + Per-Part TQ1 Rows */}
          {loading ? (
            <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-8 text-center text-xs text-[var(--text-muted)]">
              {eh.loadingBoard}
            </div>
          ) : groupedByResident.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-10 text-center space-y-2.5">
              <Pill className="mx-auto h-6 w-6 text-[var(--text-muted)] opacity-60" />
              <p className="text-sm font-medium text-white">{eh.emptyOrdersTitle}</p>
              <p className="text-xs text-[var(--text-secondary)]">{eh.emptyOrdersSubtitle}</p>
              {orderFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setOrderFilter('ALL')}
                  className="mt-1 inline-flex items-center rounded-xl border border-indigo-400/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25 cursor-pointer"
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
                      <h2 className="text-sm font-semibold text-white flex items-center gap-1.5">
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
                      </h2>
                      <span className="text-[var(--text-muted)]">·</span>
                      <span className="rounded-md border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-200">
                        {group.mrn}
                      </span>
                      {group.roomLabel && (
                        <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                          {group.wingName ? `${group.wingName} · ` : ''}
                          {group.roomLabel}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
                      {group.orders.length} {eh.ordersCountSuffix}
                    </span>
                  </div>

                  {/* Parent Prescriptions */}
                  <div className="divide-y divide-white/[0.08]">
                    {group.orders.map((order) => {
                      const overallDates = resolveOverallDateSpan(order);
                      const hasParts = order.parts && order.parts.length > 0;
                      const displayParts: Array<{
                        part: MedicationOrderPartRead | null;
                        key: string;
                        tq1Sequence: number;
                        label: string;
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
                              label: p.part_label,
                              partType: p.part_type,
                              dose: p.dose,
                              frequency: p.frequency,
                              times: p.scheduled_times ?? [],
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
                              label:
                                order.order_type === 'prn'
                                  ? 'TQ1-1 PRN'
                                  : order.order_type === 'sliding_scale'
                                    ? 'TQ1-1 Sliding Scale'
                                    : 'TQ1-1 Routine',
                              partType: order.order_type,
                              dose: order.dosage,
                              frequency: order.frequency,
                              times: order.schedules ?? [],
                              instructions: `${order.dosage} · ${order.route} · ${order.frequency}`,
                              startDate: overallDates.start,
                              endDate: overallDates.end,
                              lifecycle: 'active',
                              lastAdmin: sessionPartAdmins[order.order_id] ?? null,
                            },
                          ];

                      return (
                        <div key={order.order_id} className="p-4 sm:px-5 space-y-3">
                          {/* Parent Rx Header */}
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-sm font-semibold text-white">
                                {order.medication_name}{' '}
                                <span className="font-normal text-[var(--text-secondary)]">
                                  · {order.strength} · {order.route}
                                </span>
                              </h3>
                              {order.rx_number && (
                                <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-primary)]">
                                  {order.rx_number}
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
                              {order.vitals_hold_rule && (
                                <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-200">
                                  <AlertTriangle className="h-3 w-3" />
                                  {formatVitalsHoldRule(order.vitals_hold_rule)}
                                </span>
                              )}
                            </div>

                            {(overallDates.start || overallDates.end) && (
                              <span className="inline-flex items-center gap-1 text-[11px] tabular-nums text-[var(--text-muted)]">
                                <Calendar className="h-3 w-3" />
                                {formatShortDate(overallDates.start)} →{' '}
                                {overallDates.end
                                  ? formatShortDate(overallDates.end)
                                  : eh.ongoingDateLabel}
                              </span>
                            )}
                          </div>

                          {/* Independent TQ1 Part Rows */}
                          <div className="space-y-2 pl-0 sm:pl-3 border-l-0 sm:border-l sm:border-white/10">
                            {displayParts.map((row) => {
                              const typeMeta = partTypeBadge(row.partType);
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
                                    isFuture || isCompleted
                                      ? 'border-white/[0.06] bg-white/[0.015] opacity-75'
                                      : 'border-white/10 bg-white/[0.025] hover:border-white/20'
                                  }`}
                                >
                                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                    <div className="min-w-0 space-y-1.5">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="rounded-md border border-indigo-400/35 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-200">
                                          TQ1-{row.tq1Sequence}
                                        </span>
                                        <span className="text-xs font-semibold text-white">
                                          {row.label}
                                        </span>
                                        <span
                                          className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${typeMeta.cls}`}
                                        >
                                          {typeMeta.label}
                                        </span>
                                        <span className="text-xs text-[var(--text-secondary)]">
                                          {row.dose} · {row.frequency}
                                        </span>
                                        {row.times.length > 0 && (
                                          <span className="inline-flex flex-wrap items-center gap-1">
                                            {row.times.map((slot) => (
                                              <span
                                                key={slot}
                                                className="rounded border border-white/10 bg-[#0B0F17] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)]"
                                              >
                                                {slot}
                                              </span>
                                            ))}
                                          </span>
                                        )}
                                      </div>

                                      {/* Part-Specific Instructions */}
                                      <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                                        {row.instructions}
                                      </p>

                                      {/* Part Start -> End Date Range */}
                                      {(row.startDate || row.endDate) && (
                                        <div className="flex flex-wrap items-center gap-2 text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                          <span>
                                            {formatShortDate(row.startDate)} →{' '}
                                            {row.endDate
                                              ? formatShortDate(row.endDate)
                                              : eh.ongoingDateLabel}
                                          </span>
                                          {isFuture && row.startDate && (
                                            <span className="rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-200">
                                              {eh.startsOnPrefix.replace(
                                                '{date}',
                                                formatShortDate(row.startDate)
                                              )}
                                            </span>
                                          )}
                                          {isCompleted && (
                                            <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                                              {eh.partCompletedBadge}
                                            </span>
                                          )}
                                        </div>
                                      )}
                                    </div>

                                    {/* Per-Part Status & Administer Action */}
                                    <div className="flex shrink-0 flex-wrap items-center gap-2.5 sm:justify-end">
                                      {latestBadge && (
                                        <div className="text-right">
                                          <span
                                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium ${latestBadge.cls}`}
                                          >
                                            {latestBadge.label}
                                          </span>
                                          {effectiveLastAt && (
                                            <div className="mt-0.5 text-[10px] tabular-nums text-[var(--text-muted)]">
                                              {formatShortTime(effectiveLastAt)}
                                            </div>
                                          )}
                                        </div>
                                      )}

                                      {isFuture ? (
                                        <span className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                                          {row.startDate
                                            ? eh.startsOnPrefix.replace(
                                                '{date}',
                                                formatShortDate(row.startDate)
                                              )
                                            : eh.partUpcomingBadge}
                                        </span>
                                      ) : isCompleted ? (
                                        <span className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-medium text-emerald-300">
                                          {eh.partCompletedBadge}
                                        </span>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setAdminTarget({ order, part: row.part })
                                          }
                                          style={{ backgroundColor: 'var(--accent-primary)' }}
                                          className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 transition cursor-pointer"
                                        >
                                          <CheckCircle2 className="h-3.5 w-3.5" />
                                          {eh.administerBtn}
                                        </button>
                                      )}
                                    </div>
                                  </div>

                                  {/* Inline PRN Effectiveness Follow-Up for this Part */}
                                  {needsPrnFollowup && row.lastAdmin && (
                                    <div className="rounded-xl border border-sky-500/30 bg-sky-500/[0.07] p-3 space-y-2">
                                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                        <span className="font-semibold text-sky-200 flex items-center gap-1.5">
                                          <Activity className="h-3.5 w-3.5 text-sky-400" />
                                          {eh.prnFollowupDueBanner}
                                        </span>
                                        <span className="text-[11px] text-sky-200/80">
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
                                          className="flex-1 rounded-xl border border-white/15 bg-[#0B0F17] px-3 py-1.5 text-xs text-white placeholder:text-[var(--text-muted)] focus:border-sky-400 focus:outline-none"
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
                                          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition cursor-pointer disabled:opacity-50"
                                        >
                                          <Send className="h-3.5 w-3.5" />
                                          {eh.signOffPrnFollowupBtn}
                                        </button>
                                      </div>
                                    </div>
                                  )}

                                  {row.lastAdmin && row.lastAdmin.prn_followup_at && (
                                    <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] px-3 py-2 text-[11px] text-emerald-200 flex items-center justify-between gap-2">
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
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: RECEIVE MEDS HL7 QUEUE */}
      {activeTab === 'receive-meds' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <Link2 className="h-4 w-4 text-indigo-400" />
                {eh.receiveMedsHeaderTitle}
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                {eh.receiveMedsHeaderSubtitle}
              </p>
            </div>

            <button
              type="button"
              disabled={simulatingHl7}
              onClick={() => void handleSimulateHl7()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/35 bg-indigo-500/15 px-3.5 py-2 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25 transition cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {simulatingHl7 ? eh.simulatingHl7Btn : eh.simulateHl7Btn}
            </button>
          </div>

          {loading ? (
            <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-8 text-center text-xs text-[var(--text-muted)]">
              {eh.loadingQueue}
            </div>
          ) : inboundQueue.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-10 text-center space-y-2">
              <CheckCircle2 className="mx-auto h-6 w-6 text-emerald-400 opacity-80" />
              <p className="text-sm font-medium text-white">{eh.emptyQueueTitle}</p>
              <p className="text-xs text-[var(--text-secondary)]">{eh.emptyQueueSubtitle}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {inboundQueue.map((item) => {
                const isUnmatched = item.status === 'unmatched';
                const matchedResident = item.resident_id ? residentMap.get(item.resident_id) : null;
                const matchedIdInfo = matchedResident
                  ? resolveResidentIdentity(matchedResident.id, matchedResident.mrn)
                  : null;

                return (
                  <div
                    key={item.id}
                    className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4 sm:p-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between overflow-visible"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10.5px] font-semibold ${
                            isUnmatched
                              ? 'border-amber-500/35 bg-amber-500/15 text-amber-200'
                              : 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200'
                          }`}
                        >
                          {isUnmatched ? eh.badgeUnmatched : eh.badgePendingReview}
                        </span>
                        <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-primary)]">
                          {item.pharmacy_source} · {item.hl7_message_type}
                        </span>
                        <span className="font-mono text-[11px] text-indigo-300">
                          PID-3: {item.external_patient_id}
                        </span>
                        <span className="text-xs text-[var(--text-secondary)]">
                          {item.patient_name_raw}
                        </span>
                        {matchedIdInfo && (
                          <span className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10.5px] text-emerald-200">
                            → {matchedIdInfo.mrn} ({matchedIdInfo.formattedName})
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-white">
                          {item.medication_name}{' '}
                          <span className="font-normal text-[var(--text-secondary)]">
                            {item.strength} · {item.dosage} · {item.route} · {item.frequency}
                          </span>
                        </h3>
                        {item.rx_number && (
                          <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                            {item.rx_number}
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

                      <p className="text-xs text-[var(--text-secondary)] font-mono">
                        Sig: {item.raw_sig}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setLinkingInbound(item)}
                        style={{ backgroundColor: 'var(--accent-primary)' }}
                        className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 transition cursor-pointer"
                      >
                        <Link2 className="h-3.5 w-3.5" />
                        {eh.linkAndAcceptBtn}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Portaled Modals & Drawers */}
      {adminTarget && (
        <AdministerMedModal
          order={adminTarget.order}
          part={adminTarget.part}
          residentName={
            resolveResidentIdentity(
              adminTarget.order.resident_id,
              adminTarget.order.resident_mrn
            ).formattedName
          }
          actorId={actorId}
          actorName={actorName}
          onClose={() => setAdminTarget(null)}
          onRecorded={(admin) => {
            const target = adminTarget;
            const trackingKey = target.part?.id ?? target.order.order_id;
            setAdminTarget(null);
            setSessionPartAdmins((prev) => ({
              ...prev,
              [trackingKey]: admin,
            }));
            pushToast({
              title: eh.medRecordedToastTitle,
              detail: `${target.order.medication_name}${target.part ? ` · ${target.part.part_label}` : ''} · ${admin.status.toUpperCase()}`,
              tone: admin.status === 'held' ? 'amber' : 'matcha',
            });
            void loadWorkspaceData();
          }}
        />
      )}

      {linkingInbound && (
        <LinkAndAcceptDrawer
          inbound={linkingInbound}
          residents={residents}
          facilityId={resolvedFacilityId}
          actorId={actorId}
          onClose={() => setLinkingInbound(null)}
          onAccepted={(createdOrder) => {
            setLinkingInbound(null);
            pushToast({
              title: eh.orderPromotedToastTitle,
              detail: `${createdOrder.medication_name} ${createdOrder.strength}`,
              tone: 'matcha',
            });
            void loadWorkspaceData();
          }}
        />
      )}

      {isManualModalOpen && (
        <ManualOrderModal
          residents={residents}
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
      )}
    </div>
  );
};
