import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BedDouble,
  Building2,
  Layers,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  createBed,
  createWing,
  fetchWings,
  formatFriendlyApiError,
  type WingWithBeds,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

const WING_CARE_LEVELS = ['IL', 'AL', 'MC', 'SNF', 'GENERAL'];
const UNIT_TYPES: Array<{ value: string; label: string }> = [
  { value: 'private', label: 'Private Room' },
  { value: 'semi_private', label: 'Semi-Private Room' },
  { value: 'suite', label: 'Suite' },
  { value: 'memory_suite', label: 'Memory Care Suite' },
  { value: 'studio', label: 'Studio' },
  { value: '1BR', label: '1BR Unit' },
  { value: '2BR', label: '2BR Unit' },
];

function formatMonthlyRate(cents: number): string {
  if (!cents) return 'Rate not set';
  return `${(cents / 100).toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  })}/mo`;
}

function formatStatusLabel(status: string): string {
  return status
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export const WingsBedsTab: React.FC = () => {
  const { activeProperty, activePropertyId, getApiClientContext, pushToast } = useSymphony();
  const scopeFacilityId =
    activeProperty?.id ?? (activePropertyId && activePropertyId !== 'all' ? activePropertyId : null);

  const [wings, setWings] = useState<WingWithBeds[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [usingPreviewStore, setUsingPreviewStore] = useState(false);

  const [showAddWing, setShowAddWing] = useState(false);
  const [wingName, setWingName] = useState('');
  const [floorLabel, setFloorLabel] = useState('');
  const [wingCareLevel, setWingCareLevel] = useState('');
  const [savingWing, setSavingWing] = useState(false);

  const [showAddBed, setShowAddBed] = useState(false);
  const [bedWingId, setBedWingId] = useState('');
  const [roomNumber, setRoomNumber] = useState('');
  const [bedLabel, setBedLabel] = useState('');
  const [unitType, setUnitType] = useState('private');
  const [monthlyRate, setMonthlyRate] = useState('');
  const [savingBed, setSavingBed] = useState(false);

  const load = useCallback(async () => {
    if (!scopeFacilityId) {
      setWings([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchWings(scopeFacilityId, getApiClientContext());
      setWings(res.data);
      setUsingPreviewStore(res.source === 'fallback');
    } catch (err) {
      setLoadError(formatFriendlyApiError(err, 'Unable to load wings and rooms/beds.'));
    } finally {
      setLoading(false);
    }
  }, [scopeFacilityId, getApiClientContext]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setShowAddWing(false);
    setShowAddBed(false);
    setActionError(null);
    setBedWingId('');
  }, [scopeFacilityId]);

  const handleCreateWing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scopeFacilityId) return;
    if (!wingName.trim()) {
      setActionError('Wing/building name is required.');
      return;
    }
    setSavingWing(true);
    setActionError(null);
    try {
      const res = await createWing(
        {
          facility_id: scopeFacilityId,
          name: wingName.trim(),
          floor_label: floorLabel.trim() || null,
          care_level: wingCareLevel || null,
        },
        getApiClientContext()
      );
      setUsingPreviewStore(res.source === 'fallback');
      pushToast({
        title: 'Wing Created',
        detail: `${wingName.trim()} added to ${activeProperty?.name ?? 'this property'}.`,
        tone: 'matcha',
      });
      setWingName('');
      setFloorLabel('');
      setWingCareLevel('');
      setShowAddWing(false);
      await load();
    } catch (err) {
      setActionError(formatFriendlyApiError(err, 'Unable to create wing/floor.'));
    } finally {
      setSavingWing(false);
    }
  };

  const handleCreateBed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scopeFacilityId) return;
    if (!bedWingId || !roomNumber.trim()) {
      setActionError('Select a wing and enter a room/unit number.');
      return;
    }
    const parsedRate = monthlyRate.trim() ? Number(monthlyRate) : 0;
    if (monthlyRate.trim() && (!Number.isFinite(parsedRate) || parsedRate < 0)) {
      setActionError('Monthly base rate must be a non-negative number.');
      return;
    }
    setSavingBed(true);
    setActionError(null);
    try {
      const res = await createBed(
        {
          facility_id: scopeFacilityId,
          wing_id: bedWingId,
          room_number: roomNumber.trim(),
          bed_label: bedLabel.trim() || null,
          unit_type: unitType,
          monthly_base_rate_cents: Math.round(parsedRate * 100),
          status: 'available',
          turn_status: 'ready',
        },
        getApiClientContext()
      );
      setUsingPreviewStore(res.source === 'fallback');
      const wing = wings.find((w) => w.id === bedWingId);
      pushToast({
        title: 'Room / Bed Created',
        detail: `Room ${roomNumber.trim()} added${wing ? ` to ${wing.name}` : ''}.`,
        tone: 'matcha',
      });
      setRoomNumber('');
      setBedLabel('');
      setMonthlyRate('');
      setShowAddBed(false);
      await load();
    } catch (err) {
      setActionError(formatFriendlyApiError(err, 'Unable to create room/bed.'));
    } finally {
      setSavingBed(false);
    }
  };

  if (!activeProperty) {
    return (
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 space-y-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          <Layers className="h-4 w-4 text-[var(--accent-primary)]" />
          Wings, Floors &amp; Rooms/Beds
        </div>
        <p className="text-xs text-[var(--text-secondary)]">
          Select a single property in the top bar to manage its wings, floors and rooms/beds.
          Portfolio (&quot;All Properties&quot;) view is read-only.
        </p>
      </div>
    );
  }

  const totalRooms = wings.reduce((acc, w) => acc + w.beds.length, 0);

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-[var(--accent-primary)]" />
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Wings, Floors &amp; Rooms/Beds
              </h2>
            </div>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Manage wings/buildings, floor labels and rooms/beds for{' '}
              <strong className="text-[var(--text-primary)]">{activeProperty.name}</strong>
              {activeProperty.fac_code ? ` (${activeProperty.fac_code})` : ''}. Changes apply to
              Census, eMAR and admissions once saved.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAddWing((v) => !v);
                setShowAddBed(false);
              }}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Wing
            </button>
            <button
              type="button"
              disabled={wings.length === 0}
              onClick={() => {
                setBedWingId((prev) => prev || (wings[0]?.id ?? ''));
                setShowAddBed((v) => !v);
                setShowAddWing(false);
              }}
              title={wings.length === 0 ? 'Add a wing before adding rooms/beds.' : undefined}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-4 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Room / Bed
            </button>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-[var(--border-subtle)] pt-3 text-[11px] text-[var(--text-secondary)]">
          <span>
            Wings / Floors:{' '}
            <strong className="tabular-nums text-[var(--text-primary)]">{wings.length}</strong>
          </span>
          <span>
            Rooms / Beds:{' '}
            <strong className="tabular-nums text-[var(--text-primary)]">{totalRooms}</strong>
          </span>
          {wings.length === 0 && !loading && (
            <span className="text-[var(--text-muted)]">Add a wing first, then add rooms/beds.</span>
          )}
        </div>
      </div>

      {loadError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="min-h-11 shrink-0 rounded-lg border border-rose-400/40 px-3 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/20 cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-rose-400/40 text-rose-100 hover:bg-rose-500/20 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {usingPreviewStore && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2.5 text-[11px] text-[var(--text-secondary)]">
          Preview mode: wing and room/bed changes are stored in the local preview store, not the
          live database.
        </div>
      )}

      {showAddWing && (
        <form
          onSubmit={(e) => void handleCreateWing(e)}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Building2 className="h-4 w-4 text-[var(--accent-primary)]" />
            New Wing / Floor
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Wing / Building Name *
              </label>
              <input
                type="text"
                required
                value={wingName}
                onChange={(e) => setWingName(e.target.value)}
                placeholder="Maple Wing"
                className="min-h-11 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Floor Label
              </label>
              <input
                type="text"
                value={floorLabel}
                onChange={(e) => setFloorLabel(e.target.value)}
                placeholder="Floor 2"
                className="min-h-11 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 text-xs tabular-nums text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Care Level
              </label>
              <select
                value={wingCareLevel}
                onChange={(e) => setWingCareLevel(e.target.value)}
                className="min-h-11 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 text-xs text-[var(--text-primary)]"
              >
                <option value="">Not specified</option>
                {WING_CARE_LEVELS.map((cl) => (
                  <option key={cl} value={cl}>
                    {cl}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddWing(false)}
              className="min-h-11 rounded-xl border border-[var(--border-subtle)] px-4 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingWing || !wingName.trim()}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="min-h-11 rounded-xl px-4 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-45 cursor-pointer"
            >
              {savingWing ? 'Saving…' : 'Create Wing'}
            </button>
          </div>
        </form>
      )}

      {showAddBed && wings.length > 0 && (
        <form
          onSubmit={(e) => void handleCreateBed(e)}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <BedDouble className="h-4 w-4 text-[var(--accent-primary)]" />
            New Room / Bed
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Wing / Floor *
              </label>
              <select
                required
                value={bedWingId}
                onChange={(e) => setBedWingId(e.target.value)}
                className="min-h-11 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 text-xs text-[var(--text-primary)]"
              >
                <option value="">Select wing…</option>
                {wings.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                    {w.floor_label ? ` · ${w.floor_label}` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Room / Unit Number *
              </label>
              <input
                type="text"
                required
                value={roomNumber}
                onChange={(e) => setRoomNumber(e.target.value)}
                placeholder="201"
                className="min-h-11 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 text-xs tabular-nums text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Bed / Unit Label
              </label>
              <input
                type="text"
                value={bedLabel}
                onChange={(e) => setBedLabel(e.target.value)}
                placeholder="A"
                className="min-h-11 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Unit Type
              </label>
              <select
                value={unitType}
                onChange={(e) => setUnitType(e.target.value)}
                className="min-h-11 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 text-xs text-[var(--text-primary)]"
              >
                {UNIT_TYPES.map((ut) => (
                  <option key={ut.value} value={ut.value}>
                    {ut.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Monthly Base Rate ($)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={monthlyRate}
                onChange={(e) => setMonthlyRate(e.target.value)}
                placeholder="6200"
                className="min-h-11 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 text-xs tabular-nums text-[var(--text-primary)]"
              />
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddBed(false)}
              className="min-h-11 rounded-xl border border-[var(--border-subtle)] px-4 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingBed || !bedWingId || !roomNumber.trim()}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="min-h-11 rounded-xl px-4 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-45 cursor-pointer"
            >
              {savingBed ? 'Saving…' : 'Create Room / Bed'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-xs text-[var(--text-muted)]">
          Loading wings, floors and rooms/beds…
        </div>
      ) : wings.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center space-y-2">
          <Building2 className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
          <div className="text-xs font-semibold text-[var(--text-primary)]">
            No Wings or Floors Configured Yet
          </div>
          <p className="text-[11px] text-[var(--text-secondary)]">
            Add the first wing/building for {activeProperty.name}, then add rooms/beds under it.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {wings.map((wing) => (
            <section
              key={wing.id}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3.5">
                <h3 className="text-sm font-semibold text-[var(--text-primary)] break-words">
                  {wing.name}
                </h3>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--text-secondary)]">
                  <span className="tabular-nums">
                    {wing.floor_label ? `Floor: ${wing.floor_label}` : 'Floor not set'}
                  </span>
                  <span>{wing.care_level ? `Care level: ${wing.care_level}` : 'Care level not set'}</span>
                  <span className="tabular-nums">
                    {wing.beds.length} {wing.beds.length === 1 ? 'room/bed' : 'rooms/beds'}
                  </span>
                </div>
              </div>
              <div className="border-t border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
                {wing.beds.length === 0 ? (
                  <div className="px-4 py-3 text-[11px] text-[var(--text-muted)]">
                    No rooms/beds in this wing yet.
                  </div>
                ) : (
                  wing.beds.map((bed) => (
                    <div
                      key={bed.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold tabular-nums text-[var(--text-primary)]">
                          Room {bed.room_number}
                          {bed.bed_label ? ` · Bed ${bed.bed_label}` : ''}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                          {bed.unit_type.replace(/_/g, ' ')}
                        </div>
                      </div>
                      <div className="text-right tabular-nums text-[11px] text-[var(--text-secondary)]">
                        <div>{formatMonthlyRate(bed.monthly_base_rate_cents)}</div>
                        <div className="text-[var(--text-muted)]">
                          {formatStatusLabel(bed.status)}
                          {bed.turn_status !== 'ready'
                            ? ` · Turn: ${formatStatusLabel(bed.turn_status)}`
                            : ''}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
};
