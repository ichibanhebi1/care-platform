import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  EyeOff,
  Fingerprint,
  FlaskConical,
  KeyRound,
  Lock,
  LogOut,
  PauseCircle,
  ShieldCheck,
  Sparkles,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { useSymphony } from '../context/SymphonyContext';
import { LiveAuthSignInCard } from '../features/auth/LiveAuthSignInCard';
import { formatClinicalTime } from '../i18n';
import type { LockScreenRosterScope, RoleDefinition, StaffAccount } from '../types';
import { LanguageRegionSwitcher } from './LanguageRegionSwitcher';
import { LyricWisp } from './LyricWisp';

const SCOPE_LABELS: Record<LockScreenRosterScope, { label: string; desc: string }> = {
  all_staff: {
    label: 'all_staff',
    desc: 'Executive visibility across clinical, property, billing & vendor staff.',
  },
  clinical_peers: {
    label: 'clinical_peers',
    desc: 'Clinical & eMAR peers only (med-cart handoff & C-II witness co-sign).',
  },
  department_only: {
    label: 'department_only',
    desc: 'Colleagues within your own department only.',
  },
  self_only: {
    label: 'self_only',
    desc: 'Isolated work-order resume — zero visibility into clinical staff.',
  },
};

function summarizeScope(role: RoleDefinition): string[] {
  const tags: string[] = [];
  if (role.permissions.canManageCorporatePortfolio) tags.push('Welltower Portfolio');
  if (role.permissions.canManageRoles || role.permissions.canManageUsers) tags.push('Admin & Security');
  if (role.permissions.canApproveAiStaging) tags.push('AI HITL');
  if (role.permissions.canAdministerMeds) tags.push('eMAR');
  if (role.permissions.workspaces.property && !role.permissions.workspaces.ehr)
    tags.push('Property / Work Orders');
  if (role.permissions.workspaces.billing) tags.push('Billing');
  tags.push(role.permissions.lockScreenRosterScope);
  return tags.slice(0, 3);
}

