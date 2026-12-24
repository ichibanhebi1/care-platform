import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Fingerprint,
  Globe2,
  KeyRound,
  Lock,
  Palette,
  Radar,
  RefreshCw,
  RotateCcw,
  Save,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {
  authChangePassword,
  composeTheme,
  endSoxGrantEarly,
  enterPlatformOrganization,
  fetchSecurityPolicy,
  fetchSupportAccessRequests,
  formatFriendlyApiError,
  patchOrganizationSoxGate,
  reviewSupportAccessRequest,
  SymphonyApiError,
  updateSecurityPolicy,
  type SecurityPolicyRead,
  type SupportAccessRequestRead,
} from '../../api';
import { RadialCooldownRing, formatGrantCountdown } from '../../components/RadialCooldownRing';
import { useSymphony } from '../../context/SymphonyContext';
import { type SymphonyTheme, type SymphonyThemeTokens } from '../../data/themes';
import {
  formatRatio,
  verifyThemeContrast,
  type ContrastResult,
} from '../../utils/contrast';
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
    deleteCustomTheme,
    locale,
    setLocale,
    use24hClock,
    setUse24hClock,
    hudDensity,
    setHudDensity,
    activeStaff,
    activeRole,
    getApiClientContext,
    pushToast,
    focusAccountPasswordSection,
    setFocusAccountPasswordSection,
    activeByoaiProvider,
    t,
  } = useSymphony();
  const {
    profile,
    orgId,
    accessToken,
    isLiveAuthenticated,
    hasShiftPin,
    saveMyShiftPin,
    lockTerminal,
    requestPasskey,
    refreshMe,
  } = useLiveAuth();

  const [aiPrompt, setAiPrompt] = useState('');
  const [composedTheme, setComposedTheme] = useState<SymphonyTheme | null>(null);
  const [composing, setComposing] = useState(false);
  const [composeError, setComposeError] = useState<string | null>(null);
  const [contrastScore, setContrastScore] = useState<{
    body: ContrastResult;
    secondary: ContrastResult;
    muted: ContrastResult;
    accent: ContrastResult;
    emerald: ContrastResult;
    amber: ContrastResult;
    rose: ContrastResult;
    border: ContrastResult;
    allPassed: boolean;
  } | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newShiftPin, setNewShiftPin] = useState('');
  const [confirmShiftPin, setConfirmShiftPin] = useState('');
  const [savingPin, setSavingPin] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSuccess, setPinSuccess] = useState<string | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [orgPolicy, setOrgPolicy] = useState<SecurityPolicyRead | null>(null);
  const [passkeyCheckStatus, setPasskeyCheckStatus] = useState<string | null>(null);
  const [checkingPasskey, setCheckingPasskey] = useState(false);

  const accountPasswordRef = React.useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!focusAccountPasswordSection) return;
    const tId = window.setTimeout(() => {
      accountPasswordRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const firstInput = accountPasswordRef.current?.querySelector('input');
      firstInput?.focus();
      setFocusAccountPasswordSection(false);
    }, 120);
    return () => window.clearTimeout(tId);
  }, [focusAccountPasswordSection, setFocusAccountPasswordSection]);

  useEffect(() => {
    let cancelled = false;
    void fetchSecurityPolicy(orgId ?? profile?.org_id, getApiClientContext())
      .then((res) => {
        if (!cancelled) setOrgPolicy(res.data);
      })
      .catch(() => {
        // leave null
      });
    return () => {
      cancelled = true;
    };
  }, [orgId, profile?.org_id, getApiClientContext]);

  const checklistItems = orgPolicy
    ? [
        {
          id: 'len',
          label: `${t.platformHud.pwMinLengthLabel}: ${orgPolicy.min_password_length}+`,
          met: newPassword.length >= orgPolicy.min_password_length,
        },
        ...(orgPolicy.require_uppercase
          ? [{ id: 'upper', label: t.platformHud.pwRequireUpper, met: /[A-Z]/.test(newPassword) }]
          : []),
        ...(orgPolicy.require_lowercase
          ? [{ id: 'lower', label: t.platformHud.pwRequireLower, met: /[a-z]/.test(newPassword) }]
          : []),
        ...(orgPolicy.require_number
          ? [{ id: 'num', label: t.platformHud.pwRequireNumber, met: /\d/.test(newPassword) }]
          : []),
        ...(orgPolicy.require_special
          ? [
              {
                id: 'spec',
                label: t.platformHud.pwRequireSpecial,
                met: /[^A-Za-z0-9]/.test(newPassword),
              },
            ]
          : []),
      ]
    : [];

  const handleSaveShiftPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);
    setPinSuccess(null);
    if (!/^\d{4,6}$/.test(newShiftPin)) {
      setPinError('Shift PIN must be 4 to 6 numeric digits.');
      return;
    }
    if (confirmShiftPin && confirmShiftPin !== newShiftPin) {
      setPinError('PIN entries do not match.');
      return;
    }
    if (!isLiveAuthenticated || !accessToken) {
      setPinSuccess('Shift PIN staged (preview mode).');
      setNewShiftPin('');
      setConfirmShiftPin('');
      return;
    }
    setSavingPin(true);
    try {
      await saveMyShiftPin(newShiftPin, confirmShiftPin || undefined);
      setPinSuccess('Shift PIN saved with Argon2id. Quick Lock (Ctrl+L) and approvals are ready.');
      pushToast({
        title: 'Shift PIN Updated',
        detail: 'Your 4–6 digit Shift PIN is active for terminal lock & approvals.',
        tone: 'matcha',
      });
      setNewShiftPin('');
      setConfirmShiftPin('');
    } catch (err) {
      setPinError(formatFriendlyApiError(err, 'Unable to save Shift PIN.'));
    } finally {
      setSavingPin(false);
    }
  };

  const handlePasswordResetPreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPassword.trim()) return;
    setPasswordError(null);

    if (isLiveAuthenticated && accessToken) {
      if (!currentPassword.trim()) {
        setPasswordError(t.platformHud.enterCurrentPasswordError);
        return;
      }
      setChangingPassword(true);
      try {
        const res = await authChangePassword(
          { current_password: currentPassword, new_password: newPassword },
          { authToken: accessToken }
        );
        await refreshMe();
        pushToast({
          title: t.adminHub.credentialsUpdatedToast,
          detail: res.message,
          tone: 'matcha',
        });
        setCurrentPassword('');
        setNewPassword('');
      } catch (err) {
        setPasswordError(formatFriendlyApiError(err, 'Unable to update password.'));
      } finally {
        setChangingPassword(false);
      }
      return;
    }

    pushToast({
      title: t.adminHub.credentialsUpdatedToast,
      detail: 'Password rotation request staged.',
      tone: 'matcha',
    });
    setCurrentPassword('');
    setNewPassword('');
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-400/25 bg-indigo-500/[0.07] px-4 py-2.5 text-xs">
        <div className="flex items-center gap-2 text-[var(--text-primary)]">
          <Globe2 className="h-4 w-4 text-indigo-400 shrink-0" />
          <span className="font-semibold">Personal Preferences &amp; Credentials</span>
          <span className="text-[var(--text-secondary)]">
            — Signed in as <span className="font-mono">{profile?.email ?? activeStaff.email}</span>
          </span>
        </div>
        <span className="rounded-full border border-indigo-400/35 bg-indigo-500/15 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-indigo-200">
          Global Personal Account · Applies across Orchestrator &amp; all organizations
        </span>
      </div>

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
                  {!theme.isBuiltIn && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteCustomTheme(theme.id);
                      }}
                      className="mt-2 inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete Theme
                    </button>
                  )}
                </button>
              );
            })}
          </div>

          {/* HUD Density Preference */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5 space-y-2.5">
            <div>
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                {t.emarHub.hudDensityTitle}
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                {t.emarHub.hudDensitySubtitle}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(
                [
                  { id: 'auto', label: t.emarHub.hudDensityAuto },
                  { id: 'compact', label: t.emarHub.hudDensityCompact },
                  { id: 'balanced', label: t.emarHub.hudDensityBalanced },
                  { id: 'high-acuity', label: t.emarHub.hudDensityHighAcuity },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setHudDensity(opt.id)}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
                    hudDensity === opt.id
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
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
                disabled={!aiPrompt.trim() || composing}
                onClick={async () => {
                  setComposing(true);
                  setComposeError(null);
                  setContrastScore(null);
                  try {
                    const ctx = getApiClientContext();
                    const composed = await composeTheme(
                      {
                        prompt: aiPrompt.trim(),
                        base_mode: 'auto',
                        accessibility_target: 'aa',
                        circadian_hint: null,
                      },
                      ctx
                    );
                    const tokens = composed.tokens as Record<string, string>;
                    const theme: SymphonyTheme = {
                      id: `custom-${Date.now()}`,
                      name: composed.theme_name,
                      mode: (composed.mode as 'light' | 'dark') ?? 'light',
                      isBuiltIn: false,
                      description: composed.description,
                      promptOrigin: aiPrompt.trim(),
                      source: composed.source,
                      providerUsed: composed.provider_used,
                      modelUsed: composed.model_used ?? null,
                      fallbackReason: composed.fallback_reason ?? null,
                      contrastBadge: `WCAG ${(composed.contrast_report as any).wcag_level?.toUpperCase() ?? 'AA'} · ${(composed.contrast_report as any).body_ratio}:1`,
                      tokens: (tokens as unknown) as SymphonyThemeTokens,
                    };
                    setComposedTheme(theme);
                    setPreviewTheme(theme);
                    setContrastScore(verifyThemeContrast(tokens, 'aa'));
                  } catch (err) {
                    setComposeError(formatFriendlyApiError(err, 'Unable to compose theme.'));
                  } finally {
                    setComposing(false);
                  }
                }}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-45 cursor-pointer"
              >
                {composing ? (
                  <RefreshCw className="h-3 w-3 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {t.adminHub.aiThemeGenerateBtn}
              </button>
              {composeError && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-1.5 text-xs text-rose-200">
                  <AlertTriangle className="h-3 w-3 shrink-0 text-rose-400" />
                  <span>{composeError}</span>
                </div>
              )}
              {composedTheme && contrastScore && (
                <div className="flex items-center gap-2 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[10px]">
                  <span className={`font-mono font-semibold ${
                    contrastScore.allPassed ? 'text-[var(--accent-success)]' : 'text-[var(--accent-danger)]'
                  }`}>
                    {contrastScore.allPassed ? 'WCAG All Passed' : 'WCAG Review'}
                  </span>
                  <span className="font-mono text-[var(--text-muted)]">{formatRatio(contrastScore.body)} · {formatRatio(contrastScore.border)}</span>
                </div>
              )}
              {composedTheme && (
                <div className="flex items-center gap-2 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[10px]">
                  <span
                    title={
                      composedTheme.source === 'llm'
                        ? `Live AI via ${composedTheme.providerUsed ?? 'provider'} (${composedTheme.modelUsed ?? activeByoaiProvider?.model ?? 'LLM'})`
                        : composedTheme.fallbackReason ?? 'Deterministic WCAG engine fallback'
                    }
                    className={`font-mono font-semibold ${
                    composedTheme.source === 'llm'
                      ? 'text-[var(--accent-success)]'
                      : 'text-[var(--text-muted)]'
                  }`}>
                    {composedTheme.source === 'llm'
                      ? `Source: Live AI (${composedTheme.providerUsed ?? activeByoaiProvider?.model ?? 'LLM'})`
                      : `Source: Deterministic WCAG Engine — ${composedTheme.fallbackReason ?? 'automatic fallback'}`}
                  </span>
                </div>
              )}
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

      {/* Right: Shift PIN & Quick Lock + Password Reset + Passkey Status */}
      <div className="lg:col-span-5 space-y-5">
        {/* Prominent Shift PIN & Quick Lock Self-Service Card */}
        <form
          onSubmit={(e) => void handleSaveShiftPin(e)}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3.5"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-[var(--accent-primary)]" />
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Shift PIN &amp; Quick Lock
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  4–6 digit Argon2id PIN for instant screen lock (Ctrl+L), eMAR witnesses, and Corp affiliations.
                </p>
                <div className="mt-1 inline-flex items-center gap-1 rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[9.5px] font-semibold text-indigo-200">
                  Global Personal Account · Applies across Orchestrator &amp; all organizations
                </div>
              </div>
            </div>
            <span
              style={{
                backgroundColor: hasShiftPin
                  ? 'var(--accent-success-soft)'
                  : 'var(--accent-warm-soft)',
                color: hasShiftPin ? 'var(--accent-success)' : 'var(--accent-warm)',
              }}
              className="shrink-0 rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 font-mono text-[10px] font-semibold"
            >
              {hasShiftPin ? 'Configured' : 'Not Set'}
            </span>
          </div>

          {pinError && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{pinError}</span>
            </div>
          )}

          {pinSuccess && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-200">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>{pinSuccess}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                {hasShiftPin ? 'New Shift PIN' : 'Set Shift PIN'} (4–6 digits)
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={newShiftPin}
                onChange={(e) => setNewShiftPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="••••"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs tracking-widest text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[var(--text-secondary)]">
                Confirm PIN
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={confirmShiftPin}
                onChange={(e) => setConfirmShiftPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="••••"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs tracking-widest text-[var(--text-primary)]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={savingPin || newShiftPin.length < 4}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="flex-1 rounded-xl px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-45 cursor-pointer"
            >
              {savingPin ? 'Saving PIN…' : hasShiftPin ? 'Update Shift PIN' : 'Save Shift PIN'}
            </button>
            {isLiveAuthenticated && (
              <button
                type="button"
                onClick={() => void lockTerminal()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
              >
                <Lock className="h-3.5 w-3.5" />
                Lock Now
              </button>
            )}
          </div>
        </form>

        {/* Account Password Card */}
        <form
          id="account-password-section"
          ref={accountPasswordRef}
          onSubmit={(e) => void handlePasswordResetPreview(e)}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3.5"
        >
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--accent-warm)]" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Account Password
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Rotate your Argon2id login password against organization policy.
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[11px] text-[var(--text-secondary)] space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate">
                Principal:{' '}
                <strong className="text-[var(--text-primary)]">
                  {profile?.email ?? activeStaff.email}
                </strong>
              </span>
              <span className="font-mono text-[10px] text-[var(--accent-primary)]">
                {profile?.platform_role ?? profile?.active_role ?? activeRole.shortCode}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-[10.5px]">
              <span>{t.platformHud.passwordExpiryStatusLabel}</span>
              <span className="font-mono text-[var(--text-primary)] tabular-nums">
                {profile?.password_expires_at
                  ? `${new Date(profile.password_expires_at).toLocaleDateString()} (${
                      profile.days_until_expiry ?? 0
                    }d)`
                  : orgPolicy && orgPolicy.password_max_age_days === 0
                    ? t.platformHud.nistNoExpiryBadge
                    : t.platformHud.noExpiryScheduled}
              </span>
            </div>
          </div>

          {passwordError && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{passwordError}</span>
            </div>
          )}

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
                placeholder={`Min ${orgPolicy?.min_password_length ?? 10} chars · Mixed case & symbol`}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>

            {/* Live Org Password Requirements Checklist */}
            {checklistItems.length > 0 && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 p-3 space-y-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  {t.platformHud.passwordRequirementsTitle}
                </div>
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                  {checklistItems.map((item) => (
                    <div
                      key={item.id}
                      className={`flex items-center gap-1.5 text-[11px] ${
                        item.met ? 'text-emerald-300' : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      <CheckCircle2
                        className={`h-3 w-3 shrink-0 ${
                          item.met ? 'text-emerald-400' : 'text-slate-600'
                        }`}
                      />
                      <span>{item.label}</span>
                    </div>
                  ))}
                </div>
                {orgPolicy && orgPolicy.password_history_count > 0 && (
                  <div className="pt-1 text-[10.5px] text-[var(--text-muted)]">
                    {t.platformHud.pwHistoryLabel}: {orgPolicy.password_history_count}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={changingPassword || !newPassword.trim()}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="w-full rounded-xl px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-45 cursor-pointer"
          >
            {changingPassword ? t.common.loading : 'Update Account Password'}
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
                {hasShiftPin ? 'Configured' : isLiveAuthenticated ? 'Not Set' : 'Preview'}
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
  const {
    activeProperty,
    platformOrganizations,
    refreshPlatformOrganizations,
    refreshAssignedProperties,
    setActiveWorkspace,
    getApiClientContext,
    pushToast,
    t,
  } = useSymphony();
  const {
    orgId,
    profile,
    isPlatformStaff,
    isPlatformSuperAdmin,
    isInPlatformRootOrg,
    enteredOrgName,
    applyEnteredOrgSession,
  } = useLiveAuth();

  const targetOrgId = orgId ?? profile?.org_id ?? null;
  const matchedOrg = platformOrganizations.find((o) => o.id === targetOrgId) ?? null;
  const scopeHeaderLabel = isInPlatformRootOrg
    ? 'SYMPHONY ORCHESTRATOR · SYM-00000'
    : activeProperty?.name ?? matchedOrg?.name ?? enteredOrgName ?? 'Customer Organization';

  const [policy, setPolicy] = useState<SecurityPolicyRead | null>(null);
  const [policySource, setPolicySource] = useState<'live' | 'fallback'>('fallback');
  const [loadingPolicy, setLoadingPolicy] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [showAllTeamGrants, setShowAllTeamGrants] = useState(false);
  const [enteringOrgId, setEnteringOrgId] = useState<string | null>(null);

  // Opt-In SOX Support Access Gate state
  const [soxGateEnabled, setSoxGateEnabled] = useState<boolean>(
    Boolean(matchedOrg?.sox_access_gate_enabled)
  );
  const [soxMaxGrantDays, setSoxMaxGrantDays] = useState<number>(
    matchedOrg?.sox_max_grant_days ?? 180
  );
  const [savingSoxGate, setSavingSoxGate] = useState(false);
  const [soxGateError, setSoxGateError] = useState<string | null>(null);

  // Incoming SOX Support Access Requests / Platform Team Grants
  const [soxRequests, setSoxRequests] = useState<SupportAccessRequestRead[]>([]);
  const [loadingSox, setLoadingSox] = useState(false);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [soxError, setSoxError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Clear stale org data immediately when switching organizations
  useEffect(() => {
    setPolicy(null);
    setSoxRequests([]);
    setPolicyError(null);
    setSoxError(null);
    setSoxGateError(null);
    setSoxGateEnabled(false);
    setSoxMaxGrantDays(180);
  }, [targetOrgId]);

  useEffect(() => {
    if (matchedOrg) {
      setSoxGateEnabled(Boolean(matchedOrg.sox_access_gate_enabled));
      setSoxMaxGrantDays(matchedOrg.sox_max_grant_days ?? 180);
    }
  }, [matchedOrg]);

  const handleSaveSoxGate = async (e: React.FormEvent) => {
    e.preventDefault();
    const oid = targetOrgId ?? 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const clampedDays = Math.min(180, Math.max(1, Math.round(soxMaxGrantDays) || 180));
    setSavingSoxGate(true);
    setSoxGateError(null);
    try {
      const res = await patchOrganizationSoxGate(
        oid,
        {
          sox_access_gate_enabled: soxGateEnabled,
          sox_max_grant_days: clampedDays,
        },
        getApiClientContext()
      );
      setSoxGateEnabled(res.data.sox_access_gate_enabled);
      setSoxMaxGrantDays(res.data.sox_max_grant_days);
      void refreshPlatformOrganizations();
      pushToast({
        title: t.platformHud.soxGateUpdatedToast,
        detail: res.data.sox_access_gate_enabled
          ? `${t.platformHud.soxGateOnShort} · ${res.data.sox_max_grant_days}d max`
          : t.platformHud.soxGateOffShort,
        tone: 'matcha',
      });
    } catch (err) {
      setSoxGateError(formatFriendlyApiError(err, 'Unable to update SOX Support Access Gate.'));
    } finally {
      setSavingSoxGate(false);
    }
  };

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const loadData = useCallback(async () => {
    setLoadingPolicy(true);
    setLoadingSox(true);
    setPolicyError(null);
    setSoxError(null);
    const ctx = getApiClientContext();
    try {
      const [polRes, reqRes] = await Promise.all([
        fetchSecurityPolicy(targetOrgId, ctx),
        fetchSupportAccessRequests(ctx),
      ]);
      setPolicy(polRes.data);
      setPolicySource(polRes.source);
      setSoxRequests(reqRes.data);
    } catch (err) {
      setPolicyError(formatFriendlyApiError(err, 'Unable to load security policy.'));
    } finally {
      setLoadingPolicy(false);
      setLoadingSox(false);
    }
  }, [getApiClientContext, targetOrgId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policy) return;
    setSavingPolicy(true);
    setPolicyError(null);
    try {
      const res = await updateSecurityPolicy(
        targetOrgId,
        {
          min_password_length: policy.min_password_length,
          require_uppercase: policy.require_uppercase,
          require_lowercase: policy.require_lowercase,
          require_number: policy.require_number,
          require_special: policy.require_special,
          password_max_age_days: policy.password_max_age_days,
          password_history_count: policy.password_history_count,
          session_idle_timeout_minutes: policy.session_idle_timeout_minutes,
          mfa_required: policy.mfa_required,
        },
        getApiClientContext()
      );
      setPolicy(res.data);
      setPolicySource(res.source);
      pushToast({
        title: t.platformHud.securityPolicySavedToast,
        detail:
          res.data.password_max_age_days === 0
            ? t.platformHud.nistNoExpiryBadge
            : `${res.data.min_password_length}+ chars · ${res.data.password_max_age_days}d expiry`,
        tone: 'matcha',
      });
    } catch (err) {
      setPolicyError(formatFriendlyApiError(err, 'Unable to save security policy.'));
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleReviewSox = async (reqId: string, decision: 'approved' | 'denied' | 'revoked') => {
    setReviewingId(reqId);
    setSoxError(null);
    try {
      const res = await reviewSupportAccessRequest(
        reqId,
        { status: decision },
        getApiClientContext()
      );
      setSoxRequests((prev) =>
        decision === 'revoked'
          ? prev.filter((r) => r.id !== reqId)
          : prev.map((r) => (r.id === reqId ? res.data : r))
      );
      void refreshPlatformOrganizations();
      pushToast({
        title:
          decision === 'approved'
            ? t.platformHud.soxApprovedToast
            : decision === 'revoked'
              ? 'SOX Access Grant Revoked'
              : t.platformHud.soxDeniedToast,
        detail: res.data.platform_user_email,
        tone: decision === 'approved' ? 'matcha' : 'amber',
      });
    } catch (err) {
      setSoxError(formatFriendlyApiError(err, 'Unable to review support access request.'));
    } finally {
      setReviewingId(null);
    }
  };

  const handleEndGrantEarly = async (req: SupportAccessRequestRead) => {
    setReviewingId(req.id);
    setSoxError(null);
    try {
      await endSoxGrantEarly(req.id, getApiClientContext());
      setSoxRequests((prev) => prev.filter((r) => r.id !== req.id));
      void refreshPlatformOrganizations();
      pushToast({
        title: 'Support Access Ended Early',
        detail: `${req.target_org_name} · grant revoked immediately.`,
        tone: 'indigo',
      });
    } catch (err) {
      setSoxError(formatFriendlyApiError(err, 'Unable to end support access grant early.'));
    } finally {
      setReviewingId(null);
    }
  };

  const handleEnterGrantOrg = async (req: SupportAccessRequestRead) => {
    setEnteringOrgId(req.target_org_id);
    setSoxError(null);
    try {
      const res = await enterPlatformOrganization(req.target_org_id, getApiClientContext());
      await applyEnteredOrgSession(res.data, req.target_org_name);
      await refreshAssignedProperties();
      setActiveWorkspace(res.data.has_active_facility === false ? 'admin' : 'today');
    } catch (err) {
      setSoxError(formatFriendlyApiError(err, 'Unable to enter organization.'));
    } finally {
      setEnteringOrgId(null);
    }
  };

  const displayedSoxRequests = isInPlatformRootOrg
    ? soxRequests.filter(
        (r) =>
          (isPlatformSuperAdmin && showAllTeamGrants) ||
          r.platform_user_id === profile?.id ||
          r.platform_user_email.toLowerCase() === (profile?.email ?? '').toLowerCase()
      )
    : soxRequests.filter((r) => !targetOrgId || r.target_org_id === targetOrgId);

  return (
    <div className="space-y-5">
      {/* Header */}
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
              core_org.security_policies · {scopeHeaderLabel}
            </div>
            <h2 className="mt-1 font-serif text-2xl text-[var(--text-primary)]">
              {isInPlatformRootOrg
                ? 'Platform Security & Access Policies'
                : t.adminHub.securityPoliciesTitle}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {isInPlatformRootOrg
                ? 'Manage password rotation, idle lock, MFA for Symphony Orchestrator staff, and active JIT support access grants.'
                : t.adminHub.securityPoliciesDesc}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-[10px] text-slate-300">
            {policySource === 'live' ? 'LIVE API' : 'PREVIEW'}
          </span>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loadingPolicy || loadingSox}
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            aria-label={t.common.refresh}
          >
            <RefreshCw className={`h-4 w-4 ${loadingPolicy ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Section 1: Live Configurable Password Expiration & Complexity Policy */}
      <form
        onSubmit={(e) => void handleSavePolicy(e)}
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--accent-primary)]" />
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                {t.adminHub.policyPasswordTitle}
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                {t.platformHud.passwordPolicySubtitle}
              </p>
            </div>
          </div>
          <button
            type="submit"
            disabled={savingPolicy || !policy}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            {savingPolicy ? t.common.loading : t.platformHud.saveSecurityPolicyBtn}
          </button>
        </div>

        {policyError && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{policyError}</span>
          </div>
        )}

        {policy && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                  {t.platformHud.pwMinLengthLabel}
                </label>
                <input
                  type="number"
                  min={8}
                  max={64}
                  value={policy.min_password_length}
                  onChange={(e) =>
                    setPolicy({ ...policy, min_password_length: Math.max(8, Number(e.target.value) || 8) })
                  }
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] tabular-nums"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                  {t.platformHud.pwExpiryDaysLabel}
                </label>
                <input
                  type="number"
                  min={0}
                  max={365}
                  value={policy.password_max_age_days}
                  onChange={(e) =>
                    setPolicy({ ...policy, password_max_age_days: Math.max(0, Number(e.target.value) || 0) })
                  }
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] tabular-nums"
                />
                <div className="mt-1 text-[10.5px] text-[var(--text-muted)]">
                  {policy.password_max_age_days === 0
                    ? t.platformHud.nistNoExpiryBadge
                    : t.platformHud.pwExpiryZeroHint}
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                  {t.platformHud.pwHistoryLabel}
                </label>
                <input
                  type="number"
                  min={0}
                  max={24}
                  value={policy.password_history_count}
                  onChange={(e) =>
                    setPolicy({ ...policy, password_history_count: Math.max(0, Number(e.target.value) || 0) })
                  }
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] tabular-nums"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                  {t.adminHub.policyIdleLockTitle} (min)
                </label>
                <input
                  type="number"
                  min={5}
                  max={120}
                  value={policy.session_idle_timeout_minutes}
                  onChange={(e) =>
                    setPolicy({
                      ...policy,
                      session_idle_timeout_minutes: Math.max(5, Number(e.target.value) || 15),
                    })
                  }
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
              {(
                [
                  { key: 'require_uppercase', label: t.platformHud.pwRequireUpper },
                  { key: 'require_lowercase', label: t.platformHud.pwRequireLower },
                  { key: 'require_number', label: t.platformHud.pwRequireNumber },
                  { key: 'require_special', label: t.platformHud.pwRequireSpecial },
                  { key: 'mfa_required', label: t.adminHub.policyMfaTitle },
                ] as const
              ).map(({ key, label }) => (
                <label
                  key={key}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-3.5 py-2.5 text-xs text-[var(--text-primary)] cursor-pointer"
                >
                  <span className="font-medium">{label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(policy[key])}
                    onChange={(e) => setPolicy({ ...policy, [key]: e.target.checked })}
                    className="h-4 w-4 accent-[var(--accent-primary)]"
                  />
                </label>
              ))}
            </div>
          </div>
        )}
      </form>

      {/* Section 2: Opt-In SOX Support Access Gate (Customer Organizations ONLY) */}
      {!isInPlatformRootOrg && (
        <form
          onSubmit={(e) => void handleSaveSoxGate(e)}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-[var(--accent-warm)]" />
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  {t.platformHud.soxGateTitle}
                </h3>
                <p className="text-xs text-[var(--text-secondary)]">
                  {t.platformHud.soxGateSubtitle}
                </p>
              </div>
            </div>
            <button
              type="submit"
              disabled={savingSoxGate}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              {savingSoxGate ? t.common.loading : t.platformHud.saveSoxGateBtn}
            </button>
          </div>

          {soxGateError && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
              <span>{soxGateError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
            <label className="md:col-span-7 flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-4 py-3.5 cursor-pointer">
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  {soxGateEnabled ? 'On · Explicit Customer Approval Required' : 'Off · Direct Symphony Support'}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  {soxGateEnabled ? t.platformHud.soxGateOnDesc : t.platformHud.soxGateOffDesc}
                </div>
              </div>
              <input
                type="checkbox"
                checked={soxGateEnabled}
                onChange={(e) => setSoxGateEnabled(e.target.checked)}
                className="h-4 w-4 accent-amber-500 shrink-0"
              />
            </label>

            <div className="md:col-span-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-4 py-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                  Max Grant Window
                </label>
                <div className="flex flex-wrap gap-1">
                  {[
                    { label: '1h', days: 1 },
                    { label: '4h', days: 1 },
                    { label: '8h', days: 1 },
                    { label: '24h', days: 1 },
                    { label: '72h', days: 3 },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => setSoxMaxGrantDays(preset.days)}
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold cursor-pointer ${
                        soxMaxGrantDays === preset.days && (preset.label === '24h' || preset.label === '72h')
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={180}
                  value={soxMaxGrantDays}
                  onChange={(e) =>
                    setSoxMaxGrantDays(Math.min(180, Math.max(1, Number(e.target.value) || 1)))
                  }
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)] tabular-nums"
                />
                <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">days (1–180)</span>
              </div>
            </div>
          </div>
        </form>
      )}

      {/* Section 3: My & Team Support Access Grants (Orchestrator) OR Incoming SOX Requests (Customer Org) */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-[var(--accent-warm)]" />
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                {isInPlatformRootOrg
                  ? 'My & Team Support Access Grants'
                  : t.platformHud.soxRequestsTitle}
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                {isInPlatformRootOrg
                  ? 'Active and pending JIT SOX break-glass grants across customer organizations.'
                  : t.platformHud.soxRequestsSubtitle}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {isInPlatformRootOrg && isPlatformSuperAdmin && (
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={showAllTeamGrants}
                  onChange={(e) => setShowAllTeamGrants(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                />
                Show All Team Grants
              </label>
            )}
            <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)] tabular-nums">
              {displayedSoxRequests.length}
            </span>
          </div>
        </div>

        {soxError && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{soxError}</span>
          </div>
        )}

        {displayedSoxRequests.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 p-6 text-center text-xs text-[var(--text-muted)]">
            {isInPlatformRootOrg
              ? 'No active or pending support access grants.'
              : t.platformHud.soxRequestsEmpty}
          </div>
        ) : (
          <div className="space-y-3">
            {displayedSoxRequests.map((req) => {
              const isPending = req.status === 'pending';
              const isApproved = req.status === 'approved';
              const remainingSec = Math.max(
                0,
                Math.floor((new Date(req.expires_at).getTime() - nowMs) / 1000)
              );
              const totalGrantSec = Math.max(remainingSec, (req.duration_hours || 8) * 3600);
              const countdown = formatGrantCountdown(remainingSec);

              return (
                <div
                  key={req.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 bg-[var(--bg-subtle)]/60 p-4"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    {isApproved && (
                      <RadialCooldownRing
                        expiresAt={req.expires_at}
                        totalSeconds={totalGrantSec}
                        size={36}
                        strokeWidth={3.5}
                        nowMs={nowMs}
                      />
                    )}
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                          {req.platform_user_email}
                        </span>
                        <span className="text-xs text-[var(--text-muted)]">→ {req.target_org_name}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                            isPending
                              ? 'bg-amber-500/15 text-amber-300'
                              : isApproved
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {req.status}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--text-secondary)]">{req.reason}</p>
                      <div className="flex flex-wrap items-center gap-3 font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                        <span>{req.duration_hours}h window</span>
                        {isApproved && (
                          <span className="inline-flex items-center gap-1 text-emerald-300">
                            <Clock className="h-3 w-3" />
                            {countdown}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {isInPlatformRootOrg && isApproved && isPlatformStaff && (
                      <button
                        type="button"
                        disabled={enteringOrgId === req.target_org_id}
                        onClick={() => void handleEnterGrantOrg(req)}
                        style={{ backgroundColor: 'var(--accent-primary)' }}
                        className="inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        Enter Org
                      </button>
                    )}

                    {isInPlatformRootOrg && (isApproved || isPending) && (
                      <button
                        type="button"
                        disabled={reviewingId === req.id}
                        onClick={() => void handleEndGrantEarly(req)}
                        className="inline-flex items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                        End Access Early
                      </button>
                    )}

                    {!isInPlatformRootOrg && isPending && (
                      <>
                        <button
                          type="button"
                          disabled={reviewingId === req.id}
                          onClick={() => void handleReviewSox(req.id, 'approved')}
                          className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
                        >
                          <Check className="h-3.5 w-3.5" />
                          {t.platformHud.approveBtn}
                        </button>
                        <button
                          type="button"
                          disabled={reviewingId === req.id}
                          onClick={() => void handleReviewSox(req.id, 'denied')}
                          className="inline-flex items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                          {t.platformHud.denyBtn}
                        </button>
                      </>
                    )}

                    {!isInPlatformRootOrg && isApproved && (
                      <button
                        type="button"
                        disabled={reviewingId === req.id}
                        onClick={() => void handleReviewSox(req.id, 'revoked')}
                        className="inline-flex items-center gap-1 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                        Revoke
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
