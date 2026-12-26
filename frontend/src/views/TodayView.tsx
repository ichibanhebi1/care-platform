import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BedDouble,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  CreditCard,
  FileHeart,
  Inbox,
  KeyRound,
  ShieldAlert,
  Sparkles,
  Watch,
  Wrench,
} from 'lucide-react';
import {
  fetchCensusResidents,
  fetchCensusSummary,
  fetchClinicalPassPolicy,
  fetchControlledDiscrepancies,
  fetchEmarBoard,
  fetchReceiveMedsQueue,
  fetchShiftReadiness,
  fetchWings,
  formatVitalsHoldRule,
  type CensusSummary,
  type ControlledDiscrepancyRead,
  type EmarShiftWindow,
  type InboundPharmacyOrderRead,
  type MarBoardOrder,
  type MarBoardRead,
  type MedicationOrderPartRead,
  type PassTimeBucket,
  type ResidentRead,
  type ShiftReadinessRead,
  type WingWithBeds,
} from '../api';
import { ResidentAvatar } from '../components/ResidentAvatar';
import { useSymphony } from '../context/SymphonyContext';
import { useLiveAuth } from '../features/auth/LiveAuthContext';
import { PlatformTodayHub } from '../features/platform/PlatformTodayHub';
import { CorpAffiliationApprovalsBanner } from '../features/platform/CorpAffiliationPanel';
import { ResidentialOperationsHome } from '../features/census/ResidentialOperationsHome';
import {
  AdministerMedModal,
  ModalErrorBoundary,
  cleanPartSublabel,
  formatClinicalPartBadge,
  OrderScheduleModal,
} from '../features/emar/EmarModals';
import { OrderDetailModal } from '../features/emar/OrderDetailModal';
import type { TriageItem } from '../types';

const SHIFT_WINDOWS: EmarShiftWindow[] = [
  'due_now',
  'overdue',
  'am',
  'midday',
  'pm',
  'hs',
  'prn',
  'all',
];

const PasswordExpiryAlertCard: React.FC = () => {
  const { openUserSettingsPasswordSection } = useSymphony();
  const { profile } = useLiveAuth();
  const daysRemaining =
    typeof profile?.days_until_expiry === 'number' ? profile.days_until_expiry : null;
  const forceReset = Boolean(
    (profile as { force_password_change?: boolean; must_change_password?: boolean } | null)
      ?.force_password_change ||
      (profile as { force_password_change?: boolean; must_change_password?: boolean } | null)
        ?.must_change_password
  );
  if (!forceReset && (daysRemaining === null || daysRemaining > 10)) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/40 bg-amber-500/[0.08] px-4 py-3 text-[13px]">
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 text-amber-300">
          <KeyRound className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <div className="font-semibold text-amber-100">
            {forceReset
              ? 'Password Reset Required'
              : `Account Password Expiring in ${Math.max(0, daysRemaining ?? 0)} Day${daysRemaining === 1 ? '' : 's'}`}
          </div>
          <div className="text-[13px] text-amber-200/80">
            {forceReset
              ? 'Your organization security policy requires rotating your password now.'
              : 'Rotate your Argon2id password before expiry to avoid sign-in interruption.'}
          </div>
        </div>
      </div>
      <button
        type="button"
        onClick={openUserSettingsPasswordSection}
        className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-1.5 text-[13px] font-semibold text-slate-950 hover:bg-amber-400 cursor-pointer"
      >
        <KeyRound className="h-3.5 w-3.5" />
        Reset Password
      </button>
    </div>
  );
};

const OpenControlledDiscrepanciesBanner: React.FC = () => {
  const {
    activeProperty,
    activeFacilityId,
    isActiveFacilityClinical,
    setActiveWorkspace,
    getApiClientContext,
  } = useSymphony();
  const { facilityId: liveFacilityId, isLiveAuthenticated } = useLiveAuth();
  const facId = activeProperty?.id ?? activeFacilityId ?? liveFacilityId ?? null;
  const [openItems, setOpenItems] = useState<ControlledDiscrepancyRead[]>([]);

  useEffect(() => {
    if (!isLiveAuthenticated || !isActiveFacilityClinical || !facId) {
      setOpenItems([]);
      return;
    }
    let cancelled = false;
    void fetchControlledDiscrepancies({ facility_id: facId, status: 'open' }, getApiClientContext())
      .then((res) => {
        if (!cancelled) setOpenItems(res.data);
      })
      .catch(() => {
        if (!cancelled) setOpenItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [facId, getApiClientContext, isActiveFacilityClinical, isLiveAuthenticated]);

  if (openItems.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-400/45 bg-rose-500/[0.09] px-4 py-3 text-[13px]">
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-500/20 text-rose-300">
          <ShieldAlert className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <div className="font-semibold text-rose-100">
            {openItems.length} Open Controlled Substance Discrepanc{openItems.length === 1 ? 'y' : 'ies'} Requiring Investigation
          </div>
          <div className="text-[13px] text-rose-200/80 break-words">
            {openItems
              .slice(0, 2)
              .map((d) => `${d.medication_name ?? 'Controlled Card'} (${d.variance > 0 ? `+${d.variance}` : d.variance})`)
              .join(' · ')}
          </div>
        </div>
      </div>
      <button
        type="button"
        onClick={() => setActiveWorkspace('pharmacy')}
        className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-rose-500 cursor-pointer"
      >
        <ShieldAlert className="h-3.5 w-3.5" />
        Inspect C-II Vault
      </button>
    </div>
  );
};

const ShiftChangeCountReadinessCard: React.FC = () => {
  const {
    activeProperty,
    activeFacilityId,
    isActiveFacilityClinical,
    isControlledVaultEnabled,
    openControlledVaultForShiftCount,
    getApiClientContext,
  } = useSymphony();
  const { facilityId: liveFacilityId, isLiveAuthenticated } = useLiveAuth();
  const facId = activeProperty?.id ?? activeFacilityId ?? liveFacilityId ?? null;
  const [readiness, setReadiness] = useState<ShiftReadinessRead | null>(null);

  useEffect(() => {
    if (!isLiveAuthenticated || !isActiveFacilityClinical || !isControlledVaultEnabled || !facId) {
      setReadiness(null);
      return;
    }
    let cancelled = false;
    void fetchShiftReadiness(facId, getApiClientContext())
      .then((res) => {
        if (!cancelled) setReadiness(res.data);
      })
      .catch(() => {
        if (!cancelled) setReadiness(null);
      });
    return () => {
      cancelled = true;
    };
  }, [facId, getApiClientContext, isActiveFacilityClinical, isControlledVaultEnabled, isLiveAuthenticated]);

  if (!readiness || !readiness.enabled || !readiness.checked_out_cart_id) return null;

  if (readiness.shift_count_completed_this_shift) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-400/35 bg-emerald-500/[0.08] px-4 py-2.5 text-[13px]">
        <div className="flex items-center gap-2 text-emerald-200 font-semibold">
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          Shift Count Balanced ✓ · Ready to Check Out ({readiness.checked_out_cart_name})
        </div>
        <span className="font-mono text-[13px] text-emerald-300/80">
          {readiness.shift_label ?? 'Active Shift'}
        </span>
      </div>
    );
  }

  if (!readiness.should_prompt_shift_count) return null;

  const reasonLabel =
    readiness.prompt_reason === 'med_pass_complete'
      ? 'Med pass complete'
      : readiness.prompt_reason === 'shift_overdue'
        ? 'Shift window ended'
        : typeof readiness.minutes_until_shift_end === 'number'
          ? `Shift ends in ${readiness.minutes_until_shift_end}m`
          : 'Approaching shift handoff';

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-400/40 bg-indigo-500/[0.09] px-4 py-3 text-[13px]">
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-500/20 text-indigo-300">
          <ClipboardCheck className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <div className="font-semibold text-indigo-100">
            Ready for Shift-Change Narcotic Count · {readiness.checked_out_cart_name}
          </div>
          <div className="text-[13px] text-indigo-200/80">
            {reasonLabel} · {readiness.active_controlled_card_count} active controlled card
            {readiness.active_controlled_card_count === 1 ? '' : 's'} on cart
          </div>
        </div>
      </div>
      <button
        type="button"
        onClick={() => openControlledVaultForShiftCount(readiness.checked_out_cart_id)}
        className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-[13px] font-semibold text-white hover:bg-indigo-500 cursor-pointer"
      >
        <ClipboardCheck className="h-3.5 w-3.5" />
        Start Shift-Change Count
      </button>
    </div>
  );
};

