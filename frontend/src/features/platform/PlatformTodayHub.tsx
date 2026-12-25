import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Inbox,
  KeyRound,
  RefreshCw,
  Shield,
  ShieldCheck,
  Users,
} from 'lucide-react';
import {
  enterPlatformOrganization,
  fetchPlatformTodaySummary,
  fetchSupportAccessRequests,
  formatFriendlyApiError,
  type PlatformOrganizationRead,
  type PlatformTodaySummaryRead,
  type PlatformTodayZeroFacilityOrg,
  type SupportAccessRequestRead,
} from '../../api';
import { RadialCooldownRing, formatGrantCountdown } from '../../components/RadialCooldownRing';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';
import { RequestSoxAccessModal } from './RequestSoxAccessModal';

export const PlatformTodayHub: React.FC = () => {
  const {
    getApiClientContext,
    setActiveWorkspace,
    openAdminTab,
    platformOrganizations,
    refreshAssignedProperties,
    openUserSettingsPasswordSection,
    pushToast,
  } = useSymphony();
  const { applyEnteredOrgSession, profile } = useLiveAuth();

  const [summary, setSummary] = useState<PlatformTodaySummaryRead | null>(null);
  const [myGrants, setMyGrants] = useState<SupportAccessRequestRead[]>([]);
  const [loading, setLoading] = useState(true);
  const [enteringId, setEnteringId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [extendModalState, setExtendModalState] = useState<{
    org: PlatformOrganizationRead;
    reason: string;
  } | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    try {
      const ctx = getApiClientContext();
      const [sumRes, grantsRes] = await Promise.all([
        fetchPlatformTodaySummary(ctx),
        fetchSupportAccessRequests(ctx).catch(() => ({ data: [] as SupportAccessRequestRead[] })),
      ]);
      setSummary(sumRes.data);
      setMyGrants(grantsRes.data);
    } catch {
      // fallback silently
    } finally {
      setLoading(false);
    }
  }, [getApiClientContext]);

  const expiringSoonGrants = myGrants.filter((g) => {
    if (g.status !== 'approved' || !g.expires_at) return false;
    if (profile?.id && g.platform_user_id !== profile.id) return false;
    const remainMs = new Date(g.expires_at).getTime() - nowMs;
    return remainMs > 0 && remainMs <= 72 * 3600 * 1000;
  });

  const pwDaysRemaining =
    typeof profile?.days_until_expiry === 'number' ? profile.days_until_expiry : null;
  const forcePwReset = Boolean(
    (profile as { force_password_change?: boolean; must_change_password?: boolean } | null)
      ?.force_password_change ||
      (profile as { force_password_change?: boolean; must_change_password?: boolean } | null)
        ?.must_change_password
  );
  const showPasswordExpiryAlert =
    forcePwReset || (pwDaysRemaining !== null && pwDaysRemaining <= 10);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const handleEnterZeroFacilityOrg = async (org: PlatformTodayZeroFacilityOrg) => {
    setEnteringId(org.id);
    try {
      const res = await enterPlatformOrganization(org.id, getApiClientContext());
      await applyEnteredOrgSession(res.data, org.name);
      await refreshAssignedProperties();
      pushToast({
        title: `Entered ${org.name}`,
        detail: 'No facilities yet — add this organization’s first property in Admin & Security.',
        tone: 'amber',
      });
      setActiveWorkspace('admin');
    } catch (err) {
      pushToast({
        title: 'Unable to enter organization',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setEnteringId(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-5 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-indigo-300">
            <Shield className="h-3.5 w-3.5" />
            Symphony Orchestrator · SYM-00000
          </div>
          <h1 className="mt-1 font-serif text-3xl text-[var(--text-primary)]">
            Platform Operator Today Hub
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Signed in as {profile?.full_name || profile?.email} ({profile?.platform_role || 'platform_super_admin'}).
            Actionable items across all customer organizations.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadSummary()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setActiveWorkspace('platform')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer"
          >
            Open Platform Console
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Personal Actionable Expiration Alerts */}
      {(showPasswordExpiryAlert || expiringSoonGrants.length > 0) && (
        <div className="space-y-2.5">
          {showPasswordExpiryAlert && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/40 bg-amber-500/[0.08] px-4 py-3 text-xs">
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/20 text-amber-300">
                  <KeyRound className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="font-semibold text-amber-100">
                    {forcePwReset
                      ? 'Password Reset Required'
                      : `Account Password Expiring in ${Math.max(0, pwDaysRemaining ?? 0)} Day${pwDaysRemaining === 1 ? '' : 's'}`}
                  </div>
                  <div className="text-[11px] text-amber-200/80">
                    {forcePwReset
                      ? 'Your administrator or security policy requires a password rotation.'
                      : 'Rotate your Argon2id password before it expires to avoid sign-in interruption.'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={openUserSettingsPasswordSection}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 cursor-pointer"
              >
                <KeyRound className="h-3.5 w-3.5" />
                Reset Password
              </button>
            </div>
          )}

          {expiringSoonGrants.map((grant) => {
            const targetOrg = platformOrganizations.find((o) => o.id === grant.target_org_id);
            const fallbackOrg: PlatformOrganizationRead = targetOrg ?? {
              id: grant.target_org_id,
              name: grant.target_org_name ?? 'Customer Organization',
              org_type: 'senior_living',
              is_active: true,
              is_corporation: true,
              sox_access_gate_enabled: true,
              sox_max_grant_days: 30,
              has_active_support_access: true,
              active_grant_expires_at: grant.expires_at,
              created_at: grant.created_at,
            };
            const remainMs = Math.max(0, new Date(grant.expires_at).getTime() - nowMs);
            const totalMs = Math.max(1, grant.duration_hours * 3600 * 1000);
            return (
              <div
                key={grant.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-400/35 bg-indigo-500/[0.08] px-4 py-3 text-xs"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <RadialCooldownRing
                    expiresAt={grant.expires_at}
                    totalSeconds={totalMs / 1000}
                    size={32}
                    nowMs={nowMs}
                  />
                  <div className="min-w-0">
                    <div className="font-semibold text-[var(--text-primary)] truncate">
                      SOX Support Access Expiring · {grant.target_org_name ?? 'Customer Organization'}
                    </div>
                    <div className="font-mono text-[11px] text-indigo-200">
                      {formatGrantCountdown(remainMs / 1000)} remaining · {grant.reason}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setExtendModalState({
                      org: fallbackOrg,
                      reason: `Extension requested for active support grant (prior reason: ${grant.reason})`,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/40 bg-indigo-500/20 px-3 py-1.5 text-xs font-semibold text-indigo-100 hover:bg-indigo-500/30 cursor-pointer"
                >
                  Re-Request Extension
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => setActiveWorkspace('platform')}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 text-left hover:border-[var(--accent-primary)] transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>Pending SOX Requests</span>
            <ShieldCheck className="h-4 w-4 text-[var(--accent-primary)]" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {summary?.pending_sox_requests_count ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">Break-glass access approvals</div>
        </button>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>Zero-Facility Orgs</span>
            <Building2 className="h-4 w-4 text-[var(--accent-primary)]" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {summary?.zero_facility_orgs.length ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">Need first property onboarding</div>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>Unmatched Pharmacy Feeds</span>
            <Inbox className="h-4 w-4 text-[var(--accent-warm)]" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {summary?.unmatched_pharmacy_feeds_count ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">Inbound HL7 / eRx awaiting link</div>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>24h Audit &amp; Drift Alerts</span>
            <AlertTriangle className="h-4 w-4 text-[var(--accent-danger)]" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {summary?.recent_audit_alerts_count ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-muted)]">Controlled discrepancies &amp; overdue PRNs</div>
        </div>
      </div>

      {/* Zero-Facility Orgs Needing Onboarding */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-2">
            <Building2 className="h-4 w-4 text-indigo-400" />
            Organizations Needing First Facility Onboarding
          </h2>
          <span className="text-[11px] text-[var(--text-muted)]">
            Zero-facility orgs can be entered directly without 404
          </span>
        </div>
        {(summary?.zero_facility_orgs.length ?? 0) === 0 ? (
          <p className="text-xs text-[var(--text-muted)] py-3">
            All active customer organizations have at least one active facility configured.
          </p>
        ) : (
          <div className="divide-y divide-[var(--divider)] rounded-xl border border-[var(--border-subtle)]">
            {summary?.zero_facility_orgs.map((org) => (
              <div key={org.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                <div>
                  <div className="font-semibold text-[var(--text-primary)]">{org.name}</div>
                  <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                    {org.account_number ?? 'SYM-ORG'} · {org.org_type}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={enteringId === org.id}
                  onClick={() => void handleEnterZeroFacilityOrg(org)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-primary)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {enteringId === org.id ? 'Entering…' : 'Enter & Onboard'}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Root Org Governance Shortcuts (Admin & Security Parity) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => openAdminTab('security-policies')}
          className="flex items-center justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 text-left hover:border-[var(--accent-primary)] transition cursor-pointer"
        >
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              Root Org Security &amp; Access Policies
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              Password rotation, idle auto-lock, MFA &amp; Role Matrix for Symphony internal staff
            </div>
          </div>
          <Shield className="h-4 w-4 text-indigo-300 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setActiveWorkspace('platform')}
          className="flex items-center justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 text-left hover:border-[var(--accent-primary)] transition cursor-pointer"
        >
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              Symphony Teams &amp; Customer Scopes
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              Manage internal platform staff exclusively outside customer Staff Accounts
            </div>
          </div>
          <Users className="h-4 w-4 text-emerald-300 shrink-0" />
        </button>
      </div>
      <RequestSoxAccessModal
        org={extendModalState?.org ?? null}
        initialReason={extendModalState?.reason}
        onClose={() => setExtendModalState(null)}
        onSubmitted={() => void loadSummary()}
      />
    </div>
  );
};
