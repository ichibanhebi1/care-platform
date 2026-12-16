import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BedDouble,
  ClipboardCheck,
  CreditCard,
  FileHeart,
  Inbox,
  Sparkles,
  Watch,
  Wrench,
} from 'lucide-react';
import {
  fetchCensusSummary,
  fetchEmarBoard,
  fetchReceiveMedsQueue,
  type CensusSummary,
  type InboundPharmacyOrderRead,
  type MarBoardRead,
} from '../api';
import { useSymphony } from '../context/SymphonyContext';
import { useLiveAuth } from '../features/auth/LiveAuthContext';
import { ResidentialOperationsHome } from '../features/census/ResidentialOperationsHome';
import type { TriageItem } from '../types';

const FALLBACK_FACILITY_UUID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

export const TodayView: React.FC = () => {
  const {
    activeStaff,
    activeRole,
    activeProperty,
    activePropertyId,
    triageItems,
    tickets,
    openStagingItem,
    setActiveWorkspace,
    featureFlags,
    activeCommunity,
    activeStateRulebook,
    isActivePropertyClinical,
    getApiClientContext,
    t,
  } = useSymphony();
  const { facilityId: liveFacilityId } = useLiveAuth();

  // Strict Global Mode Adaptation: render calm Residential Operations Overview when clinical_enabled === false
  if (!isActivePropertyClinical) {
    return <ResidentialOperationsHome />;
  }

  const resolvedFacilityId = useMemo(() => {
    if (activePropertyId && activePropertyId !== 'all') return activePropertyId;
    if (activeProperty?.id) return activeProperty.id;
    if (liveFacilityId) return liveFacilityId;
    return FALLBACK_FACILITY_UUID;
  }, [activeProperty?.id, activePropertyId, liveFacilityId]);

  const [marBoard, setMarBoard] = useState<MarBoardRead | null>(null);
  const [receiveQueue, setReceiveQueue] = useState<InboundPharmacyOrderRead[]>([]);
  const [censusSummary, setCensusSummary] = useState<CensusSummary | null>(null);

  useEffect(() => {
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

  const dueNowCount = useMemo(() => {
    if (!marBoard) return 0;
    const orders = marBoard.orders ?? [];
    return orders.length > 0
      ? orders.filter((o) => o.last_status !== 'given').length
      : marBoard.summary.due_now;
  }, [marBoard]);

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
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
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
          <p className="text-xs text-[var(--text-secondary)] max-w-2xl">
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
            <span className="text-xs font-medium text-[var(--text-muted)]">
              {eh.todayCardMedsTitle}
            </span>
            <ClipboardCheck className="h-4 w-4 text-indigo-400" />
          </div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-3xl font-semibold tabular-nums text-[var(--text-primary)]">
              {dueNowCount}
            </span>
            <span className="text-xs text-[var(--text-secondary)]">
              {eh.kpiDueNow.toLowerCase()}
              {activeHoldsCount > 0 ? ` · ${activeHoldsCount} ${eh.statusHold.toLowerCase()}` : ''}
            </span>
          </div>
          <div className="flex items-center justify-between pt-1 text-xs font-medium text-indigo-300">
            <span>{eh.navLabel}</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveWorkspace('emar')}
          className="group rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 text-left transition hover:border-amber-400/50 hover:bg-amber-500/[0.04] cursor-pointer space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--text-muted)]">
              {eh.kpiReceiveMeds}
            </span>
            <Inbox className="h-4 w-4 text-amber-400" />
          </div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-3xl font-semibold tabular-nums text-amber-300">
              {receiveQueue.length}
            </span>
            <span className="text-xs text-[var(--text-secondary)]">
              {eh.todayCardReceiveSub}
            </span>
          </div>
          <div className="flex items-center justify-between pt-1 text-xs font-medium text-amber-300">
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
            <span className="text-xs font-medium text-[var(--text-muted)]">
              {eh.residentsNavLabel}
            </span>
            <BedDouble className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-3xl font-semibold tabular-nums text-[var(--text-primary)]">
              {censusSummary?.occupied_units ?? 0}
            </span>
            <span className="text-xs text-[var(--text-secondary)] tabular-nums">
              / {censusSummary?.total_units ?? 0} ({Math.round(censusSummary?.occupancy_pct ?? 0)}%)
            </span>
          </div>
          <div className="flex items-center justify-between pt-1 text-xs font-medium text-emerald-300">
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
            <span className="text-xs font-medium text-[var(--text-muted)]">
              {eh.operationsNavLabel}
            </span>
            <Wrench className="h-4 w-4 text-sky-400" />
          </div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-3xl font-semibold tabular-nums text-[var(--text-primary)]">
              {openOpsTickets}
            </span>
            <span className="text-xs text-[var(--text-secondary)]">
              {eh.todayCardOpsSub}
            </span>
          </div>
          <div className="flex items-center justify-between pt-1 text-xs font-medium text-sky-300">
            <span>{eh.operationsNavSub}</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
          </div>
        </button>
      </div>

      {/* Needs Your Eyes — Calm Clinical Triage Queue */}
      <section className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {t.today.needsYourEyes}
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              {eh.todayTriageSubtitle}
            </p>
          </div>
          <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-xs font-medium tabular-nums text-[var(--text-secondary)]">
            {activeTriage.length}
          </span>
        </div>

        {activeTriage.length === 0 ? (
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.05] px-4 py-5 text-center text-xs text-emerald-200">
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
                  <div className="mt-0.5 rounded-lg border border-white/10 bg-[#0B0F17] p-2 shrink-0">
                    {triageIcon(item.category)}
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[10.5px] font-semibold text-indigo-300">
                        {item.residentId}
                      </span>
                      <span className="text-[10.5px] text-[var(--text-muted)] tabular-nums">
                        {item.timestamp}
                      </span>
                    </div>
                    <h3 className="text-xs font-semibold text-white group-hover:text-indigo-200 transition">
                      {item.title}
                    </h3>
                    <p className="text-[11.5px] text-[var(--text-secondary)] line-clamp-2">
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