/** Strict mode gate: residential campuses never mount clinical hooks. */
export const TodayView: React.FC = () => {
  const {
    isActivePropertyClinical,
    activeProperty,
    assignedProperties,
    propertiesLoading,
    isAllPropertiesPortfolioMode,
  } = useSymphony();
  const { isPlatformStaff, enteredOrgName, orgId, facilityId: liveFacilityId } = useLiveAuth();
  const isInPlatformRootOrg = Boolean(
    isPlatformStaff &&
      !enteredOrgName &&
      (!orgId || orgId === '00000000-0000-0000-0000-000000000001')
  );
  if (isInPlatformRootOrg) return <PlatformTodayHub />;
  // Zero-facility orgs and corporate/portfolio HQ have no facility to run a clinical
  // pass for: route them to the residential operations home instead of mounting the
  // clinical board (which previously fell back to a seeded demo facility UUID).
  // Portfolio "All properties" mode is also routed here rather than showing one
  // facility's clinical board as if it were the whole portfolio.
  const isZeroFacilityOrPortfolioHq =
    activeProperty === null &&
    !propertiesLoading &&
    ((!liveFacilityId && assignedProperties.length === 0) || isAllPropertiesPortfolioMode);
  return (
    <div className="space-y-4">
      <PasswordExpiryAlertCard />
      <ShiftChangeCountReadinessCard />
      <OpenControlledDiscrepanciesBanner />
      <CorpAffiliationApprovalsBanner />
      {!isActivePropertyClinical || isZeroFacilityOrPortfolioHq ? (
        <ResidentialOperationsHome />
      ) : (
        <ClinicalTodayView />
      )}
    </div>
  );
};

