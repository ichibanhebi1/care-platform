import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  Droplets,
  Lock,
  Package,
  Pill,
  Plus,
  Radar,
  Radio,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import {
  adjustInventoryItem,
  createCycleFillBatch,
  createInventoryItem,
  fetchCycleFillBatches,
  fetchControlledCards,
  fetchDiscrepancySummary,
  fetchDiversionSummary,
  fetchInterfaceMessages,
  fetchInventory,
  fetchNarcoticShiftCounts,
  fetchNarcoticWasteEvents,
  fetchReorderAlerts,
  formatFriendlyApiError,
  isRoleAuthorizedForDiversion,
  SymphonyApiError,
  type CycleFillBatchRead,
  type ControlledCardRead,
  type DiscrepancySummary,
  type FacilityInventoryRead,
  type InventoryReorderAlert,
  type NarcoticShiftCountRead,
  type NarcoticWasteEventRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { formatClinicalDate, formatClinicalTime } from '../../i18n';
import {
  CycleFillReconcileDrawer,
  formatSourceChannelBadge,
} from './CycleFillReconcileDrawer';
import { DiversionAnalyticsTab } from './DiversionAnalyticsTab';
import { InterfacesFeedTab } from './InterfacesFeedTab';
import {
  PartialDoseWasteModal,
  ResolveDiscrepancyModal,
  ShiftNarcoticCountModal,
} from './NarcoticsModals';
import { ControlledVaultView } from './ControlledVaultView';

type PharmacySubTab =
  | 'inventory'
  | 'controlled-vault'
  | 'cycle-fill'
  | 'narcotics'
  | 'diversion'
  | 'interfaces'
  | 'ocr-queue';

const STORAGE_LABELS: Record<string, string> = {
  med_cart_a: 'Med Cart A',
  narcotic_safe: 'Narcotic Safe',
  emergency_kit: 'Emergency Kit',
};

const PHARMACY_STATUS_LABELS: Record<string, string> = {
  staged: 'Staged',
  reconciling: 'Reconciling',
  reconciled: 'Reconciled',
  discrepancy_hold: 'Discrepancy Hold',
};

function formatPharmacyStatus(status: string): string {
  return (
    PHARMACY_STATUS_LABELS[status] ??
    status
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

export const PharmacyWorkspace: React.FC = () => {
  const {
    activeCommunity,
    activeRole,
    isControlledVaultEnabled,
    pendingShiftCountCartId,
    getApiClientContext,
    tickets,
    advanceTicketStatus,
    stagingItems,
    openStagingItem,
    openTicketModal,
    pushToast,
    locale,
    use24hClock,
    t,
  } = useSymphony();

  const [subTab, setSubTab] = useState<PharmacySubTab>('inventory');

  useEffect(() => {
    if (pendingShiftCountCartId && isControlledVaultEnabled) {
      setSubTab('controlled-vault');
    }
  }, [pendingShiftCountCartId, isControlledVaultEnabled]);

  useEffect(() => {
    if (!isControlledVaultEnabled && subTab === 'controlled-vault') {
      setSubTab('inventory');
    }
  }, [isControlledVaultEnabled, subTab]);
  const [storageFilter, setStorageFilter] = useState<string>('all');
  const [apiSource, setApiSource] = useState<'live' | 'fallback'>('fallback');
  const [loading, setLoading] = useState(false);

  const [inventory, setInventory] = useState<FacilityInventoryRead[]>([]);
  const [reorderAlerts, setReorderAlerts] = useState<InventoryReorderAlert[]>([]);
  const [batches, setBatches] = useState<CycleFillBatchRead[]>([]);
  const [cards, setCards] = useState<ControlledCardRead[]>([]);
  const [shiftCounts, setShiftCounts] = useState<NarcoticShiftCountRead[]>([]);
  const [wasteEvents, setWasteEvents] = useState<NarcoticWasteEventRead[]>([]);
  const [discrepancySummary, setDiscrepancySummary] = useState<DiscrepancySummary | null>(null);
  const [interfaceCount, setInterfaceCount] = useState<number>(5);
  const [diversionAlertCount, setDiversionAlertCount] = useState<number | null>(null);

  const canViewDiversion =
    isRoleAuthorizedForDiversion(activeRole.id) ||
    isRoleAuthorizedForDiversion(activeRole.shortCode) ||
    isRoleAuthorizedForDiversion(activeRole.name);

  // Modals & Drawers
  const [adjustTarget, setAdjustTarget] = useState<FacilityInventoryRead | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('-2');
  const [adjustReason, setAdjustReason] = useState('Cycle cart transfer / clinical adjustment');
  const [adjustError, setAdjustError] = useState<string | null>(null);

  const [addStockOpen, setAddStockOpen] = useState(false);
  const [newMedName, setNewMedName] = useState('');
  const [newRxcui, setNewRxcui] = useState('310431');
  const [newLot, setNewLot] = useState('LOT-26-NEW');
  const [newExp, setNewExp] = useState('2027-09-30');
  const [newQty, setNewQty] = useState('30');
  const [newThreshold, setNewThreshold] = useState('10');
  const [newStorage, setNewStorage] = useState('med_cart_a');
  const [newSchedule, setNewSchedule] = useState('Legend');

  const [reconcileBatch, setReconcileBatch] = useState<CycleFillBatchRead | null>(null);
  const [shiftCountModalOpen, setShiftCountModalOpen] = useState(false);
  const [wasteModalOpen, setWasteModalOpen] = useState(false);
  const [resolveTarget, setResolveTarget] = useState<NarcoticShiftCountRead | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const ctx = getApiClientContext();
      const [invRes, alertRes, batchRes, countRes, wasteRes, discRes, ifmRes, cardsRes] = await Promise.all([
        fetchInventory(undefined, ctx),
        fetchReorderAlerts(ctx),
        fetchCycleFillBatches(ctx),
        fetchNarcoticShiftCounts(ctx),
        fetchNarcoticWasteEvents(ctx),
        fetchDiscrepancySummary(ctx),
        fetchInterfaceMessages(undefined, ctx),
        fetchControlledCards({ facility_id: activeCommunity.id }, ctx),
      ]);
      setInventory(invRes.data);
      setReorderAlerts(alertRes.data);
      setBatches(batchRes.data);
      setShiftCounts(countRes.data);
      setWasteEvents(wasteRes.data);
      setDiscrepancySummary(discRes.data);
      setInterfaceCount(ifmRes.data.length);
      setCards(cardsRes.data);
      setApiSource(invRes.source);

      if (canViewDiversion) {
        try {
          const divRes = await fetchDiversionSummary(30, ctx);
          setDiversionAlertCount(
            divRes.data.open_diversion_alerts + divRes.data.investigating_diversion_alerts
          );
        } catch {
          setDiversionAlertCount(null);
        }
      } else {
        setDiversionAlertCount(null);
      }
    } finally {
      setLoading(false);
    }
  }, [getApiClientContext, canViewDiversion, activeCommunity, fetchControlledCards]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const filteredInventory = useMemo(
    () =>
      storageFilter === 'all'
        ? inventory
        : inventory.filter((i) => i.storage_location === storageFilter),
    [inventory, storageFilter]
  );

  const pharmTickets = tickets.filter((tk) => tk.targetModule === 'pharmacy');
  const blisterItems = stagingItems.filter((s) => s.intent === 'vision-ocr');

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    setAdjustError(null);
    try {
      const res = await adjustInventoryItem(
        adjustTarget.id,
        {
          quantity_delta: Number(adjustDelta),
          reason: adjustReason.trim() || 'Inventory adjustment',
          source_channel: 'api',
        },
        getApiClientContext()
      );
      pushToast({
        title: `Stock adjusted → ${res.data.quantity_on_hand} ${res.data.unit_of_measure}`,
        detail: `${res.data.medication_name} (${STORAGE_LABELS[res.data.storage_location] ?? res.data.storage_location})`,
        tone: 'matcha',
      });
      setAdjustTarget(null);
      await loadAll();
    } catch (err) {
      setAdjustError(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : 'Stock adjustment failed.'
      );
    }
  };

  const handleAddStockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMedName.trim()) return;
    await createInventoryItem(
      {
        facility_id: activeCommunity.id,
        rxcui: newRxcui.trim() || '000000',
        medication_name: newMedName.trim(),
        controlled_schedule: newSchedule,
        lot_number: newLot.trim() || null,
        expiration_date: newExp || null,
        quantity_on_hand: Number(newQty) || 0,
        unit_of_measure: 'tablet',
        reorder_threshold: Number(newThreshold) || 10,
        storage_location: newStorage,
        is_active: true,
      },
      getApiClientContext()
    );
    pushToast({
      title: `Added ${newMedName.trim()} to facility stock`,
      detail: `${STORAGE_LABELS[newStorage] ?? newStorage} · Qty ${newQty}`,
      tone: 'matcha',
    });
    setNewMedName('');
    setAddStockOpen(false);
    await loadAll();
  };

  const handleStageDemoManifest = async () => {
    const extId = `HL7-CYC-${Math.floor(1000 + Math.random() * 8999)}`;
    try {
      await createCycleFillBatch(
        {
          facility_id: activeCommunity.id,
          external_batch_id: extId,
          pharmacy_name: activeCommunity.pharmacyRouting.partnerName,
          pharmacy_ncpdp_id: '1304829',
          source_channel: 'hl7_interface',
          cycle_start_date: '2026-12-15',
          cycle_end_date: '2027-01-14',
          expected_quantity: 120,
          received_quantity: 0,
          discrepancy_notes: null,
        },
        getApiClientContext()
      );
      pushToast({
        title: `Staged Cycle-Fill Manifest ${extId}`,
        detail: 'Ready for reconciliation in Cycle-Fill drawer.',
        tone: 'indigo',
      });
      await loadAll();
    } catch (err) {
      pushToast({
        title: 'Unable to stage cycle-fill manifest',
        detail: formatFriendlyApiError(err, 'Staging failed.'),
        tone: 'coral',
      });
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-5 sm:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest text-[var(--accent-primary)]">
            <Pill className="h-3.5 w-3.5" />
            mod_pharmacy · Inventory, Cycle-Fill &amp; Narcotic Shift Counts
            <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--accent-success)]">
              {loading ? 'SYNCING' : apiSource === 'live' ? 'LIVE API' : 'OPENAPI TYPED'}
            </span>
          </div>
          <h1 className="mt-1 font-serif text-3xl text-[var(--text-primary)]">
            {t.nav.pharmacy} &amp; Narcotics Vault
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Facility stock across Med Carts, Narcotic Safe &amp; Emergency Kits, cycle-fill
            reconciliation, and dual-witness SOX narcotic counts.
          </p>
        </div>

        {/* Sub-Tab Bar */}
        <div className="flex flex-wrap rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 text-xs gap-1">
          {(
            [
              {
                id: 'inventory',
                label: `Inventory & Alerts (${reorderAlerts.length})`,
                icon: Boxes,
              },
              {
                id: 'cycle-fill',
                label: `Cycle-Fill (${batches.filter((b) => b.status !== 'reconciled').length})`,
                icon: Package,
              },
              ...(isControlledVaultEnabled
                ? [
                    {
                      id: 'controlled-vault' as const,
                      label: `C-II Narcotics Vault (${cards.length})`,
                      icon: ShieldAlert,
                    },
                    {
                      id: 'diversion',
                      label:
                        diversionAlertCount !== null
                          ? `Diversion Analytics (${diversionAlertCount})`
                          : 'Diversion Analytics',
                      icon: Radar,
                    },
                  ]
                : []),
              {
                id: 'interfaces',
                label: `Interfaces (HL7 / NCPDP) (${interfaceCount})`,
                icon: Radio,
              },
              { id: 'ocr-queue', label: `OCR & Tickets (${pharmTickets.length})`, icon: Sparkles },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id as PharmacySubTab)}
                style={
                  active
                    ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                    : undefined
                }
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 font-semibold transition cursor-pointer ${
                  active
                    ? ''
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB: Controlled Substances & C-II Narcotics Vault (Migration 039) */}
      {subTab === 'controlled-vault' && <ControlledVaultView />}

      {/* TAB 1: Inventory & Reorder Alerts */}
      {subTab === 'inventory' && (
        <div className="space-y-4">
          {reorderAlerts.length > 0 && (
            <section
              style={{ backgroundColor: 'var(--accent-warm-soft)' }}
              className="rounded-2xl border border-[var(--accent-warm)]/40 p-4 space-y-2.5"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--accent-warm)]">
                  <AlertTriangle className="h-4 w-4" />
                  Reorder Threshold Alerts ({reorderAlerts.length} items at or below par)
                </div>
                <span className="font-mono text-[10px] text-[var(--text-muted)]">
                  GET /api/v1/inventory/reorder-alerts
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {reorderAlerts.map((al) => (
                  <div
                    key={al.id}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2.5 text-xs flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[var(--text-primary)] break-words">
                        {al.medication_name}
                      </div>
                      <div className="font-mono text-[10px] text-[var(--text-secondary)]">
                        {STORAGE_LABELS[al.storage_location] ?? al.storage_location} · RxCUI {al.rxcui}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0">
                      <div className="text-sm font-bold text-[var(--accent-danger)]">
                        {al.quantity_on_hand}
                      </div>
                      <div className="text-[9.5px] text-[var(--text-muted)]">
                        Par ≥ {al.reorder_threshold}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Location Filter & Add Stock */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 text-xs gap-1">
              {[
                { id: 'all', label: 'All Storage' },
              ].map((loc) => (
                <button
                  key={loc.id}
                  type="button"
                  onClick={() => setStorageFilter(loc.id)}
                  style={
                    storageFilter === loc.id
                      ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                      : undefined
                  }
                  className="rounded-lg px-2.5 py-1.5 font-semibold cursor-pointer"
                >
                  {loc.label}
                </button>
              ))}
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void loadAll()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              <button
                type="button"
                onClick={() => setAddStockOpen((o) => !o)}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Stock Item
              </button>
            </div>
          </div>

          {addStockOpen && (
            <form
              onSubmit={handleAddStockSubmit}
              className="rounded-2xl border border-[var(--accent-primary)]/40 bg-[var(--bg-card)] p-4 grid grid-cols-1 gap-3 sm:grid-cols-4 text-xs"
            >
              <input
                type="text"
                required
                value={newMedName}
                onChange={(e) => setNewMedName(e.target.value)}
                placeholder="Medication name (e.g., Lisinopril 10 mg)"
                className="sm:col-span-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-[var(--text-primary)]"
              />
              <input
                type="text"
                value={newRxcui}
                onChange={(e) => setNewRxcui(e.target.value)}
                placeholder="RxCUI"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-[var(--text-primary)]"
              />
              <select
                value={newStorage}
                onChange={(e) => setNewStorage(e.target.value)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-[var(--text-primary)]"
              >
                <option value="med_cart_a">Med Cart A</option>
                <option value="emergency_kit">Emergency Kit</option>
              </select>
              <input
                type="text"
                value={newLot}
                onChange={(e) => setNewLot(e.target.value)}
                placeholder="Lot Number"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-[var(--text-primary)]"
              />
              <input
                type="date"
                value={newExp}
                onChange={(e) => setNewExp(e.target.value)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-[var(--text-primary)]"
              />
              <div className="flex gap-2">
                <input
                  type="number"
                  min={0}
                  value={newQty}
                  onChange={(e) => setNewQty(e.target.value)}
                  placeholder="Qty"
                  className="w-1/2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-2 font-mono text-[var(--text-primary)]"
                />
                <input
                  type="number"
                  min={0}
                  value={newThreshold}
                  onChange={(e) => setNewThreshold(e.target.value)}
                  placeholder="Par"
                  className="w-1/2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-2 font-mono text-[var(--text-primary)]"
                />
              </div>
              <div className="flex gap-2">
                <select
                  value={newSchedule}
                  onChange={(e) => setNewSchedule(e.target.value)}
                  className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-2 text-[var(--text-primary)]"
                >
                  <option value="Legend">Legend</option>
                  <option value="C-II">C-II</option>
                  <option value="C-IV">C-IV</option>
                  <option value="C-V">C-V</option>
                </select>
                <button
                  type="submit"
                  style={{ backgroundColor: 'var(--accent-success)' }}
                  className="rounded-lg px-3 py-2 font-semibold text-white cursor-pointer"
                >
                  Save
                </button>
              </div>
            </form>
          )}

          {/* Inventory Table */}
          <div className="overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <tr>
                  <th className="px-4 py-3">Medication &amp; RxCUI</th>
                  <th className="px-4 py-3">Location</th>
                  <th className="px-4 py-3">Lot / Exp</th>
                  <th className="px-4 py-3 text-right">On Hand / Par</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredInventory.map((item) => {
                  const low = Number(item.quantity_on_hand) <= Number(item.reorder_threshold);
                  return (
                    <tr key={item.id} className="hover:bg-[var(--bg-subtle)]/40">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[var(--text-primary)]">
                            {item.medication_name}
                          </span>
                          {item.controlled_schedule && item.controlled_schedule !== 'Legend' && (
                            <span
                              style={{
                                backgroundColor: 'var(--accent-primary-soft)',
                                color: 'var(--accent-primary)',
                              }}
                              className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold"
                            >
                              {item.controlled_schedule}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                          RxCUI {item.rxcui} {item.ndc ? `· NDC ${item.ndc}` : ''}
                          {item.resident_id ? ` · ${item.resident_id}` : ' · House Stock'}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-[10.5px] text-[var(--text-primary)]">
                        {STORAGE_LABELS[item.storage_location] ?? item.storage_location}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-[var(--text-secondary)]">
                        <div>{item.lot_number ?? '—'}</div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          Exp{' '}
                          {item.expiration_date
                            ? formatClinicalDate(item.expiration_date, locale)
                            : '—'}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span
                          style={{
                            color: low ? 'var(--accent-danger)' : 'var(--accent-success)',
                          }}
                          className="text-sm font-bold"
                        >
                          {item.quantity_on_hand}
                        </span>{' '}
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {item.unit_of_measure}s
                        </span>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {low ? 'Reorder Triggered' : `Par ≥ ${item.reorder_threshold}`}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setAdjustTarget(item);
                            setAdjustDelta('-1');
                            setAdjustError(null);
                          }}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
                        >
                          Adjust Stock
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: Cycle-Fill Reconciliation */}
      {subTab === 'cycle-fill' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-[var(--text-secondary)]">
              Staged pharmacy manifests from HL7 (`OMP^O09`), NCPDP SCRIPT, or manual entry.
            </div>
            <button
              type="button"
              onClick={handleStageDemoManifest}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Stage Cycle-Fill Manifest
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
            {batches.map((b) => {
              const badge = formatSourceChannelBadge(b.source_channel);
              const isHeld = b.status === 'discrepancy_hold';
              const isDone = b.status === 'reconciled';
              return (
                <div
                  key={b.id}
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 flex flex-col justify-between space-y-3"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-mono text-xs font-bold text-[var(--accent-primary)]">
                          {b.external_batch_id}
                        </div>
                        <div className="text-xs font-semibold text-[var(--text-primary)] mt-0.5">
                          {b.pharmacy_name}
                        </div>
                      </div>
                      <span
                        style={{
                          backgroundColor: isDone
                            ? 'var(--accent-success-soft)'
                            : isHeld
                              ? 'var(--accent-danger-soft)'
                              : 'var(--accent-warm-soft)',
                          color: isDone
                            ? 'var(--accent-success)'
                            : isHeld
                              ? 'var(--accent-danger)'
                              : 'var(--accent-warm)',
                        }}
                        className="rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold"
                      >
                        {formatPharmacyStatus(b.status)}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 text-[10.5px]">
                      <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[var(--text-secondary)]">
                        {badge.label}
                      </span>
                      <span className="font-mono text-[var(--text-muted)]">
                        NCPDP {b.pharmacy_ncpdp_id}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5 text-center tabular-nums">
                      <div>
                        <div className="text-[10px] text-[var(--text-muted)]">Expected</div>
                        <div className="text-base font-bold text-[var(--text-primary)]">
                          {b.expected_quantity}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[var(--text-muted)]">Received</div>
                        <div className="text-base font-bold text-[var(--accent-primary)]">
                          {b.received_quantity}
                        </div>
                      </div>
                    </div>

                    {b.discrepancy_notes && (
                      <p className="text-[11px] text-[var(--text-secondary)] italic">
                        {b.discrepancy_notes}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => setReconcileBatch(b)}
                    style={{
                      backgroundColor: isDone ? 'var(--bg-subtle)' : 'var(--accent-primary)',
                      color: isDone ? 'var(--text-primary)' : '#FFFFFF',
                    }}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold hover:opacity-90 cursor-pointer"
                  >
                    <ClipboardCheck className="h-3.5 w-3.5" />
                    {isDone ? 'View / Re-Reconcile' : 'Open Reconciliation Drawer'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 3: Shift Narcotic Counts & Partial-Dose Wastage */}
      {subTab === 'narcotics' && (
        <div className="space-y-5">
          {/* Discrepancy Summary Banner */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
            <div className="flex items-center gap-3">
              <div
                style={{
                  backgroundColor:
                    (discrepancySummary?.unresolved_count ?? 0) > 0
                      ? 'var(--accent-danger-soft)'
                      : 'var(--accent-success-soft)',
                  color:
                    (discrepancySummary?.unresolved_count ?? 0) > 0
                      ? 'var(--accent-danger)'
                      : 'var(--accent-success)',
                }}
                className="flex h-10 w-10 items-center justify-center rounded-xl"
              >
                {(discrepancySummary?.unresolved_count ?? 0) > 0 ? (
                  <ShieldAlert className="h-5 w-5" />
                ) : (
                  <CheckCircle2 className="h-5 w-5" />
                )}
              </div>
              <div className="tabular-nums">
                <div className="text-sm font-semibold text-[var(--text-primary)]">
                  Narcotic Safe Discrepancy Summary:{' '}
                  <span
                    style={{
                      color:
                        (discrepancySummary?.unresolved_count ?? 0) > 0
                          ? 'var(--accent-danger)'
                          : 'var(--accent-success)',
                    }}
                  >
                    {discrepancySummary?.unresolved_count ?? 0} Unresolved
                  </span>
                </div>
                <div className="font-mono text-[11px] text-[var(--text-secondary)]">
                  Total Variance Delta: {discrepancySummary?.total_delta ?? '0'} · SOX Dual-Witness
                  PIN Enforcement Active
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setWasteModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-warm)]/50 bg-[var(--accent-warm-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-warm)] cursor-pointer"
              >
                <Droplets className="h-3.5 w-3.5" />
                Document Partial-Dose Wastage
              </button>
              <button
                type="button"
                onClick={() => setShiftCountModalOpen(true)}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                <Lock className="h-3.5 w-3.5" />
                Record Shift Narcotic Count
              </button>
            </div>
          </div>

          {/* Shift Counts Table */}
          <div className="overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
            <div className="border-b border-[var(--border-subtle)] px-4 py-3 text-xs font-semibold text-[var(--text-primary)]">
              Shift-Change Narcotic Counts ({shiftCounts.length})
            </div>
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10.5px] uppercase text-[var(--text-muted)]">
                <tr>
                  <th className="px-4 py-2.5">Medication / Shift</th>
                  <th className="px-4 py-2.5">Expected / Actual / Waste</th>
                  <th className="px-4 py-2.5">Witness Pair</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Resolution</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {shiftCounts.map((c) => {
                  const isUnresolved = c.discrepancy_status === 'unresolved';
                  return (
                    <tr
                      key={c.id}
                      style={
                        isUnresolved
                          ? { backgroundColor: 'var(--accent-danger-soft)' }
                          : undefined
                      }
                    >
                      <td className="px-4 py-3">
                        <div className="font-semibold text-[var(--text-primary)]">
                          {c.medication_name}{' '}
                          <span className="font-mono text-[10px] text-[var(--accent-primary)]">
                            ({c.controlled_schedule})
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          Shift {c.shift_label} · {c.clinical_reason ?? 'Routine count'}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px]">
                        Exp {c.expected_count} → Act <strong>{c.actual_count}</strong> · Waste{' '}
                        {c.waste_amount}{' '}
                        <span
                          style={{
                            color:
                              Number(c.discrepancy_delta) === 0
                                ? 'var(--accent-success)'
                                : 'var(--accent-danger)',
                          }}
                          className="font-bold"
                        >
                          (Δ {c.discrepancy_delta})
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-[10.5px] text-[var(--text-secondary)]">
                        {c.outgoing_clinician_id} + {c.incoming_witness_id}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          style={{
                            backgroundColor: isUnresolved
                              ? 'var(--accent-danger)'
                              : 'var(--accent-success-soft)',
                            color: isUnresolved ? '#FFFFFF' : 'var(--accent-success)',
                          }}
                          className="rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold"
                        >
                          {formatPharmacyStatus(c.discrepancy_status)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {isUnresolved ? (
                          <button
                            type="button"
                            onClick={() => setResolveTarget(c)}
                            style={{ backgroundColor: 'var(--accent-danger)' }}
                            className="rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white hover:opacity-90 cursor-pointer"
                          >
                            Resolve (DON/RPh)
                          </button>
                        ) : (
                          <span className="text-[11px] text-[var(--text-muted)]">Verified</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Partial-Dose Wastage Log */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-2.5">
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              Dual-Witness Partial-Dose Wastage Events ({wasteEvents.length})
            </div>
            <div className="space-y-2">
              {wasteEvents.map((w) => (
                <div
                  key={w.id}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-semibold text-[var(--text-primary)]">
                      {w.medication_name} ({w.controlled_schedule}) · Wasted{' '}
                      <span className="font-mono text-[var(--accent-warm)]">{w.waste_amount}</span>
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                      {w.clinical_reason}
                    </div>
                  </div>
                  <div className="font-mono text-[10.5px] text-[var(--text-muted)] text-right">
                    <div>
                      {w.outgoing_clinician_id} + Witness {w.incoming_witness_id}
                    </div>
                    <div>{w.created_at.slice(0, 16).replace('T', ' ')}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Controlled-Substance Diversion Analytics & Alert Review */}
      {subTab === 'diversion' && (
        <DiversionAnalyticsTab onActiveAlertCountChange={setDiversionAlertCount} />
      )}

      {/* TAB 5: Inbound HL7 v2.5.1 / NCPDP SCRIPT Pharmacy Interfaces */}
      {subTab === 'interfaces' && (
        <InterfacesFeedTab onMessageCountChange={setInterfaceCount} />
      )}

      {/* TAB 5: Existing Blister-Pack OCR & Cross-Module Pharmacy Queue */}
      {subTab === 'ocr-queue' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Blister-Pack Optical Intake (vision-ocr)
              </h2>
              <span
                style={{
                  backgroundColor: 'var(--accent-warm-soft)',
                  color: 'var(--accent-warm)',
                }}
                className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] font-semibold"
              >
                HITL Governed
              </span>
            </div>
            {blisterItems.map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 flex items-center justify-between gap-3"
              >
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    {item.title}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                    {item.residentId} · Confidence {(item.confidence * 100).toFixed(1)}% · Status:{' '}
                    <strong>{item.status}</strong>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => openStagingItem(item.id)}
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Inspect
                </button>
              </div>
            ))}
          </div>

          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Active Pharmacy Queue &amp; Refill Tickets ({pharmTickets.length})
              </h2>
              <button
                type="button"
                onClick={() =>
                  openTicketModal({
                    defaultModule: 'pharmacy',
                    prefillTitle: 'STAT blister pack request',
                  })
                }
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                STAT Ticket
              </button>
            </div>
            {pharmTickets.map((tk) => (
              <div
                key={tk.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 flex items-start justify-between gap-3"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] font-semibold text-[var(--accent-primary)]">
                      {tk.id}
                    </span>
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {tk.title}
                    </span>
                  </div>
                  <p className="mt-1 text-[11.5px] text-[var(--text-secondary)]">
                    {tk.description}
                  </p>
                  <div className="mt-1.5 text-[10.5px] text-[var(--text-muted)]">
                    {tk.linkedResidentId ? `${tk.linkedResidentId} · ` : ''}
                    Raised by {tk.createdBy} at{' '}
                    {formatClinicalTime(tk.createdAt, locale, use24hClock)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => advanceTicketStatus(tk.id)}
                  style={{
                    backgroundColor:
                      tk.status === 'Resolved'
                        ? 'var(--accent-success-soft)'
                        : 'var(--accent-warm-soft)',
                    color:
                      tk.status === 'Resolved' ? 'var(--accent-success)' : 'var(--accent-warm)',
                  }}
                  className="shrink-0 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                >
                  {tk.status}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Modal: Quick Inventory Adjustment (surfaces HTTP 400 on negative inventory) */}
      {adjustTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
          onClick={() => setAdjustTarget(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleAdjustSubmit}
            className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  Adjust Stock · {adjustTarget.medication_name}
                </h3>
                <p className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                  Current On Hand: <strong>{adjustTarget.quantity_on_hand}</strong>{' '}
                  {adjustTarget.unit_of_measure}s · POST /api/v1/inventory/{'{id}'}/adjust
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {adjustError && (
              <div
                role="alert"
                style={{
                  backgroundColor: 'var(--accent-danger-soft)',
                  color: 'var(--accent-danger)',
                }}
                className="rounded-xl border border-[var(--border-subtle)] p-3 text-xs flex items-start gap-2"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{adjustError}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Quantity Delta (positive adds, negative removes)
              </label>
              <input
                type="number"
                required
                value={adjustDelta}
                onChange={(e) => {
                  setAdjustDelta(e.target.value);
                  setAdjustError(null);
                }}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-sm text-[var(--text-primary)]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Adjustment Reason
              </label>
              <input
                type="text"
                required
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="rounded-lg px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                Apply Adjustment
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cycle-Fill Drawer & Narcotic Modals */}
      <CycleFillReconcileDrawer
        batch={reconcileBatch}
        onClose={() => setReconcileBatch(null)}
        onReconciled={loadAll}
      />
      <ShiftNarcoticCountModal
        isOpen={shiftCountModalOpen}
        inventoryItems={inventory}
        onClose={() => setShiftCountModalOpen(false)}
        onSuccess={loadAll}
      />
      <PartialDoseWasteModal
        isOpen={wasteModalOpen}
        inventoryItems={inventory}
        onClose={() => setWasteModalOpen(false)}
        onSuccess={loadAll}
      />
      <ResolveDiscrepancyModal
        countItem={resolveTarget}
        onClose={() => setResolveTarget(null)}
        onSuccess={loadAll}
      />
    </div>
  );
};
