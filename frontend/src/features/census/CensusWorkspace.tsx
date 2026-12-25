import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  Search,
  Wrench,
} from 'lucide-react';
import {
  fetchCensusResidents,
  fetchCensusSummary,
  fetchProperties,
  fetchReceiveMedsQueue,
  fetchWings,
  formatFriendlyApiError,
  type BedRead,
  type CensusSummary,
  type InboundPharmacyOrderRead,
  type PropertyRead,
  type ResidentRead,
  type WingWithBeds,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';
import {
  AddPropertyModal,
  ArchivePropertyModal,
  DischargeMoveOutModal,
  MoveInAdmitModal,
  TransferModal,
} from './CensusActionModals';
import { TurnChecklistModal } from './TurnChecklistModal';
import { ResidentAvatar } from '../../components/ResidentAvatar';

type UnitStatusFilter = 'all' | 'available' | 'occupied' | 'make_ready' | 'reserved' | 'isolation';

function formatUsdMonthly(cents: number): string {
  return (cents / 100).toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  });
}

function resolveNormalizedRole(liveRole: string | null | undefined, shortCode: string): string {
  if (liveRole && liveRole.trim()) return liveRole.trim().toLowerCase();
  const c = shortCode.toLowerCase();
  if (c === 'corp') return 'super_admin';
  if (c === 'admin') return 'org_admin';
  if (c === 'don') return 'director_nursing';
  if (c === 'prop') return 'maintenance';
  return c;
}

