import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  Delete,
  Fingerprint,
  KeyRound,
  Lock,
  LogOut,
  MapPin,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
  Wrench,
} from 'lucide-react';
import {
  fetchShiftRoster,
  SymphonyApiError,
  type ShiftRosterEntryRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { LyricWisp } from '../../components/LyricWisp';
import { useLiveAuth } from './LiveAuthContext';

function formatRosterTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export const ShiftLockOverlay: React.FC = () => {
  const {
    accessToken,
    profile,
    isLocked,
    pinSetupModalOpen,
    setPinSetupModalOpen,
    saveMyShiftPin,
    unlockWithPin,
    requestPasskey,
    logout,
  } = useLiveAuth();
  const [setupPin, setSetupPin] = useState('');
  const [setupPinConfirm, setSetupPinConfirm] = useState('');
  const [setupPinBusy, setSetupPinBusy] = useState(false);
  const [setupPinError, setSetupPinError] = useState<string | null>(null);
  const { signOut: signOutShell, pushToast, t } = useSymphony();

  const [roster, setRoster] = useState<ShiftRosterEntryRead[]>([]);
  const [rosterLoading, setRosterLoading] = useState(false);
  const [rosterError, setRosterError] = useState<string | null>(null);

  const [pin, setPin] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);

  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyNotice, setPasskeyNotice] = useState<{
    tone: 'info' | 'warn';
    text: string;
  } | null>(null);

  const loadRoster = useCallback(async () => {
    if (!accessToken || !isLocked) return;
    setRosterLoading(true);
    setRosterError(null);
    try {
      const res = await fetchShiftRoster({ authToken: accessToken });
      setRoster(res.staff);
    } catch (err) {
      setRosterError(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : err instanceof Error
            ? err.message
            : 'Unable to load shift roster.'
      );
    } finally {
      setRosterLoading(false);
    }
  }, [accessToken, isLocked]);

  useEffect(() => {
    if (!isLocked) return;
    setPin('');
    setPinError(null);
    setPasskeyNotice(null);
    void loadRoster();
  }, [isLocked, loadRoster]);

  const handlePinUnlock = useCallback(async () => {
    if (!pin.trim() || unlocking) return;
    setUnlocking(true);
    setPinError(null);
    try {
      await unlockWithPin(pin.trim());
      setPin('');
      pushToast({
        title: t.authLive.unlockPinBtn,
        detail: profile?.full_name ?? profile?.email ?? '',
        tone: 'matcha',
      });
    } catch (err) {
      if (err instanceof SymphonyApiError && err.status === 401) {
        setPinError(t.authLive.invalidPinError);
      } else if (err instanceof SymphonyApiError) {
        setPinError(`HTTP ${err.status}: ${err.detail}`);
      } else {
        setPinError(err instanceof Error ? err.message : 'Unable to unlock terminal.');
      }
      setPin('');
    } finally {
      setUnlocking(false);
    }
  }, [pin, unlocking, unlockWithPin, pushToast, profile, t]);

  // Keyboard support for numeric PIN pad when locked
  useEffect(() => {
    if (!isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (/^[0-9]$/.test(e.key)) {
        setPin((prev) => (prev.length < 10 ? prev + e.key : prev));
        setPinError(null);
      } else if (e.key === 'Backspace') {
        setPin((prev) => prev.slice(0, -1));
      } else if (e.key === 'Enter' && pin.length > 0) {
        e.preventDefault();
        void handlePinUnlock();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isLocked, pin.length, handlePinUnlock]);

  const handlePasskeyUnlock = async () => {
    setPasskeyBusy(true);
    setPasskeyNotice(null);
    try {
      const opts = await requestPasskey();
      setPasskeyNotice({
        tone: 'info',
        text: `${t.authLive.passkeyChallengeReady} (RP: ${opts.rp_id}, challenge: ${opts.challenge.slice(0, 12)}…)`,
      });
    } catch (err) {
      if (err instanceof SymphonyApiError && (err.status === 404 || err.status === 400)) {
        setPasskeyNotice({ tone: 'warn', text: t.authLive.noPasskeyMessage });
      } else if (err instanceof SymphonyApiError) {
        setPasskeyNotice({ tone: 'warn', text: `HTTP ${err.status}: ${err.detail}` });
      } else {
        setPasskeyNotice({ tone: 'warn', text: t.authLive.noPasskeyMessage });
      }
    } finally {
      setPasskeyBusy(false);
    }
  };

  const handleSwitchUserSignOut = async () => {
    await logout();
    signOutShell();
  };

  const groupedRoster = useMemo(() => {
    const clinical: ShiftRosterEntryRead[] = [];
    const maintenance: ShiftRosterEntryRead[] = [];
    const administrative: ShiftRosterEntryRead[] = [];

    for (const entry of roster) {
      const cat = entry.staff_category.toLowerCase();
      if (cat === 'maintenance') {
        maintenance.push(entry);
      } else if (cat === 'administrative') {
        administrative.push(entry);
      } else {
        clinical.push(entry);
      }
    }
    return { clinical, maintenance, administrative };
  }, [roster]);

  if (!isLocked) {
    if (!pinSetupModalOpen || !profile) return null;
    const handleSavePinSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!/^\d{4,6}$/.test(setupPin.trim())) {
        setSetupPinError('Shift PIN must be 4 to 6 numeric digits.');
        return;
      }
      if (setupPin.trim() !== setupPinConfirm.trim()) {
        setSetupPinError('PIN confirmation does not match.');
        return;
      }
      setSetupPinBusy(true);
      setSetupPinError(null);
      try {
        await saveMyShiftPin(setupPin.trim(), setupPinConfirm.trim());
        setSetupPin('');
        setSetupPinConfirm('');
        pushToast({
          title: 'Shift PIN saved',
          detail: 'You can now use Lock (Ctrl+L) and sign off on dual-party approvals.',
          tone: 'matcha',
        });
      } catch (err) {
        setSetupPinError(
          err instanceof SymphonyApiError
            ? err.detail
            : err instanceof Error
              ? err.message
              : 'Unable to save Shift PIN.'
        );
      } finally {
        setSetupPinBusy(false);
      }
    };

    return (
      <div
        className="fixed inset-0 z-[120] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        onClick={() => setPinSetupModalOpen(false)}
      >
        <form
          onClick={(e) => e.stopPropagation()}
          onSubmit={(e) => void handleSavePinSubmit(e)}
          className="w-full max-w-md rounded-2xl border border-indigo-400/30 bg-[var(--bg-card)] p-6 shadow-2xl space-y-4"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-2 font-serif text-xl text-slate-50">
                <KeyRound className="h-5 w-5 text-indigo-400" />
                Set Your Shift PIN
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Choose a 4–6 digit numeric Shift PIN for quick screen lock/unlock and dual-party approvals.
              </p>
            </div>
          </div>
          {setupPinError && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {setupPinError}
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-slate-300">New Shift PIN (4–6 digits)</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                required
                autoFocus
                value={setupPin}
                onChange={(e) => setSetupPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="••••"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-sm tracking-widest text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-300">Confirm Shift PIN</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                required
                value={setupPinConfirm}
                onChange={(e) => setSetupPinConfirm(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="••••"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-sm tracking-widest text-slate-100"
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setPinSetupModalOpen(false)}
              className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={setupPinBusy || setupPin.length < 4}
              className="rounded-xl bg-indigo-500 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
            >
              {setupPinBusy ? 'Saving…' : 'Save Shift PIN'}
            </button>
          </div>
        </form>
      </div>
    );
  }

  if (!profile) return null;

  const rosterCards = [
    {
      id: 'clinical',
      title: t.authLive.categoryClinical,
      icon: Stethoscope,
      accent: 'text-emerald-300',
      border: 'border-emerald-500/25',
      badgeBg: 'bg-emerald-500/15 text-emerald-300',
      entries: groupedRoster.clinical,
    },
    {
      id: 'maintenance',
      title: t.authLive.categoryMaintenance,
      icon: Wrench,
      accent: 'text-amber-300',
      border: 'border-amber-500/25',
      badgeBg: 'bg-amber-500/15 text-amber-300',
      entries: groupedRoster.maintenance,
    },
    {
      id: 'administrative',
      title: t.authLive.categoryAdministrative,
      icon: Briefcase,
      accent: 'text-indigo-300',
      border: 'border-indigo-500/25',
      badgeBg: 'bg-indigo-500/15 text-indigo-300',
      entries: groupedRoster.administrative,
    },
  ];

  return (
    <div className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-[var(--bg-input)]/97 text-slate-100 backdrop-blur-xl">
      {/* Subtle Twilight Atmosphere */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -left-24 top-0 h-96 w-96 rounded-full bg-indigo-500/10 blur-3xl" />
        <div className="absolute -right-24 bottom-0 h-96 w-96 rounded-full bg-amber-500/10 blur-3xl" />
        {/* Distant multi-wisp field on lock screen: 4–6 miniature wisps on slow staggered drift. */}
        <div
          className="absolute top-[10%] left-[10%] scale-[0.2] animate-wisp-drift-1"
          style={{ opacity: 0.14, filter: 'blur(1.5px)' }}
        >
          <LyricWisp mode="wisp" state="calm" size={40} />
        </div>
        <div
          className="absolute top-[40%] right-[12%] scale-[0.28] animate-wisp-drift-2"
          style={{ opacity: 0.16, filter: 'blur(2px)' }}
        >
          <LyricWisp mode="wisp" state="calm" size={44} />
        </div>
        <div
          className="absolute top-[20%] right-[30%] scale-[0.18] animate-wisp-drift-3"
          style={{ opacity: 0.12, filter: 'blur(1px)' }}
        >
          <LyricWisp mode="wisp" state="calm" size={36} />
        </div>
        <div
          className="absolute bottom-[30%] left-[25%] scale-[0.25] animate-wisp-drift-4"
          style={{ opacity: 0.15, filter: 'blur(1.5px)' }}
        >
          <LyricWisp mode="wisp" state="calm" size={42} />
        </div>
        <div
          className="absolute bottom-[20%] right-[25%] scale-[0.3] animate-wisp-drift-5"
          style={{ opacity: 0.13, filter: 'blur(2px)' }}
        >
          <LyricWisp mode="wisp" state="calm" size={46} />
        </div>
      </div>

      {/* Top Sanctuary Header */}
      <header className="relative z-10 w-full max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 px-4 sm:px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-400/30 bg-amber-500/10 text-amber-300">
            <Lock className="h-4 w-4" />
          </div>
          <div>
            <h1 className="font-serif text-xl text-slate-50">{t.authLive.lockOverlayTitle}</h1>
            <p className="text-xs text-slate-400">{t.authLive.lockOverlaySubtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadRoster()}
            disabled={rosterLoading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700/80 bg-[var(--bg-input)] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-500 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${rosterLoading ? 'animate-spin' : ''}`} />
            {t.authLive.refreshRosterBtn}
          </button>
          <button
            type="button"
            onClick={() => void handleSwitchUserSignOut()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            {t.authLive.switchUserSignOutBtn}
          </button>
        </div>
      </header>

      {/* Main 2-Column Zen Layout */}
      <div className="relative z-10 mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 gap-6 p-6 lg:grid-cols-12">
        {/* Left/Main Panel: 3 Calm Zen Roster Cards */}
        <section className="space-y-4 lg:col-span-8">
          {rosterError && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
              {rosterError}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {rosterCards.map((group) => {
              const Icon = group.icon;
              return (
                <div
                  key={group.id}
                  className={`flex flex-col rounded-2xl border ${group.border} bg-[var(--bg-input)]/90 p-4 shadow-xl`}
                >
                  <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
                    <div className={`flex items-center gap-2 text-sm font-semibold ${group.accent}`}>
                      <Icon className="h-4 w-4" />
                      {group.title}
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums ${group.badgeBg}`}
                    >
                      {group.entries.length}
                    </span>
                  </div>

                  <div className="mt-3 flex-1 space-y-2.5">
                    {group.entries.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-800 py-6 text-center text-[11.5px] text-slate-500">
                        {t.authLive.rosterEmptyCategory}
                      </div>
                    ) : (
                      group.entries.map((entry) => {
                        const entryLocked = Boolean(entry.locked_at);
                        return (
                          <div
                            key={entry.id}
                            className="rounded-xl border border-slate-800/90 bg-[var(--bg-input)]/80 p-3 space-y-1.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="truncate text-xs font-semibold text-slate-100">
                                  {entry.user_full_name ?? entry.user_email}
                                </div>
                                <div className="truncate font-mono text-[10px] text-slate-400">
                                  {entry.user_email}
                                </div>
                              </div>
                              <span
                                className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  entryLocked
                                    ? 'bg-amber-500/15 text-amber-300'
                                    : 'bg-emerald-500/15 text-emerald-300'
                                }`}
                              >
                                {entryLocked ? t.authLive.statusLocked : t.authLive.statusActive}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-indigo-300">
                                {entry.active_role}
                              </span>
                              <span className="text-slate-300">{entry.shift_label}</span>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-400">
                              <span className="inline-flex items-center gap-1 truncate">
                                <MapPin className="h-3 w-3 shrink-0" />
                                {entry.station_zone ?? '—'}
                              </span>
                              <span className="font-mono tabular-nums">
                                {t.authLive.checkedInAtLabel} {formatRosterTime(entry.checked_in_at)}
                              </span>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Right Panel: Argon2id Shift PIN Unlock Pad + Passkey Unlock */}
        <aside className="lg:col-span-4">
          <div className="rounded-2xl border border-slate-700/80 bg-[var(--bg-input)]/95 p-5 shadow-2xl space-y-4">
            <div className="border-b border-slate-800 pb-3.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-indigo-300">
                <ShieldCheck className="h-4 w-4" />
                {t.authLive.pinPadTitle}
              </div>
              <div className="mt-1.5 text-sm font-semibold text-slate-50">
                {profile.full_name ?? profile.email}
              </div>
              <div className="font-mono text-[11px] text-slate-400">
                {profile.email} · {profile.active_role ?? 'staff'}
              </div>
              <p className="mt-1 text-[11.5px] text-slate-400">{t.authLive.pinPadSubtitle}</p>
            </div>

            {pinError && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-xs text-rose-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
                <span>{pinError}</span>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handlePinUnlock();
              }}
              className="space-y-3"
            >
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                value={pin}
                onChange={(e) => {
                  setPin(e.target.value);
                  setPinError(null);
                }}
                placeholder={t.authLive.pinInputPlaceholder}
                className="w-full rounded-xl border border-slate-700 bg-[var(--bg-input)] px-4 py-3 text-center font-mono text-lg tracking-[0.35em] text-slate-100 placeholder:tracking-normal placeholder:text-xs placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
              />

              {/* Tactile Numeric Keypad */}
              <div className="grid grid-cols-3 gap-2">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                  <button
                    key={digit}
                    type="button"
                    onClick={() => {
                      setPin((prev) => (prev.length < 10 ? prev + digit : prev));
                      setPinError(null);
                    }}
                    className="rounded-xl border border-slate-800 bg-[var(--bg-input)] py-3 font-mono text-base font-semibold text-slate-100 transition hover:border-indigo-400/60 hover:bg-indigo-500/10 cursor-pointer"
                  >
                    {digit}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setPin('');
                    setPinError(null);
                  }}
                  className="rounded-xl border border-slate-800 bg-[var(--bg-input)] py-3 text-xs font-semibold text-slate-400 hover:border-slate-600 hover:text-slate-200 cursor-pointer"
                >
                  {t.authLive.clearPinBtn}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPin((prev) => (prev.length < 10 ? prev + '0' : prev));
                    setPinError(null);
                  }}
                  className="rounded-xl border border-slate-800 bg-[var(--bg-input)] py-3 font-mono text-base font-semibold text-slate-100 transition hover:border-indigo-400/60 hover:bg-indigo-500/10 cursor-pointer"
                >
                  0
                </button>
                <button
                  type="button"
                  onClick={() => setPin((prev) => prev.slice(0, -1))}
                  aria-label="Backspace"
                  className="flex items-center justify-center rounded-xl border border-slate-800 bg-[var(--bg-input)] py-3 text-slate-300 hover:border-slate-600 hover:text-white cursor-pointer"
                >
                  <Delete className="h-4 w-4" />
                </button>
              </div>

              <button
                type="submit"
                disabled={unlocking || pin.length === 0}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-500 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
              >
                <KeyRound className="h-4 w-4" />
                {unlocking ? t.authLive.unlockingBtn : t.authLive.unlockPinBtn}
              </button>
            </form>

            {/* Secondary Passkey Unlock */}
            <div className="border-t border-slate-800 pt-3 space-y-2">
              <button
                type="button"
                disabled={passkeyBusy}
                onClick={() => void handlePasskeyUnlock()}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-700 bg-[var(--bg-input)] px-4 py-2.5 text-xs font-semibold text-slate-200 transition hover:border-indigo-400/60 hover:text-white disabled:opacity-50 cursor-pointer"
              >
                <Fingerprint className="h-4 w-4 text-indigo-400" />
                {t.authLive.passkeyUnlockBtn}
              </button>

              {passkeyNotice && (
                <div
                  className={`flex items-start gap-2 rounded-xl border p-2.5 text-[11.5px] ${
                    passkeyNotice.tone === 'info'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                  }`}
                >
                  {passkeyNotice.tone === 'info' ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                  )}
                  <span>{passkeyNotice.text}</span>
                </div>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
