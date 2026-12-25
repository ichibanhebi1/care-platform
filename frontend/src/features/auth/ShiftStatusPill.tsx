import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  Globe2,
  KeyRound,
  Lock,
  LogIn,
  LogOut,
  MapPin,
  ShieldCheck,
  UserCheck,
  UserCog,
} from 'lucide-react';
import {
  fetchShiftReadiness,
  formatFriendlyApiError,
  releaseMedCart,
  type ShiftReadinessRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from './LiveAuthContext';

function categoryStyle(cat: string | null | undefined): {
  bg: string;
  fg: string;
  key: 'clinical' | 'maintenance' | 'administrative';
} {
  const norm = (cat ?? '').toLowerCase();
  if (norm === 'maintenance') {
    return { bg: 'var(--accent-warm-soft)', fg: 'var(--accent-warm)', key: 'maintenance' };
  }
  if (norm === 'administrative') {
    return {
      bg: 'var(--accent-primary-soft)',
      fg: 'var(--accent-primary)',
      key: 'administrative',
    };
  }
  return { bg: 'var(--accent-success-soft)', fg: 'var(--accent-success)', key: 'clinical' };
}

function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase() || 'SY';
}

export const ShiftStatusPill: React.FC = () => {
  const {
    profile,
    activeShift,
    isLiveAuthenticated,
    isPlatformStaff,
    isInPlatformRootOrg,
    exitEnteredOrgSession,
    setSignInModalOpen,
    checkInShift,
    checkOutShift,
    lockTerminal,
    logout,
  } = useLiveAuth();
  const {
    activeStaff,
    activeRole,
    activeProperty,
    activeFacilityId,
    isControlledVaultEnabled,
    openControlledVaultForShiftCount,
    getApiClientContext,
    isActiveFacilityClinical,
    stationsAndCarts,
    setPersonalProfileDrawerOpen,
    refreshAssignedProperties,
    signOut: signOutShell,
    pushToast,
    t,
  } = useSymphony();

  const liveStations = stationsAndCarts?.stations ?? [];
  const canShowShiftCheckin = Boolean(activeProperty && isActiveFacilityClinical);

  const [open, setOpen] = useState(false);
  const [shiftLabel, setShiftLabel] = useState(activeShift?.shift_label ?? 'Day Shift');
  const [stationZone, setStationZone] = useState(
    activeShift?.station_zone ?? ''
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Sync shift inputs whenever activeShift or live stations hydrate
  useEffect(() => {
    if (activeShift) {
      setShiftLabel(activeShift.shift_label);
      if (activeShift.station_zone) {
        setStationZone(activeShift.station_zone);
      }
    } else if (liveStations.length > 0 && !stationZone) {
      setStationZone(liveStations[0].name);
    }
  }, [activeShift, liveStations, stationZone]);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, []);

  const displayName =
    isLiveAuthenticated && profile ? (profile.full_name ?? profile.email) : activeStaff.name;
  const displayRole =
    isLiveAuthenticated && profile
      ? (profile.platform_role ?? activeShift?.active_role ?? profile.active_role ?? 'staff')
      : activeRole.shortCode;
  const catSpec = categoryStyle(
    isLiveAuthenticated && profile
      ? (activeShift?.staff_category ?? profile.staff_category)
      : activeStaff.department === 'property'
        ? 'maintenance'
        : activeStaff.department === 'executive'
          ? 'administrative'
          : 'clinical'
  );
  const categoryLabel =
    catSpec.key === 'maintenance'
      ? t.authLive.categoryMaintenance
      : catSpec.key === 'administrative'
        ? t.authLive.categoryAdministrative
        : t.authLive.categoryClinical;

  const handleCheckIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (activeShift) return;
    setBusy(true);
    setError(null);
    try {
      const res = await checkInShift(shiftLabel, stationZone);
      pushToast({
        title: `${t.authLive.shiftPillCheckIn}: ${res.shift_label}`,
        detail: res.station_zone
          ? `${res.active_role} · ${res.station_zone}`
          : res.active_role,
        tone: 'matcha',
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to complete shift check-in.'));
    } finally {
      setBusy(false);
    }
  };

  const [checkoutInterlock, setCheckoutInterlock] = useState<ShiftReadinessRead | null>(null);
  const [bypassReason, setBypassReason] = useState('');

  const handleCheckOut = async () => {
    setBusy(true);
    setError(null);
    try {
      if (isActiveFacilityClinical && isControlledVaultEnabled && activeFacilityId) {
        try {
          const readinessRes = await fetchShiftReadiness(activeFacilityId, getApiClientContext());
          const r = readinessRes.data;
          if (
            r.enabled &&
            r.checked_out_cart_id &&
            r.active_controlled_card_count > 0 &&
            !r.shift_count_completed_this_shift
          ) {
            setCheckoutInterlock(r);
            setBypassReason('');
            setBusy(false);
            return;
          }
        } catch {
          // Proceed if readiness lookup is unavailable
        }
      }
      await checkOutShift();
      pushToast({
        title: t.authLive.shiftPillCheckOut,
        detail: profile?.email ?? activeStaff.email,
        tone: 'indigo',
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to complete shift check-out.'));
    } finally {
      setBusy(false);
    }
  };

  const handleReleaseWithoutCount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkoutInterlock?.checked_out_cart_id || !bypassReason.trim()) return;
    setBusy(true);
    try {
      await releaseMedCart(
        checkoutInterlock.checked_out_cart_id,
        getApiClientContext(),
        bypassReason.trim()
      );
      await checkOutShift();
      pushToast({
        title: 'Cart Released Without Count (Audited)',
        detail: `${checkoutInterlock.checked_out_cart_name} · Bypass reason recorded in core_audit.ledger.`,
        tone: 'amber',
      });
      setCheckoutInterlock(null);
      setOpen(false);
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to release cart.'));
    } finally {
      setBusy(false);
    }
  };

  const handleLock = async () => {
    if (!isLiveAuthenticated) {
      setOpen(false);
      setSignInModalOpen(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await lockTerminal();
      setOpen(false);
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to lock terminal right now.'));
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    await logout();
    signOutShell();
    setOpen(false);
    setBusy(false);
  };

  const handleOpenUserSettings = () => {
    setOpen(false);
    setPersonalProfileDrawerOpen(true);
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-1 text-left transition hover:border-[var(--border-strong)] cursor-pointer overflow-hidden"
        title={`${displayName} · ${displayRole}`}
      >
        <div
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[11px] font-bold text-white"
          style={{ backgroundColor: activeRole.accentColor }}
        >
          {initialsFor(displayName)}
        </div>
        <div className="hidden lg:flex flex-col leading-tight min-w-0 max-w-[165px]">
          <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
            {displayName}
          </span>
          <div className="flex items-center gap-1 text-[10px]">
            <span
              style={{ backgroundColor: catSpec.bg, color: catSpec.fg }}
              className="rounded px-1 py-px font-mono font-semibold whitespace-nowrap"
              title={displayRole}
            >
              {displayRole}
            </span>
          </div>
        </div>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-1rem)] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 shadow-2xl space-y-3 z-50">
          {/* Active Profile Header */}
          <div className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)] truncate">
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-success)] shrink-0" />
                {displayName}
              </div>
              <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)] truncate">
                {profile?.email ?? activeStaff.email}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-primary)]">
                  {displayRole}
                </span>
                {canShowShiftCheckin && (
                  <span
                    style={{ backgroundColor: catSpec.bg, color: catSpec.fg }}
                    className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                  >
                    {categoryLabel}
                  </span>
                )}
                {canShowShiftCheckin && activeShift?.station_zone && (
                  <span className="truncate text-[10.5px] text-[var(--text-secondary)]">
                    {activeShift.station_zone}
                  </span>
                )}
              </div>
            </div>
            {canShowShiftCheckin && (
              <span
                style={{
                  backgroundColor: activeShift
                    ? 'var(--accent-success-soft)'
                    : 'var(--bg-subtle)',
                  color: activeShift ? 'var(--accent-success)' : 'var(--text-muted)',
                }}
                className="shrink-0 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] font-semibold"
              >
                {activeShift ? t.authLive.checkedInBadge : t.authLive.notCheckedIn}
              </span>
            )}
          </div>

          {error && (
            <div
              style={{
                backgroundColor: 'var(--accent-danger-soft)',
                color: 'var(--accent-danger)',
              }}
              className="flex items-start gap-1.5 rounded-lg border border-[var(--accent-danger)]/40 p-2 text-[11px]"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Shift Check-In / Check-Out (only inside an active clinical community) */}
          {isLiveAuthenticated ? (
            canShowShiftCheckin && (
              <form onSubmit={(e) => void handleCheckIn(e)} className="space-y-2">
                <div>
                  <label className="mb-1 flex items-center gap-1 text-[10.5px] font-semibold text-[var(--text-secondary)]">
                    <Clock className="h-3 w-3" />
                    {t.authLive.shiftLabelField}
                  </label>
                  <input
                    type="text"
                    required
                    value={shiftLabel}
                    onChange={(e) => setShiftLabel(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  />
                </div>

                <div>
                  <label className="mb-1 flex items-center gap-1 text-[10.5px] font-semibold text-[var(--text-secondary)]">
                    <MapPin className="h-3 w-3" />
                    {t.authLive.stationZoneField}
                  </label>
                  {liveStations.length > 0 ? (
                    <select
                      value={stationZone}
                      onChange={(e) => setStationZone(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                    >
                      {liveStations.map((st) => (
                        <option key={st.id} value={st.name}>
                          {st.name}{st.floor_label ? ` (${st.floor_label})` : ''}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={stationZone}
                      onChange={(e) => setStationZone(e.target.value)}
                      placeholder={t.authLive.stationZonePlaceholder}
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                    />
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  {activeShift ? (
                    <>
                      <button
                        type="button"
                        disabled
                        style={{
                          backgroundColor: 'var(--accent-success-soft)',
                          color: 'var(--accent-success)',
                        }}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-semibold opacity-85 cursor-not-allowed"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        {t.authLive.activeShiftState}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleCheckOut()}
                        style={{ backgroundColor: 'var(--accent-primary)' }}
                        className="inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <UserCheck className="h-3 w-3" />
                        {t.authLive.shiftPillCheckOut}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="submit"
                        disabled={busy}
                        style={{ backgroundColor: 'var(--accent-success)' }}
                        className="inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <LogIn className="h-3 w-3" />
                        {t.authLive.shiftPillCheckIn}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleCheckOut()}
                        className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-50 cursor-pointer"
                      >
                        <UserCheck className="h-3 w-3" />
                        {t.authLive.shiftPillCheckOut}
                      </button>
                    </>
                  )}
                </div>
              </form>
            )
          ) : (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setSignInModalOpen(true);
              }}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
            >
              <KeyRound className="h-3.5 w-3.5" />
              {t.authLive.connectLiveBtn}
            </button>
          )}

          {/* Personal Settings, Return to Sanctuary, Lock Screen & Sign Out */}
          <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
            <button
              type="button"
              onClick={handleOpenUserSettings}
              className="flex w-full items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <UserCog className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                User Settings
              </span>
              <span className="font-mono text-[9.5px] text-[var(--text-muted)]">Global</span>
            </button>

            {isPlatformStaff && !isInPlatformRootOrg && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setOpen(false);
                  void exitEnteredOrgSession().then(() => refreshAssignedProperties());
                }}
                className="flex w-full items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50 cursor-pointer"
              >
                <Globe2 className="h-3.5 w-3.5 text-amber-300" />
                Return to Symphony Orchestrator
              </button>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleLock()}
                style={{
                  backgroundColor: 'var(--accent-warm-soft)',
                  color: 'var(--accent-warm)',
                }}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer"
                title="Lock Terminal (Ctrl+L)"
              >
                <Lock className="h-3 w-3" />
                Lock Screen (Ctrl+L)
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleLogout()}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-danger)] hover:border-[var(--accent-danger)]/50 disabled:opacity-50 cursor-pointer"
              >
                <LogOut className="h-3 w-3" />
                {t.topBar.signOutBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cart Check-Out Controlled Count Interlock Modal */}
      {checkoutInterlock && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setCheckoutInterlock(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleReleaseWithoutCount(e)}
            className="w-full max-w-md rounded-2xl border border-amber-400/40 bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-amber-200">
                <AlertTriangle className="h-4 w-4 text-amber-400" />
                Controlled Shift-Change Count Pending
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                <strong>{checkoutInterlock.checked_out_cart_name}</strong> has{' '}
                <strong>{checkoutInterlock.active_controlled_card_count}</strong> active controlled
                substance card{checkoutInterlock.active_controlled_card_count === 1 ? '' : 's'} with no
                completed shift-change count yet.
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                const targetCart = checkoutInterlock.checked_out_cart_id;
                setCheckoutInterlock(null);
                setOpen(false);
                openControlledVaultForShiftCount(targetCart);
              }}
              className="w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 cursor-pointer"
            >
              Run Shift-Change Count Now
            </button>

            <div className="border-t border-white/10 pt-3 space-y-2">
              <label className="block text-[11px] text-slate-400">
                Or release cart without count (logged to <span className="font-mono">core_audit.ledger</span>):
              </label>
              <input
                type="text"
                required
                value={bypassReason}
                onChange={(e) => setBypassReason(e.target.value)}
                placeholder="Reason (e.g., Emergency handoff to oncoming RN)"
                className="w-full rounded-lg border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCheckoutInterlock(null)}
                  className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || !bypassReason.trim()}
                  className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-3.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-45 cursor-pointer"
                >
                  Release Without Count
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
