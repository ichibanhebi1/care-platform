import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  DoorOpen,
  KeyRound,
  RefreshCw,
  Wrench,
} from 'lucide-react';
import {
  fetchCensusResidents,
  fetchCensusSummary,
  fetchWings,
  formatFriendlyApiError,
  getRecordedOccupantEvents,
  updateBedTurnStatus,
  type BedRead,
  type CensusSummary,
  type ResidentRead,
  type WingWithBeds,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';

export const ResidentialOperationsHome: React.FC = () => {
  const {
    activeProperty,
    assignedProperties,
    getApiClientContext,
    setActiveWorkspace,
    openTicketModal,
    tickets,
    activeRole,
    pushToast,
    t,
  } = useSymphony();
  const { profile: liveProfile } = useLiveAuth();

  const targetProperty = activeProperty ?? assignedProperties[0] ?? null;
  const targetPropertyId = targetProperty?.id ?? '';

  const [wings, setWings] = useState<WingWithBeds[]>([]);
  const [tenants, setTenants] = useState<ResidentRead[]>([]);
  const [summary, setSummary] = useState<CensusSummary | null>(null);
  const [loading, setLoading] = useState(false);

  const canonicalRole = (liveProfile?.active_role ?? activeRole.shortCode ?? '').toLowerCase();
  const canMarkReady = [
    'maintenance',
    'facility_admin',
    'org_admin',
    'super_admin',
    'platform_super_admin',
  ].includes(canonicalRole);

  const loadResidentialOverview = useCallback(async () => {
    if (!targetPropertyId) return;
    setLoading(true);
    try {
      const ctx = getApiClientContext();
      const [wingsRes, tenantsRes, sumRes] = await Promise.all([
        fetchWings(targetPropertyId, ctx),
        fetchCensusResidents({ facility_id: targetPropertyId }, ctx),
        fetchCensusSummary(targetPropertyId, ctx),
      ]);
      setWings(wingsRes.data);
      setTenants(tenantsRes.data);
      setSummary(sumRes.data);
    } catch {
      // keep existing state cleanly
    } finally {
      setLoading(false);
    }
  }, [getApiClientContext, targetPropertyId]);

  useEffect(() => {
    void loadResidentialOverview();
  }, [loadResidentialOverview]);

  const allUnits = useMemo(() => wings.flatMap((w) => w.beds), [wings]);
  const activeTenantByUnit = useMemo(() => {
    const map = new Map<string, ResidentRead>();
    for (const ten of tenants) {
      if (ten.current_bed_id && ten.status === 'active') {
        map.set(ten.current_bed_id, ten);
      }
    }
    return map;
  }, [tenants]);

  const totalUnits = allUnits.length > 0 ? allUnits.length : (summary?.total_units ?? 0);
  const occupiedUnits =
    allUnits.length > 0
      ? allUnits.filter((u) => Boolean(activeTenantByUnit.get(u.id)) || u.status === 'occupied')
          .length
      : (summary?.occupied_units ?? 0);
  const makeReadyUnits = useMemo(
    () =>
      allUnits.filter(
        (u) =>
          !activeTenantByUnit.get(u.id) &&
          u.status !== 'occupied' &&
          (u.turn_status !== 'ready' || u.status === 'maintenance')
      ),
    [allUnits, activeTenantByUnit]
  );
  const availableUnits =
    allUnits.length > 0
      ? allUnits.filter(
          (u) =>
            !activeTenantByUnit.get(u.id) &&
            u.status === 'available' &&
            u.turn_status === 'ready'
        ).length
      : (summary?.available_units ?? 0);
  const occupancyPct = totalUnits > 0 ? Math.round((occupiedUnits / totalUnits) * 100) : 0;

  const openMaintenanceTickets = useMemo(
    () => tickets.filter((tk) => tk.targetModule === 'property' && tk.status !== 'Resolved'),
    [tickets]
  );

  const recentMovements = useMemo(() => {
    const items: Array<{
      id: string;
      tenantName: string;
      action: string;
      unitOrDetail: string;
      timestamp: string;
      tone: 'matcha' | 'amber' | 'indigo';
    }> = [];

    for (const ten of tenants) {
      const evts = getRecordedOccupantEvents(ten.id);
      for (const evt of evts) {
        const action =
          evt.event_category === 'move_in'
            ? t.censusHud.actionMoveIn
            : evt.event_category === 'move_out'
              ? t.censusHud.actionMoveOutResidential
              : evt.event_category === 'transfer'
                ? t.censusHud.actionTransferResidential
                : evt.event_category;
        items.push({
          id: evt.id,
          tenantName: `${ten.first_name} ${ten.last_name}`,
          action,
          unitOrDetail: evt.reason ?? ten.mrn,
          timestamp: evt.effective_at,
          tone:
            evt.event_category === 'move_in'
              ? 'matcha'
              : evt.event_category === 'move_out'
                ? 'amber'
                : 'indigo',
        });
      }
    }

    if (items.length === 0) {
      for (const ten of tenants.slice(0, 5)) {
        const unit = allUnits.find((u) => u.id === ten.current_bed_id);
        items.push({
          id: ten.id,
          tenantName: `${ten.first_name} ${ten.last_name}`,
          action:
            ten.status === 'active'
              ? t.censusHud.actionMoveIn
              : t.censusHud.actionMoveOutResidential,
          unitOrDetail: unit ? `Unit ${unit.room_number} · ${unit.unit_type}` : ten.mrn,
          timestamp: ten.admitted_at ?? ten.updated_at,
          tone: ten.status === 'active' ? 'matcha' : 'amber',
        });
      }
    }

    return items
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
      .slice(0, 6);
  }, [allUnits, tenants, t.censusHud]);

  const handleMarkReady = async (unit: BedRead) => {
    try {
      await updateBedTurnStatus(unit.id, { turn_status: 'ready' }, getApiClientContext());
      pushToast({
        title: `${unit.room_number} · ${t.censusHud.markReadyBtn}`,
        detail: t.censusHud.unitReadyToast,
        tone: 'matcha',
      });
      await loadResidentialOverview();
    } catch (err) {
      pushToast({
        title: 'Unable to update turn status',
        detail: formatFriendlyApiError(err, 'Request failed.'),
        tone: 'coral',
      });
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-5 sm:p-6">
      {/* Serene Residential Operations Header */}
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-5">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 text-[11px] font-mono text-[var(--text-secondary)]">
            <Building2 className="h-3.5 w-3.5" />
            <span>{t.censusHud.residentialModeBadge}</span>
            {targetProperty?.city && targetProperty?.state && (
              <>
                <span className="text-[var(--text-muted)]">·</span>
                <span className="text-[var(--text-muted)]">
                  {targetProperty.city}, {targetProperty.state}
                </span>
              </>
            )}
          </div>
          <h1 className="font-serif text-3xl text-[var(--text-primary)]">
            {t.platformHud.residentialOverviewTitle}
          </h1>
          <p className="text-xs text-[var(--text-muted)]">
            {targetProperty?.name ?? t.platformHud.residentialHomeSub}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadResidentialOverview()}
            disabled={loading}
            className="rounded-xl border border-white/10 bg-[var(--bg-card)] p-2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            aria-label={t.common.refresh}
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setActiveWorkspace('census')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500 px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-400 cursor-pointer"
          >
            {t.platformHud.unitsTenantsNav}
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* 4 Calm Residential KPIs */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4 tabular-nums">
        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5">
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
            {t.censusHud.kpiOccupancy}
          </div>
          <div className="mt-2 font-mono text-3xl font-semibold text-[var(--text-primary)]">
            {occupancyPct}%
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">
            {occupiedUnits} / {totalUnits} {t.censusHud.unitsCountLabel}
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5">
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
            {t.censusHud.kpiAvailable}
          </div>
          <div className="mt-2 font-mono text-3xl font-semibold text-[var(--accent-success)]">
            {availableUnits}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">{t.censusHud.availableBadge}</div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5">
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
            {t.censusHud.kpiMakeReadyTurns}
          </div>
          <div className="mt-2 font-mono text-3xl font-semibold text-[var(--accent-warm)]">
            {makeReadyUnits.length}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">{t.censusHud.makeReadyBadge}</div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5">
          <div className="text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
            {t.platformHud.openMaintenanceTickets}
          </div>
          <div className="mt-2 font-mono text-3xl font-semibold text-[var(--accent-primary)]">
            {openMaintenanceTickets.length}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">{t.platformHud.maintenanceTurnsSub}</div>
        </div>
      </section>

      {/* Two Quiet Operational Panels */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Recent Move-Ins / Move-Outs */}
        <section className="lg:col-span-6 rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <DoorOpen className="h-4 w-4 text-[var(--accent-success)]" />
              <h2 className="font-serif text-xl text-[var(--text-primary)]">
                {t.platformHud.recentMoveInsOuts}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setActiveWorkspace('census')}
              className="text-xs font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
            >
              {t.censusHud.viewUnitBoard} →
            </button>
          </div>

          {recentMovements.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 p-6 text-center text-xs text-[var(--text-muted)]">
              {t.censusHud.emptyTimeline}
            </div>
          ) : (
            <div className="divide-y divide-white/10">
              {recentMovements.map((m) => (
                <div key={m.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[var(--text-primary)] truncate">
                      {m.tenantName}
                    </div>
                    <div className="text-xs text-[var(--text-muted)] truncate">{m.unitOrDetail}</div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium ${
                      m.tone === 'matcha'
                        ? 'bg-emerald-500/15 text-[var(--accent-success)]'
                        : m.tone === 'amber'
                          ? 'bg-amber-500/15 text-[var(--accent-warm)]'
                          : 'bg-indigo-500/15 text-[var(--accent-primary)]'
                    }`}
                  >
                    {m.action}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Make-Ready Turns & Open Maintenance Tickets */}
        <section className="lg:col-span-6 rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wrench className="h-4 w-4 text-[var(--accent-warm)]" />
              <h2 className="font-serif text-xl text-[var(--text-primary)]">
                {t.platformHud.maintenanceAndTurnsPanel}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => openTicketModal({ defaultModule: 'property' })}
              className="text-xs font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
            >
              + {t.topBar.ticketBtn}
            </button>
          </div>

          <div className="space-y-2.5">
            {makeReadyUnits.map((unit) => (
              <div
                key={unit.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-amber-400/20 bg-amber-500/[0.04] px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-3.5 w-3.5 text-[var(--accent-warm)] shrink-0" />
                    <span className="font-mono text-xs font-semibold text-[var(--accent-warm)]">
                      Unit {unit.room_number}
                    </span>
                    <span className="text-xs text-[var(--text-muted)]">· {unit.unit_type}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    {t.censusHud.makeReadyBadge}
                  </div>
                </div>
                {canMarkReady && (
                  <button
                    type="button"
                    onClick={() => void handleMarkReady(unit)}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-[var(--accent-success)] hover:bg-emerald-500/20 cursor-pointer"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {t.censusHud.markReadyBtn}
                  </button>
                )}
              </div>
            ))}

            {openMaintenanceTickets.slice(0, 4).map((tk) => (
              <div
                key={tk.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--text-primary)] truncate">{tk.title}</div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-muted)] truncate">
                    {tk.linkedRoom ? `Unit ${tk.linkedRoom} · ` : ''}
                    {tk.status}
                  </div>
                </div>
                <span className="shrink-0 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                  {tk.priority}
                </span>
              </div>
            ))}

            {makeReadyUnits.length === 0 && openMaintenanceTickets.length === 0 && (
              <div className="rounded-xl border border-dashed border-white/10 p-6 text-center text-xs text-[var(--text-muted)]">
                {t.platformHud.allUnitsClear}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
