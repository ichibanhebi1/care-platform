import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Fingerprint,
  KeyRound,
  Lock,
  PauseCircle,
  ShieldCheck,
  Sparkles,
  Users,
  Zap,
} from 'lucide-react';
import { useSymphony } from '../context/SymphonyContext';
import { formatClinicalTime } from '../i18n';
import type { RoleDefinition, StaffAccount } from '../types';
import { LanguageRegionSwitcher } from './LanguageRegionSwitcher';

function summarizeScope(role: RoleDefinition): string[] {
  const tags: string[] = [];
  if (role.permissions.canManageRoles || role.permissions.canManageUsers) tags.push('Admin & Roles');
  if (role.permissions.canApproveAiStaging) tags.push('AI HITL Sign-Off');
  if (role.permissions.canAdministerMeds) tags.push('eMAR Med Pass');
  if (role.permissions.canCosignControlled) tags.push('C-II Co-Sign');
  if (role.permissions.workspaces.property && !role.permissions.workspaces.ehr)
    tags.push('Property & Work Orders');
  if (role.permissions.workspaces.billing) tags.push('Billing & Acuity Rates');
  if (role.permissions.canExportCrossModuleReports) tags.push('PQC Reports');
  return tags.slice(0, 3);
}

export const LoginSanctuary: React.FC = () => {
  const {
    staffAccounts,
    roles,
    signInAsStaff,
    activeStaff,
    pausedSessions,
    t,
    locale,
    use24hClock,
  } = useSymphony();

  const [selectedStaffId, setSelectedStaffId] = useState<string>(activeStaff.id);
  const [authMode, setAuthMode] = useState<'passkey' | 'pin' | 'sso'>('passkey');
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [demoQuickEnter, setDemoQuickEnter] = useState(true);

  const pinInputRef = useRef<HTMLInputElement>(null);
  const passkeyBtnRef = useRef<HTMLButtonElement>(null);

  const rosterStaff = useMemo(() => {
    const primary = staffAccounts
      .filter((s) => s.quickPreviewOrder !== undefined)
      .sort((a, b) => (a.quickPreviewOrder ?? 99) - (b.quickPreviewOrder ?? 99));
    const customCreated = staffAccounts.filter(
      (s) => s.quickPreviewOrder === undefined && s.id !== 'STAFF-006' && s.id !== 'STAFF-007'
    );
    return [...primary, ...customCreated];
  }, [staffAccounts]);

  const selectedStaff: StaffAccount =
    staffAccounts.find((s) => s.id === selectedStaffId) ?? staffAccounts[0];
  const selectedRole: RoleDefinition =
    roles.find((r) => r.id === selectedStaff.roleId) ?? roles[0];
  const selectedPaused = pausedSessions[selectedStaff.id];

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
    }, 360);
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
    <div className="relative min-h-screen w-full overflow-hidden bg-[#0B1120] text-slate-100 flex flex-col justify-between">
      {/* Twilight Indigo + Lantern Gold Atmospheric Backdrop */}
      <div className="pointer-events-none absolute inset-0">
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 80% 60% at 22% 18%, rgba(99, 102, 241, 0.28), transparent 65%), radial-gradient(ellipse 65% 55% at 82% 82%, rgba(245, 158, 11, 0.20), transparent 62%), linear-gradient(160deg, #070C18 0%, #0F172A 52%, #131C31 100%)',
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
        <span className="animate-float-slower absolute right-[12%] bottom-[30%] h-1.5 w-1.5 rounded-full bg-indigo-300/60 shadow-[0_0_12px_rgba(165,180,252,0.8)]" />
      </div>

      {/* Top Community Realm Telemetry Bar + Demo Quick-Enter & i18n Switcher */}
      <header className="relative z-20 border-b border-white/10 bg-[#0B1120]/75 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-6 py-3.5 text-xs">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-amber-300/30 bg-gradient-to-br from-amber-300/20 to-indigo-500/30 text-amber-200 shadow-inner">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-serif text-lg tracking-wide text-slate-50 leading-none">
                  Symphony
                </span>
                <span className="rounded border border-amber-300/25 bg-amber-400/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
                  TWILIGHT SANCTUARY
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Clinical &amp; Community Operations Platform
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-3 py-1 text-emerald-200">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
              Willowbrook Community · Day Shift Active
            </span>
            <span className="hidden xl:inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-slate-200 tabular-nums">
              <Users className="h-3.5 w-3.5 text-amber-300" />
              42 Residents <span className="text-slate-400">· IL 12 · AL 16 · MC 8 · SNF 6</span>
            </span>
            <span className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-indigo-300/25 bg-indigo-500/15 px-3 py-1 font-mono text-[10.5px] text-indigo-200">
              <ShieldCheck className="h-3.5 w-3.5 text-amber-300" />
              TLS 1.3 X25519MLKEM768
            </span>

            {/* Discreet Demo Quick-Enter Toggle */}
            <button
              type="button"
              onClick={() => setDemoQuickEnter((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition cursor-pointer ${
                demoQuickEnter
                  ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                  : 'border-white/15 bg-white/5 text-slate-400 hover:text-slate-200'
              }`}
              title="Toggle one-click Demo Quick-Enter buttons on staff cards"
            >
              <Zap className="h-3 w-3" />
              <span>{t.login.demoQuickEnter}</span>
              <span className="font-mono text-[9.5px] opacity-80">
                {demoQuickEnter ? 'ON' : 'OFF'}
              </span>
            </button>

            <LanguageRegionSwitcher variant="sanctuary" />
          </div>
        </div>
      </header>

      {/* Main Sanctuary Content */}
      <main className="relative z-10 mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 items-center gap-8 px-6 py-8 lg:grid-cols-12">
        {/* Left Column: Welcome + Passkey / Shift PIN / SSO Gateway */}
        <section className="lg:col-span-5 flex flex-col gap-6">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-amber-300/25 bg-amber-300/10 px-3 py-1 text-[11px] font-medium tracking-wide text-amber-200">
              <Building2 className="h-3.5 w-3.5" />
              {t.login.badge}
            </div>
            <h1 className="font-serif text-4xl sm:text-5xl tracking-tight text-slate-50 leading-[1.08]">
              {t.login.headline}
            </h1>
            <p className="text-sm leading-relaxed text-slate-300/90 max-w-md">
              {t.login.subheadline}
            </p>
          </div>

          {/* Primary Auth Card */}
          <div className="rounded-2xl border border-[#27354F] bg-[#131C31]/90 p-6 shadow-2xl shadow-black/45 backdrop-blur-xl">
            {/* Active Selected Persona Summary */}
            <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-amber-300/25 bg-[#0F172A]/80 px-4 py-3">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-semibold text-white shadow-inner"
                  style={{ backgroundColor: selectedRole.accentColor }}
                >
                  {selectedStaff.avatarInitials}
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-50 truncate">
                    {selectedStaff.name}
                  </div>
                  <div className="text-xs text-amber-300/90 truncate">{selectedRole.name}</div>
                </div>
              </div>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <span className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                  {selectedStaff.id}
                </span>
                <span className="text-[10px] text-emerald-300">{t.login.selectedReady}</span>
              </div>
            </div>

            {/* Paused Session Restore Notice */}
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

            {/* Auth Method Switcher */}
            <div className="mb-5 grid grid-cols-3 gap-1 rounded-xl border border-[#27354F] bg-[#0B1120]/70 p-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('passkey');
                  window.setTimeout(() => passkeyBtnRef.current?.focus(), 20);
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium transition cursor-pointer ${
                  authMode === 'passkey'
                    ? 'bg-[#6366F1] text-white shadow-sm'
                    : 'text-slate-300 hover:text-white'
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
                    ? 'bg-[#6366F1] text-white shadow-sm'
                    : 'text-slate-300 hover:text-white'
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
                    ? 'bg-[#6366F1] text-white shadow-sm'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Lock className="h-3.5 w-3.5" />
                {t.login.tabSso}
              </button>
            </div>

            {authMode === 'passkey' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-indigo-400/20 bg-indigo-500/10 p-4 text-xs text-indigo-100/90">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-semibold text-white">FIDO2 / WebAuthn MFA Enforced</span>
                    <span className="font-mono text-[10px] text-emerald-300">KEY ENROLLED</span>
                  </div>
                  <p className="text-indigo-200/80 leading-relaxed">
                    Touch your hardware security key, Touch ID, or Windows Hello to{' '}
                    {selectedPaused ? 'resume your paused med-cart workspace' : 'enter your shift'} for{' '}
                    <span className="text-white font-medium">{selectedStaff.wingAssignment}</span>.
                  </p>
                </div>

                <button
                  ref={passkeyBtnRef}
                  type="button"
                  disabled={isVerifying}
                  onClick={() => handlePrimaryAuth('Passkey / WebAuthn')}
                  className="group flex w-full items-center justify-center gap-2.5 rounded-xl bg-gradient-to-r from-[#4F46E5] to-[#6366F1] px-5 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-950/60 transition hover:from-[#6366F1] hover:to-[#818CF8] focus:outline-none focus:ring-2 focus:ring-amber-300/70 disabled:opacity-70 cursor-pointer"
                >
                  <Fingerprint
                    className={`h-5 w-5 ${isVerifying ? 'animate-pulse text-amber-300' : ''}`}
                  />
                  <span>
                    {isVerifying
                      ? t.login.verifyingPasskey
                      : selectedPaused
                        ? `${t.login.resumeBtn} · ${t.login.signInPasskey}`
                        : t.login.signInPasskey}
                  </span>
                  <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                </button>
              </div>
            )}

            {authMode === 'pin' && (
              <form onSubmit={handlePinSubmit} className="space-y-4">
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <label htmlFor="shift-pin-input" className="text-slate-300">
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
                    className="w-full rounded-xl border border-[#27354F] bg-[#0B1120] px-4 py-3 text-center font-mono text-lg tracking-[0.45em] text-white placeholder:text-slate-600 focus:border-amber-400 focus:outline-none"
                  />
                  {pinError && <p className="mt-1.5 text-[11px] text-rose-400">{pinError}</p>}
                </div>
                <button
                  type="submit"
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-5 py-3 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 cursor-pointer"
                >
                  <KeyRound className="h-4 w-4" />
                  {selectedPaused
                    ? `${t.login.resumeBtn} (${selectedPaused.summaryLabel})`
                    : t.login.pinSubmit}
                </button>
              </form>
            )}

            {authMode === 'sso' && (
              <div className="space-y-3">
                <p className="text-xs text-slate-300 leading-relaxed">
                  Federate via Willowbrook Health Systems SAML 2.0 / OIDC with hardware MFA step-up.
                </p>
                <button
                  type="button"
                  onClick={() => handlePrimaryAuth('Enterprise OIDC SSO')}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/20 bg-white/10 px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/15 cursor-pointer"
                >
                  <Lock className="h-4 w-4 text-amber-300" />
                  {t.login.ssoSubmit}
                </button>
              </div>
            )}

            <div className="mt-5 flex items-center justify-between border-t border-white/10 pt-3.5 text-[11px] text-slate-400">
              <span>Zero PHI · Synthetic IDs SYNTH-0001–0006</span>
              <span className="font-mono text-slate-300">AES-256-GCM</span>
            </div>
          </div>
        </section>

        {/* Right Column: Active Shift Roster · Staff Gateway */}
        <section className="lg:col-span-7">
          <div className="rounded-2xl border border-[#27354F] bg-[#131C31]/80 p-5 sm:p-6 backdrop-blur-xl">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold uppercase tracking-[0.12em] text-amber-300">
                  {t.login.rosterTitle}
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">{t.login.rosterSubtitle}</p>
              </div>
              <span className="rounded-full border border-[#27354F] bg-[#0F172A] px-2.5 py-1 font-mono text-[10.5px] text-slate-300 tabular-nums">
                {rosterStaff.length} ON SHIFT · {Object.keys(pausedSessions).length} PAUSED
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {rosterStaff.map((staff) => {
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
                        ? 'border-amber-400/70 bg-gradient-to-br from-indigo-500/20 via-[#192440] to-amber-500/10 shadow-lg shadow-amber-950/30'
                        : 'border-[#27354F] bg-[#0F172A]/75 hover:border-indigo-400/50 hover:bg-[#17223B]'
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-xs font-bold text-white ring-1 ring-white/20"
                            style={{ backgroundColor: role.accentColor }}
                          >
                            {staff.avatarInitials}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-sm font-semibold text-slate-50 truncate">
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
                        <span className="rounded border border-white/15 bg-black/30 px-1.5 py-0.5 font-mono text-[10px] text-slate-200 shrink-0">
                          {role.shortCode}
                        </span>
                      </div>

                      {/* Paused Med-Cart Badge */}
                      {paused && (
                        <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200">
                          <PauseCircle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                          <span>
                            {t.login.pausedPrefix} · {paused.summaryLabel}
                          </span>
                        </div>
                      )}

                      <p className="mt-2 text-[11.5px] leading-relaxed text-slate-300/85 line-clamp-2">
                        {role.description}
                      </p>
                    </div>

                    <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-white/10 pt-3">
                      <div className="flex flex-wrap gap-1">
                        {scopeTags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded bg-white/[0.07] px-1.5 py-0.5 text-[10px] text-slate-200"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                      {demoQuickEnter ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            signInAsStaff(staff.id, 'Demo Quick-Enter');
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-400 px-2.5 py-1.5 text-[11px] font-semibold text-slate-950 transition hover:bg-amber-300 cursor-pointer"
                        >
                          {paused ? t.login.resumeBtn : t.login.enterBtn}
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      ) : (
                        <span className="text-[10.5px] font-mono text-indigo-300">
                          {isSelected ? '← Authenticate' : 'Select'}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      {/* Bottom Sanctuary Footer */}
      <footer className="relative z-10 border-t border-white/10 bg-[#0B1120]/70 px-6 py-2.5 text-[11px] text-slate-400">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
          <span>
            core_crypto · Hybrid X25519MLKEM768 Transport · ECDSA P-384 + ML-DSA-65 Audit Proofs
          </span>
          <span className="font-mono text-[10.5px] text-slate-400">
            Alt+L Med-Cart Lock · SOX Ledger Verified · HIPAA 45 CFR § 164.312
          </span>
        </div>
      </footer>
    </div>
  );
};
