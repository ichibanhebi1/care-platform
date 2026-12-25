import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Check,
  Clock,
  Globe2,
  Home,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  LogIn,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Unlock,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  assignFacilityToCorp,
  createPlatformOrganization,
  createPlatformStaff,
  createStandaloneCommunity,
  enterPlatformOrganization,
  fetchAddressAutocomplete,
  fetchPlatformCommunities,
  fetchPlatformOrganizations,
  fetchPlatformStaff,
  fetchSupportAccessRequests,
  formatFriendlyApiError,
  patchOrganizationSoxGate,
  updatePlatformStaffScopes,
  type AddressSuggestion,
  type OrgType,
  type PlatformOrganizationRead,
  type PlatformRoleType,
  type PlatformStaffRead,
  type PropertyType,
  type StandaloneCommunityRead,
  type SupportAccessRequestRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';
import { RequestSoxAccessModal } from './RequestSoxAccessModal';
import { CommunitiesPropertiesTab } from '../../views/admin/CommunitiesPropertiesTab';

type OrgFilter = 'all' | 'senior_living' | 'property_management' | 'ltc_pharmacy' | 'sox_locked';
const ORG_PAGE_SIZE = 10;

function formatRemainingWindow(expiresIso: string | null | undefined): string {
  if (!expiresIso) return '';
  const diffMs = new Date(expiresIso).getTime() - Date.now();
  if (diffMs <= 0) return '';
  const totalHours = Math.ceil(diffMs / 3600000);
  if (totalHours >= 48) return `${Math.ceil(totalHours / 24)}d left`;
  return `${totalHours}h left`;
}

const PROPERTY_TYPE_OPTIONS: Array<{ value: PropertyType; label: string; clinicalDefault: boolean }> =
  [
    { value: 'assisted_living', label: 'Assisted Living (Clinical + Property)', clinicalDefault: true },
    { value: 'memory_care', label: 'Memory Care (Clinical + Property)', clinicalDefault: true },
    { value: 'skilled_nursing', label: 'Skilled Nursing / SNF (Clinical)', clinicalDefault: true },
    { value: 'ccrc', label: 'CCRC Campus (Clinical + Property)', clinicalDefault: true },
    { value: 'independent_living', label: 'Independent Living (Residential)', clinicalDefault: false },
    { value: 'multifamily', label: 'Multifamily Apartments (Residential Only)', clinicalDefault: false },
    { value: 'residential_portfolio', label: 'Residential Portfolio (Residential Only)', clinicalDefault: false },
  ];

const US_STATE_ABBR: Record<string, string> = {
  idaho: 'ID',
  washington: 'WA',
  oregon: 'OR',
  california: 'CA',
  ohio: 'OH',
  texas: 'TX',
  florida: 'FL',
  'new york': 'NY',
  colorado: 'CO',
  utah: 'UT',
  arizona: 'AZ',
  illinois: 'IL',
};

function toStateCode(raw: string): string {
  const s = raw.trim();
  if (s.length === 2) return s.toUpperCase();
  return US_STATE_ABBR[s.toLowerCase()] ?? s.slice(0, 2).toUpperCase();
}

