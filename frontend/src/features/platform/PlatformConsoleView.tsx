import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Check,
  Clock,
  Globe2,
  KeyRound,
  Loader2,
  LogIn,
  MapPin,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  createPlatformOrganization,
  createPlatformStaff,
  createSupportAccessRequest,
  enterPlatformOrganization,
  fetchAddressAutocomplete,
  fetchPlatformOrganizations,
  fetchPlatformStaff,
  fetchSupportAccessRequests,
  formatFriendlyApiError,
  updatePlatformStaffScopes,
  type AddressSuggestion,
  type PlatformOrganizationRead,
  type PlatformRoleType,
  type PlatformStaffRead,
  type PropertyType,
  type SupportAccessRequestRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';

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

  const [activeTab, setActiveTab] = useState<'orgs' | 'team'>('orgs');
  const [orgs, setOrgs] = useState<PlatformOrganizationRead[]>([]);
  const [staff, setStaff] = useState<PlatformStaffRead[]>([]);
  const [supportRequests, setSupportRequests] = useState<SupportAccessRequestRead[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Scopes editor draft: staffUserId -> orgId[]
  const [scopeDrafts, setScopeDrafts] = useState<Record<string, string[]>>({});
  const [savingScopeUserId, setSavingScopeUserId] = useState<string | null>(null);
  const [enteringOrgId, setEnteringOrgId] = useState<string | null>(null);

  // Modals
  const [onboardOpen, setOnboardOpen] = useState(false);
  const [addEmployeeOpen, setAddEmployeeOpen] = useState(false);
  const [soxModalOrg, setSoxModalOrg] = useState<PlatformOrganizationRead | null>(null);

  const loadAll = useCallback(async () => {
    if (!isPlatformStaff) return;
    setLoading(true);
    setError(null);
    try {
      const ctx = getApiClientContext();
      const [orgsRes, reqRes] = await Promise.all([
        fetchPlatformOrganizations(ctx),
        fetchSupportAccessRequests(ctx),
      ]);
      setOrgs(orgsRes.data);
      setSupportRequests(reqRes.data);
      if (isPlatformSuperAdmin) {
        const staffRes = await fetchPlatformStaff(ctx);
        setStaff(staffRes.data);
        const drafts: Record<string, string[]> = {};
        for (const s of staffRes.data) {
          drafts[s.id] = [...s.scopes];
        }
        setScopeDrafts(drafts);
      }
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to load platform console data.'));
    } finally {
      setLoading(false);
    }
  }, [getApiClientContext, isPlatformStaff, isPlatformSuperAdmin]);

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
    setEnteringOrgId(org.id);
    setError(null);
    try {
      const res = await enterPlatformOrganization(org.id, getApiClientContext());
      await applyEnteredOrgSession(res.data, org.name);
      await refreshAssignedProperties();
      pushToast({
        title: `${t.platformHud.enteredOrgToast}: ${org.name}`,
        detail: `${res.data.role} · Audited SOX session`,
        tone: 'matcha',
      });
      setActiveWorkspace('today');
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to enter organization context.'));
    } finally {
      setEnteringOrgId(null);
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
            </button>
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
              {t.platformHud.onboardCorpBtn}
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

      {/* TAB 1: Customer Corporations */}
      {activeTab === 'orgs' && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {orgs.map((org) => {
            const activeApprovedReq = supportRequests.find(
              (r) =>
                r.target_org_id === org.id &&
                r.status === 'approved' &&
                new Date(r.expires_at).getTime() > Date.now() &&
                (!profile?.id || r.platform_user_id === profile.id)
            );
            const pendingReq = supportRequests.find(
              (r) =>
                r.target_org_id === org.id &&
                r.status === 'pending' &&
                (!profile?.id || r.platform_user_id === profile.id)
            );
            const canDirectEnter = isPlatformSuperAdmin || Boolean(activeApprovedReq);

            return (
              <div
                key={org.id}
                className="flex flex-col justify-between rounded-2xl border border-white/10 bg-[var(--bg-card)] p-5 space-y-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="font-serif text-xl text-slate-50 truncate">{org.name}</h2>
                      {org.legal_name && org.legal_name !== org.name && (
                        <p className="text-xs text-slate-400 truncate">{org.legal_name}</p>
                      )}
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        org.is_active
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-slate-700/60 text-slate-400'
                      }`}
                    >
                      {org.is_active ? t.common.active : t.common.inactive}
                    </span>
                  </div>

                  <div className="font-mono text-[10.5px] text-slate-500">
                    {org.id.slice(0, 8)}… · {new Date(org.created_at).toLocaleDateString()}
                  </div>

                  {activeApprovedReq && (
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2.5 py-0.5 text-[10.5px] text-emerald-300">
                      <ShieldCheck className="h-3 w-3" />
                      {t.platformHud.soxGrantActiveBadge}
                    </div>
                  )}

                  {!activeApprovedReq && pendingReq && (
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/25 bg-amber-500/10 px-2.5 py-0.5 text-[10.5px] text-amber-300">
                      <Clock className="h-3 w-3" />
                      {t.platformHud.soxPendingBadge}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/10">
                  {canDirectEnter && (
                    <button
                      type="button"
                      disabled={enteringOrgId === org.id}
                      onClick={() => void handleEnterOrg(org)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-indigo-500 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-indigo-400 disabled:opacity-50 cursor-pointer"
                    >
                      <LogIn className="h-3.5 w-3.5" />
                      {enteringOrgId === org.id ? t.common.loading : t.platformHud.enterOrgBtn}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setSoxModalOrg(org)}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs font-medium text-amber-200 transition hover:border-amber-400/50 cursor-pointer ${
                      canDirectEnter ? '' : 'flex-1'
                    }`}
                  >
                    <KeyRound className="h-3.5 w-3.5 text-amber-300" />
                    {t.platformHud.requestSoxAccessBtn}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* TAB 2: Symphony Team & Corp Scopes */}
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
                              : 'border-white/10 bg-[#0B0F17]/60 text-slate-400 hover:border-white/20'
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

      {/* Modal 3: Request SOX Support Access */}
      <RequestSoxAccessModal
        org={soxModalOrg}
        onClose={() => setSoxModalOrg(null)}
        onSubmitted={(req) => {
          setSupportRequests((prev) => [req, ...prev]);
        }}
      />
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
  const [propertyName, setPropertyName] = useState('');
  const [propertyType, setPropertyType] = useState<PropertyType>('assisted_living');
  const [clinicalEnabled, setClinicalEnabled] = useState(true);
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
    if (!orgName.trim() || !propertyName.trim() || !adminEmail.trim() || !adminPassword.trim()) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await createPlatformOrganization(
        {
          name: orgName.trim(),
          legal_name: legalName.trim() || orgName.trim(),
          property_name: propertyName.trim(),
          property_type: propertyType,
          clinical_enabled: clinicalEnabled,
          address_line1: addressLine1.trim() || null,
          city: city.trim() || null,
          state: state.trim().toUpperCase() || null,
          zip_code: zipCode.trim() || null,
          timezone,
          admin_full_name: adminFullName.trim() || 'Corporate Administrator',
          admin_email: adminEmail.trim(),
          admin_password: adminPassword,
          admin_pin: adminPin.trim() || '2026',
        },
        getApiClientContext()
      );
      pushToast({
        title: `${t.platformHud.corpCreatedToast}: ${res.data.name}`,
        detail: `${propertyName.trim()} · ${adminEmail.trim()}`,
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
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to onboard customer corporation.'));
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
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-2xl text-slate-50">{t.platformHud.onboardCorpTitle}</h2>
            <p className="text-xs text-slate-400">{t.platformHud.onboardCorpSubtitle}</p>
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
        <div className="space-y-3 rounded-xl border border-white/10 bg-[#0B0F17]/60 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
            1. {t.platformHud.corpDetailsSection}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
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
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
              />
            </div>
          </div>
        </div>

        {/* Section 2: Initial Property + Address Autocomplete */}
        <div className="space-y-3 rounded-xl border border-white/10 bg-[#0B0F17]/60 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
            2. {t.platformHud.initialPropertySection}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-slate-300">
                {t.censusHud.propertyNameLabel}
              </label>
              <input
                type="text"
                required
                value={propertyName}
                onChange={(e) => setPropertyName(e.target.value)}
                placeholder="e.g., Cascade Gardens Boise"
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-300">
                {t.censusHud.propertyTypeLabel}
              </label>
              <select
                value={propertyType}
                onChange={(e) => {
                  const next = e.target.value as PropertyType;
                  setPropertyType(next);
                  const opt = PROPERTY_TYPE_OPTIONS.find((o) => o.value === next);
                  if (opt) setClinicalEnabled(opt.clinicalDefault);
                }}
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
              >
                {PROPERTY_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0B0F17] px-3.5 py-2.5 text-xs cursor-pointer">
            <span className="text-slate-200">{t.censusHud.clinicalEnabledToggle}</span>
            <input
              type="checkbox"
              checked={clinicalEnabled}
              onChange={(e) => setClinicalEnabled(e.target.checked)}
              className="h-4 w-4 accent-emerald-500"
            />
          </label>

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
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] py-2 pl-9 pr-3 text-xs text-slate-100"
              />
            </div>
            {showSuggestions && suggestions.length > 0 && (
              <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-44 overflow-y-auto rounded-xl border border-white/10 bg-[#0B0F17] p-1 shadow-2xl">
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
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div className="col-span-3">
              <label className="mb-1 block text-xs text-slate-300">{t.censusHud.stateLabel}</label>
              <input
                type="text"
                maxLength={2}
                value={state}
                onChange={(e) => setState(e.target.value.toUpperCase())}
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 font-mono text-xs uppercase text-slate-100"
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
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100"
              />
            </div>
          </div>
        </div>

        {/* Section 3: Initial Corporate Admin */}
        <div className="space-y-3 rounded-xl border border-white/10 bg-[#0B0F17]/60 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
            3. {t.platformHud.initialAdminSection}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-slate-300">
                {t.platformHud.adminFullNameLabel}
              </label>
              <input
                type="text"
                required
                value={adminFullName}
                onChange={(e) => setAdminFullName(e.target.value)}
                placeholder="Jordan Ellis"
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-300">
                {t.authLive.emailLabel}
              </label>
              <input
                type="email"
                required
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
                placeholder="admin@cascade-care.test"
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-300">
                {t.authLive.passwordLabel}
              </label>
              <input
                type="password"
                required
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                placeholder="Min 10 chars · Mixed + Symbol"
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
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
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100"
              />
            </div>
          </div>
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
            {submitting ? t.common.loading : t.platformHud.onboardCorpBtn}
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
        className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-4"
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
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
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
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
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
                className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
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
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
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
                  className="flex items-center justify-between rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-200 cursor-pointer"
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
// Request SOX Support Access Modal
// ============================================================================

const RequestSoxAccessModal: React.FC<{
  org: PlatformOrganizationRead | null;
  onClose: () => void;
  onSubmitted: (req: SupportAccessRequestRead) => void;
}> = ({ org, onClose, onSubmitted }) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const [reason, setReason] = useState('');
  const [durationHours, setDurationHours] = useState(4);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!org) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await createSupportAccessRequest(
        {
          target_org_id: org.id,
          reason: reason.trim(),
          duration_hours: durationHours,
        },
        getApiClientContext()
      );
      pushToast({
        title: t.platformHud.soxRequestSentToast,
        detail: `${org.name} · ${durationHours}h`,
        tone: 'amber',
      });
      onSubmitted(res.data);
      setReason('');
      onClose();
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to submit support access request.'));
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
        className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-xl text-slate-50">
              {t.platformHud.requestSoxAccessTitle}
            </h2>
            <p className="text-xs text-slate-400">{org.name}</p>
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
              {t.platformHud.soxReasonLabel}
            </label>
            <textarea
              required
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t.platformHud.soxReasonPlaceholder}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs text-slate-300">
              {t.platformHud.soxDurationLabel}
            </label>
            <select
              value={durationHours}
              onChange={(e) => setDurationHours(Number(e.target.value))}
              className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
            >
              <option value={2}>2 hours</option>
              <option value={4}>4 hours</option>
              <option value={8}>8 hours</option>
              <option value={24}>24 hours</option>
            </select>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 cursor-pointer"
          >
            {t.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting || !reason.trim()}
            className="rounded-xl bg-amber-600 px-5 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? t.common.loading : t.platformHud.requestSoxAccessBtn}
          </button>
        </div>
      </form>
    </div>
  );
};