export const CensusWorkspace: React.FC = () => {
  const {
    activeRole,
    getApiClientContext,
    pushToast,
    assignedProperties,
    activePropertyId,
    setActivePropertyId,
    activeProperty,
    registerCreatedProperty,
    unregisterArchivedProperty,
    openResidentChart,
    refreshAssignedProperties,
    censusTargetResidentId,
    setCensusTargetResidentId,
    t,
  } = useSymphony();
  const { profile: liveProfile, isPlatformSuperAdmin } = useLiveAuth();

  const canonicalRole = useMemo(
    () => resolveNormalizedRole(liveProfile?.active_role, activeRole.shortCode),
    [liveProfile?.active_role, activeRole.shortCode]
  );

  // Strict RBAC: + Add Property restricted strictly to org_admin and platform_super_admin (hidden from director_nursing)
  const canAddProperty =
    ['org_admin', 'super_admin', 'platform_super_admin'].includes(canonicalRole) ||
    isPlatformSuperAdmin;
  const canArchiveProperty =
    ['facility_admin', 'org_admin', 'super_admin', 'platform_super_admin'].includes(canonicalRole) ||
    isPlatformSuperAdmin;
  const canMarkReady = [
    'maintenance',
    'director_nursing',
    'facility_admin',
    'org_admin',
    'super_admin',
    'platform_super_admin',
  ].includes(canonicalRole);

  const [properties, setProperties] = useState<PropertyRead[]>(assignedProperties);
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>(
    activePropertyId && activePropertyId !== 'all'
      ? activePropertyId
      : (activeProperty?.id ?? assignedProperties[0]?.id ?? '')
  );
  const [wings, setWings] = useState<WingWithBeds[]>([]);
  const [residents, setResidents] = useState<ResidentRead[]>([]);
  const [summary, setSummary] = useState<CensusSummary | null>(null);
  // Resident IDs with unreviewed inbound pharmacy orders (pending_review / unmatched)
  // used to surface a "Pending Order Review" badge on occupied unit tiles.
  const [pendingOrderResidentIds, setPendingOrderResidentIds] = useState<Set<string>>(
    new Set()
  );

  const [viewMode, setViewMode] = useState<'board' | 'roster'>('board');
  const [unitStatusFilter, setUnitStatusFilter] = useState<UnitStatusFilter>('all');
  const [rosterSearch, setRosterSearch] = useState('');
  const [rosterStatusFilter, setRosterStatusFilter] = useState<string>('all');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Guided modals
  const [, setSelectedOccupant] = useState<ResidentRead | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [addPropertyOpen, setAddPropertyOpen] = useState(false);

  // Command Palette: deep-link directly to the full-canvas Resident Chart
  useEffect(() => {
    if (!censusTargetResidentId || residents.length === 0) return;
    const match = residents.find((r) => r.id === censusTargetResidentId);
    if (!match) return;
    openResidentChart(match.id);
    setCensusTargetResidentId(null);
  }, [censusTargetResidentId, residents, setCensusTargetResidentId, openResidentChart]);

  const handleCopyId = (value: string, e: React.MouseEvent, customLabel?: string) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedId(value);
    pushToast({
      title: `${customLabel ?? (clinicalEnabled ? t.censusHud.residentIdLabel : t.censusHud.tenantIdLabel)}: ${value}`,
      detail: t.censusHud.idCopiedToast,
      tone: 'indigo',
    });
    window.setTimeout(() => {
      setCopiedId((curr) => (curr === value ? null : curr));
    }, 1800);
  };
  const [archivePropertyOpen, setArchivePropertyOpen] = useState(false);
  const [admitModalBed, setAdmitModalBed] = useState<BedRead | null>(null);
  const [admitModalOpen, setAdmitModalOpen] = useState(false);
  const [turnBed, setTurnBed] = useState<BedRead | null>(null);
  const [transferOccupant, setTransferOccupant] = useState<ResidentRead | null>(null);
  const [dischargeOccupant, setDischargeOccupant] = useState<ResidentRead | null>(null);

  // Strict Contextual Silence toggle
  const clinicalEnabled = activeProperty ? activeProperty.clinical_enabled : true;

  // Never keep 'isolation' filter active on a residential-only property
  useEffect(() => {
    if (!clinicalEnabled && unitStatusFilter === 'isolation') {
      setUnitStatusFilter('all');
    }
  }, [clinicalEnabled, unitStatusFilter]);

  // Keep Census selectedPropertyId synchronized with the global TopBar property switcher
  useEffect(() => {
    if (assignedProperties.length > 0) {
      setProperties(assignedProperties);
    }
  }, [assignedProperties]);

  useEffect(() => {
    if (activePropertyId && activePropertyId !== 'all' && activePropertyId !== selectedPropertyId) {
      setSelectedPropertyId(activePropertyId);
      setSelectedOccupant(null);
      setUnitStatusFilter('all');
    }
  }, [activePropertyId, selectedPropertyId]);

  const loadProperties = useCallback(async () => {
    try {
      const res = await fetchProperties(getApiClientContext());
      setProperties(res.data);
      setSelectedPropertyId((prev) => {
        if (activePropertyId && activePropertyId !== 'all' && res.data.some((p) => p.id === activePropertyId)) {
          return activePropertyId;
        }
        return prev && res.data.some((p) => p.id === prev) ? prev : (activeProperty?.id ?? res.data[0]?.id ?? '');
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to load properties.'));
    }
  }, [activePropertyId, getApiClientContext]);

  const loadPropertyDetails = useCallback(
    async (facilityId: string) => {
      if (!facilityId) return;
      setLoading(true);
      setError(null);
      try {
        const ctx = getApiClientContext();
        const [wingsRes, resRes, sumRes, queueRes] = await Promise.all([
          fetchWings(facilityId, ctx),
          fetchCensusResidents({ facility_id: facilityId }, ctx),
          fetchCensusSummary(facilityId, ctx),
          fetchReceiveMedsQueue(facilityId, ctx).catch(() => ({ data: [] as InboundPharmacyOrderRead[] })),
        ]);
        setWings(wingsRes.data);
        setResidents(resRes.data);
        setSummary(sumRes.data);
        setSelectedOccupant((prev) =>
          prev ? (resRes.data.find((r) => r.id === prev.id) ?? null) : null
        );
        const unreviewed = new Set<string>();
        for (const q of queueRes.data ?? []) {
          if (q.resident_id && (q.status === 'pending_review' || q.status === 'unmatched')) {
            unreviewed.add(q.resident_id);
          }
        }
        setPendingOrderResidentIds(unreviewed);
      } catch (err) {
        setError(formatFriendlyApiError(err, 'Unable to load occupancy data.'));
      } finally {
        setLoading(false);
      }
    },
    [getApiClientContext]
  );

  useEffect(() => {
    void loadProperties();
  }, [loadProperties]);

  useEffect(() => {
    if (selectedPropertyId) {
      void loadPropertyDetails(selectedPropertyId);
    }
  }, [selectedPropertyId, loadPropertyDetails]);

  const allBeds = useMemo(() => wings.flatMap((w) => w.beds), [wings]);
  const bedById = useMemo(() => {
    const map = new Map<string, BedRead>();
    for (const b of allBeds) map.set(b.id, b);
    return map;
  }, [allBeds]);

  const occupantByBedId = useMemo(() => {
    const map = new Map<string, ResidentRead>();
    for (const r of residents) {
      if (r.current_bed_id && r.status === 'active') {
        map.set(r.current_bed_id, r);
      }
    }
    return map;
  }, [residents]);

  const availableBeds = useMemo(
    () => allBeds.filter((b) => b.status === 'available' && b.turn_status === 'ready'),
    [allBeds]
  );

  const unassignedOccupants = useMemo(
    () => residents.filter((r) => !r.current_bed_id && r.status !== 'discharged'),
    [residents]
  );

  const matchesUnitStatusFilter = useCallback(
    (bed: BedRead, filter: UnitStatusFilter): boolean => {
      const occupant = occupantByBedId.get(bed.id) ?? null;
      const isOccupied = Boolean(occupant) || bed.status === 'occupied';
      const isTurn = !isOccupied && (bed.turn_status !== 'ready' || bed.status === 'maintenance');
      const isReserved = !isOccupied && !isTurn && (bed.status === 'reserved' || bed.status === 'hold');
      const isAvailable = !isOccupied && !isTurn && !isReserved && bed.status === 'available';

      switch (filter) {
        case 'all':
          return true;
        case 'available':
          return isAvailable;
        case 'occupied':
          return isOccupied;
        case 'make_ready':
          return isTurn;
        case 'reserved':
          return isReserved;
        case 'isolation':
          if (!clinicalEnabled) return false;
          return (
            Boolean(occupant?.isolation_precaution) ||
            bed.precautions.some((p) => p.toLowerCase().includes('isolat'))
          );
        default:
          return true;
      }
    },
    [occupantByBedId, clinicalEnabled]
  );

  const unitFilterCounts = useMemo(() => {
    const counts: Record<UnitStatusFilter, number> = {
      all: allBeds.length,
      available: 0,
      occupied: 0,
      make_ready: 0,
      reserved: 0,
      isolation: 0,
    };
    for (const bed of allBeds) {
      if (matchesUnitStatusFilter(bed, 'available')) counts.available += 1;
      if (matchesUnitStatusFilter(bed, 'occupied')) counts.occupied += 1;
      if (matchesUnitStatusFilter(bed, 'make_ready')) counts.make_ready += 1;
      if (matchesUnitStatusFilter(bed, 'reserved')) counts.reserved += 1;
      if (clinicalEnabled && matchesUnitStatusFilter(bed, 'isolation')) counts.isolation += 1;
    }
    return counts;
  }, [allBeds, matchesUnitStatusFilter, clinicalEnabled]);

  const filteredWings = useMemo(() => {
    return wings
      .map((wing) => ({
        ...wing,
        beds: wing.beds.filter((bed) => matchesUnitStatusFilter(bed, unitStatusFilter)),
      }))
      .filter((wing) => unitStatusFilter === 'all' || wing.beds.length > 0);
  }, [wings, matchesUnitStatusFilter, unitStatusFilter]);

  const filteredRoster = useMemo(() => {
    const q = rosterSearch.trim().toLowerCase();
    return residents.filter((r) => {
      if (rosterStatusFilter !== 'all' && r.status !== rosterStatusFilter) return false;
      if (!q) return true;
      return (
        `${r.first_name} ${r.last_name}`.toLowerCase().includes(q) ||
        r.mrn.toLowerCase().includes(q)
      );
    });
  }, [residents, rosterSearch, rosterStatusFilter]);

  const refreshCurrent = () => {
    if (selectedPropertyId) {
      void loadPropertyDetails(selectedPropertyId);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-5 sm:p-6">
      {/* Calm Zen Top Header */}
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-5">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400">
            <Building2 className="h-3.5 w-3.5 text-indigo-300" />
            <span>
              {clinicalEnabled
                ? t.censusHud.clinicalModeBadge
                : t.censusHud.residentialModeBadge}
            </span>
            {activeProperty?.city && activeProperty?.state && (
              <>
                <span>·</span>
                <span>
                  {activeProperty.city}, {activeProperty.state}
                </span>
              </>
            )}
          </div>
          <h1 className="font-serif text-3xl text-[var(--text-primary)]">
            {clinicalEnabled ? t.medPass.residentsTitle : t.censusHud.titleResidential}
          </h1>
          {activeProperty && (
            <p className="text-xs text-slate-500">{activeProperty.name}</p>
          )}
        </div>

        {/* Property Switcher, View Toggle, + Add Property */}
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label={t.censusHud.propertySwitcherLabel}
            value={selectedPropertyId}
            onChange={(e) => {
              const nextId = e.target.value;
              setSelectedPropertyId(nextId);
              setActivePropertyId(nextId);
              setSelectedOccupant(null);
              setUnitStatusFilter('all');
            }}
            className="rounded-xl border border-white/10 bg-[var(--bg-card)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] focus:border-indigo-400 focus:outline-none cursor-pointer"
          >
            {properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ·{' '}
                {p.clinical_enabled
                  ? t.censusHud.clinicalModeShort
                  : t.censusHud.residentialModeShort}
              </option>
            ))}
          </select>

          <div className="inline-flex rounded-xl border border-white/10 bg-[var(--bg-card)] p-1 text-xs">
            <button
              type="button"
              onClick={() => setViewMode('board')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition cursor-pointer ${
                viewMode === 'board'
                  ? 'bg-indigo-500 text-white'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              {t.censusHud.viewUnitBoard}
            </button>
            <button
              type="button"
              onClick={() => setViewMode('roster')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition cursor-pointer ${
                viewMode === 'roster'
                  ? 'bg-indigo-500 text-white'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              {clinicalEnabled ? t.censusHud.viewRosterClinical : t.censusHud.viewRosterResidential}
            </button>
          </div>

          <button
            type="button"
            onClick={refreshCurrent}
            disabled={loading}
            aria-label={t.common.refresh}
            className="rounded-xl border border-white/10 bg-[var(--bg-card)] p-2 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          {canArchiveProperty && activeProperty && (
            <button
              type="button"
              onClick={() => setArchivePropertyOpen(true)}
              title={t.censusHud.archivePropertyBtn}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[var(--bg-card)] px-3 py-2 text-xs font-medium text-slate-400 transition hover:border-rose-400/40 hover:text-rose-200 cursor-pointer"
            >
              <Archive className="h-3.5 w-3.5" />
              <span>{t.censusHud.archivePropertyBtn}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setAdmitModalBed(null);
              setAdmitModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-400 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            {clinicalEnabled ? t.medPass.admitResidentBtn : t.medPass.moveInTenantBtn}
          </button>

          {canAddProperty && (
            <button
              type="button"
              onClick={() => setAddPropertyOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-400 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              {t.censusHud.addPropertyBtn}
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Calm Minimal KPI Strip — mathematically unified with Unit Status Filter Pills */}
      {(() => {
        const kpiTotal = allBeds.length > 0 ? allBeds.length : (summary?.total_units ?? 0);
        const kpiOccupied =
          allBeds.length > 0 ? unitFilterCounts.occupied : (summary?.occupied_units ?? 0);
        const kpiAvailable =
          allBeds.length > 0 ? unitFilterCounts.available : (summary?.available_units ?? 0);
        const kpiMakeReady =
          allBeds.length > 0 ? unitFilterCounts.make_ready : (summary?.maintenance_units ?? 0);
        const kpiOccupancyPct =
          kpiTotal > 0 ? Math.round((kpiOccupied / kpiTotal) * 100) : (summary?.occupancy_pct ?? 0);

        return (
          <section className="grid grid-cols-2 gap-4 lg:grid-cols-4 tabular-nums">
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                {t.censusHud.kpiOccupancy}
              </div>
              <div className="mt-2 font-mono text-3xl font-semibold text-[var(--text-primary)]">
                {summary || allBeds.length > 0 ? `${kpiOccupancyPct}%` : '—'}
              </div>
            </div>

            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                {clinicalEnabled ? t.censusHud.kpiOccupiedBeds : t.censusHud.kpiOccupiedUnits}
              </div>
              <div className="mt-2 font-mono text-3xl font-semibold text-[var(--accent-success)]">
                {summary || allBeds.length > 0 ? `${kpiOccupied}` : '—'}
                <span className="ml-1.5 text-sm font-normal text-slate-500">
                  / {kpiTotal}
                </span>
              </div>
            </div>

            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                {t.censusHud.kpiAvailable}
              </div>
              <div className="mt-2 font-mono text-3xl font-semibold text-[var(--accent-primary)]">
                {kpiAvailable}
              </div>
            </div>

            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                {t.censusHud.kpiMakeReadyTurns}
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-mono text-3xl font-semibold text-[var(--accent-warm)]">
                  {kpiMakeReady}
                </span>
                {/* Strictly omitted when clinicalEnabled === false */}
                {clinicalEnabled && summary && (summary.fall_risk_count > 0 || summary.isolation_precaution_count > 0) && (
                  <span className="font-mono text-[10.5px] text-slate-400">
                    {summary.fall_risk_count} {t.censusHud.fallRiskShort} ·{' '}
                    {summary.isolation_precaution_count} {t.censusHud.isolationShort}
                  </span>
                )}
              </div>
            </div>
          </section>
        );
      })()}

      {/* VIEW 1: Quiet Zen Unit / Bed Board */}
      {viewMode === 'board' && (
        <div className="space-y-6">
          {/* Zen Unit Status Filter Pills */}
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'all', label: t.censusHud.filterAll, count: unitFilterCounts.all },
                { id: 'available', label: t.censusHud.filterAvailable, count: unitFilterCounts.available },
                { id: 'occupied', label: t.censusHud.filterOccupied, count: unitFilterCounts.occupied },
                { id: 'make_ready', label: t.censusHud.filterMakeReady, count: unitFilterCounts.make_ready },
                { id: 'reserved', label: t.censusHud.filterReserved, count: unitFilterCounts.reserved },
                ...(clinicalEnabled
                  ? [
                      {
                        id: 'isolation' as const,
                        label: t.censusHud.filterIsolation,
                        count: unitFilterCounts.isolation,
                      },
                    ]
                  : []),
              ] as Array<{ id: UnitStatusFilter; label: string; count: number }>
            ).map((pill) => {
              const active = unitStatusFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setUnitStatusFilter(pill.id)}
                  className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-medium transition cursor-pointer ${
                    active
                      ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-100'
                      : 'border-white/10 bg-white/[0.02] text-slate-400 hover:border-white/20 hover:text-slate-200'
                  }`}
                >
                  <span>{pill.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.25 font-mono text-[10.5px] tabular-nums ${
                      active ? 'bg-indigo-400/25 text-indigo-100' : 'bg-white/[0.05] text-slate-400'
                    }`}
                  >
                    {pill.count}
                  </span>
                </button>
              );
            })}
          </div>

          {allBeds.length === 0 && residents.length === 0 && !loading && (
            <div className="rounded-2xl border border-dashed border-white/15 bg-white/[0.02] p-8 text-center space-y-3">
              <p className="text-sm text-slate-200">{t.medPass.emptyAdmitHint}</p>
              <button
                type="button"
                onClick={() => {
                  setAdmitModalBed(null);
                  setAdmitModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-400 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                {clinicalEnabled ? t.medPass.admitResidentBtn : t.medPass.moveInTenantBtn}
              </button>
            </div>
          )}

          {filteredWings.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.015] p-10 text-center text-xs text-slate-400">
              {t.censusHud.emptyFilteredUnits}
            </div>
          ) : (
            filteredWings.map((wing) => (
            <section key={wing.id} className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <h2 className="font-serif text-xl text-[var(--text-primary)]">{wing.name}</h2>
                  {wing.floor_label && (
                    <span className="font-mono text-[11px] text-slate-500">{wing.floor_label}</span>
                  )}
                  {clinicalEnabled && wing.care_level && (
                    <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 font-mono text-[10px] text-indigo-300">
                      {wing.care_level}
                    </span>
                  )}
                </div>
                <span className="font-mono text-xs text-slate-500 tabular-nums">
                  {wing.beds.filter((b) => b.status === 'occupied').length} / {wing.beds.length}{' '}
                  {clinicalEnabled ? t.censusHud.bedsCountLabel : t.censusHud.unitsCountLabel}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {wing.beds.map((bed) => {
                  const occupant = occupantByBedId.get(bed.id) ?? null;
                  const isTurn = bed.status !== 'occupied' && (bed.turn_status !== 'ready' || bed.status === 'maintenance');
                  const isReserved = !isTurn && (bed.status === 'reserved' || bed.status === 'hold');
                  const isAvailable = bed.status === 'available' && bed.turn_status === 'ready';
                  const unitTitle = bed.bed_label
                    ? `${bed.room_number}-${bed.bed_label}`
                    : bed.room_number;
                  const hasAllergies = occupant
                    ? Object.keys(occupant.allergies ?? {}).length > 0
                    : false;

                  if (occupant) {
                    return (
                      <div
                        key={bed.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => openResidentChart(occupant.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openResidentChart(occupant.id);
                          }
                        }}
                        className="group flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 text-left transition hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-subtle)]/50 cursor-pointer min-h-[144px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-[var(--text-muted)]">
                            {unitTitle}
                          </span>
                          <span className="h-2 w-2 rounded-full bg-[var(--accent-success)]" />
                        </div>

                        <div className="mt-3 flex items-center gap-3">
                          <ResidentAvatar
                            residentId={occupant.id}
                            name={`${occupant.first_name} ${occupant.last_name}`}
                            hasPhoto={Boolean(occupant.has_photo)}
                            size="sm"
                          />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="text-sm font-semibold text-[var(--text-primary)] group-hover:text-indigo-200 transition truncate">
                            {occupant.first_name} {occupant.last_name}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={(e) => handleCopyId(occupant.mrn, e)}
                              title={`${clinicalEnabled ? t.censusHud.residentIdLabel : t.censusHud.tenantIdLabel} · ${t.common.copy}`}
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)] transition hover:border-[var(--accent-primary)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              <span className="text-slate-500">
                                {clinicalEnabled
                                  ? t.censusHud.residentIdShort
                                  : t.censusHud.tenantIdShort}
                              </span>
                              <span>{occupant.mrn}</span>
                              {copiedId === occupant.mrn ? (
                                <Check className="h-2.5 w-2.5 text-[var(--accent-success)]" />
                              ) : (
                                <Copy className="h-2.5 w-2.5 text-[var(--text-muted)]" />
                              )}
                            </button>
                          </div>
                          <div className="text-xs text-[var(--text-muted)]">
                            {clinicalEnabled
                              ? occupant.care_level_tier ?? bed.unit_type
                              : `${bed.unit_type} · ${formatUsdMonthly(occupant.monthly_rate_cents)}/mo`}
                          </div>
                        </div>
                        </div>

                        {/* Subtle semantic clinical indicators ONLY when clinicalEnabled === true */}
                        {clinicalEnabled && (
                          <div className="mt-3 flex items-center gap-2 min-h-[18px]">
                            {hasAllergies && (
                              <span
                                title={t.censusHud.allergiesLabel}
                                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-danger)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--accent-danger)]"
                              >
                                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-danger)]" />
                                {t.censusHud.allergyShort}
                              </span>
                            )}
                            {occupant.fall_risk && (
                              <span
                                title={t.censusHud.fallRiskShort}
                                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-warm)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--accent-warm)]"
                              >
                                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-warm)]" />
                                {t.censusHud.fallRiskShort}
                              </span>
                            )}
                            {occupant.isolation_precaution && (
                              <span
                                title={t.censusHud.isolationShort}
                                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-primary)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--accent-primary)]"
                              >
                                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]" />
                                {t.censusHud.isolationShort}
                              </span>
                            )}
                            {pendingOrderResidentIds.has(occupant.id) && (
                              <span
                                title="Unreviewed pharmacy orders await clinical review"
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-warm)]/20 bg-[var(--accent-warm-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent-warm)]"
                              >
                                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-warm)]" />
                                Pending Order Review
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  }

                  if (isTurn) {
                    return (
                      <div
                        key={bed.id}
                        className="flex flex-col justify-between rounded-2xl border border-[var(--border-amber)]/20 bg-[var(--bg-amber-tint)]/40 p-5 min-h-[136px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-[var(--accent-warm)]">
                            {unitTitle}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-warm)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--accent-warm)]">
                            <Wrench className="h-2.5 w-2.5" />
                            {t.censusHud.makeReadyBadge}
                          </span>
                        </div>

                        <div className="mt-3 text-xs text-[var(--text-muted)]">
                          {bed.unit_type} · {formatUsdMonthly(bed.monthly_base_rate_cents)}/mo
                        </div>

                        <div className="mt-4">
                          {canMarkReady ? (
                            <button
                              type="button"
                              onClick={() => setTurnBed(bed)}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-[var(--accent-success)] transition hover:bg-emerald-500/20 cursor-pointer"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              {t.medPass.openChecklistBtn}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setTurnBed(bed)}
                              className="text-[11px] text-slate-400 underline underline-offset-4 hover:text-slate-200 cursor-pointer"
                            >
                              {t.medPass.openChecklistBtn}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={bed.id}
                      className={`flex flex-col justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 min-h-[136px] ${
                        isReserved ? 'border-[var(--border-subtle)] bg-[var(--bg-card)]' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold text-[var(--text-secondary)]">
                          {unitTitle}
                        </span>
                        <span
                          className={`text-[10.5px] font-medium ${
                            isReserved
                              ? 'rounded-full bg-indigo-500/15 px-2 py-0.5 text-indigo-300'
                              : 'text-[var(--text-muted)]'
                          }`}
                        >
                          {isReserved ? t.censusHud.filterReserved : t.censusHud.availableBadge}
                        </span>
                      </div>

                      <div className="mt-3 text-xs text-[var(--text-secondary)] tabular-nums">
                        {bed.unit_type} · {formatUsdMonthly(bed.monthly_base_rate_cents)}/mo
                      </div>

                      <div className="mt-4">
                        {isAvailable && (
                          <button
                            type="button"
                            onClick={() => {
                              setAdmitModalBed(bed);
                              setAdmitModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--accent-primary-soft)] hover:text-[var(--accent-primary)] cursor-pointer"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            {clinicalEnabled
                              ? t.censusHud.actionAdmit
                              : t.censusHud.actionMoveIn}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
            ))
          )}
        </div>
      )}

      {/* VIEW 2: Clean Minimal Roster List */}
      {viewMode === 'roster' && (
        <section className="rounded-2xl border border-white/10 bg-[var(--bg-card)] overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 p-4">
            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={rosterSearch}
                onChange={(e) => setRosterSearch(e.target.value)}
                placeholder={
                  clinicalEnabled
                    ? t.censusHud.searchResidentsPlaceholder
                    : t.censusHud.searchTenantsPlaceholder
                }
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2 text-xs">
              {(['all', 'active', 'discharged'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setRosterStatusFilter(st)}
                  className={`rounded-lg px-3 py-1.5 font-medium capitalize transition cursor-pointer ${
                    rosterStatusFilter === st
                      ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-400/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-white/10">
            {filteredRoster.map((r) => {
              const bed = r.current_bed_id ? bedById.get(r.current_bed_id) ?? null : null;
              const unitLabel = bed
                ? bed.bed_label
                  ? `${bed.room_number}-${bed.bed_label}`
                  : bed.room_number
                : t.censusHud.unassignedLabel;
              return (
                <div
                  key={r.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => openResidentChart(r.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openResidentChart(r.id);
                    }
                  }}
                  className="flex w-full flex-wrap items-center justify-between gap-4 px-5 py-4 text-left transition hover:bg-white/[0.025] cursor-pointer"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <ResidentAvatar
                      residentId={r.id}
                      name={`${r.first_name} ${r.last_name}`}
                      hasPhoto={Boolean(r.has_photo)}
                      size="sm"
                    />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-100">
                      {r.first_name} {r.last_name}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-400">
                      <button
                        type="button"
                        onClick={(e) => handleCopyId(r.mrn, e)}
                        title={`${clinicalEnabled ? t.censusHud.residentIdLabel : t.censusHud.tenantIdLabel} · ${t.common.copy}`}
                        className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[10.5px] text-slate-200 transition hover:border-indigo-400/50 cursor-pointer"
                      >
                        <span className="text-slate-500">
                          {clinicalEnabled
                            ? t.censusHud.residentIdLabel
                            : t.censusHud.tenantIdLabel}:
                        </span>
                        <span>{r.mrn}</span>
                        {copiedId === r.mrn ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3 text-slate-500" />
                        )}
                      </button>
                      {r.account_number && (
                        <button
                          type="button"
                          onClick={(e) =>
                            handleCopyId(r.account_number!, e, t.censusHud.accountNumberLabel)
                          }
                          title={`${t.censusHud.accountNumberLabel} · ${t.common.copy}`}
                          className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[10.5px] text-slate-300 transition hover:border-indigo-400/50 cursor-pointer"
                        >
                          <span className="text-slate-500">{t.censusHud.accountNumberShort}</span>
                          <span>{r.account_number}</span>
                          {copiedId === r.account_number ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3 text-slate-500" />
                          )}
                        </button>
                      )}
                      <span>·</span>
                      <span>{unitLabel}</span>
                    </div>
                  </div>
                  </div>

                  <div className="flex items-center gap-4 text-xs">
                    {clinicalEnabled && r.care_level_tier && (
                      <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 font-mono text-[10.5px] text-indigo-300">
                        {r.care_level_tier}
                      </span>
                    )}
                    <span className="font-mono text-slate-300 tabular-nums">
                      {formatUsdMonthly(r.monthly_rate_cents)}/mo
                    </span>
                    <span className="rounded-full border border-white/10 px-2.5 py-0.5 text-[10.5px] text-slate-300">
                      {r.status}
                    </span>
                  </div>
                </div>
              );
            })}

            {filteredRoster.length === 0 && (
              <div className="p-10 text-center text-xs text-slate-500">
                {t.censusHud.emptyRoster}
              </div>
            )}
          </div>
        </section>
      )}

      {/* 30-Second Guided Modals */}
      <AddPropertyModal
        open={addPropertyOpen}
        onClose={() => setAddPropertyOpen(false)}
        onCreated={(prop) => {
          // Immediately reflect the 201 in local state, the global facility
          // list (property switcher / Admin views) and re-sync from the API.
          setProperties((prev) =>
            prev.some((p) => p.id === prop.id) ? prev : [...prev, prop]
          );
          setSelectedPropertyId(prop.id);
          registerCreatedProperty(prop);
          setUnitStatusFilter('all');
          void refreshAssignedProperties();
        }}
      />

      <ArchivePropertyModal
        open={archivePropertyOpen}
        property={activeProperty}
        onClose={() => setArchivePropertyOpen(false)}
        onArchived={(archivedId) => {
          setProperties((prev) => {
            const next = prev.filter((p) => p.id !== archivedId);
            setSelectedPropertyId(next[0]?.id ?? '');
            return next;
          });
          unregisterArchivedProperty(archivedId);
          setSelectedOccupant(null);
          setUnitStatusFilter('all');
        }}
      />

      <MoveInAdmitModal
        open={admitModalOpen}
        facilityId={selectedPropertyId}
        clinicalEnabled={clinicalEnabled}
        targetBed={admitModalBed}
        availableBeds={availableBeds}
        unassignedOccupants={unassignedOccupants}
        onClose={() => setAdmitModalOpen(false)}
        onCompleted={refreshCurrent}
      />

      <TransferModal
        open={Boolean(transferOccupant)}
        occupant={transferOccupant}
        currentBed={
          transferOccupant?.current_bed_id
            ? bedById.get(transferOccupant.current_bed_id) ?? null
            : null
        }
        availableBeds={availableBeds}
        clinicalEnabled={clinicalEnabled}
        onClose={() => setTransferOccupant(null)}
        onCompleted={refreshCurrent}
      />

      <DischargeMoveOutModal
        open={Boolean(dischargeOccupant)}
        occupant={dischargeOccupant}
        facilityId={selectedPropertyId}
        clinicalEnabled={clinicalEnabled}
        onClose={() => setDischargeOccupant(null)}
        onCompleted={refreshCurrent}
      />
      <TurnChecklistModal
        open={Boolean(turnBed)}
        bed={turnBed}
        clinicalEnabled={clinicalEnabled}
        canMarkReady={canMarkReady}
        onClose={() => setTurnBed(null)}
        onCompleted={refreshCurrent}
      />
    </div>
  );
};