export const LoginSanctuary: React.FC = () => {
  const {
    authScreenMode,
    lockedByStaffId,
    staffAccounts,
    roles,
    signInAsStaff,
    signOut,
    activeStaff,
    activeCommunity,
    pausedSessions,
    lyricVisualMode,
    t,
    locale,
    use24hClock,
  } = useSymphony();

  const isLockedMode = authScreenMode === 'locked';
  const lockedStaff =
    staffAccounts.find((s) => s.id === (lockedByStaffId ?? activeStaff.id)) ?? activeStaff;
  const lockedRole = roles.find((r) => r.id === lockedStaff.roleId) ?? roles[0];
  const activeRosterScope: LockScreenRosterScope = lockedRole.permissions.lockScreenRosterScope;

  const [selectedStaffId, setSelectedStaffId] = useState<string>(lockedStaff.id);
  const [authMode, setAuthMode] = useState<'live' | 'passkey' | 'pin' | 'sso'>('live');
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [demoQuickEnter, setDemoQuickEnter] = useState(true);
  const [sandboxDrawerOpen, setSandboxDrawerOpen] = useState(false);

  const pinInputRef = useRef<HTMLInputElement>(null);
  const passkeyBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setSelectedStaffId(lockedStaff.id);
    setPinInput('');
    setPinError(null);
  }, [lockedStaff.id, authScreenMode]);

  // Strictly RBAC-filtered Active Shift Roster (ONLY used in Locked Terminal mode!)
  const visibleLockedRoster = useMemo(() => {
    if (!isLockedMode) return [];
    const sorted = [...staffAccounts].sort(
      (a, b) => (a.quickPreviewOrder ?? 99) - (b.quickPreviewOrder ?? 99)
    );
    switch (activeRosterScope) {
      case 'all_staff':
        return sorted;
      case 'clinical_peers':
        return sorted.filter((s) => s.department === 'clinical' || s.id === lockedStaff.id);
      case 'department_only':
        return sorted.filter((s) => s.department === lockedStaff.department);
      case 'self_only':
        return sorted.filter((s) => s.id === lockedStaff.id);
    }
  }, [isLockedMode, staffAccounts, activeRosterScope, lockedStaff.department, lockedStaff.id]);

  const sandboxStaffList = useMemo(
    () =>
      [...staffAccounts].sort(
        (a, b) => (a.quickPreviewOrder ?? 99) - (b.quickPreviewOrder ?? 99)
      ),
    [staffAccounts]
  );

  const selectedStaff: StaffAccount =
    staffAccounts.find((s) => s.id === selectedStaffId) ?? staffAccounts[0];
  const selectedRole: RoleDefinition =
    roles.find((r) => r.id === selectedStaff.roleId) ?? roles[0];
  const selectedPaused = isLockedMode ? pausedSessions[selectedStaff.id] : undefined;

  const handleSelectRosterCard = (staff: StaffAccount) => {
    setSelectedStaffId(staff.id);
    setPinError(null);
    setPinInput('');
    window.setTimeout(() => {
      if (authMode === 'pin') {
        pinInputRef.current?.focus();
      } else if (authMode === 'passkey') {
        passkeyBtnRef.current?.focus();
      }
    }, 25);
  };

  const handlePrimaryAuth = (method: string) => {
    setIsVerifying(true);
    window.setTimeout(() => {
      setIsVerifying(false);
      signInAsStaff(selectedStaff.id, method);
    }, 340);
  };

  const handlePinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pinInput.trim();
    if (!/^\d{6}$/.test(cleaned)) {
      setPinError('Enter any 6 digits (e.g., 123456) in synthetic preview mode.');
      pinInputRef.current?.focus();
      return;
    }
    setPinError(null);
    handlePrimaryAuth('Shift PIN');
  };

  return (
    <div
      data-theme={isLockedMode ? undefined : 'twilight'}
      className="relative min-h-screen w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col justify-between"
    >
      {/* Twilight Indigo + Lantern Gold Atmospheric Backdrop */ }
      <div className="pointer-events-none absolute inset-0">
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 80% 60% at 22% 18%, rgba(99, 102, 241, 0.28), transparent 65%), radial-gradient(ellipse 65% 55% at 82% 82%, rgba(245, 158, 11, 0.20), transparent 62%), linear-gradient(160deg, var(--bg-canvas) 0%, var(--bg-elevated) 52%, var(--bg-card) 100%)',
          }}
        />
        <div
          className="absolute inset-0 opacity-[0.05]"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(253, 230, 138, 0.5) 1px, transparent 1px), linear-gradient(to bottom, rgba(253, 230, 138, 0.5) 1px, transparent 1px)',
            backgroundSize: '88px 88px',
          }}
        />
        <div className="animate-lantern absolute -top-20 right-[14%] h-72 w-72 rounded-full bg-amber-400/15 blur-3xl" />
        <div className="animate-lantern absolute bottom-[-6rem] left-[8%] h-80 w-80 rounded-full bg-indigo-500/20 blur-3xl" />
        <span className="animate-float-slow absolute left-[18%] top-[28%] h-1.5 w-1.5 rounded-full bg-amber-300/70 shadow-[0_0_12px_rgba(251,191,36,0.9)]" />
        <span className="animate-float-slower absolute left-[44%] top-[16%] h-1 w-1 rounded-full bg-amber-200/60 shadow-[0_0_10px_rgba(253,230,138,0.8)]" />
        <span className="animate-float-slow absolute right-[24%] top-[34%] h-2 w-2 rounded-full bg-amber-300/50 shadow-[0_0_14px_rgba(251,191,36,0.85)]" />

        {/* Pensieve Dreamscape: soft fog banks drifting around outer viewport edges. */}

        {/* 3 soft fog banks drifting around outer viewport edges. */}
        <div
          className="pensieve-fog-bank pensieve-fog-bank-1"
          style={{
            left: '-10%', top: '20%', width: '55vw', height: '55vh',
            backgroundColor: '#818cf8', opacity: '0.18',
          }}
        />
        <div
          className="pensieve-fog-bank pensieve-fog-bank-2"
          style={{
            right: '-10%', top: '45%', width: '60vw', height: '60vh',
            backgroundColor: '#f59e0b', opacity: '0.16',
          }}
        />
        <div
          className="pensieve-fog-bank pensieve-fog-bank-3"
          style={{
            left: '25%', bottom: '-10%', width: '50vw', height: '55vh',
            backgroundColor: '#10b981', opacity: '0.2',
          }}
        />

        {/* Blissful Figure-Eight Floating Lyric Wisp (visible on Signed-Out Sanctuary!) */}
        {!isLockedMode && (
          <div className="absolute left-1/2 top-[22%] -translate-x-1/2 opacity-85">
            <div className="animate-lyric-figure8 flex flex-col items-center">
              <div className="rounded-full bg-amber-400/10 p-3 blur-[1px]">
                <LyricWisp mode={lyricVisualMode} state="calm" size={54} />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Top Community Telemetry Bar */}
      <header className="relative z-20 border-b border-[var(--text-secondary)]/[0.10] bg-[var(--bg-canvas)]/[0.75] backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-6 py-3.5 text-xs">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-amber-300/30 bg-gradient-to-br from-amber-300/20 to-indigo-500/30 text-amber-200 shadow-inner">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-serif text-lg tracking-wide text-[var(--text-primary)] leading-none">
                  Symphony
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                    isLockedMode
                      ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                      : 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200'
                  }`}
                >
                  {isLockedMode ? 'LOCKED TERMINAL' : 'ZERO-LEAK SANCTUARY'}
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Clinical &amp; Community Operations Platform
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-3 py-1 text-emerald-200">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
              {activeCommunity.name} ({activeCommunity.stateCode}) · Day Shift
            </span>
            {isLockedMode && (
              <span className="hidden xl:inline-flex items-center gap-1.5 rounded-full border border-[var(--text-secondary)]/[0.10] bg-[var(--bg-subtle)]/[0.05] px-3 py-1 text-[var(--text-secondary)] tabular-nums">
                <Users className="h-3.5 w-3.5 text-amber-300" />
                {activeCommunity.residentCount} Residents · {activeCommunity.careMixSummary}
              </span>
            )}
            <span className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-indigo-300/25 bg-indigo-500/15 px-3 py-1 font-mono text-[10.5px] text-indigo-200">
              <ShieldCheck className="h-3.5 w-3.5 text-amber-300" />
              TLS 1.3 X25519MLKEM768
            </span>

            {isLockedMode && (
              <>
                <button
                  type="button"
                  onClick={() => setDemoQuickEnter((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition cursor-pointer ${
                    demoQuickEnter
                      ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                      : 'border-[var(--text-secondary)]/[0.15] bg-[var(--bg-subtle)]/[0.05] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Zap className="h-3 w-3" />
                  <span>{t.login.demoQuickEnter}</span>
                  <span className="font-mono text-[9.5px] opacity-80">
                    {demoQuickEnter ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={signOut}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--text-secondary)]/[0.15] bg-[var(--bg-subtle)]/[0.05] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-rose-400/50 hover:text-rose-200 cursor-pointer"
                  title="Sign out completely to Zero-Leak Sanctuary"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{t.topBar.signOutBtn}</span>
                </button>
              </>
            )}

            <LanguageRegionSwitcher variant="sanctuary" />
          </div>
        </div>
      </header>

      {/* Main Content: Centered Blissful Sanctuary (Signed-Out) OR 2-Column Locked Terminal */}
      {!isLockedMode ? (
        <main className="relative z-10 mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center px-6 py-10">
          <div className="mb-6 text-center space-y-2.5">
            <div className="inline-flex items-center gap-2 rounded-full border border-amber-300/25 bg-amber-300/10 px-3.5 py-1 text-[11px] font-medium tracking-wide text-amber-200">
              <EyeOff className="h-3.5 w-3.5" />
              UNATTENDED WORKSTATION · ZERO STAFF ROSTER EXPOSURE
            </div>
            <h1 className="font-serif text-4xl sm:text-5xl tracking-tight text-[var(--text-primary)] leading-[1.08]">
              {t.login.headline}
            </h1>
            <p className="mx-auto max-w-md text-xs sm:text-sm leading-relaxed text-[var(--text-secondary)]/[0.85]">
              Present your FIDO2 Passkey, 6-digit Shift PIN, or Enterprise SSO credential to enter
              your role-scoped workspace.
            </p>
          </div>

          {/* Centered Gently Breathing Auth Card */}
          <div className="animate-sanctuary-breath w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]/[0.9] p-6 backdrop-blur-xl">
            <div className="mb-5 grid grid-cols-4 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/[0.7] p-1 text-xs">
              <button
                type="button"
                onClick={() => setAuthMode('live')}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium transition cursor-pointer ${
                  authMode === 'live'
                    ? 'bg-[var(--accent-primary)] text-white shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Live API
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('passkey');
                  window.setTimeout(() => passkeyBtnRef.current?.focus(), 20);
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium transition cursor-pointer ${
                  authMode === 'passkey'
                    ? 'bg-[var(--accent-primary)] text-white shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Fingerprint className="h-3.5 w-3.5" />
                {t.login.tabPasskey}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('pin');
                  window.setTimeout(() => pinInputRef.current?.focus(), 20);
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium transition cursor-pointer ${
                  authMode === 'pin'
                    ? 'bg-[var(--accent-primary)] text-white shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" />
                {t.login.tabPin}
              </button>
              <button
                type="button"
                onClick={() => setAuthMode('sso')}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium transition cursor-pointer ${
                  authMode === 'sso'
                    ? 'bg-[var(--accent-primary)] text-white shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Lock className="h-3.5 w-3.5" />
                {t.login.tabSso}
              </button>
            </div>

            {authMode === 'live' && <LiveAuthSignInCard compact />}

            {authMode === 'passkey' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-indigo-400/20 bg-indigo-500/10 p-4 text-xs text-indigo-100/90">
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-white">FIDO2 / WebAuthn Resident Key</span>
                    <span className="font-mono text-[10px] text-emerald-300">READY</span>
                  </div>
                  <p className="text-indigo-200/80 leading-relaxed">
                    Touch your hardware security key, Touch ID, or Windows Hello to establish a
                    zero-trust shift session with automatic RBAC &amp; floor scoping.
                  </p>
                </div>

                <button
                  ref={passkeyBtnRef}
                  type="button"
                  disabled={isVerifying}
                  onClick={() => handlePrimaryAuth('Passkey / WebAuthn')}
                  className="group flex w-full items-center justify-center gap-2.5 rounded-xl bg-gradient-to-r from-[#4F46E5] to-[#6366F1] px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-950/60 transition hover:from-[#6366F1] hover:to-[#818CF8] disabled:opacity-70 cursor-pointer"
                >
                  <Fingerprint
                    className={`h-5 w-5 ${isVerifying ? 'animate-pulse text-amber-300' : ''}`}
                  />
                  <span>
                    {isVerifying ? t.login.verifyingPasskey : t.login.signInPasskey}
                  </span>
                  <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                </button>
              </div>
            )}

            {authMode === 'pin' && (
              <form onSubmit={handlePinSubmit} className="space-y-4">
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <label htmlFor="shift-pin-input" className="text-xs text-[var(--text-secondary)]">
                      {t.login.pinLabel}
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setPinInput('123456');
                        setPinError(null);
                        pinInputRef.current?.focus();
                      }}
                      className="font-mono text-[11px] text-amber-300 hover:text-amber-200 cursor-pointer"
                    >
                      {t.login.pinHint}
                    </button>
                  </div>
                  <input
                    ref={pinInputRef}
                    id="shift-pin-input"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={pinInput}
                    onChange={(e) => {
                      setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                      setPinError(null);
                    }}
                    placeholder="••••••"
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3 text-center font-mono text-lg tracking-[0.45em] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-amber-400 focus:outline-none"
                  />
                  {pinError && <p className="mt-1.5 text-[11px] text-rose-400">{pinError}</p>}
                </div>
                <button
                  type="submit"
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-5 py-3 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 cursor-pointer"
                >
                  <KeyRound className="h-4 w-4" />
                  {t.login.pinSubmit}
                </button>
              </form>
            )}

            {authMode === 'sso' && (
              <div className="space-y-3">
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  Federate via Welltower / Willowbrook SAML 2.0 &amp; OIDC with hardware MFA step-up.
                </p>
                <button
                  type="button"
                  onClick={() => handlePrimaryAuth('Enterprise OIDC SSO')}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--text-secondary)]/[0.20] bg-[var(--bg-card)]/[0.10] px-5 py-3 text-sm font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-card)]/[0.15] cursor-pointer"
                >
                  <Lock className="h-4 w-4 text-amber-300" />
                  {t.login.ssoSubmit}
                </button>
              </div>
            )}

            <div className="mt-5 flex items-center justify-between border-t border-[var(--text-secondary)]/[0.10] pt-3.5 text-[11px] text-[var(--text-secondary)]">
              <span>Zero PHI · Synthetic IDs SYNTH-0001–0006</span>
              <span className="font-mono text-[var(--text-secondary)]">AES-256-GCM</span>
            </div>
          </div>
        </main>
      ) : (
        /* LOCKED TERMINAL MODE: Auth Card + RBAC-Scoped Active Shift Roster */
        <main className="relative z-10 mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 items-center gap-8 px-6 py-8 lg:grid-cols-12">
          {/* Left Column: Auth Card */}
          <section className="lg:col-span-5 flex flex-col gap-5">
            <div className="space-y-2.5">
              <div className="inline-flex items-center gap-2 rounded-full border border-amber-400/35 bg-amber-500/15 px-3 py-1 text-[11px] font-semibold tracking-wide text-amber-200">
                <Lock className="h-3.5 w-3.5" />
                LOCKED TERMINAL · SCOPE: {activeRosterScope.toUpperCase()}
              </div>
              <h1 className="font-serif text-3xl sm:text-4xl tracking-tight text-[var(--text-primary)] leading-[1.1]">
                Resume shift or hand off workstation.
              </h1>
              <p className="text-xs sm:text-sm leading-relaxed text-[var(--text-secondary)]/[0.90] max-w-md">
                {SCOPE_LABELS[activeRosterScope].desc}
              </p>
            </div>

            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]/[0.9] p-6 shadow-2xl shadow-black/45 backdrop-blur-xl">
              {/* Selected Persona */}
              <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-amber-300/25 bg-[var(--bg-elevated)]/[0.8] px-4 py-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-semibold text-white"
                    style={{ backgroundColor: selectedRole.accentColor }}
                  >
                    {selectedStaff.avatarInitials}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[var(--text-primary)] truncate">
                      {selectedStaff.name}
                    </div>
                    <div className="text-xs text-amber-300/90 truncate">{selectedRole.name}</div>
                  </div>
                </div>
                <span className="rounded border border-[var(--text-secondary)]/[0.10] bg-[var(--bg-card)]/[0.05] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] shrink-0">
                  {selectedStaff.id}
                </span>
              </div>

              {selectedPaused && (
                <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-amber-400/35 bg-amber-500/12 px-3.5 py-2.5 text-xs text-amber-200">
                  <div className="flex items-center gap-2 min-w-0">
                    <PauseCircle className="h-4 w-4 shrink-0 text-amber-400" />
                    <span className="truncate">
                      <strong>{t.login.pausedPrefix}:</strong> {selectedPaused.summaryLabel}
                    </span>
                  </div>
                  <span className="font-mono text-[10.5px] text-amber-300/90 tabular-nums shrink-0">
                    {formatClinicalTime(selectedPaused.pausedAt, locale, use24hClock)}
                  </span>
                </div>
              )}

              <div className="mb-5 grid grid-cols-3 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/[0.7] p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setAuthMode('passkey')}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium transition cursor-pointer ${
                    authMode === 'passkey'
                      ? 'bg-[var(--accent-primary)] text-white'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <Fingerprint className="h-3.5 w-3.5" />
                  {t.login.tabPasskey}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode('pin');
                    window.setTimeout(() => pinInputRef.current?.focus(), 20);
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium transition cursor-pointer ${
                    authMode === 'pin'
                      ? 'bg-[var(--accent-primary)] text-white'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  {t.login.tabPin}
                </button>
                <button
                  type="button"
                  onClick={() => setAuthMode('sso')}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium transition cursor-pointer ${
                    authMode === 'sso'
                      ? 'bg-[var(--accent-primary)] text-white'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <Lock className="h-3.5 w-3.5" />
                  {t.login.tabSso}
                </button>
              </div>

              {authMode === 'passkey' && (
                <button
                  ref={passkeyBtnRef}
                  type="button"
                  disabled={isVerifying}
                  onClick={() => handlePrimaryAuth('Passkey / WebAuthn')}
                  className="group flex w-full items-center justify-center gap-2.5 rounded-xl bg-gradient-to-r from-[#4F46E5] to-[#6366F1] px-5 py-3.5 text-sm font-semibold text-white shadow-lg transition hover:from-[#6366F1] hover:to-[#818CF8] cursor-pointer"
                >
                  <Fingerprint className="h-5 w-5" />
                  <span>
                    {selectedPaused
                      ? `${t.login.resumeBtn} · ${t.login.signInPasskey}`
                      : t.login.signInPasskey}
                  </span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              )}

              {authMode === 'pin' && (
                <form onSubmit={handlePinSubmit} className="space-y-4">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <label htmlFor="locked-pin-input" className="text-xs text-[var(--text-secondary)]">
                        {t.login.pinLabel}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setPinInput('123456');
                          setPinError(null);
                          pinInputRef.current?.focus();
                        }}
                        className="font-mono text-[11px] text-amber-300 hover:text-amber-200 cursor-pointer"
                      >
                        {t.login.pinHint}
                      </button>
                    </div>
                    <input
                      ref={pinInputRef}
                      id="locked-pin-input"
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      value={pinInput}
                      onChange={(e) => {
                        setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                        setPinError(null);
                      }}
                      placeholder="••••••"
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3 text-center font-mono text-lg tracking-[0.45em] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-amber-400 focus:outline-none"
                    />
                    {pinError && <p className="mt-1.5 text-[11px] text-rose-400">{pinError}</p>}
                  </div>
                  <button
                    type="submit"
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-5 py-3 text-sm font-semibold text-slate-950 hover:bg-amber-400 cursor-pointer"
                  >
                    <KeyRound className="h-4 w-4" />
                    {selectedPaused
                      ? `${t.login.resumeBtn} (${selectedPaused.summaryLabel})`
                      : t.login.pinSubmit}
                  </button>
                </form>
              )}

              {authMode === 'sso' && (
                <button
                  type="button"
                  onClick={() => handlePrimaryAuth('Enterprise OIDC SSO')}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--text-secondary)]/[0.20] bg-[var(--bg-card)]/[0.10] px-5 py-3 text-sm font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-card)]/[0.15] cursor-pointer"
                >
                  <Lock className="h-4 w-4 text-amber-300" />
                  {t.login.ssoSubmit}
                </button>
              )}
            </div>
          </section>

          {/* Right Column: RBAC-Filtered Active Shift Roster */}
          <section className="lg:col-span-7">
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]/[0.85] p-5 sm:p-6 backdrop-blur-xl">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold uppercase tracking-[0.12em] text-amber-300">
                    {t.login.rosterTitle}
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    Filtered by <code className="font-mono text-indigo-300">lock_screen.roster_scope = {activeRosterScope}</code> ({lockedStaff.name})
                  </p>
                </div>
                <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono text-[10.5px] text-[var(--text-secondary)] tabular-nums">
                  {visibleLockedRoster.length} VISIBLE
                </span>
              </div>

              <div
                className={`grid grid-cols-1 gap-3 ${
                  visibleLockedRoster.length > 1 ? 'sm:grid-cols-2' : 'max-w-md'
                }`}
              >
                {visibleLockedRoster.map((staff) => {
                  const role = roles.find((r) => r.id === staff.roleId) ?? roles[0];
                  const isSelected = staff.id === selectedStaff.id;
                  const paused = pausedSessions[staff.id];
                  const scopeTags = summarizeScope(role);

                  return (
                    <div
                      key={staff.id}
                      onClick={() => handleSelectRosterCard(staff)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleSelectRosterCard(staff);
                        }
                      }}
                      className={`group relative flex flex-col justify-between rounded-xl border p-4 text-left transition-all cursor-pointer ${
                        isSelected
                          ? 'border-amber-400/70 bg-gradient-to-br from-indigo-500/20 via-[var(--bg-subtle)] to-amber-500/10 shadow-lg'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-card)]/[0.75] hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-elevated)]'
                      }`}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-xs font-bold text-white"
                              style={{ backgroundColor: role.accentColor }}
                            >
                              {staff.avatarInitials}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
                                  {staff.name}
                                </span>
                                {isSelected && (
                                  <CheckCircle2 className="h-3.5 w-3.5 text-amber-300 shrink-0" />
                                )}
                              </div>
                              <div className="text-xs font-medium text-amber-200/90 truncate">
                                {staff.credential}
                              </div>
                            </div>
                          </div>
                          <span className="rounded border border-[var(--text-secondary)]/[0.15] bg-[var(--bg-subtle)]/[0.30] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] shrink-0">
                            {role.shortCode}
                          </span>
                        </div>

                        {paused && (
                          <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200">
                            <PauseCircle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                            <span>
                              {t.login.pausedPrefix} · {paused.summaryLabel}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-[var(--text-secondary)]/[0.10] pt-3">
                        <div className="flex flex-wrap gap-1">
                          {scopeTags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded bg-[var(--bg-card)]/[0.07] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                        {demoQuickEnter && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              signInAsStaff(staff.id, 'Locked Roster Quick-Enter');
                            }}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-400 px-2.5 py-1.5 text-[11px] font-semibold text-slate-950 hover:bg-amber-300 cursor-pointer"
                          >
                            {paused ? t.login.resumeBtn : t.login.enterBtn}
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        </main>
      )}

      {/* Tucked-Away Dev-Only Sandbox Role Preview Toggle (Bottom-Right Corner on Signed-Out Sanctuary) */}
      {!isLockedMode && (
        <div className="fixed bottom-12 right-5 z-30">
          {sandboxDrawerOpen ? (
            <div className="w-80 rounded-2xl border border-indigo-400/35 bg-[var(--bg-card)]/[0.96] p-4 shadow-2xl backdrop-blur-xl">
              <div className="flex items-center justify-between border-b border-[var(--text-secondary)]/[0.10] pb-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                  <FlaskConical className="h-3.5 w-3.5" />
                  <span>Dev Sandbox Role Preview</span>
                </div>
                <button
                  type="button"
                  onClick={() => setSandboxDrawerOpen(false)}
                  className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-2 text-[10.5px] text-[var(--text-secondary)]">
                Local prototype helper — hidden on production terminals so zero staff details leak.
              </p>
              <div className="mt-2.5 max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {sandboxStaffList.map((s) => {
                  const r = roles.find((role) => role.id === s.roleId) ?? roles[0];
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        setSandboxDrawerOpen(false);
                        signInAsStaff(s.id, 'Dev Sandbox Preview');
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--text-secondary)]/[0.10] bg-[var(--bg-card)]/[0.04] px-3 py-2 text-left transition hover:border-amber-400/50 hover:bg-[var(--bg-card)]/[0.08] cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                          {s.name}
                        </div>
                        <div className="text-[10.5px] text-amber-200/85 truncate">
                          {r.name} ·{' '}
                          <span className="font-mono text-[var(--text-muted)]">
                            {r.permissions.lockScreenRosterScope}
                          </span>
                        </div>
                      </div>
                      <span className="shrink-0 rounded bg-amber-400/90 px-2 py-0.5 text-[10px] font-bold text-slate-950">
                        Enter
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setSandboxDrawerOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--text-secondary)]/[0.15] bg-[var(--bg-card)]/[0.85] px-3 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] shadow-lg backdrop-blur-md transition hover:border-amber-400/50 hover:text-amber-200 cursor-pointer"
              title="Developer-only local role preview switcher"
            >
              <FlaskConical className="h-3.5 w-3.5 text-amber-300" />
              <span>Sandbox Role Preview</span>
            </button>
          )}
        </div>
      )}

      {/* Bottom Sanctuary Footer */}
      <footer className="relative z-10 border-t border-[var(--text-secondary)]/[0.10] bg-[var(--bg-canvas)]/[0.70] px-6 py-2.5 text-[11px] text-[var(--text-secondary)]">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5">
            <Building2 className="h-3.5 w-3.5 text-indigo-400" />
            core_crypto · Hybrid X25519MLKEM768 Transport · ECDSA P-384 + ML-DSA-65 Audit Proofs
          </span>
          <span className="font-mono text-[10.5px] text-[var(--text-secondary)]">
            Alt+L Scoped Lock · Zero-Leak Signed-Out Mode · HIPAA 45 CFR § 164.312
          </span>
        </div>
      </footer>
    </div>
  );
};
