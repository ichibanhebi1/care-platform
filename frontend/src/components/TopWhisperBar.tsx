import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Check,
  ChevronDown,
  Clock,
  Coffee,
  Command,
  Globe2,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  Pause,
  Play,
  Plus,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  createSupportAccessRequest,
  enterPlatformOrganization,
  formatFriendlyApiError,
  SymphonyApiError,
  type PlatformOrganizationRead,
} from '../api';
import { useSymphony } from '../context/SymphonyContext';
import { CARE_LEVEL_PRESETS } from '../data/residents';
import { useLiveAuth } from '../features/auth/LiveAuthContext';
import { ShiftStatusPill } from '../features/auth/ShiftStatusPill';
import type { CareLevel } from '../types';
import { LanguageRegionSwitcher } from './LanguageRegionSwitcher';
import { LyricWisp } from './LyricWisp';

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
    getApiClientContext,
    pushToast,
    t,
  } = useSymphony();
  const {
    isLiveAuthenticated,
    isPlatformStaff,
    isPlatformSuperAdmin,
    orgId: liveOrgId,
    profile: liveProfile,
    enteredOrgName,
    applyEnteredOrgSession,
    exitEnteredOrgSession,
    lockTerminal,
    setSignInModalOpen,
  } = useLiveAuth();

  const [openMenu, setOpenMenu] = useState<'facility' | 'clock' | 'security' | null>(null);
  const [switchingOrgId, setSwitchingOrgId] = useState<string | null>(null);
  const [soxPromptOrg, setSoxPromptOrg] = useState<PlatformOrganizationRead | null>(null);
  const [soxReason, setSoxReason] = useState('');
  const [soxHours, setSoxHours] = useState(4);
  const [soxBusy, setSoxBusy] = useState(false);
  const [soxErr, setSoxErr] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  const handleSelectCustomerOrg = async (org: PlatformOrganizationRead) => {
    setSwitchingOrgId(org.id);
    try {
      const res = await enterPlatformOrganization(org.id, getApiClientContext());
      await applyEnteredOrgSession(res.data, org.name);
      await refreshAssignedProperties();
      if (activeWorkspace === 'platform') {
        setActiveWorkspace('today');
      }
      setOpenMenu(null);
      pushToast({
        title: `${t.platformHud.enteredOrgToast}: ${org.name}`,
        detail: `${res.data.role} · Audited SOX session`,
        tone: 'matcha',
      });
    } catch (err) {
      if (err instanceof SymphonyApiError && err.status === 403) {
        setOpenMenu(null);
        setSoxPromptOrg(org);
        setSoxReason('');
        setSoxErr(null);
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

  const handleSubmitTopSoxRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!soxPromptOrg || !soxReason.trim()) return;
    setSoxBusy(true);
    setSoxErr(null);
    try {
      await createSupportAccessRequest(
        {
          target_org_id: soxPromptOrg.id,
          reason: soxReason.trim(),
          duration_hours: soxHours,
        },
        getApiClientContext()
      );
      pushToast({
        title: t.platformHud.soxRequestSentToast,
        detail: `${soxPromptOrg.name} · ${soxHours}h`,
        tone: 'amber',
      });
      setSoxPromptOrg(null);
      setSoxReason('');
    } catch (err) {
      setSoxErr(formatFriendlyApiError(err, 'Unable to submit SOX access request.'));
    } finally {
      setSoxBusy(false);
    }
  };

  const canonicalRole = (liveProfile?.active_role ?? activeRole.shortCode ?? '').toLowerCase();
  const canViewAllProperties =
    ['org_admin', 'super_admin', 'platform_super_admin', 'corp', 'admin'].includes(canonicalRole) ||
    isPlatformSuperAdmin ||
    Boolean(activeStaff.isCorporateAdmin || activeRole.permissions.canManageCorporatePortfolio);
  const activeStation = activeCommunity.floorStations.find((fs) => fs.id === activeFloorStationId);

  const topPropertyLabel =
    activeWorkspace === 'platform'
      ? t.platformHud.platformConsoleShort
      : isAllPropertiesPortfolioMode
        ? t.platformHud.allAssignedProperties
        : activeProperty
          ? `${activeProperty.name}${activeProperty.state ? ` (${activeProperty.state})` : ''}`
          : `${activeCommunity.name} (${activeCommunity.stateCode})`;

  const topModeBadge =
    activeWorkspace === 'platform'
      ? 'PLATFORM'
      : isAllPropertiesPortfolioMode
        ? `${assignedProperties.length}`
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
      <div className="flex min-w-0 flex-1 items-center gap-3">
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

          {openMenu === 'facility' && (
            <div className="absolute left-0 mt-2 w-96 max-h-[80vh] overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2.5 shadow-2xl space-y-3">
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
                  <button
                    type="button"
                    onClick={() => {
                      if (enteredOrgName) {
                        void exitEnteredOrgSession();
                      }
                      setActiveWorkspace('platform');
                      setOpenMenu(null);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs transition cursor-pointer ${
                      activeWorkspace === 'platform'
                        ? 'border-[var(--accent-warm)] bg-[var(--accent-warm-soft)] text-[var(--text-primary)]'
                        : 'border-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Globe2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-warm)]" />
                      <div className="min-w-0">
                        <div className="font-semibold truncate">
                          {t.platformHud.platformConsoleShort}
                        </div>
                        <div className="text-[10.5px] text-[var(--text-secondary)] truncate">
                          {t.platformHud.platformConsoleHint}
                        </div>
                      </div>
                    </div>
                    <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--accent-warm)]">
                      SOX
                    </span>
                  </button>

                  {/* Customer Corporations Directly Selectable in Top-Left Switcher */}
                  {platformOrganizations.length > 0 && (
                    <div className="pt-1.5 space-y-1">
                      <div className="flex items-center justify-between px-1.5">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                          {t.platformHud.tabCustomerCorps}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                          {platformOrganizations.length}
                        </span>
                      </div>
                      {platformOrganizations.map((org) => {
                        const isCurrentOrg =
                          activeWorkspace !== 'platform' &&
                          (liveOrgId === org.id || enteredOrgName === org.name);
                        const isBusy = switchingOrgId === org.id;
                        return (
                          <button
                            key={org.id}
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleSelectCustomerOrg(org)}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                              isCurrentOrg
                                ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                                : 'border-transparent hover:bg-[var(--bg-subtle)]'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-[var(--text-primary)] truncate">
                                {org.name}
                              </div>
                              {org.legal_name && org.legal_name !== org.name && (
                                <div className="text-[10px] text-[var(--text-muted)] truncate">
                                  {org.legal_name}
                                </div>
                              )}
                            </div>
                            {isBusy ? (
                              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-primary)]" />
                            ) : isCurrentOrg ? (
                              <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                            ) : (
                              <span className="shrink-0 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-secondary)]">
                                {isPlatformSuperAdmin
                                  ? t.platformHud.enterOrgBtn
                                  : t.platformHud.soxBadgeShort}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Assigned Properties List from /api/v1/census/properties */}
              <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-2.5">
                <div className="flex items-center justify-between px-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {t.platformHud.assignedPropertiesLabel}
                  </span>
                  <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                    {assignedProperties.length}
                  </span>
                </div>

                <div className="space-y-1">
                  {canViewAllProperties && assignedProperties.length > 0 && (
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

                  {assignedProperties.map((prop) => {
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
                          <div className="font-semibold text-[var(--text-primary)] truncate">
                            {prop.name}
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
                </div>
              </div>

              {/* Clinical-only Spatial Floor & Care-Level Controls — STRICTLY HIDDEN when clinical_enabled === false */}
              {isActivePropertyClinical && activeWorkspace !== 'platform' && (
                <>
                  <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-2.5">
                    <div className="flex items-center justify-between px-1.5">
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        <Layers className="h-3 w-3" />
                        Floor / Nursing Station Scope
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
                          setOpenMenu(null);
                        }}
                        className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs cursor-pointer ${
                          activeFloorStationId === 'all'
                            ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                            : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                        }`}
                      >
                        <span>All Floors &amp; Nursing Stations</span>
                        <span className="font-mono text-[10px] opacity-75">
                          {activeStaff.floorStationIds.length > 0 ? 'Staff-Scoped' : 'Campus'}
                        </span>
                      </button>
                      {activeCommunity.floorStations.map((fs) => (
                        <button
                          key={fs.id}
                          type="button"
                          onClick={() => {
                            setActiveFloorStationId(fs.id);
                            setCareLevel(fs.careLevelTag);
                            setOpenMenu(null);
                          }}
                          className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs cursor-pointer ${
                            activeFloorStationId === fs.id
                              ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                              : 'text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                          }`}
                        >
                          <div>
                            <div>{fs.floor}</div>
                            <div className="text-[10px] text-[var(--text-muted)]">
                              {fs.building} › {fs.nursingStation}
                            </div>
                          </div>
                          <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px]">
                            {fs.careLevelTag}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="px-1.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Care-Level Preset · Live HUD Density
                    </div>
                    {(['IL', 'AL', 'MC', 'SNF'] as CareLevel[]).map((lvl) => {
                      const preset = CARE_LEVEL_PRESETS[lvl];
                      const isActive = lvl === careLevel;
                      return (
                        <button
                          key={lvl}
                          type="button"
                          onClick={() => {
                            setCareLevel(lvl);
                            setOpenMenu(null);
                          }}
                          className={`mt-1 flex w-full flex-col rounded-lg border p-2 text-left transition cursor-pointer ${
                            isActive
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                              : 'border-transparent hover:bg-[var(--bg-subtle)]'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                              {preset.label}
                            </span>
                            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums">
                              {preset.wingName} · {preset.residentCount}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[10.5px] text-[var(--text-secondary)]">
                            {preset.clinicalFocusNote}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}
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

      {/* Right Cluster: Time Clock, + Ticket, Lyric Companion, Security, i18n, Lock, Unified User/Shift Pill */}
      <div className="flex shrink-0 items-center gap-2">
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

      {/* Inline SOX Support Access Request Modal (for scoped Symphony staff clicking an org) */}
      {soxPromptOrg && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setSoxPromptOrg(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleSubmitTopSoxRequest(e)}
            className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0F1522] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-amber-400/20 bg-amber-500/15 text-amber-300">
                  <KeyRound className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="font-serif text-xl text-slate-50">
                    {t.platformHud.requestSoxAccessTitle}
                  </h2>
                  <p className="text-xs text-slate-400">{soxPromptOrg.name}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSoxPromptOrg(null)}
                className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {soxErr && (
              <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{soxErr}</span>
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
                  value={soxReason}
                  onChange={(e) => setSoxReason(e.target.value)}
                  placeholder={t.platformHud.soxReasonPlaceholder}
                  className="w-full rounded-xl border border-white/10 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t.platformHud.soxDurationLabel}
                </label>
                <select
                  value={soxHours}
                  onChange={(e) => setSoxHours(Number(e.target.value))}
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
                onClick={() => setSoxPromptOrg(null)}
                className="rounded-xl border border-white/10 px-4 py-2 text-xs text-slate-300 cursor-pointer"
              >
                {t.common.cancel}
              </button>
              <button
                type="submit"
                disabled={soxBusy || !soxReason.trim()}
                className="rounded-xl bg-amber-600 px-5 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50 cursor-pointer"
              >
                {soxBusy ? t.common.loading : t.platformHud.requestSoxAccessBtn}
              </button>
            </div>
          </form>
        </div>
      )}
    </header>
  );
};
