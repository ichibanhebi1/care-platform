import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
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
  formatFriendlyApiError,
  formatVitalsHoldRule,
  ingestReceiveMedOrder,
  recordEmarPrnFollowup,
  type InboundPharmacyOrderRead,
  type MarBoardOrder,
  type MarBoardRead,
  type MedAdministrationRead,
  type ResidentRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';
import { AdministerMedModal, LinkAndAcceptDrawer, ManualOrderModal } from './EmarModals';

const FALLBACK_FACILITY_UUID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

const SIMULATED_HL7_TEMPLATES = [
  {
    pharmacy_source: 'FrameworkLTC',
    hl7_message_type: 'OMP^O09',
    external_patient_id: 'FW-99412',
    patient_name_raw: 'Holloway, M.',
    medication_name: 'Atorvastatin Calcium',
    ndc: '00071-0156-23',
    strength: '20 mg',
    dosage: '1 tablet',
    route: 'PO',
    frequency: 'at bedtime',
    raw_sig: 'Take 1 tablet by mouth once daily at bedtime',
    structured_schedules: ['21:00'],
    is_controlled: false,
    dea_schedule: null,
  },
  {
    pharmacy_source: 'FrameworkLTC',
    hl7_message_type: 'RDE^O11',
    external_patient_id: 'SYNTH-0001',
    patient_name_raw: 'Vance, Eleanor',
    medication_name: 'Furosemide',
    ndc: '00591-5534-01',
    strength: '20 mg',
    dosage: '1 tablet',
    route: 'PO',
    frequency: 'daily',
    raw_sig: 'Take 1 tablet by mouth every morning',
    structured_schedules: ['08:00'],
    is_controlled: false,
    dea_schedule: null,
  },
] as const;

function formatShortTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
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
  const actorName = liveProfile?.full_name || activeStaff.name || 'Clinical Staff';

  const [activeTab, setActiveTab] = useState<'mar-pass' | 'receive-meds'>('mar-pass');
  const [board, setBoard] = useState<MarBoardRead | null>(null);
  const [inboundQueue, setInboundQueue] = useState<InboundPharmacyOrderRead[]>([]);
  const [residents, setResidents] = useState<ResidentRead[]>([]);
  const [dataSource, setDataSource] = useState<'live' | 'fallback'>('live');
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters on MAR Pass Board
  const [selectedResidentFilter, setSelectedResidentFilter] = useState<string>('ALL');
  const [orderFilter, setOrderFilter] = useState<
    'ALL' | 'scheduled' | 'prn' | 'sliding_scale' | 'controlled' | 'held'
  >('ALL');
  const [searchTerm, setSearchTerm] = useState<string>('');

  // Active modals & drawers
  const [administeringOrder, setAdministeringOrder] = useState<MarBoardOrder | null>(null);
  const [linkingInbound, setLinkingInbound] = useState<InboundPharmacyOrderRead | null>(null);
  const [isManualModalOpen, setIsManualModalOpen] = useState<boolean>(false);
  const [simulatingHl7, setSimulatingHl7] = useState<boolean>(false);
  const [simCounter, setSimCounter] = useState<number>(0);

  // Session-tracked PRN administrations awaiting effectiveness follow-up
  const [pendingPrnAdmins, setPendingPrnAdmins] = useState<Record<string, MedAdministrationRead>>({});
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
      const [boardRes, inboundRes, residentsRes] = await Promise.all([
        fetchEmarBoard(resolvedFacilityId, ctx),
        fetchReceiveMedsQueue(resolvedFacilityId, ctx),
        fetchCensusResidents({ facility_id: resolvedFacilityId }, ctx),
      ]);
      setBoard(boardRes.data);
      setInboundQueue(inboundRes.data);
      setResidents(residentsRes.data);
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

  const resolveResidentDisplayName = useCallback(
    (residentId: string, mrn?: string | null): string => {
      const found = residentMap.get(residentId);
      if (found) return `${found.first_name} ${found.last_name}`;
      return mrn ? `${mrn}` : 'Resident';
    },
    [residentMap]
  );

  // Derived telemetry combining backend summary + live session updates
  const telemetry = useMemo(() => {
    const orders = board?.orders ?? [];
    const heldOrdersCount = orders.filter((o) => o.last_status === 'held').length;
    const prnPendingCount = Object.values(pendingPrnAdmins).filter(
      (a) => a.prn_followup_due_at && !a.prn_followup_at
    ).length;

    return {
      dueNow: board?.summary.due_now ?? orders.length,
      holdsActive: Math.max(board?.summary.holds_active ?? 0, heldOrdersCount),
      prnFollowupsDue: Math.max(board?.summary.prn_followups_due ?? 0, prnPendingCount),
      receiveMedsPending: inboundQueue.length,
      controlledCount:
        board?.summary.controlled_count ?? orders.filter((o) => o.is_controlled).length,
    };
  }, [board, inboundQueue.length, pendingPrnAdmins]);

  // Distinct residents appearing on the MAR board for quick filter pills
  const boardResidents = useMemo(() => {
    const seen = new Map<string, { id: string; mrn: string; name: string; count: number }>();
    (board?.orders ?? []).forEach((o) => {
      const existing = seen.get(o.resident_id);
      if (existing) {
        existing.count += 1;
      } else {
        const res = residentMap.get(o.resident_id);
        seen.set(o.resident_id, {
          id: o.resident_id,
          mrn: o.resident_mrn ?? res?.mrn ?? 'SYNTH',
          name: res ? `${res.first_name} ${res.last_name}` : o.resident_mrn ?? 'Resident',
          count: 1,
        });
      }
    });
    return Array.from(seen.values()).sort((a, b) => a.mrn.localeCompare(b.mrn));
  }, [board?.orders, residentMap]);

  const filteredOrders = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return (board?.orders ?? []).filter((o) => {
      if (selectedResidentFilter !== 'ALL' && o.resident_id !== selectedResidentFilter) return false;
      if (orderFilter === 'scheduled' && o.order_type !== 'scheduled') return false;
      if (orderFilter === 'prn' && o.order_type !== 'prn') return false;
      if (orderFilter === 'sliding_scale' && o.order_type !== 'sliding_scale') return false;
      if (orderFilter === 'controlled' && !o.is_controlled) return false;
      if (orderFilter === 'held' && o.last_status !== 'held') return false;
      if (q) {
        const resName = resolveResidentDisplayName(o.resident_id, o.resident_mrn).toLowerCase();
        const hay = `${o.medication_name} ${o.strength} ${o.resident_mrn ?? ''} ${resName} ${o.frequency}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [board?.orders, orderFilter, resolveResidentDisplayName, searchTerm, selectedResidentFilter]);

  const groupedByResident = useMemo(() => {
    const groups = new Map<
      string,
      { residentId: string; mrn: string; name: string; orders: MarBoardOrder[] }
    >();
    filteredOrders.forEach((o) => {
      const existing = groups.get(o.resident_id);
      if (existing) {
        existing.orders.push(o);
      } else {
        const res = residentMap.get(o.resident_id);
        groups.set(o.resident_id, {
          residentId: o.resident_id,
          mrn: o.resident_mrn ?? res?.mrn ?? 'SYNTH',
          name: resolveResidentDisplayName(o.resident_id, o.resident_mrn),
          orders: [o],
        });
      }
    });
    return Array.from(groups.values()).sort((a, b) => a.mrn.localeCompare(b.mrn));
  }, [filteredOrders, residentMap, resolveResidentDisplayName]);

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

  const handlePrnFollowupSubmit = async (orderId: string, admin: MedAdministrationRead) => {
    const note = (prnFollowupNotes[admin.id] ?? '').trim();
    if (!note) return;
    setSavingFollowupId(admin.id);
    try {
      const res = await recordEmarPrnFollowup(
        admin.id,
        { prn_followup_note: note, prn_followup_at: new Date().toISOString() },
        getApiClientContext()
      );
      setPendingPrnAdmins((prev) => ({
        ...prev,
        [orderId]: res.data,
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

      {/* Calm 5-Card Telemetry Strip */}
      <div className="grid grid-cols-2 gap-3.5 md:grid-cols-5">
        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiDueNow}</span>
            <Clock className="h-3.5 w-3.5 text-indigo-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {telemetry.dueNow}
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiActiveHolds}</span>
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-amber-300">
            {telemetry.holdsActive}
          </div>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiPrnFollowups}</span>
            <Activity className="h-3.5 w-3.5 text-sky-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-sky-300">
            {telemetry.prnFollowupsDue}
          </div>
        </div>

        <button
          type="button"
          onClick={() => setActiveTab('receive-meds')}
          className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4 text-left hover:border-indigo-400/40 transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiReceiveMeds}</span>
            <Inbox className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-emerald-300">
            {telemetry.receiveMedsPending}
          </div>
        </button>

        <div className="col-span-2 md:col-span-1 rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
            <span>{eh.kpiControlled}</span>
            <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-rose-300">
            {telemetry.controlledCount}
          </div>
        </div>
      </div>

      {/* Primary 2-Tab Switcher */}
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
                    <span className="font-mono mr-1.5">{res.mrn}</span>
                    {res.name !== res.mrn ? res.name : ''}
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

            <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] pt-3">
              {(
                [
                  { id: 'ALL', label: eh.filterAllOrders },
                  { id: 'scheduled', label: eh.typeScheduled },
                  { id: 'prn', label: eh.typePrn },
                  { id: 'sliding_scale', label: eh.typeSlidingScale },
                  { id: 'controlled', label: eh.filterControlled },
                  { id: 'held', label: eh.filterHeld },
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
          </div>

          {/* Resident-Grouped Active Orders */}
          {loading ? (
            <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-8 text-center text-xs text-[var(--text-muted)]">
              {eh.loadingBoard}
            </div>
          ) : groupedByResident.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-10 text-center space-y-2">
              <Pill className="mx-auto h-6 w-6 text-[var(--text-muted)] opacity-60" />
              <p className="text-sm font-medium text-white">{eh.emptyOrdersTitle}</p>
              <p className="text-xs text-[var(--text-secondary)]">{eh.emptyOrdersSubtitle}</p>
            </div>
          ) : (
            <div className="space-y-4">
              {groupedByResident.map((group) => (
                <section
                  key={group.residentId}
                  className="rounded-2xl border border-white/10 bg-[var(--bg-card)] overflow-hidden"
                >
                  <div className="flex items-center justify-between border-b border-white/[0.07] bg-white/[0.02] px-5 py-3">
                    <div className="flex items-center gap-2.5">
                      <span className="rounded-md border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-indigo-200">
                        {group.mrn}
                      </span>
                      <h2 className="text-sm font-semibold text-white">{group.name}</h2>
                    </div>
                    <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
                      {group.orders.length} {eh.ordersCountSuffix}
                    </span>
                  </div>

                  <div className="divide-y divide-white/[0.06]">
                    {group.orders.map((order) => {
                      const latestBadge = statusBadge(order.last_status);
                      const prnAdmin = pendingPrnAdmins[order.order_id];
                      const needsPrnFollowup = Boolean(
                        prnAdmin && prnAdmin.prn_followup_due_at && !prnAdmin.prn_followup_at
                      );

                      return (
                        <div key={order.order_id} className="p-4 sm:px-5 space-y-3">
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                            <div className="min-w-0 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="text-sm font-semibold text-white">
                                  {order.medication_name}{' '}
                                  <span className="font-normal text-[var(--text-secondary)]">
                                    {order.strength}
                                  </span>
                                </h3>
                                <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--text-secondary)]">
                                  {order.order_type === 'prn'
                                    ? eh.typePrn
                                    : order.order_type === 'sliding_scale'
                                      ? eh.typeSlidingScale
                                      : eh.typeScheduled}
                                </span>
                                {order.is_controlled && (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-200">
                                    <ShieldAlert className="h-3 w-3" />
                                    DEA {order.dea_schedule ?? 'C-II'}
                                  </span>
                                )}
                                {order.vitals_hold_rule && (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-200">
                                    <AlertTriangle className="h-3 w-3" />
                                    {formatVitalsHoldRule(order.vitals_hold_rule)}
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
                                <span>
                                  {order.dosage} · {order.route} · {order.frequency}
                                </span>
                                {order.schedules.length > 0 && (
                                  <span className="inline-flex flex-wrap items-center gap-1">
                                    {order.schedules.map((slot) => (
                                      <span
                                        key={slot}
                                        className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-[var(--text-primary)]"
                                      >
                                        {slot}
                                      </span>
                                    ))}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex shrink-0 flex-wrap items-center gap-2.5 sm:justify-end">
                              {latestBadge && (
                                <div className="text-right">
                                  <span
                                    className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium ${latestBadge.cls}`}
                                  >
                                    {latestBadge.label}
                                  </span>
                                  {order.last_administered_at && (
                                    <div className="mt-0.5 text-[10px] tabular-nums text-[var(--text-muted)]">
                                      {formatShortTime(order.last_administered_at)}
                                    </div>
                                  )}
                                </div>
                              )}

                              <button
                                type="button"
                                onClick={() => setAdministeringOrder(order)}
                                style={{ backgroundColor: 'var(--accent-primary)' }}
                                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 transition cursor-pointer"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                {eh.administerBtn}
                              </button>
                            </div>
                          </div>

                          {/* Inline PRN Effectiveness Follow-Up Card */}
                          {needsPrnFollowup && prnAdmin && (
                            <div className="rounded-xl border border-sky-500/30 bg-sky-500/[0.07] p-3.5 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <span className="font-semibold text-sky-200 flex items-center gap-1.5">
                                  <Activity className="h-3.5 w-3.5 text-sky-400" />
                                  {eh.prnFollowupDueBanner}
                                </span>
                                <span className="text-[11px] text-sky-200/80">
                                  {prnAdmin.dose_given} · {prnAdmin.prn_reason}
                                </span>
                              </div>
                              <div className="flex flex-col gap-2 sm:flex-row">
                                <input
                                  type="text"
                                  value={prnFollowupNotes[prnAdmin.id] ?? ''}
                                  onChange={(e) =>
                                    setPrnFollowupNotes((prev) => ({
                                      ...prev,
                                      [prnAdmin.id]: e.target.value,
                                    }))
                                  }
                                  placeholder={eh.prnFollowupNotePlaceholder}
                                  className="flex-1 rounded-xl border border-white/15 bg-[#0B0F17] px-3 py-1.5 text-xs text-white placeholder:text-[var(--text-muted)] focus:border-sky-400 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  disabled={
                                    savingFollowupId === prnAdmin.id ||
                                    !(prnFollowupNotes[prnAdmin.id] ?? '').trim()
                                  }
                                  onClick={() => void handlePrnFollowupSubmit(order.order_id, prnAdmin)}
                                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 transition cursor-pointer disabled:opacity-50"
                                >
                                  <Send className="h-3.5 w-3.5" />
                                  {eh.signOffPrnFollowupBtn}
                                </button>
                              </div>
                            </div>
                          )}

                          {prnAdmin && prnAdmin.prn_followup_at && (
                            <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] px-3.5 py-2 text-[11px] text-emerald-200 flex items-center justify-between gap-2">
                              <span>
                                <strong>{eh.prnFollowupDoneLabel}:</strong>{' '}
                                {prnAdmin.prn_followup_note}
                              </span>
                              <span className="tabular-nums text-emerald-300/80">
                                {formatShortTime(prnAdmin.prn_followup_at)}
                              </span>
                            </div>
                          )}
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

                return (
                  <div
                    key={item.id}
                    className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4 sm:p-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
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
                        {matchedResident && (
                          <span className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10.5px] text-emerald-200">
                            → {matchedResident.mrn} ({matchedResident.first_name}{' '}
                            {matchedResident.last_name})
                          </span>
                        )}
                      </div>

                      <h3 className="text-sm font-semibold text-white">
                        {item.medication_name}{' '}
                        <span className="font-normal text-[var(--text-secondary)]">
                          {item.strength} · {item.dosage} · {item.route} · {item.frequency}
                        </span>
                      </h3>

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
      {administeringOrder && (
        <AdministerMedModal
          order={administeringOrder}
          residentName={resolveResidentDisplayName(
            administeringOrder.resident_id,
            administeringOrder.resident_mrn
          )}
          actorId={actorId}
          actorName={actorName}
          onClose={() => setAdministeringOrder(null)}
          onRecorded={(admin) => {
            const targetOrder = administeringOrder;
            setAdministeringOrder(null);
            if (targetOrder.order_type === 'prn' && admin.status === 'given') {
              setPendingPrnAdmins((prev) => ({
                ...prev,
                [targetOrder.order_id]: admin,
              }));
            }
            pushToast({
              title: eh.medRecordedToastTitle,
              detail: `${targetOrder.medication_name} · ${admin.status.toUpperCase()}`,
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
