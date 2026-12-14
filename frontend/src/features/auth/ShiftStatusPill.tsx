import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  Clock,
  KeyRound,
  Lock,
  LogIn,
  LogOut,
  MapPin,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { SymphonyApiError } from '../../api';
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

export const ShiftStatusPill: React.FC = () => {
  const {
    profile,
    activeShift,
    isLiveAuthenticated,
    setSignInModalOpen,
    checkInShift,
    checkOutShift,
    lockTerminal,
    logout,
  } = useLiveAuth();
  const { signOut: signOutShell, pushToast, t } = useSymphony();

  const [open, setOpen] = useState(false);
  const [shiftLabel, setShiftLabel] = useState(activeShift?.shift_label ?? 'Day Shift');
  const [stationZone, setStationZone] = useState(
    activeShift?.station_zone ?? 'Maple Wing · Station 2A'
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, []);

  if (!isLiveAuthenticated || !profile) {
    return (
      <button
        type="button"
        onClick={() => setSignInModalOpen(true)}
        style={{
          backgroundColor: 'var(--accent-primary-soft)',
          color: 'var(--accent-primary)',
        }}
        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-semibold transition hover:border-[var(--accent-primary)] cursor-pointer"
        title={t.authLive.signInSubtitle}
      >
        <KeyRound className="h-3.5 w-3.5" />
        <span className="hidden lg:inline">{t.authLive.connectLiveBtn}</span>
      </button>
    );
  }

  const catSpec = categoryStyle(activeShift?.staff_category ?? profile.staff_category);
  const categoryLabel =
    catSpec.key === 'maintenance'
      ? t.authLive.categoryMaintenance
      : catSpec.key === 'administrative'
        ? t.authLive.categoryAdministrative
        : t.authLive.categoryClinical;

  const handleCheckIn = async (e: React.FormEvent) => {
    e.preventDefault();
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
      setError(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : err instanceof Error
            ? err.message
            : 'Shift check-in failed.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCheckOut = async () => {
    setBusy(true);
    setError(null);
    try {
      await checkOutShift();
      pushToast({
        title: t.authLive.shiftPillCheckOut,
        detail: profile.email,
        tone: 'indigo',
      });
    } catch (err) {
      setError(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : err instanceof Error
            ? err.message
            : 'Shift check-out failed.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleLock = async () => {
    setBusy(true);
    setError(null);
    try {
      await lockTerminal();
      setOpen(false);
    } catch (err) {
      setError(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : err instanceof Error
            ? err.message
            : 'Failed to lock terminal.'
      );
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

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] transition hover:border-[var(--border-strong)] cursor-pointer min-w-0 overflow-hidden"
      >
        <span
          style={{ backgroundColor: catSpec.bg, color: catSpec.fg }}
          className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold shrink-0"
        >
          {categoryLabel}
        </span>
        <span className="font-mono text-[10.5px] font-semibold text-[var(--text-primary)] truncate max-w-[70px] shrink-0">
          {activeShift?.active_role ?? profile.active_role ?? 'staff'}
        </span>
        {activeShift ? (
          <span className="hidden xl:inline text-[10.5px] text-[var(--text-secondary)] truncate max-w-[130px] shrink-0">
            · {activeShift.shift_label}
            {activeShift.station_zone ? ` (${activeShift.station_zone})` : ''}
          </span>
        ) : (
          <span className="hidden xl:inline text-[10.5px] text-[var(--text-muted)] truncate max-w-[120px] shrink-0">
            · {t.authLive.notCheckedIn}
          </span>
        )}
        <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 shadow-2xl space-y-3 z-50">
          {/* Active Profile Header */}
          <div className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)] truncate">
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-success)] shrink-0" />
                {profile.full_name ?? profile.email}
              </div>
              <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)] truncate">
                {profile.email} · {profile.active_role ?? 'staff'}
              </div>
            </div>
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

          {/* Shift Check-In Form */}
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
              <input
                type="text"
                value={stationZone}
                onChange={(e) => setStationZone(e.target.value)}
                placeholder={t.authLive.stationZonePlaceholder}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              />
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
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
            </div>
          </form>

          {/* Terminal Lock & Sign Out */}
          <div className="grid grid-cols-2 gap-2 border-t border-[var(--border-subtle)] pt-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleLock()}
              style={{
                backgroundColor: 'var(--accent-warm-soft)',
                color: 'var(--accent-warm)',
              }}
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-semibold hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <Lock className="h-3 w-3" />
              {t.authLive.shiftPillLockTerminal}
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
      )}
    </div>
  );
};
