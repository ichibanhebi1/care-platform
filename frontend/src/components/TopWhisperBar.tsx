import React, { useEffect, useRef, useState } from 'react';
import {
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Coffee,
  Command,
  Globe2,
  Layers,
  Loader2,
  Lock,
  Pause,
  Play,
  Plus,
  Search,
  ShieldCheck,
  Unlock,
} from 'lucide-react';
import {
  enterPlatformOrganization,
  fetchFacilityStationsCarts,
  fetchOrgFacilities,
  formatFriendlyApiError,
  SYMPHONY_ROOT_ORG_ID,
  SYMPHONY_ROOT_ORG_NAME,
  SymphonyApiError,
  type FacilityStationsCartsResponse,
  type OrgFacilityRead,
  type PlatformOrganizationRead,
  type StandaloneCommunityRead,
} from '../api';
import { useSymphony } from '../context/SymphonyContext';
import { useLiveAuth } from '../features/auth/LiveAuthContext';
import { ShiftStatusPill } from '../features/auth/ShiftStatusPill';
import { RequestSoxAccessModal } from '../features/platform/RequestSoxAccessModal';
import { LanguageRegionSwitcher } from './LanguageRegionSwitcher';
import { LyricWisp } from './LyricWisp';
import { RadialCooldownRing, formatGrantCountdown } from './RadialCooldownRing';

function formatRemainingWindow(expiresIso: string | null | undefined): string {
  if (!expiresIso) return '';
  const diffMs = new Date(expiresIso).getTime() - Date.now();
  if (diffMs <= 0) return '';
  const totalHours = Math.ceil(diffMs / 3600000);
  if (totalHours >= 48) return `${Math.ceil(totalHours / 24)}d left`;
  return `${totalHours}h left`;
}

