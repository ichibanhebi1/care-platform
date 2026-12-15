import React, { useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  Fingerprint,
  Globe2,
  KeyRound,
  Lock,
  Palette,
  Radar,
  RotateCcw,
  Save,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Timer,
  Wand2,
} from 'lucide-react';
import { SymphonyApiError } from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { synthesizeThemeFromPrompt, type SymphonyTheme } from '../../data/themes';
import { useLiveAuth } from '../../features/auth/LiveAuthContext';
import { LOCALE_LIST } from '../../i18n';

export const UserSettingsTab: React.FC = () => {
  const {
    themes,
    activeTheme,
    previewTheme,
    selectTheme,
    setPreviewTheme,
    saveCustomTheme,
    locale,
    setLocale,
    use24hClock,
    setUse24hClock,
    activeStaff,
    activeRole,
    pushToast,
    t,
  } = useSymphony();
  const { profile, isLiveAuthenticated, requestPasskey } = useLiveAuth();

  const [aiPrompt, setAiPrompt] = useState('');
  const [composedTheme, setComposedTheme] = useState<SymphonyTheme | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newShiftPin, setNewShiftPin] = useState('');
  const [passkeyCheckStatus, setPasskeyCheckStatus] = useState<string | null>(null);
  const [checkingPasskey, setCheckingPasskey] = useState(false);

  const handlePasswordResetPreview = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPassword.trim() && !newShiftPin.trim()) return;
    pushToast({
      title: t.adminHub.credentialsUpdatedToast,
      detail: newShiftPin.trim()
        ? 'Argon2id Shift PIN & credential policy request staged.'
        : 'Password rotation request staged.',
      tone: 'matcha',
    });
    setCurrentPassword('');
    setNewPassword('');
    setNewShiftPin('');
  };

  const handleVerifyPasskeyStatus = async () => {
    setCheckingPasskey(true);
    setPasskeyCheckStatus(null);
    try {
      const opts = await requestPasskey();
      setPasskeyCheckStatus(`Active WebAuthn challenge issued (RP: ${opts.rp_id}).`);
    } catch (err) {
      if (err instanceof SymphonyApiError && (err.status === 404 || err.status === 400)) {
        setPasskeyCheckStatus(t.authLive.noPasskeyMessage);
      } else if (err instanceof SymphonyApiError) {
        setPasskeyCheckStatus(`HTTP ${err.status}: ${err.detail}`);
      } else {
        setPasskeyCheckStatus(t.authLive.noPasskeyMessage);
      }
    } finally {
      setCheckingPasskey(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Left: UI Theme Switcher & Language / Locale Selector */}
      <div className="lg:col-span-7 space-y-5">
        {/* UI Theme Switcher */}
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3.5">
          <div className="flex items-center gap-2">
            <Palette className="h-4 w-4 text-[var(--accent-primary)]" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                {t.adminHub.uiThemeTitle}
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                {t.adminHub.uiThemeSubtitle}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {themes.map((theme) => {
              const selected = theme.id === activeTheme.id && !previewTheme;
              const isAiTheme = theme.id === 'ai-adaptive-lyric' || !theme.isBuiltIn;
              return (
                <button
                  key={theme.id}
                  type="button"
                  onClick={() => {
                    setPreviewTheme(null);
                    setComposedTheme(null);
                    selectTheme(theme.id);
                  }}
                  className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                    selected
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)] truncate">
                      {isAiTheme && (
                        <Sparkles className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                      )}
                      {theme.name}
                    </span>
                    {selected && (
                      <CheckCircle2 className="h-3.5 w-3.5 text-[var(--accent-primary)] shrink-0" />
                    )}
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      {[
                        theme.tokens.bgCanvas,
                        theme.tokens.bgCard,
                        theme.tokens.accentPrimary,
                        theme.tokens.accentWarm,
                        theme.tokens.accentSuccess,
                      ].map((swatch, idx) => (
                        <span
                          key={idx}
                          className="h-4 w-4 rounded-full border border-white/20"
                          style={{ backgroundColor: swatch }}
                        />
                      ))}
                    </div>
                    <span className="font-mono text-[9.5px] uppercase text-[var(--text-muted)]">
                      {theme.mode}
                    </span>
                  </div>
                  <div className="mt-2 text-[10.5px] text-[var(--text-muted)] line-clamp-2">
                    {theme.description}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Inline AI Adaptive Theme Composer */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <Wand2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                {t.adminHub.aiThemeComposerTitle}
              </div>
              {previewTheme && (
                <button
                  type="button"
                  onClick={() => {
                    setPreviewTheme(null);
                    setComposedTheme(null);
                  }}
                  className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[var(--accent-warm)] hover:underline cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset Preview
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder={t.adminHub.aiThemeComposerPlaceholder}
                className="min-w-[200px] flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
              />
              <button
                type="button"
                disabled={!aiPrompt.trim()}
                onClick={() => {
                  const synth = synthesizeThemeFromPrompt(aiPrompt.trim());
                  setComposedTheme(synth);
                  setPreviewTheme(synth);
                }}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-45 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {t.adminHub.aiThemeGenerateBtn}
              </button>
              {composedTheme && (
                <button
                  type="button"
                  onClick={() => {
                    saveCustomTheme(composedTheme);
                    setComposedTheme(null);
                    setAiPrompt('');
                  }}
                  style={{ backgroundColor: 'var(--accent-success)' }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  Apply &amp; Save
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Language & Regional Clinical Standards */}
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Globe2 className="h-4 w-4 text-[var(--accent-primary)]" />
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  {t.adminHub.languageLocaleTitle}
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  {t.adminHub.languageLocaleSubtitle}
                </p>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={use24hClock}
                onChange={(e) => setUse24hClock(e.target.checked)}
                className="accent-[var(--accent-primary)]"
              />
              24h Clinical Clock
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {LOCALE_LIST.map((loc) => {
              const selected = loc.code === locale;
              return (
                <button
                  key={loc.code}
                  type="button"
                  onClick={() => setLocale(loc.code)}
                  className={`rounded-xl border px-3 py-2 text-left transition cursor-pointer ${
                    selected
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono text-[11px] font-bold text-[var(--accent-primary)]">
                      {loc.shortLabel}
                    </span>
                    <span className="font-mono text-[9.5px] text-[var(--text-muted)]">
                      {loc.dateFormatHint}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-xs font-semibold text-[var(--text-primary)]">
                    {loc.label}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* Right: Password & Shift PIN Reset + Passkey Status */}
      <div className="lg:col-span-5 space-y-5">
        {/* Password & Shift PIN Reset Card */}
        <form
          onSubmit={handlePasswordResetPreview}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3.5"
        >
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--accent-warm)]" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                {t.adminHub.passwordPinTitle}
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                {t.adminHub.passwordPinSubtitle}
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[11px] text-[var(--text-secondary)] flex items-center justify-between">
            <span>
              Principal:{' '}
              <strong className="text-[var(--text-primary)]">
                {profile?.email ?? activeStaff.email}
              </strong>
            </span>
            <span className="font-mono text-[10px] text-[var(--accent-primary)]">
              {profile?.active_role ?? activeRole.shortCode}
            </span>
          </div>

          <div className="space-y-2.5">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                {t.adminHub.currentPasswordLabel}
              </label>
              <input
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                {t.adminHub.newPasswordLabel}
              </label>
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Min 12 chars · Mixed case & symbol"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                {t.adminHub.newShiftPinLabel}
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={8}
                value={newShiftPin}
                onChange={(e) => setNewShiftPin(e.target.value.replace(/\D/g, ''))}
                placeholder="6-digit Argon2id shift PIN"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={!newPassword.trim() && !newShiftPin.trim()}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="w-full rounded-xl px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-45 cursor-pointer"
          >
            {t.adminHub.updateCredentialsBtn}
          </button>
        </form>

        {/* Passkey / WebAuthn Status Card */}
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <Fingerprint className="h-4 w-4 text-[var(--accent-success)]" />
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  {t.adminHub.passkeyStatusTitle}
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  FIDO2 / WebAuthn phishing-resistant MFA
                </p>
              </div>
            </div>
            <span
              style={{
                backgroundColor: profile?.passkey_registered
                  ? 'var(--accent-success-soft)'
                  : 'var(--accent-warm-soft)',
                color: profile?.passkey_registered
                  ? 'var(--accent-success)'
                  : 'var(--accent-warm)',
              }}
              className="rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 font-mono text-[10px] font-semibold"
            >
              {profile?.passkey_registered
                ? t.adminHub.passkeyRegistered
                : t.adminHub.passkeyNotRegistered}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5">
              <div className="text-[10px] text-[var(--text-muted)]">Shift PIN (Argon2id)</div>
              <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                {profile?.pin_registered ? 'Registered' : isLiveAuthenticated ? 'Not Set' : 'Preview'}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5">
              <div className="text-[10px] text-[var(--text-muted)]">WebAuthn Credential</div>
              <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                {profile?.passkey_registered ? 'Enrolled' : 'None on file'}
              </div>
            </div>
          </div>

          {isLiveAuthenticated && (
            <button
              type="button"
              disabled={checkingPasskey}
              onClick={() => void handleVerifyPasskeyStatus()}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent-primary)] cursor-pointer"
            >
              {checkingPasskey ? 'Checking WebAuthn options…' : t.adminHub.testPasskeyBtn}
            </button>
          )}

          {passkeyCheckStatus && (
            <div className="flex items-start gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5 text-[11px] text-[var(--text-secondary)]">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--accent-warm)] mt-0.5" />
              <span>{passkeyCheckStatus}</span>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

export const RegulatoryLogPlaceholderTab: React.FC = () => {
  const { activeCommunity, activeStateRulebook, t } = useSymphony();

  return (
    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div
            style={{
              backgroundColor: 'var(--accent-primary-soft)',
              color: 'var(--accent-primary)',
            }}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)]"
          >
            <Scale className="h-5 w-5" />
          </div>
          <div>
            <div className="inline-flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider text-[var(--accent-primary)]">
              <Radar className="h-3.5 w-3.5" />
              Step 9 Readiness · {activeCommunity.stateCode} Watchdog Stream
            </div>
            <h2 className="mt-1 font-serif text-2xl text-[var(--text-primary)]">
              {t.adminHub.regulatoryLogTitle}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)] max-w-2xl">
              {t.adminHub.regulatoryLogDesc}
            </p>
          </div>
        </div>

        <span
          style={{
            backgroundColor: 'var(--accent-warm-soft)',
            color: 'var(--accent-warm)',
          }}
          className="rounded-full border border-[var(--border-subtle)] px-3 py-1 font-mono text-[10.5px] font-semibold"
        >
          Step 9 · Scheduled
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4 space-y-1">
          <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
            Active State Rulebook
          </div>
          <div className="font-mono font-semibold text-[var(--text-primary)]">
            {activeStateRulebook.stateCode} · {activeStateRulebook.ruleVersion}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">
            {activeStateRulebook.stateName}
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4 space-y-1">
          <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
            Controlled-Schedule Diff Log
          </div>
          <div className="font-semibold text-[var(--text-primary)]">
            DEA &amp; State Board of Pharmacy Digests
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">
            Adoption timestamps, clinician overrides &amp; citations
          </div>
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4 space-y-1">
          <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
            Surveyor Compliance Binder
          </div>
          <div className="font-semibold text-[var(--text-primary)]">
            ML-DSA-65 Signed Export Ready
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">
            Chronological regulatory acknowledgments per facility
          </div>
        </div>
      </div>
    </div>
  );
};

export const SecurityPoliciesPreviewTab: React.FC = () => {
  const { activeCommunity, t } = useSymphony();

  const policyCards = [
    {
      icon: KeyRound,
      title: t.adminHub.policyPasswordTitle,
      status: 'Argon2id · 12+ Chars',
      desc: 'Minimum 12-character passphrase complexity, Argon2id hashing, breach-list screening, and 6-digit Shift PIN rotation cadence.',
    },
    {
      icon: Fingerprint,
      title: t.adminHub.policyMfaTitle,
      status: 'REQUIRE_WEBAUTHN_MFA',
      desc: 'Phishing-resistant FIDO2/Passkey enforcement for privileged roles (DON, RPh, Facility/Org/Super Admin) and controlled-substance witnesses.',
    },
    {
      icon: Building2,
      title: t.adminHub.policySsoTitle,
      status: 'OIDC / SAML 2.0',
      desc: 'Enterprise Identity Provider federation (Microsoft Entra ID, Okta, Google Workspace) with SCIM role mapping and JIT deactivation.',
    },
    {
      icon: ShieldAlert,
      title: t.adminHub.policyGeofenceTitle,
      status: 'CIDR + Campus Fence',
      desc: 'Facility static IP allowlisting and med-cart campus geofencing so PHI endpoints reject off-site or unrecognized network requests.',
    },
    {
      icon: Timer,
      title: t.adminHub.policyIdleLockTitle,
      status: '5m Idle · Ctrl+L',
      desc: 'Automatic med-cart terminal lock after configured inactivity window, preserving chart context behind the Argon2id PIN lock screen.',
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
        <div className="flex items-start gap-3">
          <div
            style={{
              backgroundColor: 'var(--accent-success-soft)',
              color: 'var(--accent-success)',
            }}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)]"
          >
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <div className="inline-flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider text-[var(--accent-success)]">
              <Lock className="h-3 w-3" />
              Step 10 Readiness · {activeCommunity.name}
            </div>
            <h2 className="mt-1 font-serif text-2xl text-[var(--text-primary)]">
              {t.adminHub.securityPoliciesTitle}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {t.adminHub.securityPoliciesDesc}
            </p>
          </div>
        </div>
        <span
          style={{
            backgroundColor: 'var(--accent-primary-soft)',
            color: 'var(--accent-primary)',
          }}
          className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-3 py-1 font-mono text-[10.5px] font-semibold"
        >
          <Clock className="h-3 w-3" />
          Step 10 · Policy Engine Preview
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
        {policyCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.title}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                  <Icon className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                  {card.title}
                </div>
                <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--accent-warm)]">
                  {card.status}
                </span>
              </div>
              <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                {card.desc}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
};
