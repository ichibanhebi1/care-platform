import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Inbox,
  RefreshCw,
  Shield,
  ShieldCheck,
  Users,
} from 'lucide-react';
import {
  enterPlatformOrganization,
  fetchPlatformTodaySummary,
  formatFriendlyApiError,
  type PlatformTodaySummaryRead,
  type PlatformTodayZeroFacilityOrg,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';

export const PlatformTodayHub: React.FC = () => {
  const {
    getApiClientContext,
    setActiveWorkspace,
    openAdminTab,
    refreshAssignedProperties,
    pushToast,
  } = useSymphony();
  const { applyEnteredOrgSession, profile } = useLiveAuth();

  const [summary, setSummary] = useState<PlatformTodaySummaryRead | null>(null);
  const [loading, setLoading] = useState(true);
  const [enteringId, setEnteringId] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchPlatformTodaySummary(getApiClientContext());
      setSummary(res.data);
    } catch {
      // fallback silently
    } finally {
      setLoading(false);
    }
  }, [getApiClientContext]);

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
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[var(--bg-card)] px-3 py-2 text-xs text-[var(--text-secondary)] hover:text-white cursor-pointer"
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

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => setActiveWorkspace('platform')}
          className="rounded-2xl border border-amber-400/30 bg-amber-500/[0.06] p-4 text-left hover:border-amber-400/50 transition cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs text-amber-200">
            <span>Pending SOX Requests</span>
            <ShieldCheck className="h-4 w-4" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-white">
            {summary?.pending_sox_requests_count ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-amber-200/75">Break-glass access approvals</div>
        </button>

        <div className="rounded-2xl border border-indigo-400/30 bg-indigo-500/[0.06] p-4">
          <div className="flex items-center justify-between text-xs text-indigo-200">
            <span>Zero-Facility Orgs</span>
            <Building2 className="h-4 w-4" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-white">
            {summary?.zero_facility_orgs.length ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-indigo-200/75">Need first property onboarding</div>
        </div>

        <div className="rounded-2xl border border-sky-400/30 bg-sky-500/[0.06] p-4">
          <div className="flex items-center justify-between text-xs text-sky-200">
            <span>Unmatched Pharmacy Feeds</span>
            <Inbox className="h-4 w-4" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-white">
            {summary?.unmatched_pharmacy_feeds_count ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-sky-200/75">Inbound HL7 / eRx awaiting link</div>
        </div>

        <div className="rounded-2xl border border-rose-400/30 bg-rose-500/[0.06] p-4">
          <div className="flex items-center justify-between text-xs text-rose-200">
            <span>24h Audit &amp; Drift Alerts</span>
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-white">
            {summary?.recent_audit_alerts_count ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-rose-200/75">Controlled discrepancies &amp; overdue PRNs</div>
        </div>
      </div>

      {/* Zero-Facility Orgs Needing Onboarding */}
      <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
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
          <div className="divide-y divide-white/[0.06] rounded-xl border border-white/10">
            {summary?.zero_facility_orgs.map((org) => (
              <div key={org.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                <div>
                  <div className="font-semibold text-white">{org.name}</div>
                  <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                    {org.account_number ?? 'SYM-ORG'} · {org.org_type}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={enteringId === org.id}
                  onClick={() => void handleEnterZeroFacilityOrg(org)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50 cursor-pointer"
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
          className="flex items-center justify-between rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4 text-left hover:border-indigo-400/40 transition cursor-pointer"
        >
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-white">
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
          className="flex items-center justify-between rounded-2xl border border-white/10 bg-[var(--bg-card)] p-4 text-left hover:border-indigo-400/40 transition cursor-pointer"
        >
          <div className="space-y-0.5">
            <div className="text-xs font-semibold text-white">
              Symphony Teams &amp; Customer Scopes
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              Manage internal platform staff exclusively outside customer Staff Accounts
            </div>
          </div>
          <Users className="h-4 w-4 text-emerald-300 shrink-0" />
        </button>
      </div>
    </div>
  );
};
