import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BriefcaseMedical,
  Building2,
  Check,
  CheckCircle2,
  Lock,
  Pencil,
  Pill,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  createMedCart,
  createNursingStation,
  deactivateMedCart,
  deactivateNursingStation,
  fetchFacilityEkits,
  fetchFacilityStationsCarts,
  formatFriendlyApiError,
  updateMedCart,
  updateNursingStation,
  type FacilityEkitRead,
  type FacilityStationsCartsResponse,
  type MedCartType,
  type StationCareLevel,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../../features/auth/LiveAuthContext';

const CARE_LEVELS: StationCareLevel[] = ['IL', 'AL', 'MC', 'SNF', 'GENERAL'];
const CART_TYPES: Array<{ value: MedCartType; label: string }> = [
  { value: 'standard', label: 'Standard Med Cart' },
  { value: 'narcotics_box', label: 'Narcotics / Controlled Box' },
  { value: 'emergency_kit', label: 'Emergency Kit (E-Kit)' },
  { value: 'mobile_rover', label: 'Mobile Rover Cart' },
];

export const StationsMedCartsTab: React.FC = () => {
  const { activeFacilityId, isEkitsEnabled, setActiveWorkspace, getApiClientContext, pushToast, refreshStationsAndCarts } = useSymphony();
  const { facilityId: liveFacilityId } = useLiveAuth();
  const effectiveFacilityId = liveFacilityId || activeFacilityId;

  const [data, setData] = useState<FacilityStationsCartsResponse | null>(null);
  const [ekits, setEkits] = useState<FacilityEkitRead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Add Station state
  const [showAddStation, setShowAddStation] = useState(false);
  const [stName, setStName] = useState('');
  const [stCode, setStCode] = useState('');
  const [stFloor, setStFloor] = useState('');
  const [stWing, setStWing] = useState('');
  const [stRoomRange, setStRoomRange] = useState('');
  const [stCareLevel, setStCareLevel] = useState<StationCareLevel>('AL');
  const [savingStation, setSavingStation] = useState(false);

  // Add Cart state
  const [showAddCart, setShowAddCart] = useState(false);
  const [cartName, setCartName] = useState('');
  const [cartCode, setCartCode] = useState('');
  const [cartStationId, setCartStationId] = useState<string>('');
  const [cartType, setCartType] = useState<MedCartType>('standard');
  const [cartLockSerial, setCartLockSerial] = useState('');
  const [cartControlled, setCartControlled] = useState(true);
  const [savingCart, setSavingCart] = useState(false);

  // Inline Rename state (immutable UUID rename)
  const [renamingTarget, setRenamingTarget] = useState<{
    kind: 'station' | 'cart';
    id: string;
    name: string;
    code: string;
  } | null>(null);
  const [savingRename, setSavingRename] = useState(false);

  const handleSaveRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingTarget || !renamingTarget.name.trim()) return;
    setSavingRename(true);
    setError(null);
    try {
      if (renamingTarget.kind === 'station') {
        await updateNursingStation(
          renamingTarget.id,
          { name: renamingTarget.name.trim(), code: renamingTarget.code.trim() || undefined },
          getApiClientContext()
        );
        pushToast({
          title: 'Station Renamed',
          detail: `Updated to "${renamingTarget.name.trim()}" (historical links preserved).`,
          tone: 'matcha',
        });
      } else {
        await updateMedCart(
          renamingTarget.id,
          { name: renamingTarget.name.trim(), code: renamingTarget.code.trim() || undefined },
          getApiClientContext()
        );
        pushToast({
          title: 'Med Cart Renamed',
          detail: `Updated to "${renamingTarget.name.trim()}" (historical links preserved).`,
          tone: 'matcha',
        });
      }
      setRenamingTarget(null);
      await load();
      await refreshStationsAndCarts();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to rename item.'));
    } finally {
      setSavingRename(false);
    }
  };

  const load = useCallback(async () => {
    if (!effectiveFacilityId) return;
    setLoading(true);
    setError(null);
    try {
      const ctx = getApiClientContext();
      const [res, ekRes] = await Promise.all([
        fetchFacilityStationsCarts(effectiveFacilityId, ctx),
        isEkitsEnabled
          ? fetchFacilityEkits({ facility_id: effectiveFacilityId }, ctx).catch(() => ({
              data: [] as FacilityEkitRead[],
            }))
          : Promise.resolve({ data: [] as FacilityEkitRead[] }),
      ]);
      setData(res.data);
      setEkits(ekRes.data);
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to load nursing stations and med carts.'));
    } finally {
      setLoading(false);
    }
  }, [effectiveFacilityId, getApiClientContext, isEkitsEnabled]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateStation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stName.trim() || !effectiveFacilityId) return;
    setSavingStation(true);
    setError(null);
    try {
      await createNursingStation(
        {
          facility_id: effectiveFacilityId,
          name: stName.trim(),
          code: stCode.trim() || undefined,
          floor_label: stFloor.trim() || undefined,
          wing_label: stWing.trim() || undefined,
          room_range: stRoomRange.trim() || undefined,
          care_level: stCareLevel,
        },
        getApiClientContext()
      );
      pushToast({
        title: 'Nursing Station Created',
        detail: `${stName.trim()} is now active for this community.`,
        tone: 'matcha',
      });
      setStName('');
      setStCode('');
      setStFloor('');
      setStWing('');
      setStRoomRange('');
      setShowAddStation(false);
      await load();
      await refreshStationsAndCarts();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to create nursing station.'));
    } finally {
      setSavingStation(false);
    }
  };

  const handleCreateCart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cartName.trim() || !effectiveFacilityId) return;
    setSavingCart(true);
    setError(null);
    try {
      await createMedCart(
        {
          facility_id: effectiveFacilityId,
          station_id: cartStationId || null,
          name: cartName.trim(),
          code: cartCode.trim() || undefined,
          cart_type: cartType,
          lock_serial: cartLockSerial.trim() || undefined,
          is_controlled_equipped: cartControlled,
        },
        getApiClientContext()
      );
      pushToast({
        title: 'Med Cart Created',
        detail: `${cartName.trim()} is ready for resident assignment and shift checkout.`,
        tone: 'matcha',
      });
      setCartName('');
      setCartCode('');
      setCartLockSerial('');
      setShowAddCart(false);
      await load();
      await refreshStationsAndCarts();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to create med cart.'));
    } finally {
      setSavingCart(false);
    }
  };

  const handleDeactivateStation = async (id: string, name: string) => {
    try {
      await deactivateNursingStation(id, getApiClientContext());
      pushToast({ title: 'Station Deactivated', detail: `${name} was deactivated.`, tone: 'indigo' });
      await load();
      await refreshStationsAndCarts();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to deactivate station.'));
    }
  };

  const handleDeactivateCart = async (id: string, name: string) => {
    try {
      await deactivateMedCart(id, getApiClientContext());
      pushToast({ title: 'Med Cart Deactivated', detail: `${name} was deactivated.`, tone: 'indigo' });
      await load();
      await refreshStationsAndCarts();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to deactivate med cart.'));
    }
  };

  const allStations = data?.stations ?? [];
  const totalCarts =
    allStations.reduce((acc, s) => acc + s.carts.length, 0) + (data?.unassigned_carts.length ?? 0);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Pill className="h-4 w-4 text-[var(--accent-primary)]" />
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Nursing Stations &amp; Med Carts
              </h2>
            </div>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Organize clinical floors, nursing stations, and medication carts. Nurses can claim carts
              for their shift and filter Med Pass and MAR Hole reports strictly by cart or station.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAddStation((v) => !v);
                setShowAddCart(false);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Station
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAddCart((v) => !v);
                setShowAddStation(false);
              }}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Med Cart
            </button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2.5">
            <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
              Active Stations
            </div>
            <div className="mt-0.5 text-lg font-bold text-[var(--text-primary)] tabular-nums">
              {allStations.length}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2.5">
            <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
              Active Med Carts
            </div>
            <div className="mt-0.5 text-lg font-bold text-[var(--text-primary)] tabular-nums">
              {totalCarts}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2.5">
            <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
              Unassigned Residents
            </div>
            <div className="mt-0.5 text-lg font-bold text-[var(--text-primary)] tabular-nums">
              {data?.unassigned_resident_count ?? 0}
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Create Station Form */}
      {showAddStation && (
        <form
          onSubmit={(e) => void handleCreateStation(e)}
          className="rounded-2xl border border-[var(--accent-primary)]/40 bg-[var(--bg-card)] p-5 space-y-3"
        >
          <div className="text-xs font-semibold text-[var(--text-primary)]">New Nursing Station</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Station Name *
              </label>
              <input
                type="text"
                required
                value={stName}
                onChange={(e) => setStName(e.target.value)}
                placeholder="Station 2 — Maple AL"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Short Code
              </label>
              <input
                type="text"
                value={stCode}
                onChange={(e) => setStCode(e.target.value)}
                placeholder="ST-AL2"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Care Level
              </label>
              <select
                value={stCareLevel}
                onChange={(e) => setStCareLevel(e.target.value as StationCareLevel)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                {CARE_LEVELS.map((cl) => (
                  <option key={cl} value={cl}>
                    {cl}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Floor Label
              </label>
              <input
                type="text"
                value={stFloor}
                onChange={(e) => setStFloor(e.target.value)}
                placeholder="Floor 2"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Wing Label
              </label>
              <input
                type="text"
                value={stWing}
                onChange={(e) => setStWing(e.target.value)}
                placeholder="Maple Wing"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Room Range <span className="font-normal text-[var(--text-muted)]">(Optional)</span>
              </label>
              <input
                type="text"
                value={stRoomRange}
                onChange={(e) => setStRoomRange(e.target.value)}
                placeholder="e.g., Rooms 201–224"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddStation(false)}
              className="rounded-xl border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingStation || !stName.trim()}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="rounded-xl px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-45 cursor-pointer"
            >
              {savingStation ? 'Saving…' : 'Create Station'}
            </button>
          </div>
        </form>
      )}

      {/* Create Med Cart Form */}
      {showAddCart && (
        <form
          onSubmit={(e) => void handleCreateCart(e)}
          className="rounded-2xl border border-[var(--accent-primary)]/40 bg-[var(--bg-card)] p-5 space-y-3"
        >
          <div className="text-xs font-semibold text-[var(--text-primary)]">New Medication Cart</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Cart Name *
              </label>
              <input
                type="text"
                required
                value={cartName}
                onChange={(e) => setCartName(e.target.value)}
                placeholder="Cart A — Maple AL"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Short Code
              </label>
              <input
                type="text"
                value={cartCode}
                onChange={(e) => setCartCode(e.target.value)}
                placeholder="CART-AL2"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Nursing Station
              </label>
              <select
                value={cartStationId}
                onChange={(e) => setCartStationId(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                <option value="">Unassigned / Campus Rover</option>
                {allStations.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name} ({st.care_level})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Cart Type
              </label>
              <select
                value={cartType}
                onChange={(e) => setCartType(e.target.value as MedCartType)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                {CART_TYPES.map((ct) => (
                  <option key={ct.value} value={ct.value}>
                    {ct.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Lock Serial / Asset Tag
              </label>
              <input
                type="text"
                value={cartLockSerial}
                onChange={(e) => setCartLockSerial(e.target.value)}
                placeholder="LK-WB-201"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
              />
            </div>
            <div className="flex items-end pb-1.5">
              <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={cartControlled}
                  onChange={(e) => setCartControlled(e.target.checked)}
                  className="accent-[var(--accent-primary)]"
                />
                Narcotics / C-II Lock Equipped
              </label>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddCart(false)}
              className="rounded-xl border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingCart || !cartName.trim()}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="rounded-xl px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-45 cursor-pointer"
            >
              {savingCart ? 'Saving…' : 'Create Med Cart'}
            </button>
          </div>
        </form>
      )}

      {/* Stations + Nested Carts */}
      {loading ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center text-xs text-[var(--text-muted)]">
          Loading nursing stations and med carts…
        </div>
      ) : allStations.length === 0 && (data?.unassigned_carts.length ?? 0) === 0 ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center space-y-2">
          <Building2 className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
          <div className="text-xs font-semibold text-[var(--text-primary)]">
            No Nursing Stations or Med Carts Configured Yet
          </div>
          <p className="text-[11px] text-[var(--text-secondary)]">
            Add your first Nursing Station and Med Cart above to enable cart-scoped Med Pass filtering.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {allStations.map((st) => (
            <div
              key={st.id}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-bold text-[var(--accent-primary)]">
                    {st.care_level}
                  </span>
                  <div>
                    {renamingTarget?.kind === 'station' && renamingTarget.id === st.id ? (
                      <form onSubmit={(e) => void handleSaveRename(e)} className="flex flex-wrap items-center gap-1.5">
                        <input
                          type="text"
                          required
                          autoFocus
                          value={renamingTarget.name}
                          onChange={(e) => setRenamingTarget({ ...renamingTarget, name: e.target.value })}
                          className="rounded-lg border border-[var(--accent-primary)] bg-[var(--bg-input)] px-2.5 py-1 text-xs font-semibold text-[var(--text-primary)]"
                          placeholder="Station name"
                        />
                        <input
                          type="text"
                          value={renamingTarget.code}
                          onChange={(e) => setRenamingTarget({ ...renamingTarget, code: e.target.value })}
                          className="w-24 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-[11px] text-[var(--text-primary)]"
                          placeholder="Code"
                        />
                        <button
                          type="submit"
                          disabled={savingRename || !renamingTarget.name.trim()}
                          className="rounded-lg bg-emerald-600 p-1.5 text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
                          title="Save name"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setRenamingTarget(null)}
                          className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                          title="Cancel"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </form>
                    ) : (
                      <>
                        <div className="text-sm font-semibold text-[var(--text-primary)]">{st.name}</div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {[st.code, st.floor_label, st.wing_label, st.room_range].filter(Boolean).join(' · ')}
                        </div>
                      </>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                    <Users className="h-3 w-3" />
                    {st.resident_count} residents
                  </span>
                  <button
                    type="button"
                    onClick={() => setRenamingTarget({ kind: 'station', id: st.id, name: st.name, code: st.code })}
                    title="Rename Station"
                    className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeactivateStation(st.id, st.name)}
                    title="Deactivate Station"
                    className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] hover:border-rose-400/50 hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {st.carts.length > 0 ? (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {st.carts.map((cart) => (
                    <div
                      key={cart.id}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 flex items-start justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0 flex-1">
                        {renamingTarget?.kind === 'cart' && renamingTarget.id === cart.id ? (
                          <form onSubmit={(e) => void handleSaveRename(e)} className="flex flex-wrap items-center gap-1.5">
                            <input
                              type="text"
                              required
                              autoFocus
                              value={renamingTarget.name}
                              onChange={(e) => setRenamingTarget({ ...renamingTarget, name: e.target.value })}
                              className="min-w-0 flex-1 rounded-lg border border-[var(--accent-primary)] bg-[var(--bg-input)] px-2 py-1 text-xs font-semibold text-[var(--text-primary)]"
                              placeholder="e.g., Cart 1 - Narcotics"
                            />
                            <input
                              type="text"
                              value={renamingTarget.code}
                              onChange={(e) => setRenamingTarget({ ...renamingTarget, code: e.target.value })}
                              className="w-20 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-[10.5px] text-[var(--text-primary)]"
                              placeholder="Code"
                            />
                            <button
                              type="submit"
                              disabled={savingRename || !renamingTarget.name.trim()}
                              className="rounded-lg bg-emerald-600 p-1 text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
                              title="Save name"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingTarget(null)}
                              className="rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                              title="Cancel"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </form>
                        ) : (
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-semibold text-[var(--text-primary)]">
                            {cart.name}
                          </span>
                          <span className="font-mono text-[10px] text-[var(--text-muted)]">
                            {cart.code}
                          </span>
                          {cart.is_controlled_equipped && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-500/10 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-300">
                              <Lock className="h-2.5 w-2.5" />
                              C-II Lock
                            </span>
                          )}
                        </div>
                        )}
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                          <span>{cart.resident_count} residents</span>
                          <span>·</span>
                          <span className="capitalize">{cart.cart_type.replace('_', ' ')}</span>
                          {cart.lock_serial && (
                            <>
                              <span>·</span>
                              <span className="font-mono text-[10px]">{cart.lock_serial}</span>
                            </>
                          )}
                        </div>
                        <div className="text-[11px]">
                          {cart.assigned_nurse_name ? (
                            <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                              <UserCheck className="h-3 w-3" />
                              Checked out by {cart.assigned_nurse_name}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                              <CheckCircle2 className="h-3 w-3" />
                              Available for shift claim
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => setRenamingTarget({ kind: 'cart', id: cart.id, name: cart.name, code: cart.code })}
                          title="Rename Cart"
                          className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeactivateCart(cart.id, cart.name)}
                          title="Deactivate Cart"
                          className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] hover:border-rose-400/50 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
                  No med carts attached to this station yet.
                </div>
              )}
            </div>
          ))}

          {(data?.unassigned_carts.length ?? 0) > 0 && (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                <ShieldCheck className="h-4 w-4 text-[var(--accent-primary)]" />
                Campus / Rover Carts (Not Tied to a Single Station)
              </div>
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {data!.unassigned_carts.map((cart) => (
                  <div
                    key={cart.id}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 flex items-start justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        {cart.name}{' '}
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          {cart.code}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        {cart.resident_count} residents ·{' '}
                        {cart.assigned_nurse_name
                          ? `Checked out by ${cart.assigned_nurse_name}`
                          : 'Available'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setRenamingTarget({ kind: 'cart', id: cart.id, name: cart.name, code: cart.code })}
                        title="Rename Cart"
                        className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeactivateCart(cart.id, cart.name)}
                        className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] hover:border-rose-400/50 hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Compact Summary Link to E-Kits in Pharmacy Vault */}
      {isEkitsEnabled && (
        <div className="rounded-2xl border border-amber-400/35 bg-[var(--bg-card)] p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <BriefcaseMedical className="h-4 w-4 text-amber-400 mt-0.5 shrink-0" />
            <div>
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                Emergency Medication Kits (E-Kits) · {ekits.length} Active
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                E-Kit stock, emergency resident pulls, breakaway seal swaps, and activity logs are managed in{' '}
                <strong>Pharmacy → C-II Narcotics Vault → E-Kits</strong>.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActiveWorkspace('pharmacy')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 cursor-pointer"
          >
            Open E-Kits in Pharmacy Vault →
          </button>
        </div>
      )}
    </div>
  );
};