export const PlatformConsoleView: React.FC = () => {
  const {
    getApiClientContext,
    setActiveWorkspace,
    refreshAssignedProperties,
    refreshPlatformOrganizations,
    refreshStandaloneCommunities,
    refreshTickets,
    tickets,
    advanceTicketStatus,
    openTicketModal,
    pushToast,
    t,
  } = useSymphony();
  const {
    isPlatformStaff,
    isPlatformSuperAdmin,
    platformRole,
    profile,
    applyEnteredOrgSession,
  } = useLiveAuth();

  const [activeTab, setActiveTab] = useState<'orgs' | 'communities' | 'support' | 'team'>('orgs');
  const [orgs, setOrgs] = useState<PlatformOrganizationRead[]>([]);
  const [standaloneCommunities, setStandaloneCommunities] = useState<StandaloneCommunityRead[]>([]);
  const [staff, setStaff] = useState<PlatformStaffRead[]>([]);
  const [supportRequests, setSupportRequests] = useState<SupportAccessRequestRead[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Scopes editor draft: staffUserId -> orgId[]
  const [scopeDrafts, setScopeDrafts] = useState<Record<string, string[]>>({});
  const [savingScopeUserId, setSavingScopeUserId] = useState<string | null>(null);
  const [enteringOrgId, setEnteringOrgId] = useState<string | null>(null);
  const [savingGateOrgId, setSavingGateOrgId] = useState<string | null>(null);
  const [maxDaysDrafts, setMaxDaysDrafts] = useState<Record<string, number>>({});
  const [managingPropsOrg, setManagingPropsOrg] = useState<PlatformOrganizationRead | null>(null);

  // Modals
  const [onboardOpen, setOnboardOpen] = useState(false);
  const [addStandaloneOpen, setAddStandaloneOpen] = useState(false);
  const [assigningCommunity, setAssigningCommunity] = useState<StandaloneCommunityRead | null>(null);
  const [addEmployeeOpen, setAddEmployeeOpen] = useState(false);
  const [soxModalOrg, setSoxModalOrg] = useState<PlatformOrganizationRead | null>(null);
  const [orgSearch, setOrgSearch] = useState('');
  const [communitySearch, setCommunitySearch] = useState('');
  const [orgFilter, setOrgFilter] = useState<OrgFilter>('all');
  const [orgPage, setOrgPage] = useState(1);

  const filteredStandaloneCommunities = useMemo(() => {
    const q = communitySearch.trim().toLowerCase();
    if (!q) return standaloneCommunities;
    return standaloneCommunities.filter((c) => {
      const hay = `${c.name} ${c.fac_code ?? ''} ${c.property_type} ${c.city ?? ''} ${c.state ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [standaloneCommunities, communitySearch]);

  const filteredOrgs = useMemo(() => {
    const q = orgSearch.trim().toLowerCase();
    return orgs.filter((o) => {
      if (orgFilter === 'sox_locked') {
        if (!(o.sox_access_gate_enabled && !o.has_active_support_access)) return false;
      } else if (orgFilter !== 'all') {
        if ((o.org_type ?? 'senior_living') !== orgFilter) return false;
      }
      if (!q) return true;
      return (
        o.name.toLowerCase().includes(q) ||
        (o.legal_name ?? '').toLowerCase().includes(q) ||
        (o.account_number ?? '').toLowerCase().includes(q)
      );
    });
  }, [orgs, orgFilter, orgSearch]);

  const supportTickets = useMemo(
    () => tickets.filter((tk) => tk.targetModule === 'platform_support'),
    [tickets]
  );
  const openSupportCount = useMemo(
    () => supportTickets.filter((tk) => tk.status !== 'Resolved').length,
    [supportTickets]
  );

  const orgPageCount = Math.max(1, Math.ceil(filteredOrgs.length / ORG_PAGE_SIZE));
  const safeOrgPage = Math.min(orgPage, orgPageCount);
  const pagedOrgs = useMemo(
    () => filteredOrgs.slice((safeOrgPage - 1) * ORG_PAGE_SIZE, safeOrgPage * ORG_PAGE_SIZE),
    [filteredOrgs, safeOrgPage]
  );

  const orgTypeLabel = (orgType: string | undefined): string => {
    if (orgType === 'property_management') return t.platformHud.orgTypePropertyMgmt;
    if (orgType === 'ltc_pharmacy') return t.platformHud.orgTypeLtcPharmacy;
    return t.platformHud.orgTypeSeniorLiving;
  };

  const loadAll = useCallback(async () => {
    if (!isPlatformStaff) return;
    setLoading(true);
    setError(null);
    try {
      const ctx = getApiClientContext();

      // Load orgs and support requests independently so one failure
      // doesn't block the other, and surface the real error message.
      let orgsRes: Awaited<ReturnType<typeof fetchPlatformOrganizations>> | null = null;
      let reqRes: Awaited<ReturnType<typeof fetchSupportAccessRequests>> | null = null;
      let orgsErr: string | null = null;
      let reqErr: string | null = null;

      try {
        orgsRes = await fetchPlatformOrganizations(ctx);
      } catch (e) {
        orgsErr = formatFriendlyApiError(e, 'Failed to load organizations.');
      }
      try {
        reqRes = await fetchSupportAccessRequests(ctx);
      } catch (e) {
        reqErr = formatFriendlyApiError(e, 'Failed to load support requests.');
      }

      if (orgsErr) {
        setError(orgsErr);
      } else if (reqErr) {
        setError(reqErr);
      } else if (orgsRes && reqRes) {
        const corpOnly = orgsRes.data.filter((o) => o.is_corporation !== false);
        setOrgs(corpOnly);
        const dayDrafts: Record<string, number> = {};
        for (const o of corpOnly) {
          dayDrafts[o.id] = o.sox_max_grant_days ?? 180;
        }
        setMaxDaysDrafts(dayDrafts);
        setSupportRequests(reqRes.data);
      }

      try {
        const commRes = await fetchPlatformCommunities(ctx, 'standalone');
        setStandaloneCommunities(commRes.data);
      } catch (e) {
        console.warn('Failed to load standalone communities:', formatFriendlyApiError(e));
      }

      try {
        await refreshTickets();
      } catch (e) {
        console.warn('Failed to load support cases:', formatFriendlyApiError(e));
      }

      if (isPlatformSuperAdmin) {
        try {
          const staffRes = await fetchPlatformStaff(ctx);
          setStaff(staffRes.data);
          const drafts: Record<string, string[]> = {};
          for (const s of staffRes.data) {
            drafts[s.id] = [...s.scopes];
          }
          setScopeDrafts(drafts);
        } catch (e) {
          // Non-fatal: staff list is supplementary
          console.warn('Failed to load platform staff:', formatFriendlyApiError(e));
        }
      }
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to load platform console data.'));
    } finally {
      setLoading(false);
    }
  }, [getApiClientContext, isPlatformStaff, isPlatformSuperAdmin, refreshTickets]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  if (!isPlatformStaff) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-8 text-center space-y-3">
          <ShieldAlert className="mx-auto h-8 w-8 text-amber-300" />
          <h2 className="font-serif text-2xl text-[var(--text-primary)]">
            {t.platformHud.restrictedTitle}
          </h2>
          <p className="text-xs text-slate-400">{t.platformHud.restrictedDesc}</p>
        </div>
      </div>
    );
  }

  const handleEnterOrg = async (org: PlatformOrganizationRead) => {
    if (org.sox_access_gate_enabled && !org.has_active_support_access) {
      setSoxModalOrg(org);
      return;
    }
    setEnteringOrgId(org.id);
    setError(null);
    try {
      const res = await enterPlatformOrganization(org.id, getApiClientContext());
      await applyEnteredOrgSession(res.data, org.name);
      await refreshAssignedProperties();
      const noFacility = res.data.has_active_facility === false || !res.data.facility_id;
      pushToast({
        title: `${t.platformHud.enteredOrgToast}: ${org.name}`,
        detail: noFacility
          ? `${res.data.role} · No facilities yet — add this organization's first property in Admin & Security.`
          : `${res.data.role} · Audited SOX session`,
        tone: noFacility ? 'amber' : 'matcha',
      });
      setActiveWorkspace(noFacility ? 'admin' : 'today');
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to enter organization context.'));
    } finally {
      setEnteringOrgId(null);
    }
  };

  const handleEnterStandaloneCommunity = async (comm: StandaloneCommunityRead) => {
    setEnteringOrgId(comm.org_id);
    setError(null);
    try {
      const res = await enterPlatformOrganization(comm.org_id, getApiClientContext());
      await applyEnteredOrgSession(res.data, comm.name);
      await refreshAssignedProperties();
      pushToast({
        title: `Entered Community: ${comm.name}`,
        detail: `${comm.fac_code ?? 'FAC ID'} · Standalone Community`,
        tone: 'matcha',
      });
      setActiveWorkspace('today');
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to enter community context.'));
    } finally {
      setEnteringOrgId(null);
    }
  };

  const handleUpdateOrgSoxGate = async (
    org: PlatformOrganizationRead,
    enabled: boolean,
    maxDays: number
  ) => {
    const clampedDays = Math.min(180, Math.max(1, Math.round(maxDays) || 180));
    setSavingGateOrgId(org.id);
    setError(null);
    try {
      const res = await patchOrganizationSoxGate(
        org.id,
        { sox_access_gate_enabled: enabled, sox_max_grant_days: clampedDays },
        getApiClientContext()
      );
      setOrgs((prev) =>
        prev.map((o) =>
          o.id === org.id
            ? {
                ...o,
                sox_access_gate_enabled: res.data.sox_access_gate_enabled,
                sox_max_grant_days: res.data.sox_max_grant_days,
              }
            : o
        )
      );
      setMaxDaysDrafts((prev) => ({ ...prev, [org.id]: res.data.sox_max_grant_days }));
      void refreshPlatformOrganizations();
      pushToast({
        title: t.platformHud.soxGateUpdatedToast,
        detail: `${org.name} · ${
          res.data.sox_access_gate_enabled
            ? `${t.platformHud.soxGateOnShort} (${res.data.sox_max_grant_days}d)`
            : t.platformHud.soxGateOffShort
        }`,
        tone: 'matcha',
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to update SOX Support Access Gate.'));
    } finally {
      setSavingGateOrgId(null);
    }
  };

  const toggleStaffScope = (userId: string, orgId: string) => {
    setScopeDrafts((prev) => {
      const curr = prev[userId] ?? [];
      const next = curr.includes(orgId) ? curr.filter((id) => id !== orgId) : [...curr, orgId];
      return { ...prev, [userId]: next };
    });
  };

  const handleSaveScopes = async (member: PlatformStaffRead) => {
    const nextScopes = scopeDrafts[member.id] ?? member.scopes;
    setSavingScopeUserId(member.id);
    try {
      const res = await updatePlatformStaffScopes(member.id, nextScopes, getApiClientContext());
      setStaff((prev) => prev.map((s) => (s.id === member.id ? res.data : s)));
      pushToast({
        title: t.platformHud.scopesSavedToast,
        detail: `${member.full_name} · ${nextScopes.length} ${t.platformHud.orgsCountSuffix}`,
        tone: 'matcha',
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to update staff corporation scopes.'));
    } finally {
      setSavingScopeUserId(null);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-6 p-5 sm:p-6">
      {/* Calm Zen Platform Header */}
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-5">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-amber-300">
            <Globe2 className="h-3.5 w-3.5" />
            <span>core_platform · {platformRole ?? 'platform_staff'}</span>
          </div>
          <h1 className="font-serif text-3xl text-[var(--text-primary)]">
            {t.platformHud.title}
          </h1>
          <p className="text-xs text-slate-400">{t.platformHud.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex rounded-xl border border-white/10 bg-[var(--bg-card)] p-1 text-xs">
            <button
              type="button"
              onClick={() => setActiveTab('orgs')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-medium transition cursor-pointer ${
                activeTab === 'orgs'
                  ? 'bg-indigo-500 text-white'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <Building2 className="h-3.5 w-3.5" />
              {t.platformHud.tabCustomerCorps}
              <span className="rounded bg-white/10 px-1.5 py-px font-mono text-[10px]">
                {orgs.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('communities')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-medium transition cursor-pointer ${
                activeTab === 'communities'
                  ? 'bg-indigo-500 text-white'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <Home className="h-3.5 w-3.5" />
              Independent Communities
              <span className="rounded bg-white/10 px-1.5 py-px font-mono text-[10px]">
                {standaloneCommunities.length}
              </span>
            </button>
            {isPlatformStaff && (
              <button
                type="button"
                onClick={() => setActiveTab('support')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-medium transition cursor-pointer ${
                  activeTab === 'support'
                    ? 'bg-indigo-500 text-white'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                Support Cases
                <span className="rounded bg-white/10 px-1.5 py-px font-mono text-[10px]">
                  {openSupportCount}
                </span>
              </button>
            )}
            {isPlatformSuperAdmin && (
              <button
                type="button"
                onClick={() => setActiveTab('team')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-medium transition cursor-pointer ${
                  activeTab === 'team'
                    ? 'bg-indigo-500 text-white'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                <Users className="h-3.5 w-3.5" />
                {t.platformHud.tabSymphonyTeam}
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            aria-label={t.common.refresh}
            className="rounded-xl border border-white/10 bg-[var(--bg-card)] p-2 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          {isPlatformSuperAdmin && activeTab === 'orgs' && (
            <button
              type="button"
              onClick={() => setOnboardOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-400 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Create Corporation
            </button>
          )}

          {isPlatformStaff && activeTab === 'communities' && (
            <button
              type="button"
              onClick={() => setAddStandaloneOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Standalone Community
            </button>
          )}

          {isPlatformStaff && activeTab === 'support' && (
            <button
              type="button"
              onClick={() => openTicketModal({ defaultModule: 'platform_support' })}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-400 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              New Support Case
            </button>
          )}

          {isPlatformSuperAdmin && activeTab === 'team' && (
            <button
              type="button"
              onClick={() => setAddEmployeeOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-400 cursor-pointer"
            >
              <UserPlus className="h-3.5 w-3.5" />
              {t.platformHud.addEmployeeBtn}
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* TAB 1: Customer Organizations — compact searchable table */}
      {activeTab === 'orgs' && (
        <div className="space-y-4">
          <p className="max-w-3xl text-xs leading-relaxed text-slate-400">
            {t.medPass.platformTierZeroCopy}
          </p>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-[240px] max-w-sm flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={orgSearch}
                onChange={(e) => {
                  setOrgSearch(e.target.value);
                  setOrgPage(1);
                }}
                placeholder={t.medPass.orgSearchPlaceholder}
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: t.medPass.orgFilterAll },
                  { id: 'senior_living', label: t.medPass.orgFilterSeniorLiving },
                  { id: 'property_management', label: t.medPass.orgFilterPropertyMgmt },
                  { id: 'ltc_pharmacy', label: t.medPass.orgFilterLtcPharmacy },
                  { id: 'sox_locked', label: t.medPass.orgFilterSoxLocked },
                ] as Array<{ id: OrgFilter; label: string }>
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => {
                    setOrgFilter(pill.id);
                    setOrgPage(1);
                  }}
                  aria-pressed={orgFilter === pill.id}
                  className={`rounded-full border px-3 py-1 text-[11px] font-medium transition cursor-pointer ${
                    orgFilter === pill.id
                      ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-100'
                      : 'border-white/10 bg-white/[0.02] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-white/10 bg-[var(--bg-card)]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[10.5px] uppercase tracking-wider text-slate-500">
                  <th className="px-4 py-3 font-medium">{t.medPass.colOrganization}</th>
                  <th className="px-4 py-3 font-medium">{t.medPass.colAccount}</th>
                  <th className="px-4 py-3 font-medium">{t.medPass.colType}</th>
                  <th className="px-4 py-3 font-medium">{t.medPass.colSoxGate}</th>
                  <th className="px-4 py-3 text-right font-medium">{t.medPass.colAction}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {pagedOrgs.map((org) => {
                  const isGated = Boolean(org.sox_access_gate_enabled);
                  const isUnlocked = isGated && Boolean(org.has_active_support_access);
                  const isLocked = isGated && !org.has_active_support_access;
                  const remainingStr = isUnlocked
                    ? formatRemainingWindow(org.active_grant_expires_at)
                    : '';
                  const pendingReq = supportRequests.find(
                    (r) =>
                      r.target_org_id === org.id &&
                      r.status === 'pending' &&
                      (!profile?.id || r.platform_user_id === profile.id)
                  );
                  const draftMaxDays = maxDaysDrafts[org.id] ?? org.sox_max_grant_days ?? 180;

                  return (
                    <tr key={org.id} className="align-middle hover:bg-white/[0.02]">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-medium text-slate-100">{org.name}</span>
                          {!org.is_active && (
                            <span className="rounded-full bg-slate-700/60 px-2 py-0.5 text-[10px] text-slate-400">
                              {t.common.inactive}
                            </span>
                          )}
                        </div>
                        {org.legal_name && org.legal_name !== org.name && (
                          <div className="truncate text-[11px] text-slate-500">{org.legal_name}</div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(org.corp_code || org.account_number) && (
                            <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-slate-200">
                              {org.corp_code || org.account_number}
                            </span>
                          )}
                          <span className="rounded-md border border-emerald-400/20 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                            {org.facility_count ?? 0} FAC
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="rounded-md border border-indigo-400/20 bg-indigo-500/10 px-2 py-0.5 text-[10.5px] font-medium text-indigo-200">
                          {orgTypeLabel(org.org_type)}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          {isPlatformSuperAdmin ? (
                            <label className="inline-flex cursor-pointer items-center gap-1.5">
                              <input
                                type="checkbox"
                                disabled={savingGateOrgId === org.id}
                                checked={isGated}
                                onChange={(e) =>
                                  void handleUpdateOrgSoxGate(org, e.target.checked, draftMaxDays)
                                }
                                aria-label={t.platformHud.soxGateTitle}
                                className="h-3.5 w-3.5 accent-amber-500"
                              />
                              <span className="text-[11px] text-slate-400">
                                {isGated ? t.platformHud.soxGateOnShort : t.platformHud.soxGateOffShort}
                              </span>
                            </label>
                          ) : null}
                          {isPlatformSuperAdmin && isGated && (
                            <span className="inline-flex items-center gap-1">
                              <input
                                type="number"
                                min={1}
                                max={180}
                                value={draftMaxDays}
                                aria-label={t.platformHud.soxMaxGrantDaysLabel}
                                onChange={(e) =>
                                  setMaxDaysDrafts((prev) => ({
                                    ...prev,
                                    [org.id]: Math.min(180, Math.max(1, Number(e.target.value) || 1)),
                                  }))
                                }
                                className="w-14 rounded-lg border border-white/10 bg-[var(--bg-card)] px-1.5 py-0.5 font-mono text-[11px] text-slate-100 tabular-nums"
                              />
                              {draftMaxDays !== org.sox_max_grant_days && (
                                <button
                                  type="button"
                                  disabled={savingGateOrgId === org.id}
                                  onClick={() => void handleUpdateOrgSoxGate(org, isGated, draftMaxDays)}
                                  className="rounded-lg bg-indigo-500 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-indigo-400 cursor-pointer"
                                >
                                  {t.common.save}
                                </button>
                              )}
                            </span>
                          )}
                          {isLocked && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-amber-300">
                              <Lock className="h-3 w-3" />
                              {t.platformHud.soxLockedBadge}
                            </span>
                          )}
                          {isUnlocked && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-300">
                              <Unlock className="h-3 w-3" />
                              {t.platformHud.soxUnlockedBadge}
                              {remainingStr ? ` · ${remainingStr}` : ''}
                            </span>
                          )}
                          {isLocked && pendingReq && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-indigo-400/25 bg-indigo-500/10 px-2 py-0.5 text-[10.5px] text-indigo-200">
                              <Clock className="h-3 w-3" />
                              {t.platformHud.soxPendingBadge}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setManagingPropsOrg(org)}
                            className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-indigo-400/50 hover:text-indigo-200 cursor-pointer"
                            title="Manage Communities / Properties (FAC IDs)"
                          >
                            <Building2 className="h-3.5 w-3.5 text-emerald-300" />
                            Properties
                          </button>
                          {!isLocked ? (
                            <button
                              type="button"
                              disabled={enteringOrgId === org.id}
                              onClick={() => void handleEnterOrg(org)}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
                            >
                              <LogIn className="h-3.5 w-3.5" />
                              {enteringOrgId === org.id ? t.common.loading : t.platformHud.enterOrgBtn}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setSoxModalOrg(org)}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25 cursor-pointer"
                            >
                              <KeyRound className="h-3.5 w-3.5 text-amber-300" />
                              {t.platformHud.requestSoxAccessBtn}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {pagedOrgs.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-xs text-slate-500">
                      {t.medPass.noOrgsMatch}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span className="tabular-nums">
              {t.medPass.pageOfTemplate
                .replace('{page}', String(safeOrgPage))
                .replace('{pages}', String(orgPageCount))}{' '}
              · {filteredOrgs.length}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safeOrgPage <= 1}
                onClick={() => setOrgPage(safeOrgPage - 1)}
                className="rounded-lg border border-white/10 px-3 py-1 text-slate-300 hover:text-white disabled:opacity-40 cursor-pointer"
              >
                {t.medPass.prevPage}
              </button>
              <button
                type="button"
                disabled={safeOrgPage >= orgPageCount}
                onClick={() => setOrgPage(safeOrgPage + 1)}
                className="rounded-lg border border-white/10 px-3 py-1 text-slate-300 hover:text-white disabled:opacity-40 cursor-pointer"
              >
                {t.medPass.nextPage}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Independent Communities (Standalone FAC IDs without CORP ID) */}
      {activeTab === 'communities' && (
        <div className="space-y-4">
          <p className="max-w-3xl text-xs leading-relaxed text-slate-400">
            Standalone (&ldquo;mom &amp; pop&rdquo;) communities operate with their own isolated
            tenant security boundary and <span className="font-mono text-emerald-300">FAC ID</span>{' '}
            without requiring a parent Corporation (<span className="font-mono">CORP ID</span>). You
            can assign any independent community into a Customer Corporation at any time.
          </p>

          <div className="relative min-w-[240px] max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={communitySearch}
              onChange={(e) => setCommunitySearch(e.target.value)}
              placeholder="Search independent communities or FAC ID..."
              className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
            />
          </div>

          <div className="overflow-x-auto rounded-2xl border border-white/10 bg-[var(--bg-card)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/10 bg-white/[0.02] text-[10.5px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-4 py-3">Community</th>
                  <th className="px-4 py-3">FAC ID</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Location</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {filteredStandaloneCommunities.map((comm) => (
                  <tr key={comm.facility_id} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2 font-semibold text-slate-100">
                        <Home className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
                        <span>{comm.name}</span>
                      </div>
                      <div className="mt-0.5 text-[10.5px] text-slate-400">
                        Independent · No CORP ID
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded-md border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-200">
                        {comm.fac_code ?? 'FAC-PENDING'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-300 capitalize">
                      {comm.property_type.replace(/_/g, ' ')}
                    </td>
                    <td className="px-4 py-3 text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3 w-3 text-slate-500" />
                        {[comm.city, comm.state].filter(Boolean).join(', ') || '—'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setAssigningCommunity(comm)}
                          className="inline-flex items-center gap-1 rounded-xl border border-indigo-400/30 bg-indigo-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-200 transition hover:bg-indigo-500/20 cursor-pointer"
                        >
                          <Link2 className="h-3.5 w-3.5" />
                          Assign to Corp
                        </button>
                        <button
                          type="button"
                          disabled={enteringOrgId === comm.org_id}
                          onClick={() => void handleEnterStandaloneCommunity(comm)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
                        >
                          <LogIn className="h-3.5 w-3.5" />
                          {enteringOrgId === comm.org_id ? t.common.loading : 'Enter Community'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {filteredStandaloneCommunities.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-xs text-slate-500">
                      No independent communities found. Click{' '}
                      <strong>Add Standalone Community</strong> to create a standalone FAC ID.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: Platform Support Cases */}
      {activeTab === 'support' && isPlatformStaff && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-serif text-xl text-[var(--text-primary)]">Support Cases</h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Persistent platform_support cases from the universal + Ticket flow.
                </p>
              </div>
              <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-[11px] text-slate-300">
                {openSupportCount} open · {supportTickets.length} total
              </span>
            </div>
          </div>

          {supportTickets.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 bg-[var(--bg-card)] p-8 text-center text-xs text-slate-500">
              No support cases yet. Use <strong>New Support Case</strong> or the top-bar{' '}
              <strong>+ Ticket</strong> button.
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06] rounded-2xl border border-white/10 bg-[var(--bg-card)]">
              {supportTickets.map((tk) => (
                <div
                  key={tk.id}
                  className="flex flex-wrap items-start justify-between gap-3 px-4 py-3.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] font-semibold text-indigo-300">
                        {tk.id}
                      </span>
                      <span className="text-xs font-semibold text-slate-100">{tk.title}</span>
                      <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] text-slate-400">
                        {tk.priority}
                      </span>
                    </div>
                    <p className="mt-1 text-[11.5px] text-slate-400">{tk.description}</p>
                    <div className="mt-1 text-[10.5px] text-slate-500">
                      Raised by {tk.createdBy} at {tk.createdAt}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void advanceTicketStatus(tk.id)}
                    className={`shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                      tk.status === 'Resolved'
                        ? 'border-emerald-400/30 bg-emerald-500/15 text-emerald-300'
                        : tk.status === 'In Progress'
                          ? 'border-indigo-400/30 bg-indigo-500/15 text-indigo-300'
                          : 'border-amber-400/30 bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {tk.status}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: Symphony Team & Corp Scopes */}
      {activeTab === 'team' && isPlatformSuperAdmin && (
        <div className="space-y-4">
          {staff.map((member) => {
            const draftScopes = scopeDrafts[member.id] ?? member.scopes;
            const hasChanges =
              draftScopes.length !== member.scopes.length ||
              draftScopes.some((id) => !member.scopes.includes(id));

            return (
              <div
                key={member.id}
                className="rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-100">
                        {member.full_name}
                      </span>
                      <span className="rounded-full border border-indigo-400/25 bg-indigo-500/15 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                        {member.platform_role ?? 'platform_support'}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-xs text-slate-400">{member.email}</div>
                  </div>

                  {hasChanges && (
                    <button
                      type="button"
                      disabled={savingScopeUserId === member.id}
                      onClick={() => void handleSaveScopes(member)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
                    >
                      <Check className="h-3.5 w-3.5" />
                      {savingScopeUserId === member.id
                        ? t.common.loading
                        : t.platformHud.saveScopesBtn}
                    </button>
                  )}
                </div>

                <div>
                  <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    {t.platformHud.assignedCorpScopesLabel}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {orgs.map((org) => {
                      const checked = draftScopes.includes(org.id);
                      return (
                        <label
                          key={org.id}
                          className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs cursor-pointer transition ${
                            checked
                              ? 'border-indigo-400/50 bg-indigo-500/12 text-slate-100'
                              : 'border-white/10 bg-[var(--bg-input)]/60 text-slate-400 hover:border-white/20'
                          }`}
                        >
                          <span className="truncate font-medium">{org.name}</span>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleStaffScope(member.id, org.id)}
                            className="h-4 w-4 accent-indigo-500"
                          />
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal 1: Onboard Customer Corporation */}
      <OnboardCorporationModal
        open={onboardOpen}
        onClose={() => setOnboardOpen(false)}
        onCreated={(created) => {
          setOrgs((prev) => [created, ...prev]);
          void refreshPlatformOrganizations();
        }}
      />

      {/* Modal 1B: Add Standalone ("Mom & Pop") Community */}
      <AddStandaloneCommunityModal
        open={addStandaloneOpen}
        onClose={() => setAddStandaloneOpen(false)}
        onCreated={(created) => {
          setStandaloneCommunities((prev) => [...prev, created]);
          void refreshStandaloneCommunities();
        }}
      />

      {/* Modal 1C: Assign Standalone Community (FAC ID) to a Corporation (CORP ID) */}
      <AssignToCorpModal
        community={assigningCommunity}
        corporations={orgs}
        onClose={() => setAssigningCommunity(null)}
        onAssigned={(facilityId, targetCorpId) => {
          setStandaloneCommunities((prev) => prev.filter((c) => c.facility_id !== facilityId));
          setOrgs((prev) =>
            prev.map((o) =>
              o.id === targetCorpId ? { ...o, facility_count: (o.facility_count ?? 0) + 1 } : o
            )
          );
          void refreshPlatformOrganizations();
          void refreshStandaloneCommunities();
        }}
      />

      {/* Modal 2: Create Symphony Platform Employee */}
      <AddPlatformEmployeeModal
        open={addEmployeeOpen}
        orgs={orgs}
        onClose={() => setAddEmployeeOpen(false)}
        onCreated={(created) => {
          setStaff((prev) => [...prev, created]);
          setScopeDrafts((prev) => ({ ...prev, [created.id]: [...created.scopes] }));
        }}
      />

      {/* Modal 3: Portaled Request SOX Support Access */}
      <RequestSoxAccessModal
        org={soxModalOrg}
        onClose={() => setSoxModalOrg(null)}
        onSubmitted={(req) => {
          setSupportRequests((prev) => [req, ...prev]);
          void refreshPlatformOrganizations();
        }}
      />

      {/* Modal 4: Manage Communities & Properties (FAC IDs) for a Corporation */}
      {managingPropsOrg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="max-h-[88vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-white/10 bg-[var(--bg-input)] p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-emerald-300" />
                <span className="text-sm font-semibold text-slate-100">
                  Manage Properties — {managingPropsOrg.name}
                </span>
                <span className="rounded bg-white/[0.06] px-2 py-0.5 font-mono text-[10.5px] text-indigo-200">
                  {managingPropsOrg.corp_code || managingPropsOrg.account_number}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setManagingPropsOrg(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <CommunitiesPropertiesTab
              orgId={managingPropsOrg.id}
              orgName={managingPropsOrg.name}
              corpCode={managingPropsOrg.corp_code || managingPropsOrg.account_number}
              onFacilityCreated={() => {
                setOrgs((prev) =>
                  prev.map((o) =>
                    o.id === managingPropsOrg.id
                      ? { ...o, facility_count: (o.facility_count ?? 0) + 1 }
                      : o
                  )
                );
                void refreshPlatformOrganizations();
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// Onboard Customer Corporation Modal (with live Address Autocomplete)
// ============================================================================

const OnboardCorporationModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onCreated: (org: PlatformOrganizationRead) => void;
}> = ({ open, onClose, onCreated }) => {
  const { getApiClientContext, pushToast, t } = useSymphony();

  const [orgName, setOrgName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [orgType, setOrgType] = useState<OrgType>('senior_living');
  const [includeInitialProperty, setIncludeInitialProperty] = useState(false);
  const [includeInitialAdmin, setIncludeInitialAdmin] = useState(false);
  const [propertyName, setPropertyName] = useState('');
  const [propertyType, setPropertyType] = useState<PropertyType>('assisted_living');
  const [addressLine1, setAddressLine1] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('ID');
  const [zipCode, setZipCode] = useState('');
  const [timezone, setTimezone] = useState('America/Denver');

  const [adminFullName, setAdminFullName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminPin, setAdminPin] = useState('2026');

  const [suggestions, setSuggestions] = useState<AddressSuggestion[]>([]);
  const [loadingAddr, setLoadingAddr] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const skipNextAddrRef = useRef(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (skipNextAddrRef.current) {
      skipNextAddrRef.current = false;
      return;
    }
    const q = addressLine1.trim();
    if (q.length < 3) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    let cancelled = false;
    setLoadingAddr(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetchAddressAutocomplete(q, getApiClientContext());
        if (!cancelled) {
          setSuggestions(res);
          setShowSuggestions(res.length > 0);
        }
      } catch {
        if (!cancelled) setSuggestions([]);
      } finally {
        if (!cancelled) setLoadingAddr(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [addressLine1, open, getApiClientContext]);

  if (!open) return null;

  const handleSelectAddress = (s: AddressSuggestion) => {
    skipNextAddrRef.current = true;
    setAddressLine1(s.address_line1 || s.label);
    if (s.city) setCity(s.city);
    if (s.state) setState(toStateCode(s.state));
    if (s.postal_code) setZipCode(s.postal_code);
    if (s.timezone) setTimezone(s.timezone);
    setShowSuggestions(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orgName.trim()) {
      return;
    }
    if (includeInitialProperty && !propertyName.trim()) {
      return;
    }
    if (includeInitialAdmin && (!adminEmail.trim() || !adminPassword.trim())) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await createPlatformOrganization(
        {
          name: orgName.trim(),
          legal_name: legalName.trim() || orgName.trim(),
          org_type: orgType,
          ...(includeInitialProperty && propertyName.trim()
            ? {
                property_name: propertyName.trim(),
                property_type: propertyType,
                address_line1: addressLine1.trim() || null,
                city: city.trim() || null,
                state: state.trim().toUpperCase() || null,
                zip_code: zipCode.trim() || null,
                timezone,
              }
            : { timezone }),
          ...(includeInitialAdmin && adminEmail.trim() && adminPassword
            ? {
                admin_full_name: adminFullName.trim() || 'Corporate Administrator',
                admin_email: adminEmail.trim(),
                admin_password: adminPassword,
                admin_pin: adminPin.trim() || '2026',
              }
            : {}),
        },
        getApiClientContext()
      );
      pushToast({
        title: `${t.platformHud.corpCreatedToast}: ${res.data.name}`,
        detail: `${res.data.corp_code ?? 'CORP ID assigned'}${
          includeInitialProperty && propertyName.trim()
            ? ` · ${propertyName.trim()}`
            : ' · 0 communities (add or attach anytime)'
        }`,
        tone: 'matcha',
      });
      onCreated(res.data);
      setOrgName('');
      setLegalName('');
      setPropertyName('');
      setAddressLine1('');
      setCity('');
      setZipCode('');
      setAdminFullName('');
      setAdminEmail('');
      setAdminPassword('');
      setIncludeInitialProperty(false);
      setIncludeInitialAdmin(false);
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to create customer corporation.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/10 bg-[var(--bg-card)] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-2xl text-slate-50">Create Customer Corporation</h2>
            <p className="text-xs text-slate-400">
              Creates a parent Corporation (auto-generates CORP ID). Initial community and Corporate Admin are optional — you can add or assign communities later.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        {/* Section 1: Corporation */}
        <div className="space-y-3 rounded-xl border border-white/10 bg-[var(--bg-input)]/60 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
            1. {t.platformHud.corpDetailsSection}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs text-slate-300">
                {t.platformHud.orgNameLabel}
              </label>
              <input
                type="text"
                required
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                placeholder="e.g., Cascade Senior Living"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-300">
                {t.platformHud.legalNameLabel}
              </label>
              <input
                type="text"
                value={legalName}
                onChange={(e) => setLegalName(e.target.value)}
                placeholder="Cascade Senior Living, LLC"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-300">
                {t.platformHud.orgTypeLabel}
              </label>
              <select
                value={orgType}
                onChange={(e) => {
                  const next = e.target.value as OrgType;
                  setOrgType(next);
                  if (next === 'property_management') {
                    setPropertyType('multifamily');
                  } else {
                    setPropertyType('assisted_living');
                  }
                }}
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
              >
                <option value="senior_living">{t.platformHud.orgTypeSeniorLiving}</option>
                <option value="property_management">{t.platformHud.orgTypePropertyMgmt}</option>
                <option value="ltc_pharmacy">{t.platformHud.orgTypeLtcPharmacy}</option>
              </select>
            </div>
          </div>
        </div>

        {/* Section 2: Optional Initial Property + Address Autocomplete */}
        <div className="space-y-3 rounded-xl border border-white/10 bg-[var(--bg-input)]/60 p-4">
          <label className="flex items-center justify-between gap-2 cursor-pointer">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
              2. {t.platformHud.initialPropertySection} (Optional)
            </span>
            <span className="inline-flex items-center gap-2 text-[11px] text-slate-400">
              <input
                type="checkbox"
                checked={includeInitialProperty}
                onChange={(e) => setIncludeInitialProperty(e.target.checked)}
                className="h-3.5 w-3.5 accent-indigo-500"
              />
              Add initial community now
            </span>
          </label>
          {includeInitialProperty && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t.censusHud.propertyNameLabel}
                  </label>
                  <input
                    type="text"
                    required={includeInitialProperty}
                    value={propertyName}
                    onChange={(e) => setPropertyName(e.target.value)}
                    placeholder="e.g., Cascade Gardens Boise"
                    className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t.censusHud.propertyTypeLabel}
                  </label>
                  <select
                    value={propertyType}
                    onChange={(e) => setPropertyType(e.target.value as PropertyType)}
                    className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
                  >
                    {PROPERTY_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="relative">
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs text-slate-300">{t.censusHud.streetAddressLabel}</label>
                  {loadingAddr && (
                    <span className="inline-flex items-center gap-1 text-[10.5px] text-slate-400">
                      <Loader2 className="h-3 w-3 animate-spin text-indigo-300" />
                      {t.censusHud.searchingAddresses}
                    </span>
                  )}
                </div>
                <div className="relative">
                  <MapPin className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
                  <input
                    type="text"
                    value={addressLine1}
                    onChange={(e) => setAddressLine1(e.target.value)}
                    onBlur={() => window.setTimeout(() => setShowSuggestions(false), 150)}
                    placeholder={t.censusHud.streetAddressPlaceholder}
                    autoComplete="off"
                    className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] py-2 pl-9 pr-3 text-xs text-slate-100"
                  />
                </div>
                {showSuggestions && suggestions.length > 0 && (
                  <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-44 overflow-y-auto rounded-xl border border-white/10 bg-[var(--bg-input)] p-1 shadow-2xl">
                    {suggestions.map((s, idx) => (
                      <button
                        key={`${s.label}-${idx}`}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectAddress(s);
                        }}
                        className="flex w-full items-start gap-2 rounded-lg px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-indigo-500/15 cursor-pointer"
                      >
                        <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-300" />
                        <span className="truncate">{s.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-12 gap-2.5">
                <div className="col-span-5">
                  <label className="mb-1 block text-xs text-slate-300">{t.censusHud.cityLabel}</label>
                  <input
                    type="text"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
                  />
                </div>
                <div className="col-span-3">
                  <label className="mb-1 block text-xs text-slate-300">{t.censusHud.stateLabel}</label>
                  <input
                    type="text"
                    maxLength={2}
                    value={state}
                    onChange={(e) => setState(e.target.value.toUpperCase())}
                    className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs uppercase text-slate-100"
                  />
                </div>
                <div className="col-span-4">
                  <label className="mb-1 block text-xs text-slate-300">
                    {t.censusHud.postalCodeLabel}
                  </label>
                  <input
                    type="text"
                    value={zipCode}
                    onChange={(e) => setZipCode(e.target.value)}
                    className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-slate-100"
                  />
                </div>
              </div>
            </>
          )}
        </div>

        {/* Section 3: Optional Initial Corporate Admin */}
        <div className="space-y-3 rounded-xl border border-white/10 bg-[var(--bg-input)]/60 p-4">
          <label className="flex items-center justify-between gap-2 cursor-pointer">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
              3. {t.platformHud.initialAdminSection} (Optional)
            </span>
            <span className="inline-flex items-center gap-2 text-[11px] text-slate-400">
              <input
                type="checkbox"
                checked={includeInitialAdmin}
                onChange={(e) => setIncludeInitialAdmin(e.target.checked)}
                className="h-3.5 w-3.5 accent-indigo-500"
              />
              Create Corporate Admin now
            </span>
          </label>
          {includeInitialAdmin && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t.platformHud.adminFullNameLabel}
                </label>
                <input
                  type="text"
                  required={includeInitialAdmin}
                  value={adminFullName}
                  onChange={(e) => setAdminFullName(e.target.value)}
                  placeholder="Jordan Ellis"
                  className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t.authLive.emailLabel}
                </label>
                <input
                  type="email"
                  required={includeInitialAdmin}
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                  placeholder="admin@cascade-care.test"
                  className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t.authLive.passwordLabel}
                </label>
                <input
                  type="password"
                  required={includeInitialAdmin}
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder="Min 10 chars · Mixed + Symbol"
                  className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t.adminHub.newShiftPinLabel}
                </label>
                <input
                  type="text"
                  value={adminPin}
                  onChange={(e) => setAdminPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-slate-100"
                />
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-xl bg-indigo-500 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : 'Create Corporation'}
          </button>
        </div>
      </form>
    </div>
  );
};

// ============================================================================
// Add Internal Symphony Employee Modal
// ============================================================================

const AddPlatformEmployeeModal: React.FC<{
  open: boolean;
  orgs: PlatformOrganizationRead[];
  onClose: () => void;
  onCreated: (staff: PlatformStaffRead) => void;
}> = ({ open, orgs, onClose, onCreated }) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<PlatformRoleType>('platform_support');
  const [scopeOrgIds, setScopeOrgIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const toggleOrg = (id: string) => {
    setScopeOrgIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim() || !email.trim() || !password.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await createPlatformStaff(
        {
          full_name: fullName.trim(),
          email: email.trim(),
          password,
          platform_role: role,
          scope_org_ids: scopeOrgIds,
        },
        getApiClientContext()
      );
      pushToast({
        title: `${t.platformHud.employeeCreatedToast}: ${res.data.full_name}`,
        detail: `${res.data.platform_role} · ${res.data.scopes.length} ${t.platformHud.orgsCountSuffix}`,
        tone: 'matcha',
      });
      onCreated(res.data);
      setFullName('');
      setEmail('');
      setPassword('');
      setScopeOrgIds([]);
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to create Symphony employee.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-lg rounded-2xl border border-white/10 bg-[var(--bg-card)] p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-xl text-slate-50">{t.platformHud.addEmployeeBtn}</h2>
            <p className="text-xs text-slate-400">{t.platformHud.addEmployeeSubtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs text-slate-300">
              {t.platformHud.adminFullNameLabel}
            </label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Alex Rivera"
              className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-slate-300">{t.authLive.emailLabel}</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="alex@symphony.io"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-300">
                {t.authLive.passwordLabel}
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-300">
              {t.platformHud.platformRoleLabel}
            </label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as PlatformRoleType)}
              className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
            >
              <option value="platform_support">platform_support (SOX Approval Required)</option>
              <option value="platform_impl">platform_impl (Implementation Engineer)</option>
              <option value="platform_super_admin">platform_super_admin (Full Platform Control)</option>
            </select>
          </div>

          <div>
            <div className="mb-1.5 text-xs text-slate-300">
              {t.platformHud.assignedCorpScopesLabel}
            </div>
            <div className="max-h-36 space-y-1.5 overflow-y-auto">
              {orgs.map((org) => (
                <label
                  key={org.id}
                  className="flex items-center justify-between rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-200 cursor-pointer"
                >
                  <span className="truncate">{org.name}</span>
                  <input
                    type="checkbox"
                    checked={scopeOrgIds.includes(org.id)}
                    onChange={() => toggleOrg(org.id)}
                    className="h-4 w-4 accent-indigo-500"
                  />
                </label>
              ))}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-xl bg-indigo-500 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : t.platformHud.addEmployeeBtn}
          </button>
        </div>
      </form>
    </div>
  );
};


// ============================================================================
// Add Standalone ("Mom & Pop") Community Modal (FAC ID without CORP ID)
// ============================================================================

const AddStandaloneCommunityModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onCreated: (community: StandaloneCommunityRead) => void;
}> = ({ open, onClose, onCreated }) => {
  const { getApiClientContext, pushToast, t } = useSymphony();

  const [name, setName] = useState('');
  const [propertyType, setPropertyType] = useState<PropertyType>('assisted_living');
  const [addressLine1, setAddressLine1] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('ID');
  const [zipCode, setZipCode] = useState('');
  const timezone = 'America/Denver';

  const [includeAdmin, setIncludeAdmin] = useState(false);
  const [adminFullName, setAdminFullName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (includeAdmin && (!adminEmail.trim() || !adminPassword.trim())) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await createStandaloneCommunity(
        {
          name: name.trim(),
          property_type: propertyType,
          address_line1: addressLine1.trim() || null,
          city: city.trim() || null,
          state: state.trim().toUpperCase() || null,
          zip_code: zipCode.trim() || null,
          timezone,
          ...(includeAdmin && adminEmail.trim() && adminPassword
            ? {
                admin_full_name: adminFullName.trim() || 'Community Administrator',
                admin_email: adminEmail.trim(),
                admin_password: adminPassword,
              }
            : {}),
        },
        getApiClientContext()
      );
      pushToast({
        title: `Created Independent Community: ${res.data.name}`,
        detail: `${res.data.fac_code ?? 'FAC ID assigned'} · Standalone (no CORP ID required)`,
        tone: 'matcha',
      });
      onCreated(res.data);
      setName('');
      setAddressLine1('');
      setCity('');
      setZipCode('');
      setAdminFullName('');
      setAdminEmail('');
      setAdminPassword('');
      setIncludeAdmin(false);
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to create standalone community.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/10 bg-[var(--bg-card)] p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-xl text-slate-50">Add Standalone Community</h2>
            <p className="text-xs text-slate-400">
              Creates an independent community with an auto-generated FAC ID (no CORP ID required).
              Modules and EHR/HL7 integrations are managed in Admin &amp; Security → Modules &amp; Integrations.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div className="space-y-3 rounded-xl border border-white/10 bg-[var(--bg-input)]/60 p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-slate-300">Community Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Maple Grove Assisted Living"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-300">Property Type</label>
              <select
                value={propertyType}
                onChange={(e) => setPropertyType(e.target.value as PropertyType)}
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
              >
                {PROPERTY_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-300">Street Address</label>
            <input
              type="text"
              value={addressLine1}
              onChange={(e) => setAddressLine1(e.target.value)}
              placeholder="420 Cedar Lane"
              className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
            />
          </div>

          <div className="grid grid-cols-12 gap-2.5">
            <div className="col-span-5">
              <label className="mb-1 block text-xs text-slate-300">City</label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="Boise"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div className="col-span-3">
              <label className="mb-1 block text-xs text-slate-300">State</label>
              <input
                type="text"
                maxLength={2}
                value={state}
                onChange={(e) => setState(e.target.value.toUpperCase())}
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs uppercase text-slate-100"
              />
            </div>
            <div className="col-span-4">
              <label className="mb-1 block text-xs text-slate-300">ZIP Code</label>
              <input
                type="text"
                value={zipCode}
                onChange={(e) => setZipCode(e.target.value)}
                placeholder="83702"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-slate-100"
              />
            </div>
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-white/10 bg-[var(--bg-input)]/60 p-4">
          <label className="flex items-center justify-between gap-2 cursor-pointer">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
              Initial Community Admin (Optional)
            </span>
            <span className="inline-flex items-center gap-2 text-[11px] text-slate-400">
              <input
                type="checkbox"
                checked={includeAdmin}
                onChange={(e) => setIncludeAdmin(e.target.checked)}
                className="h-3.5 w-3.5 accent-emerald-500"
              />
              Create Community Admin now
            </span>
          </label>
          {includeAdmin && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs text-slate-300">Full Name</label>
                <input
                  type="text"
                  required={includeAdmin}
                  value={adminFullName}
                  onChange={(e) => setAdminFullName(e.target.value)}
                  placeholder="Sam Taylor"
                  className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">Email</label>
                <input
                  type="email"
                  required={includeAdmin}
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                  placeholder="admin@maplegrove.test"
                  className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">Password</label>
                <input
                  type="password"
                  required={includeAdmin}
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder="Min 10 chars · Mixed + Symbol"
                  className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs text-slate-100"
                />
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-xl bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : 'Create Standalone Community'}
          </button>
        </div>
      </form>
    </div>
  );
};

// ============================================================================
// Assign Standalone Community (FAC ID) to a Customer Corporation (CORP ID)
// ============================================================================

const AssignToCorpModal: React.FC<{
  community: StandaloneCommunityRead | null;
  corporations: PlatformOrganizationRead[];
  onClose: () => void;
  onAssigned: (facilityId: string, targetCorpId: string) => void;
}> = ({ community, corporations, onClose, onAssigned }) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [selectedCorpId, setSelectedCorpId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (community) {
      setSelectedCorpId(corporations[0]?.id ?? '');
      setError(null);
    }
  }, [community, corporations]);

  if (!community) return null;

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCorpId) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await assignFacilityToCorp(
        community.facility_id,
        { corp_id: selectedCorpId },
        getApiClientContext()
      );
      pushToast({
        title: `Assigned ${community.name} to ${res.data.target_corp_name}`,
        detail: `${res.data.fac_code ?? 'FAC ID'} → ${res.data.corp_code ?? 'CORP ID'} · Audit entry recorded`,
        tone: 'matcha',
      });
      onAssigned(community.facility_id, res.data.org_id);
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to assign community to corporation.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleAssign(e)}
        className="w-full max-w-md rounded-2xl border border-white/10 bg-[var(--bg-card)] p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-xl text-slate-50">Assign Community to Corporation</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Move <strong className="text-slate-200">{community.name}</strong> (
              <span className="font-mono text-emerald-300">{community.fac_code}</span>) under a
              parent Customer Corporation. All residents, eMAR orders, and staff re-parent cleanly
              while preserving the immutable audit ledger.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        <div>
          <label className="mb-1.5 block text-xs font-medium text-slate-300">
            Target Customer Corporation (CORP ID)
          </label>
          {corporations.length === 0 ? (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
              No active Customer Corporations exist yet. Create a Corporation first, then assign this
              community.
            </div>
          ) : (
            <select
              value={selectedCorpId}
              onChange={(e) => setSelectedCorpId(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2.5 text-xs text-slate-100"
            >
              {corporations.map((corp) => (
                <option key={corp.id} value={corp.id}>
                  {corp.name} ({corp.corp_code || corp.account_number})
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting || !selectedCorpId || corporations.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Link2 className="h-3.5 w-3.5" />}
            Assign to Corp
          </button>
        </div>
      </form>
    </div>
  );
};