function formatShiftDuration(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const SHIFT_TASKS = [
  'Med Pass · Maple Wing',
  'Clinical Triage & Sign-Off',
  'Care Plan & Acuity Review',
  'Facility Rounds · Campus',
  'Acuity Billing Audit',
  'Executive Shift Review',
];

export const TopWhisperBar: React.FC = () => {
  const {
    careLevel,
    setCareLevel,
    featureFlags,
    setCommandPaletteOpen,
    isClockedIn,
    isOnBreak,
    shiftSeconds,
    shiftTask,
    setShiftTask,
    toggleClockIn,
    toggleBreak,
    openTicketModal,
    selectedResidentId,
    residents,
    activeWorkspace,
    setActiveWorkspace,
    isAiDrawerOpen,
    setAiDrawerOpen,
    stagingItems,
    activeStaff,
    activeRole,
    auditLedger,
    lyricVisualMode,
    lyricAmbientState,
    activeCommunity,
    activeFloorStationId,
    setActiveFloorStationId,
    activeStateRulebook,
    assignedProperties,
    activePropertyId,
    activeProperty,
    isAllPropertiesPortfolioMode,
    isActivePropertyClinical,
    setActivePropertyId,
    refreshAssignedProperties,
    platformOrganizations,
    refreshPlatformOrganizations,
    standaloneCommunities,
    isActiveOrgCorporation,
    stationsAndCarts,
    selectedMedCartId,
    setSelectedMedCartId,
    selectedStationId,
    setSelectedStationId,
    beginAtomicOrgSwitch,
    getApiClientContext,
    pushToast,
    t,
  } = useSymphony();
  const {
    isLiveAuthenticated,
    isPlatformStaff,
    isPlatformSuperAdmin,
    isInPlatformRootOrg,
    orgId: liveOrgId,
    profile: liveProfile,
    enteredOrgName,
    applyEnteredOrgSession,
    exitEnteredOrgSession,
    lockTerminal,
    setSignInModalOpen,
  } = useLiveAuth();

  const [openMenu, setOpenMenu] = useState<'facility' | 'clock' | 'security' | null>(null);
  const [switcherQuery, setSwitcherQuery] = useState<string>('');
  const [switchingOrgId, setSwitchingOrgId] = useState<string | null>(null);
  const [soxPromptOrg, setSoxPromptOrg] = useState<PlatformOrganizationRead | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [expandedCorpIds, setExpandedCorpIds] = useState<Record<string, boolean>>({});
  const [expandedFacIds, setExpandedFacIds] = useState<Record<string, boolean>>({});
  const [corpFacilitiesCache, setCorpFacilitiesCache] = useState<Record<string, OrgFacilityRead[]>>({});
  const [facStationsCache, setFacStationsCache] = useState<Record<string, FacilityStationsCartsResponse>>({});
  const [loadingExpandId, setLoadingExpandId] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const switcherSearchRef = useRef<HTMLInputElement>(null);

  const toggleExpandCorp = async (org: PlatformOrganizationRead, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextOpen = !expandedCorpIds[org.id];
    setExpandedCorpIds((prev) => ({ ...prev, [org.id]: nextOpen }));
    if (nextOpen && !corpFacilitiesCache[org.id]) {
      setLoadingExpandId(`corp:${org.id}`);
      try {
        const res = await fetchOrgFacilities(org.id, getApiClientContext());
        setCorpFacilitiesCache((prev) => ({ ...prev, [org.id]: res.data }));
      } catch {
        setCorpFacilitiesCache((prev) => ({ ...prev, [org.id]: [] }));
      } finally {
        setLoadingExpandId(null);
      }
    }
  };

  const toggleExpandFac = async (facId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextOpen = !expandedFacIds[facId];
    setExpandedFacIds((prev) => ({ ...prev, [facId]: nextOpen }));
    if (nextOpen && !facStationsCache[facId]) {
      setLoadingExpandId(`fac:${facId}`);
      try {
        const res = await fetchFacilityStationsCarts(facId, getApiClientContext());
        setFacStationsCache((prev) => ({ ...prev, [facId]: res.data }));
      } catch {
        // leave empty on error
      } finally {
        setLoadingExpandId(null);
      }
    }
  };

  const activeEnteredSoxOrg =
    isPlatformStaff && !isInPlatformRootOrg && liveOrgId
      ? platformOrganizations.find(
          (o) =>
            o.id === liveOrgId &&
            o.sox_access_gate_enabled &&
            o.has_active_support_access &&
            o.active_grant_expires_at
        ) ?? null
      : null;

  useEffect(() => {
    if (!activeEnteredSoxOrg?.active_grant_expires_at) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [activeEnteredSoxOrg?.active_grant_expires_at]);

  useEffect(() => {
    if (openMenu === 'facility') {
      setSwitcherQuery('');
      window.setTimeout(() => switcherSearchRef.current?.focus(), 20);
    }
  }, [openMenu]);

  const orgTypeShortLabel = (orgType: string | undefined): string => {
    if (orgType === 'property_management') return t.platformHud.orgTypePropertyMgmtShort;
    if (orgType === 'ltc_pharmacy') return t.platformHud.orgTypeLtcPharmacyShort;
    return t.platformHud.orgTypeSeniorLivingShort;
  };

  const handleSelectCustomerOrg = async (
    org: PlatformOrganizationRead,
    opts?: { facilityId?: string; facilityName?: string; stationId?: string; medCartId?: string }
  ) => {
    if (org.sox_access_gate_enabled && !org.has_active_support_access) {
      setOpenMenu(null);
      setSoxPromptOrg(org);
      return;
    }

    setSwitchingOrgId(opts?.facilityId ? `${org.id}:${opts.facilityId}` : org.id);
    try {
      const enteringCorpHq = !opts?.facilityId && org.is_corporation !== false;
      beginAtomicOrgSwitch(enteringCorpHq ? 'all' : opts?.facilityId ?? null);
      const res = await enterPlatformOrganization(
        org.id,
        getApiClientContext(),
        opts?.facilityId ?? null
      );
      await applyEnteredOrgSession(res.data, org.name);
      await refreshAssignedProperties();
      if (enteringCorpHq) {
        // Stay cleanly in Corporate HQ (activeProperty = null) instead of auto-selecting facilities[0]
        setActivePropertyId('all');
        setSelectedStationId(null);
        setSelectedMedCartId(null);
      } else if (opts?.facilityId) {
        setActivePropertyId(opts.facilityId);
      }
      if (opts?.stationId) setSelectedStationId(opts.stationId);
      if (opts?.medCartId) setSelectedMedCartId(opts.medCartId);
      const noFacility = res.data.has_active_facility === false || !res.data.facility_id;
      if (noFacility) {
        setActivePropertyId('');
        setActiveWorkspace('admin');
      } else if (enteringCorpHq) {
        setActiveWorkspace('today');
      } else if (opts?.stationId || opts?.medCartId) {
        setActiveWorkspace('emar');
      } else if (activeWorkspace === 'platform') {
        setActiveWorkspace('today');
      }
      setOpenMenu(null);
      pushToast({
        title: opts?.facilityName
          ? `Entered ${opts.facilityName}`
          : enteringCorpHq
            ? `Entered ${org.name} · Corporate HQ`
            : `${t.platformHud.enteredOrgToast}: ${org.name}`,
        detail: noFacility
          ? `${res.data.role} · No facilities yet — add this organization's first property in Admin & Security.`
          : enteringCorpHq
            ? `${org.corp_code ?? 'CORP HQ'} · Expand the corp in the switcher to enter a specific community`
            : `${res.data.role} · Audited SOX session`,
        tone: noFacility ? 'amber' : 'matcha',
      });
    } catch (err) {
      if (err instanceof SymphonyApiError && err.status === 403) {
        setOpenMenu(null);
        setSoxPromptOrg(org);
      } else {
        pushToast({
          title: 'Unable to switch organization',
          detail: formatFriendlyApiError(err, 'Switch failed.'),
          tone: 'coral',
        });
      }
    } finally {
      setSwitchingOrgId(null);
    }
  };

  const handleSelectStandaloneCommunity = async (
    comm: StandaloneCommunityRead,
    opts?: { stationId?: string; medCartId?: string }
  ) => {
    setSwitchingOrgId(comm.org_id);
    try {
      beginAtomicOrgSwitch(comm.facility_id);
      const res = await enterPlatformOrganization(
        comm.org_id,
        getApiClientContext(),
        comm.facility_id
      );
      await applyEnteredOrgSession(res.data, comm.name);
      await refreshAssignedProperties();
      setActivePropertyId(comm.facility_id);
      if (opts?.stationId) setSelectedStationId(opts.stationId);
      if (opts?.medCartId) setSelectedMedCartId(opts.medCartId);
      if (opts?.stationId || opts?.medCartId) {
        setActiveWorkspace('emar');
      } else if (activeWorkspace === 'platform') {
        setActiveWorkspace('today');
      }
      setOpenMenu(null);
      pushToast({
        title: `Entered Community: ${comm.name}`,
        detail: `${comm.fac_code ?? 'FAC ID'} · Standalone Community`,
        tone: 'matcha',
      });
    } catch (err) {
      pushToast({
        title: 'Unable to enter community',
        detail: formatFriendlyApiError(err, 'Switch failed.'),
        tone: 'coral',
      });
    } finally {
      setSwitchingOrgId(null);
    }
  };

  const canonicalRole = (liveProfile?.active_role ?? activeRole.shortCode ?? '').toLowerCase();
  const canViewAllProperties =
    ['org_admin', 'super_admin', 'platform_super_admin', 'corp', 'admin'].includes(canonicalRole) ||
    isPlatformSuperAdmin ||
    Boolean(activeStaff.isCorporateAdmin || activeRole.permissions.canManageCorporatePortfolio);
  const activeStation = activeCommunity.floorStations.find((fs) => fs.id === activeFloorStationId);

  const activeCorpRecord = liveOrgId
    ? platformOrganizations.find((o) => o.id === liveOrgId) ?? null
    : null;
  const isZeroFacilityOrg =
    !isInPlatformRootOrg &&
    activeWorkspace !== 'platform' &&
    isLiveAuthenticated &&
    assignedProperties.length === 0;
  const zeroFacilityCorpLabel = activeCorpRecord
    ? `${activeCorpRecord.name}${activeCorpRecord.corp_code ? ` · ${activeCorpRecord.corp_code}` : ''}`
    : enteredOrgName || 'Organization (0 Properties)';

  const activeCorpDisplayName = activeCorpRecord?.name ?? enteredOrgName ?? activeCommunity.name;

  const topPropertyLabel =
    isInPlatformRootOrg || activeWorkspace === 'platform'
      ? SYMPHONY_ROOT_ORG_NAME
      : isZeroFacilityOrg
        ? zeroFacilityCorpLabel
        : isAllPropertiesPortfolioMode
          ? `${activeCorpDisplayName} · Corporate HQ`
          : activeProperty
            ? `${activeProperty.name}${activeProperty.state ? ` (${activeProperty.state})` : ''}`
            : `${activeCorpDisplayName} · Corporate HQ`;

  const topModeBadge =
    isInPlatformRootOrg || activeWorkspace === 'platform'
      ? 'PLATFORM'
      : isZeroFacilityOrg
        ? activeCorpRecord?.corp_code || 'CORP'
        : isAllPropertiesPortfolioMode
          ? activeCorpRecord?.corp_code || 'CORP HQ'
          : isActivePropertyClinical
            ? activeStation
              ? activeStation.careLevelTag
              : careLevel
            : t.platformHud.residentialTag;

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', onClickOutside);
    return () => window.removeEventListener('mousedown', onClickOutside);
  }, []);

  const activeResident = residents.find((r) => r.id === selectedResidentId);
  const pendingStagingCount = stagingItems.filter(
    (s) => s.status === 'pending_clinical_review'
  ).length;

  const handleUniversalTicket = () => {
    const contextualResident =
      activeWorkspace === 'ehr' || activeWorkspace === 'today' ? activeResident : undefined;
    openTicketModal({
      defaultModule:
        activeWorkspace === 'pharmacy'
          ? 'pharmacy'
          : activeWorkspace === 'billing'
            ? 'billing'
            : 'property',
      linkedResidentId: contextualResident?.id,
      linkedRoom: contextualResident?.room,
      linkedMedName: contextualResident?.medications.find((m) => m.status === 'due-now')?.name,
    });
  };

  return (
    <header
      ref={barRef}
      className="relative z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/95 px-3.5 backdrop-blur-md transition-colors"
    >
      {/* Left Cluster: Facility/Care-Level Switcher + Cmd+K Search */}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {/* Global Live Property & Organization Switcher */}
        <div className="relative min-w-0 shrink-0">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'facility' ? null : 'facility')}
            className="flex min-w-0 max-w-[260px] items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-left transition hover:border-[var(--border-strong)] cursor-pointer"
            title={topPropertyLabel}
          >
            {activeWorkspace === 'platform' || isPlatformStaff ? (
              <Globe2 className="h-4 w-4 text-[var(--accent-warm)] shrink-0" />
            ) : (
              <Building2 className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
            )}
            <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[var(--text-primary)]">
              {topPropertyLabel}
            </span>
            <span className="hidden sm:inline shrink-0 rounded bg-[var(--bg-card)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-primary)]">
              {topModeBadge}
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-[var(--text-secondary)] shrink-0" />
          </button>

          {openMenu === 'facility' && (() => {
            const q = switcherQuery.trim().toLowerCase();
            const customerPlatformOrgs = platformOrganizations.filter(
              (org) =>
                org.org_type !== 'platform' &&
                org.id !== SYMPHONY_ROOT_ORG_ID &&
                org.is_corporation !== false
            );
            const filteredOrgs = q
              ? customerPlatformOrgs.filter((org) => {
                  const hay = `${org.name} ${org.corp_code ?? ''} ${org.account_number ?? ''} ${org.org_type} ${orgTypeShortLabel(org.org_type)}`.toLowerCase();
                  return hay.includes(q);
                })
              : customerPlatformOrgs;
            const MAX_ORGS = 6;
            const visibleOrgs = filteredOrgs.slice(0, MAX_ORGS);
            const hiddenOrgsCount = Math.max(0, filteredOrgs.length - visibleOrgs.length);

            const filteredStandalone = q
              ? standaloneCommunities.filter((comm) => {
                  const hay = `${comm.name} ${comm.fac_code ?? ''} ${comm.property_type} ${comm.city ?? ''} ${comm.state ?? ''}`.toLowerCase();
                  return hay.includes(q);
                })
              : standaloneCommunities;
            const MAX_STANDALONE = 6;
            const visibleStandalone = filteredStandalone.slice(0, MAX_STANDALONE);
            const hiddenStandaloneCount = Math.max(0, filteredStandalone.length - visibleStandalone.length);

            const showAssignedPropertiesSection =
              !isInPlatformRootOrg && isActiveOrgCorporation && assignedProperties.length >= 2;
            const filteredProps = q
              ? assignedProperties.filter((prop) => {
                  const hay = `${prop.name} ${prop.city ?? ''} ${prop.state ?? ''} ${prop.property_type}`.toLowerCase();
                  return hay.includes(q);
                })
              : assignedProperties;
            const MAX_PROPS = 8;
            const visibleProps = filteredProps.slice(0, MAX_PROPS);
            const hiddenPropsCount = Math.max(0, filteredProps.length - visibleProps.length);

            return (
            <div className="absolute left-0 mt-2 w-[400px] max-w-[92vw] max-h-[82vh] overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2.5 shadow-2xl space-y-3">
              {/* Auto-Focused Search-First Bar for 150+ Orgs & Properties */}
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  ref={switcherSearchRef}
                  type="text"
                  value={switcherQuery}
                  onChange={(e) => setSwitcherQuery(e.target.value)}
                  placeholder={t.emarHub.switcherSearchPlaceholder}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] pl-8 pr-3 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>

              {/* Platform Console Switcher (Symphony Platform Staff / Peter Admin) */}
              {isPlatformStaff && (
                <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-2.5">
                  <div className="flex items-center justify-between px-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--accent-warm)]">
                      {t.platformHud.navLabel}
                    </span>
                    {enteredOrgName && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-amber-300">
                        {enteredOrgName}
                      </span>
                    )}
                  </div>
                  {!q && (
                    <button
                      type="button"
                      onClick={() => {
                        void (async () => {
                          if (!isInPlatformRootOrg) {
                            beginAtomicOrgSwitch(null);
                            await exitEnteredOrgSession();
                            await refreshAssignedProperties();
                          }
                          if (
                            activeWorkspace !== 'today' &&
                            activeWorkspace !== 'platform' &&
                            activeWorkspace !== 'admin'
                          ) {
                            setActiveWorkspace('today');
                          }
                          setOpenMenu(null);
                        })();
                      }}
                      className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs transition cursor-pointer ${
                        isInPlatformRootOrg
                          ? 'border-[var(--accent-warm)] bg-[var(--accent-warm-soft)] text-[var(--text-primary)]'
                          : 'border-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Globe2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-warm)]" />
                        <div className="min-w-0">
                          <div className="font-semibold truncate">
                            {SYMPHONY_ROOT_ORG_NAME}
                          </div>
                          <div className="text-[10.5px] text-[var(--text-secondary)] truncate">
                            Master Platform Workspace · SYM-00000
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--accent-warm)]">
                          PLATFORM
                        </span>
                        {isInPlatformRootOrg && (
                          <Check className="h-3.5 w-3.5 text-[var(--accent-warm)]" />
                        )}
                      </div>
                    </button>
                  )}

                  {/* Customer Corporations (Capped Preview + Search) */}
                  {filteredOrgs.length > 0 && (
                    <div className="pt-1.5 space-y-1">
                      <div className="flex items-center justify-between px-1.5">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                          {t.platformHud.tabCustomerCorps}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                          {filteredOrgs.length}
                        </span>
                      </div>
                      {visibleOrgs.map((org) => {
                        const isCurrentOrg =
                          activeWorkspace !== 'platform' &&
                          (liveOrgId === org.id || enteredOrgName === org.name);
                        const isBusy = switchingOrgId === org.id;
                        const isLockedSox =
                          org.sox_access_gate_enabled && !org.has_active_support_access;
                        const isUnlockedSox =
                          org.sox_access_gate_enabled && org.has_active_support_access;
                        const remainingStr = isUnlockedSox
                          ? formatRemainingWindow(org.active_grant_expires_at)
                          : '';

                        const isCorpExpanded = Boolean(expandedCorpIds[org.id]);
                        const corpFacs = corpFacilitiesCache[org.id];
                        const isCorpLoadingExpand = loadingExpandId === `corp:${org.id}`;

                        return (
                          <div key={org.id} className="space-y-0.5">
                            <div
                              className={`flex w-full items-center gap-1 rounded-lg border px-1.5 py-1.5 transition ${
                                isCurrentOrg
                                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                                  : 'border-transparent hover:bg-[var(--bg-subtle)]'
                              }`}
                            >
                              {!isLockedSox ? (
                                <button
                                  type="button"
                                  onClick={(e) => void toggleExpandCorp(org, e)}
                                  className="flex h-6 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-white/10 hover:text-[var(--text-primary)] cursor-pointer"
                                  title="Expand facilities"
                                  aria-label={`Expand facilities for ${org.name}`}
                                >
                                  {isCorpLoadingExpand ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : isCorpExpanded ? (
                                    <ChevronDown className="h-3.5 w-3.5" />
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              ) : (
                                <span className="w-5 shrink-0" />
                              )}
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleSelectCustomerOrg(org)}
                                className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left text-xs cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <div className="font-semibold text-[var(--text-primary)] truncate">
                                    {org.name}
                                  </div>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                                    {(org.corp_code || org.account_number) && (
                                      <span className="font-mono text-slate-300">
                                        {org.corp_code || org.account_number}
                                      </span>
                                    )}
                                    <span className="rounded bg-white/[0.04] px-1 py-px text-[9.5px] text-slate-400">
                                      {orgTypeShortLabel(org.org_type)}
                                    </span>
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {isBusy ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
                                  ) : isLockedSox ? (
                                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-500/12 px-2 py-0.5 font-mono text-[9.5px] font-semibold text-amber-300">
                                      <Lock className="h-2.5 w-2.5" />
                                      {t.platformHud.soxLockedBadge}
                                    </span>
                                  ) : isUnlockedSox ? (
                                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/12 px-2 py-0.5 font-mono text-[9.5px] font-semibold text-emerald-300">
                                      <Unlock className="h-2.5 w-2.5" />
                                      {t.platformHud.soxUnlockedBadge}
                                      {remainingStr ? ` · ${remainingStr}` : ''}
                                    </span>
                                  ) : isCurrentOrg ? (
                                    <Check className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                                  ) : (
                                    <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-secondary)]">
                                      {t.platformHud.enterOrgBtn}
                                    </span>
                                  )}
                                </div>
                              </button>
                            </div>
                            {isCorpExpanded && (
                              <div className="ml-5 border-l border-[var(--border-subtle)]/70 pl-2 space-y-0.5 py-0.5">
                                {isCorpLoadingExpand && !corpFacs && (
                                  <div className="px-2 py-1 text-[10px] text-[var(--text-muted)]">Loading communities…</div>
                                )}
                                {corpFacs && corpFacs.length === 0 && (
                                  <div className="px-2 py-1 text-[10px] text-[var(--text-muted)]">No facilities yet (Corporate HQ)</div>
                                )}
                                {(corpFacs ?? []).map((fac) => {
                                  const isFacExpanded = Boolean(expandedFacIds[fac.id]);
                                  const facStations = facStationsCache[fac.id];
                                  const isFacLoading = loadingExpandId === `fac:${fac.id}`;
                                  return (
                                    <div key={fac.id} className="space-y-0.5">
                                      <div className="flex items-center gap-1 rounded-md px-1 py-1 hover:bg-[var(--bg-subtle)]">
                                        {fac.clinical_enabled ? (
                                          <button
                                            type="button"
                                            onClick={(e) => void toggleExpandFac(fac.id, e)}
                                            className="flex h-5 w-4 shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                                            title="Expand floors / carts"
                                          >
                                            {isFacLoading ? (
                                              <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                            ) : isFacExpanded ? (
                                              <ChevronDown className="h-3 w-3" />
                                            ) : (
                                              <ChevronRight className="h-3 w-3" />
                                            )}
                                          </button>
                                        ) : (
                                          <span className="w-4 shrink-0" />
                                        )}
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void handleSelectCustomerOrg(org, {
                                              facilityId: fac.id,
                                              facilityName: fac.name,
                                            })
                                          }
                                          className="flex min-w-0 flex-1 items-center justify-between gap-1.5 text-left text-[11px] cursor-pointer"
                                        >
                                          <span className="truncate font-medium text-[var(--text-primary)]">
                                            {fac.name}
                                          </span>
                                          {fac.fac_code && (
                                            <span className="shrink-0 font-mono text-[9.5px] text-emerald-300">
                                              {fac.fac_code}
                                            </span>
                                          )}
                                        </button>
                                      </div>
                                      {isFacExpanded && facStations && (
                                        <div className="ml-4 border-l border-[var(--border-subtle)]/50 pl-2 space-y-0.5 py-0.5">
                                          {facStations.stations.length === 0 && (
                                            <div className="px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                                              No stations configured
                                            </div>
                                          )}
                                          {facStations.stations.map((st) => (
                                            <div key={st.id} className="space-y-0.5">
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  void handleSelectCustomerOrg(org, {
                                                    facilityId: fac.id,
                                                    facilityName: fac.name,
                                                    stationId: st.id,
                                                  })
                                                }
                                                className="flex w-full items-center justify-between rounded px-1.5 py-0.5 text-left text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                                              >
                                                <span className="truncate">{st.name}</span>
                                                <span className="shrink-0 font-mono text-[9px] text-[var(--text-muted)]">
                                                  Station
                                                </span>
                                              </button>
                                              {(st.carts ?? []).map((cart) => (
                                                <button
                                                  key={cart.id}
                                                  type="button"
                                                  onClick={() =>
                                                    void handleSelectCustomerOrg(org, {
                                                      facilityId: fac.id,
                                                      facilityName: fac.name,
                                                      stationId: st.id,
                                                      medCartId: cart.id,
                                                    })
                                                  }
                                                  className="ml-2 flex w-[calc(100%-0.5rem)] items-center justify-between rounded px-1.5 py-0.5 text-left text-[10px] text-emerald-300/90 hover:bg-emerald-500/10 cursor-pointer"
                                                >
                                                  <span className="truncate">• {cart.name}</span>
                                                  <span className="shrink-0 font-mono text-[9px] text-emerald-300/70">
                                                    Cart
                                                  </span>
                                                </button>
                                              ))}
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {hiddenOrgsCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveWorkspace('platform');
                            setOpenMenu(null);
                          }}
                          className="w-full rounded-lg px-2.5 py-1.5 text-center text-[11px] font-medium text-indigo-300 hover:bg-white/[0.04] cursor-pointer"
                        >
                          {t.emarHub.switcherMoreOrgsHint.replace('{n}', String(hiddenOrgsCount))}
                        </button>
                      )}
                    </div>
                  )}

                  {/* Independent Communities (Standalone FAC IDs without CORP ID) */}
                  {filteredStandalone.length > 0 && (
                    <div className="pt-2 space-y-1 border-t border-[var(--border-subtle)]/60">
                      <div className="flex items-center justify-between px-1.5">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                          Independent Communities
                        </span>
                        <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                          {filteredStandalone.length}
                        </span>
                      </div>
                      {visibleStandalone.map((comm) => {
                        const isCurrentComm =
                          activeWorkspace !== 'platform' &&
                          (liveOrgId === comm.org_id || enteredOrgName === comm.name);
                        const isBusy = switchingOrgId === comm.org_id;
                        const isFacExpanded = Boolean(expandedFacIds[comm.facility_id]);
                        const facStations = facStationsCache[comm.facility_id];
                        const isFacLoading = loadingExpandId === `fac:${comm.facility_id}`;
                        return (
                          <div key={comm.facility_id} className="space-y-0.5">
                            <div
                              className={`flex w-full items-center gap-1 rounded-lg border px-1.5 py-1.5 transition ${
                                isCurrentComm
                                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                                  : 'border-transparent hover:bg-[var(--bg-subtle)]'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={(e) => void toggleExpandFac(comm.facility_id, e)}
                                className="flex h-6 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-white/10 hover:text-[var(--text-primary)] cursor-pointer"
                                title="Expand floors / carts"
                              >
                                {isFacLoading ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : isFacExpanded ? (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronRight className="h-3.5 w-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleSelectStandaloneCommunity(comm)}
                                className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left text-xs cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <div className="font-semibold text-[var(--text-primary)] truncate">
                                    {comm.name}
                                  </div>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                                    {comm.fac_code && (
                                      <span className="font-mono text-emerald-300">
                                        {comm.fac_code}
                                      </span>
                                    )}
                                    <span className="rounded bg-white/[0.04] px-1 py-px text-[9.5px] text-slate-400">
                                      {comm.property_type.replace(/_/g, ' ')}
                                    </span>
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {isBusy ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
                                  ) : isCurrentComm ? (
                                    <Check className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                                  ) : (
                                    <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-secondary)]">
                                      Enter Community
                                    </span>
                                  )}
                                </div>
                              </button>
                            </div>
                            {isFacExpanded && facStations && (
                              <div className="ml-5 border-l border-[var(--border-subtle)]/60 pl-2 space-y-0.5 py-0.5">
                                {facStations.stations.length === 0 && (
                                  <div className="px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                                    No stations configured
                                  </div>
                                )}
                                {facStations.stations.map((st) => (
                                  <div key={st.id} className="space-y-0.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleSelectStandaloneCommunity(comm, { stationId: st.id })
                                      }
                                      className="flex w-full items-center justify-between rounded px-1.5 py-0.5 text-left text-[10.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
                                    >
                                      <span className="truncate">{st.name}</span>
                                      <span className="shrink-0 font-mono text-[9px] text-[var(--text-muted)]">
                                        Station
                                      </span>
                                    </button>
                                    {(st.carts ?? []).map((cart) => (
                                      <button
                                        key={cart.id}
                                        type="button"
                                        onClick={() =>
                                          void handleSelectStandaloneCommunity(comm, {
                                            stationId: st.id,
                                            medCartId: cart.id,
                                          })
                                        }
                                        className="ml-2 flex w-[calc(100%-0.5rem)] items-center justify-between rounded px-1.5 py-0.5 text-left text-[10px] text-emerald-300/90 hover:bg-emerald-500/10 cursor-pointer"
                                      >
                                        <span className="truncate">• {cart.name}</span>
                                        <span className="shrink-0 font-mono text-[9px] text-emerald-300/70">
                                          Cart
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {hiddenStandaloneCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveWorkspace('platform');
                            setOpenMenu(null);
                          }}
                          className="w-full rounded-lg px-2.5 py-1.5 text-center text-[11px] font-medium text-emerald-300 hover:bg-white/[0.04] cursor-pointer"
                        >
                          +{hiddenStandaloneCount} more independent communities in Platform Console
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Assigned Properties List (Hidden in Symphony Sanctuary & zero-facility orgs) */}
              {showAssignedPropertiesSection && (
              <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-2.5">
                <div className="flex items-center justify-between px-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {t.platformHud.assignedPropertiesLabel}
                  </span>
                  <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                    {filteredProps.length}
                  </span>
                </div>

                <div className="space-y-1">
                  {!q && canViewAllProperties && assignedProperties.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setActivePropertyId('all');
                        if (activeWorkspace === 'platform') setActiveWorkspace('today');
                        setOpenMenu(null);
                      }}
                      className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs transition cursor-pointer ${
                        isAllPropertiesPortfolioMode && activeWorkspace !== 'platform'
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                          : 'border-transparent hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <div>
                        <div className="font-semibold text-[var(--text-primary)]">
                          {t.platformHud.allAssignedProperties}
                        </div>
                        <div className="text-[10.5px] text-[var(--text-secondary)]">
                          {t.platformHud.portfolioViewHint}
                        </div>
                      </div>
                      <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--accent-primary)]">
                        {assignedProperties.length}
                      </span>
                    </button>
                  )}

                  {visibleProps.map((prop) => {
                    const isCurr =
                      !isAllPropertiesPortfolioMode &&
                      activeWorkspace !== 'platform' &&
                      activePropertyId === prop.id;
                    const locationLabel = [prop.city, prop.state].filter(Boolean).join(', ');
                    return (
                      <button
                        key={prop.id}
                        type="button"
                        onClick={() => {
                          setActivePropertyId(prop.id);
                          if (activeWorkspace === 'platform') setActiveWorkspace('today');
                          setOpenMenu(null);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition cursor-pointer ${
                          isCurr
                            ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                            : 'border-transparent hover:bg-[var(--bg-subtle)]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)] truncate">
                            <span className="truncate">{prop.name}</span>
                            {prop.fac_code && (
                              <span className="shrink-0 rounded bg-white/[0.06] px-1 py-px font-mono text-[9.5px] text-emerald-300">
                                {prop.fac_code}
                              </span>
                            )}
                          </div>
                          <div className="text-[10.5px] text-[var(--text-secondary)] truncate">
                            {locationLabel || prop.property_type}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] ${
                            prop.clinical_enabled
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-indigo-500/15 text-indigo-300'
                          }`}
                        >
                          {prop.clinical_enabled
                            ? t.platformHud.clinicalTag
                            : t.platformHud.residentialTag}
                        </span>
                      </button>
                    );
                  })}

                  {hiddenPropsCount > 0 && (
                    <div className="px-2.5 py-1 text-center text-[10.5px] text-[var(--text-muted)]">
                      {t.emarHub.switcherMorePropsHint.replace('{n}', String(hiddenPropsCount))}
                    </div>
                  )}
                </div>
              </div>
              )}

              {/* Unified Single-Row Floor · Care-Level · Med Cart Scope (Hidden in Symphony Sanctuary & zero-facility orgs) */}
              {!isInPlatformRootOrg && assignedProperties.length > 0 && isActivePropertyClinical && activeWorkspace !== 'platform' && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between px-1.5">
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      <Layers className="h-3 w-3" />
                      {t.emarHub.unifiedFloorCartScopeTitle}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--accent-success)]">
                      {activeStateRulebook.ruleVersion}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveFloorStationId('all');
                        setSelectedMedCartId(null);
                        setSelectedStationId(null);
                        setOpenMenu(null);
                      }}
                      className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs cursor-pointer ${
                        activeFloorStationId === 'all' && !selectedMedCartId && !selectedStationId
                          ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                          : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <span>{t.emarHub.allFloorsAndCartsLabel}</span>
                      <span className="font-mono text-[10px] opacity-75">
                        {activeStaff.floorStationIds.length > 0 ? 'Staff-Scoped' : 'Campus'}
                      </span>
                    </button>

                    {stationsAndCarts &&
                    (stationsAndCarts.stations.length > 0 ||
                      stationsAndCarts.unassigned_carts.length > 0) ? (
                      <>
                        {stationsAndCarts.stations.map((st) => (
                          <div key={st.id} className="space-y-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedStationId(st.id);
                                setSelectedMedCartId(null);
                                setActiveFloorStationId(st.id);
                                setOpenMenu(null);
                              }}
                              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs cursor-pointer ${
                                selectedStationId === st.id && !selectedMedCartId
                                  ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                              }`}
                            >
                              <span className="truncate font-medium">
                                {st.name}
                                {st.floor_label ? ` · ${st.floor_label}` : ''}
                              </span>
                              <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px]">
                                {st.care_level} · {st.resident_count}
                              </span>
                            </button>
                            {st.carts.map((cart) => (
                              <button
                                key={cart.id}
                                type="button"
                                onClick={() => {
                                  setSelectedMedCartId(cart.id);
                                  setSelectedStationId(st.id);
                                  setActiveFloorStationId(cart.id);
                                  setOpenMenu(null);
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg pl-5 pr-2.5 py-1 text-left text-[11px] cursor-pointer ${
                                  selectedMedCartId === cart.id
                                    ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                <span className="truncate">
                                  ↳ {cart.name}
                                  {cart.assigned_nurse_name ? ` (${cart.assigned_nurse_name})` : ''}
                                </span>
                                <span className="shrink-0 font-mono text-[9.5px] opacity-80">
                                  {cart.resident_count} res
                                </span>
                              </button>
                            ))}
                          </div>
                        ))}
                        {stationsAndCarts.unassigned_carts.map((cart) => (
                          <button
                            key={cart.id}
                            type="button"
                            onClick={() => {
                              setSelectedMedCartId(cart.id);
                              setSelectedStationId(null);
                              setActiveFloorStationId(cart.id);
                              setOpenMenu(null);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs cursor-pointer ${
                              selectedMedCartId === cart.id
                                ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                                : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                            }`}
                          >
                            <span className="truncate">{cart.name}</span>
                            <span className="shrink-0 font-mono text-[9.5px] opacity-80">
                              {cart.resident_count} res
                            </span>
                          </button>
                        ))}
                      </>
                    ) : (
                      activeCommunity.floorStations.map((fs) => (
                        <button
                          key={fs.id}
                          type="button"
                          onClick={() => {
                            setActiveFloorStationId(fs.id);
                            setCareLevel(fs.careLevelTag);
                            setOpenMenu(null);
                          }}
                          className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs cursor-pointer ${
                            activeFloorStationId === fs.id
                              ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                              : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                          }`}
                        >
                          <span className="truncate">
                            {fs.floor} · {fs.building.replace(/\s+Wing$/i, '')} ({fs.careLevelTag}) ·{' '}
                            <span className="text-[var(--text-secondary)]">{fs.nursingStation}</span>
                          </span>
                          <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px]">
                            {fs.careLevelTag}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
            );
          })()}
        </div>

        {/* Cmd+K Command Palette Trigger */}
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex min-w-0 flex-1 max-w-md items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
          title="Open Command Palette (Cmd+K)"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
            <span className="truncate">{t.topBar.searchPlaceholder}</span>
          </span>
          <span className="hidden sm:inline-flex shrink-0 items-center gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
            <Command className="h-2.5 w-2.5" />K
          </span>
        </button>
      </div>

      {/* Right Cluster: SOX Grant Cooldown Pill, Time Clock, + Ticket, Lyric Companion, Security, i18n, Lock, Unified User/Shift Pill */}
      <div className="flex min-w-0 shrink-0 items-center gap-1.5">
        {activeEnteredSoxOrg?.active_grant_expires_at && (() => {
          const remSec = Math.max(
            0,
            Math.floor((new Date(activeEnteredSoxOrg.active_grant_expires_at!).getTime() - nowMs) / 1000)
          );
          const totalSec = Math.max(remSec, (activeEnteredSoxOrg.sox_max_grant_days || 1) * 86400);
          return (
            <div
              className="hidden lg:inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-mono text-emerald-200"
              title={`Active SOX support grant for ${activeEnteredSoxOrg.name}`}
            >
              <RadialCooldownRing
                expiresAt={activeEnteredSoxOrg.active_grant_expires_at}
                totalSeconds={totalSec}
                size={18}
                strokeWidth={2.5}
                nowMs={nowMs}
              />
              <span className="tabular-nums">{formatGrantCountdown(remSec)}</span>
            </div>
          );
        })()}
        {/* Ambient Shift Time Clock Pill */}
        {featureFlags.ENABLE_TIME_TRACKING && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu(openMenu === 'clock' ? null : 'clock')}
              style={{
                backgroundColor: !isClockedIn
                  ? 'var(--bg-subtle)'
                  : isOnBreak
                    ? 'var(--accent-warm-soft)'
                    : 'var(--accent-success-soft)',
                color: !isClockedIn
                  ? 'var(--text-secondary)'
                  : isOnBreak
                    ? 'var(--accent-warm)'
                    : 'var(--accent-success)',
              }}
              className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] px-2.5 py-1 text-xs transition cursor-pointer"
            >
              <span
                style={{
                  backgroundColor: !isClockedIn
                    ? 'var(--text-muted)'
                    : isOnBreak
                      ? 'var(--accent-warm)'
                      : 'var(--accent-success)',
                }}
                className={`h-2 w-2 rounded-full ${isClockedIn && !isOnBreak ? 'animate-pulse' : ''}`}
              />
              <Clock className="h-3.5 w-3.5 shrink-0" />
              <span className="font-mono font-medium tabular-nums">
                {formatShiftDuration(shiftSeconds)}
              </span>
            </button>

            {openMenu === 'clock' && (
              <div className="absolute right-0 mt-2 w-72 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 shadow-2xl">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Ambient Shift Clock
                  </span>
                  <span className="font-mono text-xs font-semibold text-[var(--text-primary)] tabular-nums">
                    {formatShiftDuration(shiftSeconds)}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                  mod_time_tracking · Active shift attribution
                </p>

                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    onClick={toggleClockIn}
                    style={{
                      backgroundColor: isClockedIn
                        ? 'var(--accent-danger-soft)'
                        : 'var(--accent-success)',
                      color: isClockedIn ? 'var(--accent-danger)' : '#FFFFFF',
                    }}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition cursor-pointer"
                  >
                    {isClockedIn ? (
                      <Pause className="h-3.5 w-3.5" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    {isClockedIn ? 'Clock Out' : 'Clock In'}
                  </button>
                  <button
                    type="button"
                    disabled={!isClockedIn}
                    onClick={toggleBreak}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] transition hover:border-[var(--border-strong)] disabled:opacity-40 cursor-pointer"
                  >
                    <Coffee className="h-3.5 w-3.5 text-[var(--accent-warm)]" />
                    {isOnBreak ? 'End Break' : 'Take Break'}
                  </button>
                </div>

                <div className="mt-3 border-t border-[var(--border-subtle)] pt-2.5">
                  <label className="block text-[10.5px] font-medium text-[var(--text-secondary)] mb-1">
                    Task Attribution
                  </label>
                  <select
                    value={shiftTask}
                    onChange={(e) => setShiftTask(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  >
                    {SHIFT_TASKS.map((task) => (
                      <option key={task} value={task}>
                        {task}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Universal + Ticket Button */}
        {featureFlags.ENABLE_TICKETING && (
          <button
            type="button"
            onClick={handleUniversalTicket}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            <span>{t.topBar.ticketBtn}</span>
          </button>
        )}

        {/* Lyric (Ghibli Wisp Companion) Drawer Toggle */}
        <button
          type="button"
          onClick={() => setAiDrawerOpen(!isAiDrawerOpen)}
          style={
            isAiDrawerOpen
              ? {
                  backgroundColor: 'var(--accent-primary)',
                  borderColor: 'var(--accent-primary)',
                  color: '#FFFFFF',
                }
              : undefined
          }
          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
            isAiDrawerOpen
              ? 'shadow-sm'
              : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:border-[var(--accent-primary)]'
          }`}
          title={`Lyric Companion (${lyricAmbientState === 'hold' ? 'Active Clinical Hold' : lyricAmbientState === 'insight' ? 'Cross-Module Insight Ready' : 'Calm'})`}
        >
          <LyricWisp mode={lyricVisualMode} state={lyricAmbientState} size={20} />
          <span className="hidden sm:inline">{t.topBar.lyricLabel}</span>
          {pendingStagingCount > 0 && (
            <span
              style={
                !isAiDrawerOpen
                  ? {
                      backgroundColor:
                        lyricAmbientState === 'hold'
                          ? 'var(--accent-danger-soft)'
                          : 'var(--accent-warm-soft)',
                      color:
                        lyricAmbientState === 'hold'
                          ? 'var(--accent-danger)'
                          : 'var(--accent-warm)',
                    }
                  : undefined
              }
              className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] font-bold tabular-nums ${
                isAiDrawerOpen ? 'bg-white/20 text-white' : ''
              }`}
            >
              {pendingStagingCount}
            </span>
          )}
        </button>

        {/* Compact Security Status Badge */}
        <div className="relative hidden xl:block">
          <button
            type="button"
            onClick={() => setOpenMenu(openMenu === 'security' ? null : 'security')}
            style={{
              backgroundColor: 'var(--accent-success-soft)',
              color: 'var(--accent-success)',
            }}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 font-mono text-[10.5px] font-medium transition hover:border-[var(--accent-success)] cursor-pointer"
            title="Post-Quantum Transport & Audit Chain Status"
          >
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span>TLS 1.3 X25519MLKEM768 · WebAuthn</span>
          </button>

          {openMenu === 'security' && (
            <div className="absolute right-0 mt-2 w-88 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 shadow-2xl">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  core_crypto &amp; Zero-Trust Session
                </span>
                <span
                  style={{
                    backgroundColor: 'var(--accent-success-soft)',
                    color: 'var(--accent-success)',
                  }}
                  className="rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold"
                >
                  VERIFIED
                </span>
              </div>
              <div className="mt-3 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5 font-mono text-[10.5px] text-[var(--text-primary)]">
                <div className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Transport:</span>
                  <span>TLS 1.3 X25519MLKEM768</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Data at Rest:</span>
                  <span>AES-256-GCM + RLS</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Dual Proofs:</span>
                  <span>ECDSA P-384 + ML-DSA-65</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-muted)]">app.actor_id:</span>
                  <span>{activeStaff.id}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[var(--text-muted)]">app.actor_role:</span>
                  <span>{activeRole.shortCode}</span>
                </div>
              </div>

              <div className="mt-3">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
                  Latest core_audit.ledger Entries
                </div>
                <div className="max-h-36 space-y-1.5 overflow-y-auto">
                  {auditLedger.slice(0, 4).map((entry) => (
                    <div
                      key={entry.id}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                        <span className="font-semibold text-[var(--accent-primary)]">
                          {entry.eventType}
                        </span>
                        <span>{entry.timestamp}</span>
                      </div>
                      <p className="mt-0.5 text-[var(--text-primary)] leading-snug">
                        {entry.summary}
                      </p>
                      <div className="mt-0.5 font-mono text-[9.5px] text-[var(--text-muted)]">
                        {entry.selfHash} {entry.pqcSigned ? '· ML-DSA-65' : ''}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Language & Regional Clinical Switcher */}
        <LanguageRegionSwitcher variant="themed" />

        {/* Unified Terminal Lock Button (Ctrl+L -> LiveAuthContext.lockTerminal) */}
        <button
          type="button"
          onClick={() => {
            if (isLiveAuthenticated) {
              void lockTerminal().catch((err) => {
                pushToast({
                  title: 'Unable to lock terminal',
                  detail: err instanceof Error ? err.message : 'Lock request failed.',
                  tone: 'coral',
                });
              });
            } else {
              setSignInModalOpen(true);
            }
          }}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent-warm)] transition hover:border-[var(--accent-warm)] cursor-pointer"
          title="Lock Terminal (Ctrl+L)"
        >
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span className="hidden md:inline">{t.topBar.lockBtn}</span>
          <span className="hidden 2xl:inline rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] px-1 font-mono text-[9.5px] text-[var(--text-muted)]">
            Ctrl+L
          </span>
        </button>

        {/* Single Unified User & Shift Control Pill */}
        <ShiftStatusPill />
      </div>

      {/* Portaled SOX Support Access Request Modal (never clipped by TopWhisperBar) */}
      <RequestSoxAccessModal
        org={soxPromptOrg}
        onClose={() => setSoxPromptOrg(null)}
        onSubmitted={() => {
          void refreshPlatformOrganizations();
        }}
      />
    </header>
  );
};