const ClinicalTodayView: React.FC = () => {
  const {
    activeStaff,
    activeRole,
    activeProperty,
    activePropertyId,
    stationsAndCarts,
    facilityShiftConfig,
    selectedMedCartId,
    setSelectedMedCartId,
    openResidentChart,
    triageItems,
    tickets,
    openStagingItem,
    setActiveWorkspace,
    featureFlags,
    activeCommunity,
    activeStateRulebook,
    getApiClientContext,
    openEmarTab,
    pushToast,
    t,
  } = useSymphony();
  const { facilityId: liveFacilityId, profile: liveProfile } = useLiveAuth();

  // No hardcoded fallback facility: without a resolved facility the clinical board
  // skips its board/order fetches instead of querying a seeded demo facility.
  const resolvedFacilityId = useMemo<string | null>(() => {
    if (activePropertyId && activePropertyId !== 'all') return activePropertyId;
    if (activeProperty?.id) return activeProperty.id;
    if (liveFacilityId) return liveFacilityId;
    return null;
  }, [activeProperty?.id, activePropertyId, liveFacilityId]);

  const [marBoard, setMarBoard] = useState<MarBoardRead | null>(null);
  const [receiveQueue, setReceiveQueue] = useState<InboundPharmacyOrderRead[]>([]);
  const [censusSummary, setCensusSummary] = useState<CensusSummary | null>(null);

  // Live Shift Med Pass Queue state
  const [shiftWindow, setShiftWindow] = useState<string>('due_now');
  const [selectedShiftCode, setSelectedShiftCode] = useState<string>('ALL');
  const [showPrns, setShowPrns] = useState<boolean>(true);
  const [orderType, setOrderType] = useState<'all' | 'medication' | 'treatment' | 'adl'>('all');
  const [passBuckets, setPassBuckets] = useState<PassTimeBucket[]>([
    { id: 'am', label: 'AM', start: '06:00', end: '10:59' },
    { id: 'midday', label: 'Midday', start: '11:00', end: '15:59' },
    { id: 'pm', label: 'PM', start: '16:00', end: '20:59' },
    { id: 'hs', label: 'HS', start: '21:00', end: '05:59' },
  ]);
  const [medCart, setMedCart] = useState<string>('ALL');
  const [passBoard, setPassBoard] = useState<MarBoardRead | null>(null);
  const [passLoading, setPassLoading] = useState<boolean>(true);
  const [viewMode, setViewMode] = useState<'by-resident' | 'by-medication'>('by-resident');
  const [expandedResidentId, setExpandedResidentId] = useState<string | null>(null);
  const [wings, setWings] = useState<WingWithBeds[]>([]);
  const [residents, setResidents] = useState<ResidentRead[]>([]);
  const [adminTarget, setAdminTarget] = useState<{
    order: MarBoardOrder;
    part: MedicationOrderPartRead | null;
    totalParts: number;
  } | null>(null);
  const [selectedCardKey, setSelectedCardKey] = useState<string | null>(null);
  const [detailModalTarget, setDetailModalTarget] = useState<{
    order: MarBoardOrder;
    residentName: string;
  } | null>(null);
  // Schedule editor target (opened from OrderDetailModal "Edit Schedule")
  const [scheduleEditorOrder, setScheduleEditorOrder] = useState<{
    order: MarBoardOrder;
    residentName: string;
  } | null>(null);

  // Live facility carts from DB (matches top-left 3-level switcher)
  const liveCarts = useMemo(() => {
    if (!stationsAndCarts) return [];
    return [
      ...stationsAndCarts.stations.flatMap((s) => s.carts ?? []),
      ...(stationsAndCarts.unassigned_carts ?? []),
    ];
  }, [stationsAndCarts]);

  // Sync cart pill when top-left 3-level switcher selects a med cart
  useEffect(() => {
    if (selectedMedCartId && liveCarts.some((c) => c.id === selectedMedCartId)) {
      setMedCart(selectedMedCartId);
    } else if (!selectedMedCartId && medCart !== 'ALL' && liveCarts.some((c) => c.id === medCart)) {
      // keep explicit local click
    }
  }, [selectedMedCartId, liveCarts, medCart]);

  const loadMedPass = useCallback(async () => {
    if (!resolvedFacilityId) {
      setPassBoard(null);
      setPassLoading(false);
      return;
    }
    setPassLoading(true);
    try {
      const isUuidCart = medCart !== 'ALL' && liveCarts.some((c) => c.id === medCart);
      const res = await fetchEmarBoard(
        {
          facility_id: resolvedFacilityId,
          shift_window: selectedShiftCode !== 'ALL' ? selectedShiftCode : shiftWindow,
          med_cart_id: isUuidCart ? medCart : null,
          med_cart: !isUuidCart && medCart !== 'ALL' ? medCart : null,
          local_hour: new Date().getHours(),
        },
        getApiClientContext()
      );
      setPassBoard(res.data);
    } catch {
      setPassBoard(null);
    } finally {
      setPassLoading(false);
    }
  }, [getApiClientContext, liveCarts, medCart, resolvedFacilityId, selectedShiftCode, shiftWindow]);

  useEffect(() => {
    void loadMedPass();
  }, [loadMedPass]);

  useEffect(() => {
    if (!resolvedFacilityId) {
      setWings([]);
      setResidents([]);
      return;
    }
    let cancelled = false;
    const ctx = getApiClientContext();
    Promise.all([
      fetchWings(resolvedFacilityId, ctx).catch(() => null),
      fetchCensusResidents({}, ctx).catch(() => null),
      fetchClinicalPassPolicy(resolvedFacilityId, ctx).catch(() => null),
    ]).then(([wingsRes, resRes, polRes]) => {
      if (cancelled) return;
      if (wingsRes) setWings(wingsRes.data);
      if (resRes) setResidents(resRes.data);
      if (polRes?.data?.pass_time_buckets?.length) {
        setPassBuckets(polRes.data.pass_time_buckets);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [getApiClientContext, resolvedFacilityId]);

  const cartOptions = useMemo(() => {
    const dueOrders = marBoard?.orders ?? [];
    if (liveCarts.length > 0) {
      return liveCarts.map((c) => ({
        id: c.id,
        label: c.name,
        count: dueOrders.filter(
          (o) =>
            o.med_cart_id === c.id ||
            (!o.med_cart_id && (o.med_cart_name ?? '').trim().toLowerCase() === c.name.trim().toLowerCase())
        ).length,
      }));
    }
    const names = new Set<string>();
    dueOrders.forEach((o) => {
      if (o.med_cart_name) names.add(o.med_cart_name.trim());
    });
    return Array.from(names).map((n) => ({
      id: n,
      label: n,
      count: dueOrders.filter((o) => (o.med_cart_name ?? '').trim() === n).length,
    }));
  }, [liveCarts, marBoard]);

  const residentInfo = useCallback(
    (order: MarBoardOrder) => {
      const r = residents.find((x) => x.id === order.resident_id);
      const legal = r ? `${r.first_name} ${r.last_name}`.trim() : (order.resident_mrn ?? 'Resident');
      const pref =
        r?.preferred_name &&
        r.preferred_name.trim().toLowerCase() !== r.first_name.trim().toLowerCase()
          ? r.preferred_name.trim()
          : null;
      let room: string | null = null;
      if (r?.current_bed_id) {
        for (const w of wings) {
          const bed = w.beds.find((b) => b.id === r.current_bed_id);
          if (bed) {
            room = bed.bed_label ? `${bed.room_number}-${bed.bed_label}` : bed.room_number;
            break;
          }
        }
      }
      return {
        legal,
        pref,
        formatted: pref ? `"${pref}" ${legal}` : legal,
        room,
        hasPhoto: Boolean(order.resident_has_photo ?? r?.has_photo),
      };
    },
    [residents, wings]
  );

  const partHoldTexts = (part: MedicationOrderPartRead | null | undefined): string[] =>
    (part?.hold_rules ?? [])
      .map((r) => {
        const free = (r.free_text ?? '').trim();
        if (free) return free;
        if (r.metric && r.operator && typeof r.threshold === 'number') {
          return `${r.metric.toUpperCase()} ${r.operator} ${r.threshold}`;
        }
        return '';
      })
      .filter(Boolean);

  const residentAllergyText = (resident: ResidentRead | undefined): string | null => {
    if (!resident?.allergies) return null;
    const entries = Object.entries(resident.allergies);
    if (entries.length === 0) return null;
    return entries
      .map(([substance, reaction]) =>
        typeof reaction === 'string' && reaction.trim()
          ? `${substance} (${reaction.trim()})`
          : substance
      )
      .join(', ');
  };

  const nextDueTime = (
    cards: Array<{ order: MarBoardOrder; part: MedicationOrderPartRead | null }>
  ): string | null => {
    const times = cards
      .flatMap(({ order, part }) =>
        (part?.scheduled_times?.length ? part.scheduled_times : order.schedules) ?? []
      )
      .filter((t) => /^\d{1,2}:\d{2}/.test(t));
    if (times.length === 0) {
      return cards.some(({ order, part }) => (part?.part_type ?? order.order_type) === 'prn')
        ? 'PRN'
        : null;
    }
    const toMin = (t: string) => {
      const [h, m] = t.split(':').map(Number);
      return (h || 0) * 60 + (m || 0);
    };
    const sorted = Array.from(new Set(times)).sort((a, b) => toMin(a) - toMin(b));
    const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
    return sorted.find((t) => toMin(t) >= nowMin) ?? sorted[0];
  };

  const overdueCount = useMemo(
    () =>
      (passBoard?.orders ?? []).reduce(
        (count, order) =>
          count +
          (order.parts ?? []).filter((part) => part.due_bucket === 'overdue').length,
        0
      ),
    [passBoard]
  );

  const passCards = useMemo(() => {
    const cards: {
      key: string;
      order: MarBoardOrder;
      part: MedicationOrderPartRead | null;
      seq: number;
      totalParts: number;
    }[] = [];
    const isPrnFilter = shiftWindow === 'prn';
    (passBoard?.orders ?? []).forEach((order) => {
      // Order type filter (applied at order level)
      if (orderType !== 'all') {
        const ot = String(order.order_type ?? '').toLowerCase();
        if (orderType === 'medication' && !['medication', 'routine', 'prn', 'sliding_scale'].includes(ot)) return;
        if (orderType === 'treatment' && ot !== 'treatment') return;
        if (orderType === 'adl' && ot !== 'adl') return;
      }
      const parts = order.parts ?? [];
      if (parts.length === 0) {
        // No parts: show order-level card unless PRN filter is active and order is PRN
        if (isPrnFilter && String(order.order_type ?? '').toLowerCase() === 'prn') {
          cards.push({ key: order.order_id, order, part: null, seq: 1, totalParts: 1 });
        } else if (!isPrnFilter) {
          cards.push({ key: order.order_id, order, part: null, seq: 1, totalParts: 1 });
        }
        return;
      }
      parts.forEach((p) => {
        const partType = String(p.part_type ?? '').toLowerCase();
        const isPrnPart = partType === 'prn';
        // Show PRNs OFF: hide PRN parts
        if (!showPrns && isPrnPart) return;
        // PRN filter active: only PRN parts
        if (isPrnFilter && !isPrnPart) return;
        // Shift window status filter
        if (shiftWindow !== 'all' && !isPrnFilter && (p.status === 'upcoming' || p.status === 'completed')) return;
        cards.push({
          key: p.id,
          order,
          part: p,
          seq: p.tq1_sequence || p.part_number,
          totalParts: parts.length,
        });
      });
    });
    // Pin overdue orders at the top of Due Now so late doses are immediately visible
    cards.sort((a, b) => {
      const aOver = a.part?.due_bucket === 'overdue' ? 0 : 1;
      const bOver = b.part?.due_bucket === 'overdue' ? 0 : 1;
      return aOver - bOver;
    });
    return cards;
  }, [passBoard, shiftWindow, showPrns, orderType]);

  // Group due/overdue pass cards by resident for the residents-first Shift Med Pass board.
  const passCardsByResident = useMemo(() => {
    const grouped = new Map<string, (typeof passCards)[number][]>();
    for (const card of passCards) {
      const arr = grouped.get(card.order.resident_id) ?? [];
      arr.push(card);
      grouped.set(card.order.resident_id, arr);
    }
    // Sort residents: those with overdue meds first, then by resident name.
    return Array.from(grouped.entries()).sort(([, cardsA], [, cardsB]) => {
      const aOverdue = cardsA.some((c) => c.part?.due_bucket === 'overdue');
      const bOverdue = cardsB.some((c) => c.part?.due_bucket === 'overdue');
      if (aOverdue !== bOverdue) return bOverdue ? 1 : -1;
      const infoA = residentInfo(cardsA[0].order);
      const infoB = residentInfo(cardsB[0].order);
      return infoA.legal.localeCompare(infoB.legal);
    });
  }, [passCards, residentInfo]);

  const windowLabel = (w: EmarShiftWindow): string => {
    const mp = t.medPass;
    switch (w) {
      case 'due_now':
        return mp.windowDueNow;
      case 'overdue':
        return mp.windowOverdue;
      case 'am':
        return mp.windowAm;
      case 'midday':
        return mp.windowMidday;
      case 'pm':
        return mp.windowPm;
      case 'hs':
        return mp.windowHs;
      case 'prn':
        return mp.windowPrn;
      default:
        return mp.windowAll;
    }
  };

  useEffect(() => {
    if (!resolvedFacilityId) {
      setMarBoard(null);
      setReceiveQueue([]);
      setCensusSummary(null);
      return;
    }
    let cancelled = false;
    const ctx = getApiClientContext();
    Promise.all([
      fetchEmarBoard(resolvedFacilityId, ctx).catch(() => null),
      fetchReceiveMedsQueue(resolvedFacilityId, ctx).catch(() => null),
      fetchCensusSummary(resolvedFacilityId, ctx).catch(() => null),
    ]).then(([boardRes, queueRes, censusRes]) => {
      if (cancelled) return;
      if (boardRes) setMarBoard(boardRes.data);
      if (queueRes) setReceiveQueue(queueRes.data);
      if (censusRes) setCensusSummary(censusRes.data);
    });
    return () => {
      cancelled = true;
    };
  }, [getApiClientContext, resolvedFacilityId]);

  const activeTriage = useMemo(
    () =>
      triageItems.filter((item) => {
        if (item.resolved) return false;
        if (item.category === 'billing-acuity' && !featureFlags.ENABLE_BILLING) return false;
        return true;
      }),
    [triageItems, featureFlags.ENABLE_BILLING]
  );

  const openOpsTickets = useMemo(
    () => tickets.filter((tk) => tk.targetModule === 'property' && tk.status !== 'Resolved').length,
    [tickets]
  );

  const dueNowCount = useMemo(() => marBoard?.summary.due_now ?? 0, [marBoard]);

  const activeHoldsCount = useMemo(() => {
    if (!marBoard) return 0;
    const held = (marBoard.orders ?? []).filter((o) => o.last_status === 'held').length;
    return Math.max(marBoard.summary.holds_active, held);
  }, [marBoard]);

  const handleTriageClick = (item: TriageItem) => {
    if (item.linkedStagingId) {
      setActiveWorkspace('emar');
      openStagingItem(item.linkedStagingId);
      return;
    }
    if (
      item.linkedWorkspace === 'billing' &&
      activeRole.permissions.workspaces.billing &&
      featureFlags.ENABLE_BILLING
    ) {
      setActiveWorkspace('billing');
      return;
    }
    if (item.category === 'kno2-ccd' || item.category === 'wearable') {
      setActiveWorkspace('census');
      return;
    }
    setActiveWorkspace('emar');
  };

  const triageIcon = (cat: TriageItem['category']) => {
    switch (cat) {
      case 'ai-staging':
        return <Sparkles className="h-4 w-4 text-[var(--accent-warm)]" />;
      case 'vitals-hold':
        return <AlertCircle className="h-4 w-4 text-[var(--accent-danger)]" />;
      case 'kno2-ccd':
        return <FileHeart className="h-4 w-4 text-[var(--accent-primary)]" />;
      case 'wearable':
        return <Watch className="h-4 w-4 text-[var(--accent-danger)]" />;
      case 'billing-acuity':
        return <CreditCard className="h-4 w-4 text-[var(--accent-primary)]" />;
    }
  };

  const eh = t.emarHub;

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-5 sm:p-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--text-muted)]">
            <span className="font-medium text-[var(--text-secondary)]">
              {activeProperty?.name ?? activeCommunity.name}
            </span>
            <span>·</span>
            <span>{activeStateRulebook.stateName}</span>
            <span>·</span>
            <span>{activeStaff.name}</span>
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            {t.today.greeting}
          </h1>
          <p className="text-[13px] text-[var(--text-secondary)] max-w-2xl">
            {eh.todayHudSubtitle}
          </p>
        </div>
      </div>

      {/* Live 4-Card Shift HUD — Every Card Jumps Directly to Its Canonical Workspace */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => setActiveWorkspace('emar')}
          className="group rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 text-left transition hover:border-indigo-400/50 hover:bg-indigo-500/[0.04] cursor-pointer space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium text-[var(--text-muted)]">
              {eh.todayCardMedsTitle}
            </span>
            <ClipboardCheck className="h-4 w-4 text-indigo-400" />
          </div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-3xl font-semibold tabular-nums text-[var(--text-primary)]">
              {dueNowCount}
            </span>
            <span className="text-[13px] text-[var(--text-secondary)]">
              {eh.kpiDueNow.toLowerCase()}
              {activeHoldsCount > 0 ? ` · ${activeHoldsCount} ${eh.statusHold.toLowerCase()}` : ''}
            </span>
          </div>
          <div className="flex items-center justify-between pt-1 text-[13px] font-medium text-indigo-300">
            <span>{eh.navLabel}</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveWorkspace('emar');
            openEmarTab('receive-meds');
          }}
          className="group rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 text-left transition hover:border-amber-400/50 hover:bg-amber-500/[0.04] cursor-pointer space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium text-[var(--text-muted)]">
              {eh.kpiReceiveMeds}
            </span>
            <Inbox className="h-4 w-4 text-amber-400" />
          </div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-3xl font-semibold tabular-nums text-amber-300">
              {receiveQueue.length}
            </span>
            <span className="text-[13px] text-[var(--text-secondary)]">
              {eh.todayCardReceiveSub}
            </span>
          </div>
          <div className="flex items-center justify-between pt-1 text-[13px] font-medium text-amber-300">
            <span>{eh.tabReceiveMeds}</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveWorkspace('census')}
          className="group rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 text-left transition hover:border-emerald-400/50 hover:bg-emerald-500/[0.04] cursor-pointer space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium text-[var(--text-muted)]">
              {eh.residentsNavLabel}
            </span>
            <BedDouble className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-3xl font-semibold tabular-nums text-[var(--text-primary)]">
              {censusSummary?.occupied_units ?? 0}
            </span>
            <span className="text-[13px] text-[var(--text-secondary)] tabular-nums">
              / {censusSummary?.total_units ?? 0} ({Math.round(censusSummary?.occupancy_pct ?? 0)}%)
            </span>
          </div>
          <div className="flex items-center justify-between pt-1 text-[13px] font-medium text-emerald-300">
            <span>{eh.residentsNavSub}</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveWorkspace('property')}
          className="group rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 text-left transition hover:border-sky-400/50 hover:bg-sky-500/[0.04] cursor-pointer space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium text-[var(--text-muted)]">
              {eh.operationsNavLabel}
            </span>
            <Wrench className="h-4 w-4 text-sky-400" />
          </div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-3xl font-semibold tabular-nums text-[var(--text-primary)]">
              {openOpsTickets}
            </span>
            <span className="text-[13px] text-[var(--text-secondary)]">
              {eh.todayCardOpsSub}
            </span>
          </div>
          <div className="flex items-center justify-between pt-1 text-[13px] font-medium text-sky-300">
            <span>{eh.operationsNavSub}</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </div>
        </button>
      </div>

      {/* Live Shift Med Pass Queue — canonical home for passing what's due */}
      <section className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {t.medPass.queueTitle}
            </h2>
            <p className="text-[13px] text-[var(--text-secondary)] mt-0.5">{t.medPass.queueSubtitle}</p>
          </div>
          <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[13px] font-medium tabular-nums text-[var(--text-secondary)]">
            {passCards.length}
          </span>
        </div>

        <div className="space-y-2">
          {/* Compact Shift Scope Bar (live facility shifts) */}
          {(facilityShiftConfig?.shifts?.length ?? 0) > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[13px] text-[var(--text-muted)]">Shift:</span>
              <button
                type="button"
                onClick={() => setSelectedShiftCode('ALL')}
                className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition cursor-pointer ${
                  selectedShiftCode === 'ALL'
                    ? 'border-sky-400/50 bg-sky-500/20 text-sky-200'
                    : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                All Shifts
              </button>
              {(facilityShiftConfig?.shifts ?? []).map((sh) => {
                // Detect currently active shift using the facility's IANA timezone
                const facTz =
                  (activeProperty as { timezone?: string | null } | null)?.timezone ||
                  'America/Denver';
                let isActiveNow = false;
                try {
                  const parts = new Intl.DateTimeFormat('en-US', {
                    timeZone: facTz,
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  }).formatToParts(new Date());
                  const hh = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
                  const mm = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
                  const nowMin = hh * 60 + mm;
                  const [shH, shM] = sh.start_time.split(':').map(Number);
                  const [ehH, ehM] = sh.end_time.split(':').map(Number);
                  const startMin = shH * 60 + (shM || 0);
                  const endMin = ehH * 60 + (ehM || 0);
                  isActiveNow =
                    endMin <= startMin
                      ? nowMin >= startMin || nowMin < endMin
                      : nowMin >= startMin && nowMin < endMin;
                } catch {
                  isActiveNow = false;
                }
                return (
                  <button
                    key={sh.code}
                    type="button"
                    onClick={() => {
                      setSelectedShiftCode(sh.code);
                      setShiftWindow('all');
                    }}
                    className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition cursor-pointer ${
                      selectedShiftCode === sh.code
                        ? 'border-sky-400/50 bg-sky-500/20 text-sky-200'
                        : isActiveNow
                          ? 'border-emerald-400/40 bg-emerald-500/[0.08] text-emerald-100 hover:border-emerald-400/60'
                          : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {isActiveNow && (
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-emerald-400"
                        title={`Active now (${facTz})`}
                      />
                    )}
                    {sh.name}{' '}
                    <span className="font-mono text-[13px] opacity-75">
                      ({sh.start_time.slice(0, 5)}–{sh.end_time.slice(0, 5)})
                    </span>
                    {isActiveNow && (
                      <span className="rounded bg-emerald-500/20 px-1 py-px text-[13px] font-semibold uppercase tracking-wide text-emerald-200">
                        Active
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Pass Round Pills (Due Now includes Overdue pinned at top; live configured buckets incl. PM) */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[13px] text-[var(--text-muted)]">
              {t.medPass.timeFilterLabel}
            </span>
            {SHIFT_WINDOWS.map((w) => {
              const bucketMatch = passBuckets.find((b) => b.id.toLowerCase() === w);
              const label = bucketMatch ? bucketMatch.label : windowLabel(w);
              const isActive = selectedShiftCode === 'ALL' && shiftWindow === w;
              const isOverdueUrgent = w === 'overdue' && overdueCount > 0;
              return (
                <button
                  key={w}
                  type="button"
                  onClick={() => {
                    setSelectedShiftCode('ALL');
                    setShiftWindow(w);
                  }}
                  aria-pressed={isActive}
                  data-status-signal={isOverdueUrgent ? 'true' : undefined}
                  className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition cursor-pointer ${
                    isOverdueUrgent
                      ? 'border-2 border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                      : isActive
                        ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                        : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {isOverdueUrgent && <AlertTriangle className="h-4 w-4" aria-hidden="true" />}
                  {label}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[13px] text-[var(--text-muted)]">
              {t.medPass.cartFilterLabel}
            </span>
            <button
              type="button"
              onClick={() => {
                setMedCart('ALL');
                setSelectedMedCartId(null);
              }}
              aria-pressed={medCart === 'ALL'}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition cursor-pointer ${
                medCart === 'ALL'
                  ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200'
                  : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span>{t.medPass.allCarts}</span>
              <span className="rounded-full bg-white/10 px-1.5 py-px font-mono text-[13px] tabular-nums">
                {marBoard?.orders.length ?? passCards.length}
              </span>
            </button>
            {cartOptions.map((cart) => (
              <button
                key={cart.id}
                type="button"
                onClick={() => {
                  setMedCart(cart.id);
                  if (liveCarts.some((c) => c.id === cart.id)) setSelectedMedCartId(cart.id);
                }}
                aria-pressed={medCart === cart.id}
                className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition cursor-pointer ${
                  medCart === cart.id
                    ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200'
                    : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span>{cart.label}</span>
                <span className="rounded-full bg-white/10 px-1.5 py-px font-mono text-[13px] tabular-nums">
                  {cart.count}
                </span>
              </button>
            ))}
          </div>
          {/* Show PRNs toggle + Order Type filter */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[13px] text-[var(--text-muted)]">
              Show PRNs:
            </span>
            <button
              type="button"
              onClick={() => setShowPrns((v) => !v)}
              aria-pressed={showPrns}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition cursor-pointer ${
                showPrns
                  ? 'border-[var(--accent-success)] bg-[var(--accent-success-soft)] text-[var(--accent-success)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}>
              {showPrns ? 'On' : 'Off'}
            </button>
            <span className="w-px h-4 bg-[var(--border-subtle)] mx-0.5"></span>
            <span className="mr-1 text-[13px] text-[var(--text-muted)]">
              Order Type:
            </span>
            {[
              { id: 'all', label: 'All' },
              { id: 'medication', label: 'Medications' },
              { id: 'treatment', label: 'Treatments' },
              { id: 'adl', label: 'ADLs' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setOrderType(opt.id as 'all' | 'medication' | 'treatment' | 'adl')}
                aria-pressed={orderType === opt.id}
                className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition cursor-pointer ${
                  orderType === opt.id
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}>
                {opt.label}
              </button>
            ))}
          </div>
          {/* View toggle: By Resident (default) / By Medication */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[13px] text-[var(--text-muted)]">View:</span>
            <button
              type="button"
              onClick={() => setViewMode('by-resident')}
              aria-pressed={viewMode === 'by-resident'}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition cursor-pointer ${
                viewMode === 'by-resident'
                  ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                  : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              By Resident
            </button>
            <button
              type="button"
              onClick={() => setViewMode('by-medication')}
              aria-pressed={viewMode === 'by-medication'}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-2 text-[13px] font-medium transition cursor-pointer ${
                viewMode === 'by-medication'
                  ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                  : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              By Medication
            </button>
          </div>
        </div>

        {passLoading ? (
          <div className="rounded-xl border border-white/10 bg-white/[0.02] px-4 py-6 text-center text-[13px] text-[var(--text-muted)]">
            {t.medPass.loadingQueue}
          </div>
        ) : passCards.length === 0 ? (
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.05] px-4 py-6 text-center text-[13px] text-emerald-200">
            {t.medPass.emptyQueue}
          </div>
        ) : (
          viewMode === 'by-resident' ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {passCardsByResident.map(([residentId, cards]) => {
                const first = cards[0];
                const info = residentInfo(first.order);
                const dueCount = cards.filter((c) => c.part?.due_bucket !== 'overdue').length;
                const overdueCount = cards.filter((c) => c.part?.due_bucket === 'overdue').length;
                const isExpanded = expandedResidentId === residentId;
                const resident = residents.find((r) => r.id === first.order.resident_id);
                const allergyText = residentAllergyText(resident);
                const codeStatus = resident?.code_status?.trim() || null;
                const fallRisk = Boolean(resident?.fall_risk);
                const isolationPrecaution = Boolean(resident?.isolation_precaution);
                const medNames = Array.from(
                  new Set(
                    cards.map(({ order }) =>
                      order.is_controlled && order.dea_schedule
                        ? `${order.medication_name} (${order.dea_schedule})`
                        : order.medication_name
                    )
                  )
                );
                const holdTexts = Array.from(
                  new Set(
                    cards.flatMap(({ order, part }) => [
                      ...(order.vitals_hold_rule
                        ? [formatVitalsHoldRule(order.vitals_hold_rule)]
                        : []),
                      ...partHoldTexts(part),
                    ])
                  )
                ).filter(Boolean);
                const dueTime = nextDueTime(cards);
                return (
                  <div
                    key={residentId}
                    className={`rounded-xl border p-3 space-y-2 transition ${
                      isExpanded
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]/20'
                        : overdueCount > 0
                          ? 'border-[var(--border-subtle)] border-l-4 border-l-[var(--accent-danger)] bg-[var(--bg-subtle)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <button
                        type="button"
                        onClick={() => openResidentChart(first.order.resident_id)}
                        className="flex min-h-11 min-w-0 flex-1 items-start gap-3 rounded-lg text-left hover:text-[var(--accent-primary)] cursor-pointer"
                        title={`Open Face Sheet for ${info.legal}`}
                      >
                        <ResidentAvatar
                          residentId={first.order.resident_id}
                          name={info.legal}
                          hasPhoto={info.hasPhoto}
                          size="md"
                        />
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="block text-sm font-semibold text-[var(--text-primary)] break-words hover:underline">
                            {info.formatted}
                          </span>
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-[var(--text-muted)]">
                            {info.room && <span>Room {info.room}</span>}
                            <span className="font-mono tabular-nums">{first.order.resident_mrn}</span>
                            {(first.order.med_cart_name ?? first.order.wing_name) && (
                              <span>{first.order.med_cart_name ?? first.order.wing_name}</span>
                            )}
                          </span>
                        </span>
                      </button>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {overdueCount > 0 && (
                            <span
                              data-status-signal="true"
                              className="inline-flex items-center gap-1 rounded-full border-2 border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-2.5 py-1 text-[13px] font-semibold text-[var(--accent-danger)]"
                            >
                              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                              {t.medPass.overdueBadge}
                            </span>
                          )}
                          {dueCount > 0 && (
                            <span
                              data-status-signal="true"
                              className="rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 text-[13px] font-semibold text-emerald-200"
                            >
                              {dueCount} due
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setExpandedResidentId(isExpanded ? null : residentId)}
                          aria-expanded={isExpanded}
                          aria-controls={`resident-pass-${residentId}`}
                          aria-label={
                            isExpanded
                              ? `Hide medications for ${info.legal}`
                              : `Show medications for ${info.legal}`
                          }
                          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          {isExpanded ? (
                            <ChevronUp className="h-5 w-5" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-5 w-5" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Safety floor strip — always visible, never collapsed or truncated */}
                    <div className="space-y-1 border-t border-[var(--border-subtle)] pt-2 text-[13px] leading-snug">
                      {allergyText && (
                        <p className="flex items-start gap-1.5 font-medium text-[var(--accent-danger)]">
                          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                          <span className="break-words">Allergies: {allergyText}</span>
                        </p>
                      )}
                      {(codeStatus || fallRisk || isolationPrecaution) && (
                        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[var(--text-secondary)]">
                          {codeStatus && (
                            <span className="font-medium text-[var(--text-primary)]">
                              Code: {codeStatus}
                            </span>
                          )}
                          {fallRisk && <span className="font-medium text-amber-200">Fall risk</span>}
                          {isolationPrecaution && (
                            <span className="font-medium text-amber-200">Isolation precautions</span>
                          )}
                        </p>
                      )}
                      {medNames.length > 0 && (
                        <p className="break-words text-[var(--text-primary)]">
                          <span className="font-medium text-[var(--text-secondary)]">Meds: </span>
                          {medNames.join(' · ')}
                        </p>
                      )}
                      {holdTexts.length > 0 && (
                        <p className="flex items-start gap-1.5 font-medium text-amber-200">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                          <span className="break-words">Hold: {holdTexts.join(' · ')}</span>
                        </p>
                      )}
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[var(--text-secondary)]">
                        <span className="font-mono tabular-nums text-[var(--text-primary)]">
                          {dueTime ? `Next due ${dueTime}` : 'No scheduled time'}
                        </span>
                        {overdueCount > 0 && (
                          <span className="font-medium text-[var(--accent-danger)]">
                            {overdueCount} overdue
                          </span>
                        )}
                      </p>
                    </div>

                    {isExpanded && (
                      <div
                        id={`resident-pass-${residentId}`}
                        className="mt-2 space-y-2 border-t border-[var(--border-subtle)] pt-3"
                      >
                        {cards.map(({ key, order, part, seq, totalParts }) => {
                          const cardInfo = residentInfo(order);
                          const badge = formatClinicalPartBadge(
                            part?.part_type ?? order.order_type,
                            seq,
                            totalParts,
                            {
                              schedulePrefix: eh.schedulePrefix,
                              stepOfTemplate: eh.stepOfTemplate,
                              routineShort: eh.partTypeRoutineShort,
                              prnShort: eh.typePrn,
                              slidingScaleShort: eh.typeSlidingScale,
                            }
                          );
                          const sub = cleanPartSublabel(part?.part_label);
                          const times = part?.scheduled_times?.length ? part.scheduled_times : order.schedules;
                          const isOverdue = part?.due_bucket === 'overdue';
                          const cardHoldTexts = [
                            ...(order.vitals_hold_rule
                              ? [formatVitalsHoldRule(order.vitals_hold_rule)]
                              : []),
                            ...partHoldTexts(part),
                          ].filter(Boolean);
                          return (
                            <div
                              key={key}
                              className={`rounded-xl border p-3 space-y-2 ${
                                isOverdue
                                  ? 'border-2 border-[var(--accent-danger)] bg-[var(--accent-danger-soft)]/25'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]'
                              }`}
                            >
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  {isOverdue ? (
                                    <span
                                      data-status-signal="true"
                                      className="inline-flex items-center gap-1 rounded-full border-2 border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-2 py-1 text-[13px] font-semibold text-[var(--accent-danger)]"
                                    >
                                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                                      {t.medPass.overdueBadge}
                                    </span>
                                  ) : part?.due_bucket === 'due_now' ? (
                                    <span
                                      data-status-signal="true"
                                      className="rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-1 text-[13px] font-semibold text-emerald-200"
                                    >
                                      Due
                                    </span>
                                  ) : null}
                                  <span className="text-sm font-semibold text-[var(--text-primary)] break-words">
                                    {order.medication_name}{' '}
                                    <span className="font-normal text-[var(--text-secondary)]">
                                      · {order.strength} · {order.route}
                                    </span>
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
                                  <span className="font-semibold text-indigo-200">{badge}</span>
                                  {sub && <span className="text-[var(--text-primary)]">{sub}</span>}
                                  {order.is_controlled && (
                                    <span className="inline-flex items-center gap-1 font-semibold text-rose-200">
                                      <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                                      {order.dea_schedule ?? 'DEA'} controlled
                                    </span>
                                  )}
                                  {order.is_stat && (
                                    <span className="font-semibold text-amber-200">STAT</span>
                                  )}
                                  {times.length > 0 ? (
                                    <span className="font-mono tabular-nums text-[var(--text-primary)]">
                                      {times.join(', ')}
                                    </span>
                                  ) : (
                                    <span className="font-mono font-semibold text-sky-200">
                                      {(part?.part_type ?? order.order_type) === 'sliding_scale' ||
                                      /insulin/i.test(order.medication_name)
                                        ? 'AC Meals · BG Check'
                                        : (part?.part_type ?? order.order_type) === 'prn'
                                          ? 'PRN · As Needed'
                                          : order.frequency || 'Scheduled'}
                                    </span>
                                  )}
                                </div>
                                {cardHoldTexts.length > 0 && (
                                  <p className="flex items-start gap-1.5 text-[13px] font-medium text-amber-200">
                                    <AlertTriangle
                                      className="mt-0.5 h-4 w-4 shrink-0"
                                      aria-hidden="true"
                                    />
                                    <span className="break-words">
                                      Hold: {cardHoldTexts.join(' · ')}
                                    </span>
                                  </p>
                                )}
                                {part?.part_instructions && (
                                  <p className="text-[13px] leading-relaxed text-[var(--text-secondary)] break-words">
                                    {part.part_instructions}
                                  </p>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedCardKey(key);
                                    setDetailModalTarget({ order, residentName: cardInfo.formatted });
                                  }}
                                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3.5 py-2 text-[13px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] transition cursor-pointer"
                                >
                                  <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                                  View Details
                                </button>
                                <button
                                  type="button"
                                  data-solid-cta
                                  onClick={() => {
                                    setSelectedCardKey(key);
                                    setAdminTarget({ order, part, totalParts });
                                  }}
                                  style={{ backgroundColor: 'var(--accent-primary)' }}
                                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-4 py-2 text-[13px] font-semibold text-white hover:opacity-90 transition cursor-pointer"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  {eh.administerBtn}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) :
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {passCards.map(({ key, order, part, seq, totalParts }) => {
                const info = residentInfo(order);
                const badge = formatClinicalPartBadge(
                  part?.part_type ?? order.order_type,
                  seq,
                  totalParts,
                  {
                    schedulePrefix: eh.schedulePrefix,
                    stepOfTemplate: eh.stepOfTemplate,
                    routineShort: eh.partTypeRoutineShort,
                    prnShort: eh.typePrn,
                    slidingScaleShort: eh.typeSlidingScale,
                  }
                );
                const sub = cleanPartSublabel(part?.part_label);
                const times = part?.scheduled_times?.length ? part.scheduled_times : order.schedules;
                const isOverdue = part?.due_bucket === 'overdue';
                const isCardSelected = selectedCardKey === key;
                const resident = residents.find((r) => r.id === order.resident_id);
                const allergyText = residentAllergyText(resident);
                const codeStatus = resident?.code_status?.trim() || null;
                const fallRisk = Boolean(resident?.fall_risk);
                const isolationPrecaution = Boolean(resident?.isolation_precaution);
                const cardHoldTexts = [
                  ...(order.vitals_hold_rule
                    ? [formatVitalsHoldRule(order.vitals_hold_rule)]
                    : []),
                  ...partHoldTexts(part),
                ].filter(Boolean);
                return (
                  <div
                    key={key}
                    className={`rounded-xl border p-4 space-y-3 transition ${
                      isCardSelected
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]/25 ring-2 ring-[var(--accent-primary)]/40'
                        : isOverdue
                          ? 'border-2 border-[var(--accent-danger)] bg-[var(--accent-danger-soft)]/25'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <button
                        type="button"
                        onClick={() => openResidentChart(order.resident_id)}
                        className="flex min-h-11 min-w-0 flex-1 items-start gap-3 rounded-lg text-left hover:text-[var(--accent-primary)] cursor-pointer"
                        title={`Open Face Sheet for ${info.legal}`}
                      >
                        <ResidentAvatar
                          residentId={order.resident_id}
                          name={info.legal}
                          hasPhoto={info.hasPhoto}
                          size="md"
                        />
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="block text-sm font-semibold text-[var(--text-primary)] break-words hover:underline">
                            {info.formatted}
                          </span>
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-[var(--text-muted)]">
                            <span className="font-mono tabular-nums text-[var(--accent-primary)]">
                              {order.resident_mrn}
                            </span>
                            {info.room && <span>Room {info.room}</span>}
                            {(order.med_cart_name ?? order.wing_name) && (
                              <span>{order.med_cart_name ?? order.wing_name}</span>
                            )}
                          </span>
                        </span>
                      </button>
                      {isOverdue && (
                        <span
                          data-status-signal="true"
                          className="inline-flex shrink-0 items-center gap-1 rounded-full border-2 border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-2.5 py-1 text-[13px] font-semibold text-[var(--accent-danger)]"
                        >
                          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                          {t.medPass.overdueBadge}
                        </span>
                      )}
                    </div>
                    <div className="space-y-1 text-[13px]">
                      {(allergyText || codeStatus || fallRisk || isolationPrecaution) && (
                        <div className="space-y-0.5 border-t border-[var(--border-subtle)] pt-2 leading-snug">
                          {allergyText && (
                            <p className="flex items-start gap-1.5 font-medium text-[var(--accent-danger)]">
                              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                              <span className="break-words">Allergies: {allergyText}</span>
                            </p>
                          )}
                          {(codeStatus || fallRisk || isolationPrecaution) && (
                            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[var(--text-secondary)]">
                              {codeStatus && (
                                <span className="font-medium text-[var(--text-primary)]">
                                  Code: {codeStatus}
                                </span>
                              )}
                              {fallRisk && (
                                <span className="font-medium text-amber-200">Fall risk</span>
                              )}
                              {isolationPrecaution && (
                                <span className="font-medium text-amber-200">
                                  Isolation precautions
                                </span>
                              )}
                            </p>
                          )}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[var(--text-primary)] break-words">
                          {order.medication_name}{' '}
                          <span className="font-normal text-[var(--text-secondary)]">
                            · {order.strength} · {order.route}
                          </span>
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-semibold text-indigo-200">{badge}</span>
                        {sub && <span className="text-[var(--text-primary)]">{sub}</span>}
                        {order.is_controlled && (
                          <span className="inline-flex items-center gap-1 font-semibold text-rose-200">
                            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                            {order.dea_schedule ?? 'DEA'} controlled
                          </span>
                        )}
                        {order.is_stat && <span className="font-semibold text-amber-200">STAT</span>}
                        {times.length > 0 ? (
                          <span className="font-mono tabular-nums text-[var(--text-primary)]">
                            {times.join(', ')}
                          </span>
                        ) : (
                          <span className="font-mono font-semibold text-sky-200">
                            {(part?.part_type ?? order.order_type) === 'sliding_scale' ||
                            /insulin/i.test(order.medication_name)
                              ? 'AC Meals · BG Check'
                              : (part?.part_type ?? order.order_type) === 'prn'
                                ? 'PRN · As Needed'
                                : order.frequency || 'Scheduled'}
                          </span>
                        )}
                      </div>
                      {cardHoldTexts.length > 0 && (
                        <p className="flex items-start gap-1.5 font-medium text-amber-200">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                          <span className="break-words">Hold: {cardHoldTexts.join(' · ')}</span>
                        </p>
                      )}
                      {part?.part_instructions && (
                        <p className="text-[13px] leading-relaxed text-[var(--text-secondary)] break-words">
                          {part.part_instructions}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCardKey(key);
                          setDetailModalTarget({ order, residentName: info.formatted });
                        }}
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3.5 py-2 text-[13px] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] transition cursor-pointer"
                      >
                        <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        View Details
                      </button>
                      <button
                        type="button"
                        data-solid-cta
                        onClick={() => {
                          setSelectedCardKey(key);
                          setAdminTarget({ order, part, totalParts });
                        }}
                        style={{ backgroundColor: 'var(--accent-primary)' }}
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-4 py-2 text-[13px] font-semibold text-white hover:opacity-90 transition cursor-pointer"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        {eh.administerBtn}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
        )}
      </section>

      {adminTarget && (
        <ModalErrorBoundary
          onClose={() => setAdminTarget(null)}
          title="Unable to open Pass Med modal"
        >
          <AdministerMedModal
            order={adminTarget.order}
            part={adminTarget.part}
            totalParts={adminTarget.totalParts}
            residentName={residentInfo(adminTarget.order).formatted}
            actorId={liveProfile?.id ?? null}
            actorName={liveProfile?.full_name || activeStaff.name}
            onClose={() => setAdminTarget(null)}
            onRecorded={(admin) => {
              const target = adminTarget;
              setAdminTarget(null);
              pushToast({
                title: eh.medRecordedToastTitle,
                detail: `${target.order.medication_name} · ${admin.status.toUpperCase()}`,
                tone: admin.status === 'held' ? 'amber' : 'matcha',
              });
              void loadMedPass();
            }}
          />
        </ModalErrorBoundary>
      )}

      {scheduleEditorOrder && (
        <ModalErrorBoundary
          onClose={() => setScheduleEditorOrder(null)}
          title="Unable to open Schedule Editor"
        >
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
              void loadMedPass();
            }}
          />
        </ModalErrorBoundary>
      )}

      {detailModalTarget && (
        <ModalErrorBoundary
          onClose={() => setDetailModalTarget(null)}
          title="Unable to open Order Details modal"
        >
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
              void loadMedPass();
            }}
          />
        </ModalErrorBoundary>
      )}

      {/* Needs Your Eyes — Calm Clinical Triage Queue */}
      <section className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {t.today.needsYourEyes}
            </h2>
            <p className="text-[13px] text-[var(--text-secondary)] mt-0.5">
              {eh.todayTriageSubtitle}
            </p>
          </div>
          <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[13px] font-medium tabular-nums text-[var(--text-secondary)]">
            {activeTriage.length}
          </span>
        </div>

        {activeTriage.length === 0 ? (
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.05] px-4 py-5 text-center text-[13px] text-emerald-200">
            {t.today.completed}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {activeTriage.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleTriageClick(item)}
                className="group flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-4 text-left transition hover:border-indigo-400/50 hover:bg-white/[0.04] cursor-pointer"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="mt-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2 shrink-0">
                    {triageIcon(item.category)}
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[13px] font-semibold text-indigo-300">
                        {item.residentId}
                      </span>
                      <span className="text-[13px] text-[var(--text-muted)] tabular-nums">
                        {item.timestamp}
                      </span>
                    </div>
                    <h3 className="text-[13px] font-semibold text-white group-hover:text-indigo-200 transition">
                      {item.title}
                    </h3>
                    <p className="text-[13px] text-[var(--text-secondary)] break-words">
                      {item.subtitle}
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] group-hover:text-indigo-300 mt-1 transition" />
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
