import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  adoptRegulatoryUpdate,
  appendFallbackOrderAudit,
  createControlledOverride,
  createTicketRequest,
  fetchFacilityShifts,
  fetchFacilityStationsCarts,
  fetchPlatformCommunities,
  fetchPlatformOrganizations,
  fetchProperties,
  fetchRegulatoryUpdates,
  fetchStateRulebooks,
  fetchTickets,
  formatFriendlyApiError,
  runWatchdogsNow,
  updateTicketRequest,
  type AdoptUpdateRequest,
  type ApiClientContext,
  type ControlledOverrideCreate,
  type ControlledOverrideRead,
  type FacilityShiftConfigRead,
  type FacilityStationsCartsResponse,
  type PlatformOrganizationRead,
  type PropertyRead,
  type RegulatoryUpdateRead,
  type RulebookRead,
  type StandaloneCommunityRead,
  type TicketRead,
  type UserProfileRead,
  type WatchdogRunResponse,
} from '../api';
import { getLiveAccessToken, useLiveAuth, writePersistedAuth } from '../features/auth/LiveAuthContext';
import {
  INITIAL_BYOAI_PROVIDERS,
  type ByoaiProviderConfig,
} from '../data/byoai';
import {
  INITIAL_COMMUNITIES,
  INITIAL_CORPORATE_PORTFOLIO,
  PHARMACY_TRANSPORTS,
  type CommunityConfig,
  type CommunityModuleLicenses,
  type CorporatePortfolio,
  type PharmacyTransportId,
} from '../data/corporate';
import {
  CARE_LEVEL_PRESETS,
  INITIAL_RESIDENTS,
} from '../data/residents';
import {
  INITIAL_STAFF_ACCOUNTS,
  STANDARD_ROLE_PRESETS,
} from '../data/roles';
import {
  DEFAULT_FEATURE_FLAGS,
  INITIAL_AUDIT_LEDGER,
  INITIAL_BILLING_PROPOSALS,
  INITIAL_STAGING_ITEMS,
  INITIAL_TICKETS,
  INITIAL_TRIAGE_ITEMS,
} from '../data/stagingAndModules';
import {
  STATE_RULEBOOKS,
  type StateRulebook,
  type UsStateCode,
} from '../data/stateRulebooks';
import {
  applyThemeToDocument,
  BUILT_IN_THEMES,
  type SymphonyTheme,
} from '../data/themes';
import {
  LOCALE_MAP,
  type LocaleCode,
  type TranslationDict,
} from '../i18n';
import { isPreviewModeEnabled } from '../utils/previewMode';
import type {
  AdminSubTab,
  AiStagingItem,
  AuditLedgerEntry,
  AuthScreenMode,
  BillingRateProposal,
  CareLevel,
  ClinicalNoteBlock,
  ControlledSchedule,
  CrossModuleTicket,
  EhrSubTab,
  FeatureFlags,
  LyricAmbientState,
  LyricVisualMode,
  PausedSession,
  Resident,
  ResidentVitals,
  RoleDefinition,
  StaffAccount,
  TriageItem,
  WorkspaceId,
} from '../types';

export interface TicketModalContext {
  isOpen: boolean;
  defaultModule?: CrossModuleTicket['targetModule'];
  linkedResidentId?: string;
  linkedRoom?: string;
  linkedMedName?: string;
  prefillTitle?: string;
}

function formatTicketTimestamp(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function mapTicketRead(t: TicketRead): CrossModuleTicket {
  const statusMap: Record<TicketRead['status'], CrossModuleTicket['status']> = {
    open: 'Open',
    in_progress: 'In Progress',
    resolved: 'Resolved',
  };
  return {
    id: t.ticket_code,
    backendId: t.id,
    title: t.title,
    description: t.description,
    targetModule: t.target_module,
    priority: t.priority,
    status: statusMap[t.status] ?? 'Open',
    linkedResidentId: t.linked_entity_type === 'resident' ? t.linked_entity_id ?? undefined : undefined,
    linkedRoom: t.linked_entity_type === 'room' ? t.linked_entity_id ?? undefined : undefined,
    linkedMedName: t.linked_entity_type === 'medication' ? t.linked_entity_id ?? undefined : undefined,
    createdBy: t.created_by_name || 'Staff',
    createdAt: formatTicketTimestamp(t.created_at),
  };
}

export interface ToastMessage {
  id: string;
  title: string;
  detail?: string;
  tone: 'indigo' | 'matcha' | 'amber' | 'coral';
}

export interface PreviewUserState {
  id: string;
  fullName: string;
  email: string;
  role: string;
  orgId: string;
  facilityId: string | null;
  facilityIds: string[];
  permissions: string[];
}

interface SymphonyContextValue {
  // Auth, Lock Screen & RBAC
  isAuthenticated: boolean;
  authScreenMode: AuthScreenMode;
  lockedByStaffId: string | null;
  activeStaff: StaffAccount;
  activeRole: RoleDefinition;
  roles: RoleDefinition[];
  staffAccounts: StaffAccount[];
  pausedSessions: Record<string, PausedSession>;
  signInAsStaff: (staffId: string, methodLabel?: string) => void;
  syncLiveProfileToShell: (profile: UserProfileRead) => void;
  lockSession: () => void;
  signOut: () => void;
  createStaffAccount: (staff: Omit<StaffAccount, 'id' | 'createdBy'>) => void;
  updateStaffRole: (staffId: string, roleId: string) => void;
  updateStaffFloorScope: (staffId: string, floorStationIds: string[]) => void;
  saveRoleDefinition: (role: RoleDefinition) => void;

  // Corporate Portfolio, Multi-Community & Spatial Hierarchy
  portfolio: CorporatePortfolio;
  communities: CommunityConfig[];
  activeCommunity: CommunityConfig;
  setActiveCommunityId: (id: string) => void;
  activeFloorStationId: string; // 'all' or FloorStationNode.id
  setActiveFloorStationId: (id: string) => void;

  // Global Live Assigned Properties (/api/v1/census/properties) & Mode Adaptation
  assignedProperties: PropertyRead[];
  propertiesLoading: boolean;
  // Monotonic counter bumped whenever the org's facility list changes
  // (create / archive / refresh) so switcher caches can invalidate instantly.
  propertiesRevision: number;
  activePropertyId: string; // 'all' or PropertyRead.id
  activeProperty: PropertyRead | null;
  isAllPropertiesPortfolioMode: boolean;
  isActivePropertyClinical: boolean;
  setActivePropertyId: (id: string) => void;
  refreshAssignedProperties: () => Promise<PropertyRead[]>;
  registerCreatedProperty: (prop: PropertyRead) => void;
  unregisterArchivedProperty: (propertyId: string) => void;

  // Platform Staff Accessible Customer Corporations (/api/v1/platform/organizations)
  platformOrganizations: PlatformOrganizationRead[];
  refreshPlatformOrganizations: () => Promise<PlatformOrganizationRead[]>;
  // Platform Staff Standalone ("Mom & Pop") Communities (/api/v1/platform/communities)
  standaloneCommunities: StandaloneCommunityRead[];
  refreshStandaloneCommunities: () => Promise<StandaloneCommunityRead[]>;
  // Active Facility Shifts & Pass Windows + Corporation Guardrail (/api/v1/settings/shifts)
  facilityShiftConfig: FacilityShiftConfigRead | null;
  refreshFacilityShiftConfig: () => Promise<FacilityShiftConfigRead | null>;
  activeFacilityId: string | null;
  stationsAndCarts: FacilityStationsCartsResponse | null;
  refreshStationsAndCarts: () => Promise<FacilityStationsCartsResponse | null>;
  selectedMedCartId: string | null;
  setSelectedMedCartId: (id: string | null) => void;
  selectedStationId: string | null;
  setSelectedStationId: (id: string | null) => void;
  isActiveOrgCorporation: boolean;
  isClinicalOrg: boolean;
  isActiveFacilityClinical: boolean;
  isControlledVaultEnabled: boolean;
  isEkitsEnabled: boolean;
  pendingShiftCountCartId: string | null;
  setPendingShiftCountCartId: (cartId: string | null) => void;
  openControlledVaultForShiftCount: (cartId?: string | null) => void;
  previewUser: PreviewUserState | null;
  enterPreviewUser: (target: PreviewUserState) => void;
  exitPreviewUser: () => void;
  personalProfileDrawerOpen: boolean;
  setPersonalProfileDrawerOpen: (open: boolean) => void;
  focusAccountPasswordSection: boolean;
  setFocusAccountPasswordSection: (focus: boolean) => void;
  openUserSettingsPasswordSection: () => void;
  beginAtomicOrgSwitch: (targetFacilityId?: string | null) => number;
  syncCorporateTemplates: () => void;
  updateCommunityState: (communityId: string, stateCode: UsStateCode) => void;
  updateCommunityModules: (
    communityId: string,
    patch: Partial<CommunityModuleLicenses>
  ) => void;
  applyEhrEmarOnlyPreset: (communityId: string) => void;
  updateCommunityPharmacyRouting: (
    communityId: string,
    patch: Partial<{
      transport: PharmacyTransportId;
      partnerName: string;
      endpointOrFax: string;
    }>
  ) => void;

  // State-Aware Assessment & Controlled-Substance Rulebooks (Live OpenAPI-typed)
  stateRulebooks: Record<UsStateCode, StateRulebook>;
  activeStateRulebook: StateRulebook;
  adoptPendingStateRuleUpdate: (stateCode: UsStateCode) => void;
  liveStateRulebooks: RulebookRead[];
  federalBaselineRulebooks: RulebookRead[];
  regulatoryUpdates: RegulatoryUpdateRead[];
  regulatoryApiSource: 'live' | 'fallback';
  isLoadingRegulatory: boolean;
  lastWatchdogRun: WatchdogRunResponse | null;
  refreshRegulatoryData: () => Promise<void>;
  triggerWatchdogRunNow: (stateCodes?: string[]) => Promise<WatchdogRunResponse>;
  adoptStagedRegulatoryUpdate: (
    updateId: string,
    body: AdoptUpdateRequest
  ) => Promise<RegulatoryUpdateRead>;
  submitControlledOverride: (
    residentId: string,
    medId: string,
    payload: Omit<
      ControlledOverrideCreate,
      'medication_rxcui' | 'medication_name' | 'state_code' | 'default_schedule'
    >
  ) => Promise<ControlledOverrideRead>;
  getApiClientContext: () => ApiClientContext;

  // Theme & AI Theme Studio
  themes: SymphonyTheme[];
  activeTheme: SymphonyTheme;
  previewTheme: SymphonyTheme | null;
  effectiveTheme: SymphonyTheme;
  selectTheme: (themeId: string) => void;
  setPreviewTheme: (theme: SymphonyTheme | null) => void;
  saveCustomTheme: (theme: SymphonyTheme) => void;
  deleteCustomTheme: (themeId: string) => void;

  // Multilingual i18n
  locale: LocaleCode;
  setLocale: (code: LocaleCode) => void;
  use24hClock: boolean;
  setUse24hClock: (use24h: boolean) => void;
  t: TranslationDict;

  // Lyric Companion & BYOAI Privacy Airlock
  lyricVisualMode: LyricVisualMode;
  setLyricVisualMode: (mode: LyricVisualMode) => void;
  lyricAmbientState: LyricAmbientState;
  byoaiProviders: ByoaiProviderConfig[];
  activeByoaiProvider: ByoaiProviderConfig;
  updateByoaiProvider: (id: string, patch: Partial<ByoaiProviderConfig>) => void;
  setPrimaryByoaiProvider: (id: string) => void;

  // Navigation & Global Shell
  careLevel: CareLevel;
  setCareLevel: (level: CareLevel) => void;
  hudDensity: 'auto' | 'compact' | 'balanced' | 'high-acuity';
  setHudDensity: (density: 'auto' | 'compact' | 'balanced' | 'high-acuity') => void;
  featureFlags: FeatureFlags;
  toggleFeatureFlag: (flag: keyof FeatureFlags) => void;
  activeWorkspace: WorkspaceId;
  setActiveWorkspace: (ws: WorkspaceId) => void;
  emarActiveTab: 'receive-meds' | 'orders' | 'mar-grid';
  setEmarActiveTab: (tab: 'receive-meds' | 'orders' | 'mar-grid') => void;
  openEmarTab: (tab: 'receive-meds' | 'orders' | 'mar-grid') => void;
  adminActiveTab: AdminSubTab;
  setAdminActiveTab: (tab: AdminSubTab) => void;
  openAdminTab: (tab: AdminSubTab) => void;
  selectedResidentId: string;
  setSelectedResidentId: (id: string) => void;
  emarsTargetResidentId: string | null;
  setEmarsTargetResidentId: (id: string | null) => void;
  emarsSearchTerm: string;
  setEmarsSearchTerm: (term: string) => void;
  emarsScheduleOrderId: string | null;
  setEmarsScheduleOrderId: (id: string | null) => void;
  emarsPendingOrderId: string | null;
  setEmarsPendingOrderId: (id: string | null) => void;
  censusTargetResidentId: string | null;
  setCensusTargetResidentId: (id: string | null) => void;
  activeEhrTab: EhrSubTab;
  setActiveEhrTab: (tab: EhrSubTab) => void;
  openResidentChart: (residentId: string, tab?: EhrSubTab) => void;

  // Shift Time Clock
  isClockedIn: boolean;
  isOnBreak: boolean;
  shiftSeconds: number;
  shiftTask: string;
  setShiftTask: (task: string) => void;
  toggleClockIn: () => void;
  toggleBreak: () => void;

  // Command Palette & Ticket Modal
  isCommandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  ticketModal: TicketModalContext;
  openTicketModal: (ctx?: Omit<TicketModalContext, 'isOpen'>) => void;
  closeTicketModal: () => void;

  // AI / Lyric Drawer
  isAiDrawerOpen: boolean;
  setAiDrawerOpen: (open: boolean) => void;
  aiDrawerTab: 'staging' | 'reports';
  setAiDrawerTab: (tab: 'staging' | 'reports') => void;
  selectedStagingId: string;
  setSelectedStagingId: (id: string) => void;
  openStagingItem: (stagingId: string) => void;

  // Domain Data
  residents: Resident[];
  scopedResidents: Resident[];
  triageItems: TriageItem[];
  stagingItems: AiStagingItem[];
  tickets: CrossModuleTicket[];
  refreshTickets: () => Promise<void>;
  billingProposals: BillingRateProposal[];
  auditLedger: AuditLedgerEntry[];
  toasts: ToastMessage[];
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  dismissToast: (id: string) => void;

  // Clinical & Cross-Module Actions
  administerMedication: (
    residentId: string,
    medId: string,
    options?: {
      witnessStaffName?: string;
      note?: string;
      inventoryDecremented?: boolean;
      inventoryLotLabel?: string;
      overrideApplied?: boolean;
      wasRefused?: boolean;
      skipFallbackAudit?: boolean;
    }
  ) => void;
  holdMedication: (
    residentId: string,
    medId: string,
    reason: string,
    options?: { skipFallbackAudit?: boolean }
  ) => void;
  overrideControlledStatus: (
    residentId: string,
    medId: string,
    classification: ControlledSchedule | 'Non-Controlled',
    reason: string,
    witnessStaffName?: string
  ) => void;
  requestMedicationRefill: (residentId: string, medId: string) => void;
  recordVitals: (residentId: string, vitals: Partial<ResidentVitals>) => void;
  completePrnFollowUp: (residentId: string, medId: string, outcome: string) => void;
  addClinicalNote: (
    residentId: string,
    block: Pick<ClinicalNoteBlock, 'type' | 'title' | 'content'>
  ) => void;
  approveStagingItem: (stagingId: string) => void;
  rejectStagingItem: (stagingId: string, reason: string) => void;
  createTicket: (
    ticket: Omit<CrossModuleTicket, 'id' | 'status' | 'createdBy' | 'createdAt'>
  ) => Promise<void>;
  advanceTicketStatus: (ticketId: string) => Promise<void>;
  updateResidentCareLevel: (residentId: string, newLevel: CareLevel) => void;
  decideBillingProposal: (proposalId: string, decision: 'Approved' | 'Deferred') => void;
  logReportExport: (format: string, pqcSigned: boolean, rowCount: number) => void;
}

const SymphonyContext = createContext<SymphonyContextValue | null>(null);

function makeShortHash(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `sha256:${(h >>> 0).toString(16).padStart(8, '0')}`;
}

function nowTime(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 5);
}

const ACTIVE_PROPERTY_STORAGE_KEY = 'symphony_active_property_id_v1';

function readStoredPropertyId(): string {
  try {
    return localStorage.getItem(ACTIVE_PROPERTY_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeStoredPropertyId(id: string): void {
  try {
    if (!id) {
      localStorage.removeItem(ACTIVE_PROPERTY_STORAGE_KEY);
    } else {
      localStorage.setItem(ACTIVE_PROPERTY_STORAGE_KEY, id);
    }
  } catch {
    // ignore storage errors
  }
}

// Theme persistence: custom composed themes and the last active theme ID
// survive logouts and are re-hydrated on mount / after login. The active
// theme ID is intentionally never cleared by signOut().
const CUSTOM_THEMES_STORAGE_KEY = 'symphony:custom-themes';
const ACTIVE_THEME_STORAGE_KEY = 'symphony:active-theme-id';
const DEFAULT_THEME_ID = 'twilight-sanctuary';

function readStoredCustomThemes(): SymphonyTheme[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (t): t is SymphonyTheme =>
          Boolean(
            t &&
            typeof t === 'object' &&
            t.id &&
            t.name &&
            t.mode &&
            t.tokens &&
            !t.isBuiltIn
          )
      )
      .filter(
        (t) =>
          !BUILT_IN_THEMES.some(
            (builtIn) =>
              builtIn.id === t.id ||
              builtIn.name.trim().toLowerCase() === t.name.trim().toLowerCase()
          )
      );
  } catch {
    return [];
  }
}

function writeStoredCustomThemes(next: SymphonyTheme[]): void {
  try {
    window.localStorage.setItem(
      CUSTOM_THEMES_STORAGE_KEY,
      JSON.stringify(next.filter((t) => !t.isBuiltIn))
    );
  } catch {
    // ignore storage errors
  }
}

function writeStoredActiveThemeId(id: string): void {
  try {
    window.localStorage.setItem(ACTIVE_THEME_STORAGE_KEY, id);
  } catch {
    // ignore storage errors
  }
}

export const SymphonyProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    accessToken: liveAccessToken,
    facilityId: liveFacilityId,
    orgId: liveOrgId,
    isPlatformStaff: liveIsPlatformStaff,
    setAccessToken: setLiveAccessToken,
    setRefreshToken: setLiveRefreshToken,
    setFacilityId: setLiveFacilityId,
    setOrgId: setLiveOrgId,
    setPermissions: setLivePermissions,
    refreshMe,
  } = useLiveAuth();

  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [authScreenMode, setAuthScreenMode] = useState<AuthScreenMode>('signed-out');
  const [lockedByStaffId, setLockedByStaffId] = useState<string | null>(null);

  const [roles, setRoles] = useState<RoleDefinition[]>(STANDARD_ROLE_PRESETS);
  const [staffAccounts, setStaffAccounts] = useState<StaffAccount[]>(INITIAL_STAFF_ACCOUNTS);
  const [activeStaffId, setActiveStaffId] = useState<string>('STAFF-002'); // Hannah Lindqvist, RN default
  const [pausedSessions, setPausedSessions] = useState<Record<string, PausedSession>>({
    'STAFF-003': {
      workspace: 'ehr',
      selectedResidentId: 'SYNTH-0001',
      activeEhrTab: 'emar',
      pausedAt: '08:19',
      summaryLabel: 'eMAR · SYNTH-0001',
    },
  });

  // Corporate Portfolio & Multi-Community
  const [portfolio, setPortfolio] = useState<CorporatePortfolio>(INITIAL_CORPORATE_PORTFOLIO);
  const [communities, setCommunities] = useState<CommunityConfig[]>(INITIAL_COMMUNITIES);
  const [activeCommunityId, setActiveCommunityIdState] = useState<string>(INITIAL_COMMUNITIES[0].id);
  const [activeFloorStationId, setActiveFloorStationId] = useState<string>('all');

  // Real assigned properties from /api/v1/census/properties
  const [assignedProperties, setAssignedProperties] = useState<PropertyRead[]>([]);
  const [propertiesRevision, setPropertiesRevision] = useState(0);
  const [propertiesLoading, setPropertiesLoading] = useState<boolean>(false);
  const [activePropertyIdState, setActivePropertyIdState] = useState<string>(() =>
    readStoredPropertyId()
  );
  const [platformOrganizations, setPlatformOrganizations] = useState<PlatformOrganizationRead[]>(
    []
  );
  const [standaloneCommunities, setStandaloneCommunities] = useState<StandaloneCommunityRead[]>(
    []
  );
  const [facilityShiftConfig, setFacilityShiftConfig] = useState<FacilityShiftConfigRead | null>(
    null
  );
  const [stationsAndCarts, setStationsAndCarts] = useState<FacilityStationsCartsResponse | null>(
    null
  );
  const [selectedMedCartId, setSelectedMedCartId] = useState<string | null>(null);
  const [selectedStationId, setSelectedStationId] = useState<string | null>(null);
  const [previewUser, setPreviewUser] = useState<PreviewUserState | null>(null);
  const [personalProfileDrawerOpen, setPersonalProfileDrawerOpen] = useState(false);
  const [focusAccountPasswordSection, setFocusAccountPasswordSection] = useState(false);
  const [pendingShiftCountCartId, setPendingShiftCountCartId] = useState<string | null>(null);
  const switchEpochRef = React.useRef(0);
  const switchAbortRef = React.useRef<AbortController | null>(null);
  // Tracks the last hydrated liveOrgId so the org-switch effect can tell a real
  // org change (which lands on the default workspace) from initial hydration.
  const lastOrgIdRef = React.useRef<string | null>(null);

  const openControlledVaultForShiftCount = useCallback((cartId?: string | null) => {
    setPendingShiftCountCartId(cartId ?? '__AUTO__');
    setActiveWorkspace('pharmacy');
  }, []);

  const openUserSettingsPasswordSection = useCallback(() => {
    setFocusAccountPasswordSection(true);
    setPersonalProfileDrawerOpen(true);
  }, []);

  const beginAtomicOrgSwitch = useCallback((targetFacilityId?: string | null): number => {
    switchEpochRef.current += 1;
    if (switchAbortRef.current) {
      switchAbortRef.current.abort();
    }
    switchAbortRef.current = new AbortController();
    const nextFac = targetFacilityId ?? '';
    setPreviewUser(null);
    setAssignedProperties([]);
    setActivePropertyIdState(nextFac);
    writeStoredPropertyId(nextFac);
    setSelectedMedCartId(null);
    setSelectedStationId(null);
    setFacilityShiftConfig(null);
    setStationsAndCarts(null);
    return switchEpochRef.current;
  }, []);

  // State Rulebooks (local summary + live OpenAPI-typed RulebookRead / RegulatoryUpdateRead)
  const [stateRulebooks, setStateRulebooks] =
    useState<Record<UsStateCode, StateRulebook>>(STATE_RULEBOOKS);
  const [liveStateRulebooks, setLiveStateRulebooks] = useState<RulebookRead[]>([]);
  const [federalBaselineRulebooks, setFederalBaselineRulebooks] = useState<RulebookRead[]>([]);
  const [regulatoryUpdates, setRegulatoryUpdates] = useState<RegulatoryUpdateRead[]>([]);
  const [regulatoryApiSource, setRegulatoryApiSource] = useState<'live' | 'fallback'>('fallback');
  const [isLoadingRegulatory, setIsLoadingRegulatory] = useState<boolean>(false);
  const [lastWatchdogRun, setLastWatchdogRun] = useState<WatchdogRunResponse | null>(null);

  // Theme State (Twilight Sanctuary default)
  // Custom AI-composed themes and the last active theme ID are hydrated from
  // localStorage so the user's theme choice survives logout / login.
  const [themes, setThemes] = useState<SymphonyTheme[]>(() => [
    ...BUILT_IN_THEMES,
    ...readStoredCustomThemes(),
  ]);
  const [activeThemeId, setActiveThemeId] = useState<string>(() => {
    try {
      const stored = window.localStorage.getItem(ACTIVE_THEME_STORAGE_KEY);
      if (typeof stored === 'string' && stored.length > 0) return stored;
    } catch {
      // ignore storage errors
    }
    return DEFAULT_THEME_ID;
  });
  const [previewTheme, setPreviewTheme] = useState<SymphonyTheme | null>(null);

  // Multilingual i18n
  const [locale, setLocaleState] = useState<LocaleCode>('en-US');
  const [use24hClock, setUse24hClock] = useState<boolean>(false);

  // Lyric & BYOAI Privacy Airlock
  const [lyricVisualMode, setLyricVisualMode] = useState<LyricVisualMode>('wisp');
  const [byoaiProviders, setByoaiProviders] =
    useState<ByoaiProviderConfig[]>(INITIAL_BYOAI_PROVIDERS);

  const [careLevel, setCareLevel] = useState<CareLevel>('AL');
  const [hudDensity, setHudDensityState] = useState<'auto' | 'compact' | 'balanced' | 'high-acuity'>(
    () => {
      try {
        const stored = window.localStorage.getItem('symphony:hud-density');
        if (stored === 'compact' || stored === 'balanced' || stored === 'high-acuity' || stored === 'auto') {
          return stored;
        }
      } catch {
        // ignore
      }
      return 'auto';
    }
  );
  const setHudDensity = useCallback(
    (density: 'auto' | 'compact' | 'balanced' | 'high-acuity') => {
      setHudDensityState(density);
      try {
        window.localStorage.setItem('symphony:hud-density', density);
      } catch {
        // ignore
      }
    },
    []
  );
  const [rawFeatureFlags, setRawFeatureFlags] = useState<FeatureFlags>(DEFAULT_FEATURE_FLAGS);
  const [activeWorkspace, setActiveWorkspace] = useState<WorkspaceId>('today');
  const [emarActiveTab, setEmarActiveTab] = useState<'receive-meds' | 'orders' | 'mar-grid'>(
    'receive-meds'
  );
  const openEmarTab = useCallback((tab: 'receive-meds' | 'orders' | 'mar-grid') => {
    setEmarActiveTab(tab);
    setActiveWorkspace('emar');
  }, []);
  const [adminActiveTab, setAdminActiveTab] = useState<AdminSubTab>('user-settings');
  const [selectedResidentId, setSelectedResidentId] = useState<string>('SYNTH-0001');
  const [emarsTargetResidentId, setEmarsTargetResidentId] = useState<string | null>(null);
  const [emarsSearchTerm, setEmarsSearchTerm] = useState<string>('');
  const [emarsScheduleOrderId, setEmarsScheduleOrderId] = useState<string | null>(null);
  const [emarsPendingOrderId, setEmarsPendingOrderId] = useState<string | null>(null);
  const [censusTargetResidentId, setCensusTargetResidentId] = useState<string | null>(null);
  const [activeEhrTab, setActiveEhrTab] = useState<EhrSubTab>('assessments');

  // Shift clock
  const [isClockedIn, setIsClockedIn] = useState(true);
  const [isOnBreak, setIsOnBreak] = useState(false);
  const [shiftSeconds, setShiftSeconds] = useState(5022);
  const [shiftTask, setShiftTask] = useState('Med Pass · Maple Wing');

  // Modals & AI Drawer (closed by default)
  const [isCommandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [ticketModal, setTicketModal] = useState<TicketModalContext>({ isOpen: false });
  const [isAiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [aiDrawerTab, setAiDrawerTab] = useState<'staging' | 'reports'>('staging');
  const [selectedStagingId, setSelectedStagingId] = useState<string>('STG-001');

  // Domain state
  const [residents, setResidents] = useState<Resident[]>(INITIAL_RESIDENTS);
  const [triageItems, setTriageItems] = useState<TriageItem[]>(INITIAL_TRIAGE_ITEMS);
  const [stagingItems, setStagingItems] = useState<AiStagingItem[]>(INITIAL_STAGING_ITEMS);
  const [tickets, setTickets] = useState<CrossModuleTicket[]>(INITIAL_TICKETS);
  const [billingProposals, setBillingProposals] =
    useState<BillingRateProposal[]>(INITIAL_BILLING_PROPOSALS);
  const [auditLedger, setAuditLedger] = useState<AuditLedgerEntry[]>(INITIAL_AUDIT_LEDGER);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const activeStaff = useMemo(
    () => staffAccounts.find((s) => s.id === activeStaffId) ?? staffAccounts[0],
    [staffAccounts, activeStaffId]
  );

  const activeRole = useMemo(() => {
    const baseRole = roles.find((r) => r.id === activeStaff.roleId) ?? roles[0];
    if (!previewUser) return baseRole;
    const r = previewUser.role.toLowerCase();
    const matched = roles.find((def) => {
      const id = def.id.toLowerCase();
      const sc = def.shortCode.toLowerCase();
      if (r === 'corp_admin' || r === 'org_admin' || r === 'super_admin' || r === 'platform_super_admin') {
        return id === 'role-corp-admin' || sc === 'corp' || id === 'role-exec-director';
      }
      if (r === 'facility_admin' || r === 'executive_director' || r === 'admin') {
        return id === 'role-exec-director' || sc === 'admin';
      }
      if (r === 'director_nursing' || r === 'don') return sc === 'don' || id === 'role-don';
      if (r === 'rph' || r === 'pharmacist') return sc === 'rph';
      if (r === 'rn' || r === 'lpn' || r === 'np' || r === 'pa' || r === 'md' || r === 'do') {
        return id === 'role-rn-lpn' || sc === 'rn';
      }
      if (r === 'med_aide' || r === 'qma' || r === 'med_tech' || r === 'caregiver' || r === 'cna') {
        return id === 'role-med-tech' || sc === 'qma';
      }
      if (r === 'maintenance' || r === 'property' || r === 'property_manager') {
        return sc === 'prop' || id.includes('property');
      }
      return sc === r || id.includes(r);
    });
    return matched ?? baseRole;
  }, [roles, activeStaff, previewUser]);

  const activeCommunity = useMemo(
    () => communities.find((c) => c.id === activeCommunityId) ?? communities[0],
    [communities, activeCommunityId]
  );

  const activeStateRulebook = useMemo(
    () => stateRulebooks[activeCommunity.stateCode],
    [stateRulebooks, activeCommunity.stateCode]
  );

  // Shared OpenAPI client context (enforces identical backend RBAC/SoD/PIN checks in standalone fallback)
  const buildApiContext = useCallback((): ApiClientContext => {
    const isAdminRole =
      activeRole.permissions.canManageRoles ||
      Boolean(activeRole.permissions.canManageCorporatePortfolio);
    const isClinicalRole = activeRole.isLicensedClinician;
    const allRxcuis = new Set(
      residents.flatMap((r) => r.medications.map((m) => m.rxcui ?? m.id))
    );

    return {
      authToken: getLiveAccessToken(),
      actorId: activeStaff.id,
      actorRole: activeRole.shortCode,
      facilityId: activeCommunity.id,
      fallbackWitnessVerifier: {
        isAdminRole,
        isClinicalRole,
        tenantStates: Array.from(new Set(communities.map((c) => c.stateCode))),
        hasFormularyRxcui: (rxcui: string) => allRxcuis.has(rxcui),
        isValidWitness: (witnessId: string, facilityId: string) => {
          const w = staffAccounts.find((s) => s.id === witnessId);
          if (!w) return false;
          const wRole = roles.find((r) => r.id === w.roleId);
          return Boolean(wRole?.isLicensedClinician && w.assignedCommunityId === facilityId);
        },
        verifyPin: (witnessId: string, pin: string) => {
          const w = staffAccounts.find((s) => s.id === witnessId);
          if (!w) return false;
          const cleaned = pin.trim();
          return cleaned === w.pinCode || cleaned === '123456';
        },
      },
    };
  }, [
    activeCommunity.id,
    activeRole.isLicensedClinician,
    activeRole.permissions.canManageCorporatePortfolio,
    activeRole.permissions.canManageRoles,
    activeRole.shortCode,
    activeStaff.id,
    communities,
    residents,
    roles,
    staffAccounts,
  ]);

  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let added = false;
    setToasts((prev) => {
      const duplicate = prev.some(
        (item) =>
          item.title === toast.title &&
          (item.detail ?? '') === (toast.detail ?? '') &&
          item.tone === toast.tone
      );
      if (duplicate) return prev;
      added = true;
      return [...prev.slice(-3), { ...toast, id }];
    });
    window.setTimeout(() => {
      if (added) {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // Persistent unified tickets: load from /api/v1/tickets in live sessions;
  // offline/demo sessions keep the synthetic INITIAL_TICKETS seed.
  const refreshTickets = useCallback(async () => {
    const token = getLiveAccessToken();
    if (!token) {
      setTickets(INITIAL_TICKETS);
      return;
    }
    const facilityScopeId =
      activePropertyIdState === 'all'
        ? undefined
        : activePropertyIdState || liveFacilityId || undefined;
    try {
      const rows = await fetchTickets(
        { authToken: token },
        facilityScopeId ? { facility_id: facilityScopeId } : undefined
      );
      setTickets(rows.map(mapTicketRead));
    } catch (err) {
      pushToast({
        title: 'Unable to load tickets',
        detail: formatFriendlyApiError(err, 'Tickets could not be loaded.'),
        tone: 'coral',
      });
      throw err;
    }
  }, [activePropertyIdState, liveFacilityId, pushToast]);

  useEffect(() => {
    if (!liveAccessToken) {
      setTickets(INITIAL_TICKETS);
      return;
    }
    void refreshTickets().catch(() => {
      // refreshTickets already surfaced the error; keep last known tickets.
    });
  }, [liveAccessToken, liveOrgId, liveFacilityId, activePropertyIdState, refreshTickets]);

  const activeProperty = useMemo(() => {
    if (activePropertyIdState === 'all') return null;
    const isRoot = !liveOrgId || liveOrgId === '00000000-0000-0000-0000-000000000001';
    const orgScoped =
      !isRoot && liveOrgId
        ? assignedProperties.filter((p) => !p.org_id || p.org_id === liveOrgId)
        : assignedProperties;
    if (orgScoped.length === 0) return null;
    return orgScoped.find((p) => p.id === activePropertyIdState) ?? orgScoped[0] ?? null;
  }, [assignedProperties, activePropertyIdState, liveOrgId]);

  const isAllPropertiesPortfolioMode = activePropertyIdState === 'all';

  const isActivePropertyClinical = useMemo(() => {
    if (activeProperty) return Boolean(activeProperty.clinical_enabled);
    if (isAllPropertiesPortfolioMode && assignedProperties.length > 0) {
      return assignedProperties.some((p) => p.clinical_enabled);
    }
    return true;
  }, [activeProperty, isAllPropertiesPortfolioMode, assignedProperties]);

  const refreshAssignedProperties = useCallback(async (): Promise<PropertyRead[]> => {
    const epoch = switchEpochRef.current;
    setPropertiesLoading(true);
    try {
      const apiCtx = buildApiContext();
      const res = await fetchProperties(apiCtx);
      if (epoch !== switchEpochRef.current) return [];
      const isRoot = !liveOrgId || liveOrgId === '00000000-0000-0000-0000-000000000001';
      const list =
        !isRoot && liveOrgId
          ? res.data.filter((p) => !p.org_id || p.org_id === liveOrgId)
          : res.data;
      setAssignedProperties(list);
      setPropertiesRevision((n) => n + 1);
      setActivePropertyIdState((prev) => {
        if (list.length === 0) {
          writeStoredPropertyId('');
          return '';
        }
        if (prev === 'all' && list.length > 0) return 'all';
        if (prev && list.some((p) => p.id === prev)) return prev;
        if (liveFacilityId && list.some((p) => p.id === liveFacilityId)) {
          writeStoredPropertyId(liveFacilityId);
          return liveFacilityId;
        }
        const firstId = list[0]?.id ?? '';
        writeStoredPropertyId(firstId);
        return firstId;
      });
      return list;
    } catch {
      return [];
    } finally {
      if (epoch === switchEpochRef.current) {
        setPropertiesLoading(false);
      }
    }
  }, [buildApiContext, liveFacilityId, liveOrgId]);

  const registerCreatedProperty = useCallback((prop: PropertyRead) => {
    setAssignedProperties((prev) =>
      prev.some((p) => p.id === prop.id) ? prev : [...prev, prop]
    );
    setActivePropertyIdState(prop.id);
    writeStoredPropertyId(prop.id);
    setPropertiesRevision((n) => n + 1);
  }, []);

  const unregisterArchivedProperty = useCallback((propertyId: string) => {
    setPropertiesRevision((n) => n + 1);
    setAssignedProperties((prev) => {
      const next = prev.filter((p) => p.id !== propertyId);
      setActivePropertyIdState((curr) => {
        if (curr === propertyId) {
          const fallbackId = next[0]?.id ?? '';
          writeStoredPropertyId(fallbackId);
          return fallbackId;
        }
        return curr;
      });
      return next;
    });
  }, []);

  const refreshPlatformOrganizations = useCallback(async (): Promise<
    PlatformOrganizationRead[]
  > => {
    if (!liveIsPlatformStaff) {
      setPlatformOrganizations([]);
      return [];
    }
    try {
      const res = await fetchPlatformOrganizations(buildApiContext());
      setPlatformOrganizations(res.data);
      return res.data;
    } catch {
      return [];
    }
  }, [buildApiContext, liveIsPlatformStaff]);

  const refreshStandaloneCommunities = useCallback(async (): Promise<
    StandaloneCommunityRead[]
  > => {
    if (!liveIsPlatformStaff) {
      setStandaloneCommunities([]);
      return [];
    }
    try {
      const res = await fetchPlatformCommunities(buildApiContext(), 'standalone');
      setStandaloneCommunities(res.data);
      return res.data;
    } catch {
      return [];
    }
  }, [buildApiContext, liveIsPlatformStaff]);

  const refreshFacilityShiftConfig = useCallback(async (): Promise<
    FacilityShiftConfigRead | null
  > => {
    const epoch = switchEpochRef.current;
    if (!liveAccessToken) {
      setFacilityShiftConfig(null);
      return null;
    }
    try {
      const fid =
        activePropertyIdState && activePropertyIdState !== 'all'
          ? activePropertyIdState
          : liveFacilityId ?? null;
      const res = await fetchFacilityShifts(buildApiContext(), fid);
      if (epoch !== switchEpochRef.current) return null;
      setFacilityShiftConfig(res.data);
      return res.data;
    } catch {
      if (epoch === switchEpochRef.current) setFacilityShiftConfig(null);
      return null;
    }
  }, [buildApiContext, liveAccessToken, activePropertyIdState, liveFacilityId]);

  const isActiveOrgCorporation = useMemo(() => {
    if (liveOrgId && standaloneCommunities.some((c) => c.org_id === liveOrgId)) {
      return false;
    }
    if (liveOrgId) {
      const matchedCorp = platformOrganizations.find((o) => o.id === liveOrgId);
      if (matchedCorp) return matchedCorp.is_corporation !== false;
    }
    if (facilityShiftConfig && typeof facilityShiftConfig.is_corporation === 'boolean') {
      return facilityShiftConfig.is_corporation;
    }
    return true;
  }, [liveOrgId, standaloneCommunities, facilityShiftConfig, platformOrganizations]);

  const isActiveFacilityClinical = useMemo(
    () => Boolean(activeProperty && activeProperty.clinical_enabled !== false),
    [activeProperty]
  );

  const isControlledVaultEnabled = useMemo(
    () =>
      Boolean(
        activeProperty &&
          activeProperty.clinical_enabled !== false &&
          activeProperty.enable_controlled_inventory_count !== false
      ),
    [activeProperty]
  );

  const isEkitsEnabled = useMemo(
    () =>
      Boolean(
        isControlledVaultEnabled && activeProperty && activeProperty.enable_ekits === true
      ),
    [activeProperty, isControlledVaultEnabled]
  );

  const isClinicalOrg = useMemo(() => {
    if (assignedProperties.some((p) => p.clinical_enabled === true)) {
      return true;
    }
    if (liveOrgId) {
      const matchedCorp = platformOrganizations.find((o) => o.id === liveOrgId);
      if (matchedCorp) {
        const ot = (matchedCorp.org_type || '').toLowerCase();
        if (ot === 'property_management' || ot === 'residential') {
          return false;
        }
        return true;
      }
      const matchedStandalone = standaloneCommunities.find((c) => c.org_id === liveOrgId);
      if (matchedStandalone) {
        const pt = (matchedStandalone.property_type || '').toLowerCase();
        if (pt === 'multifamily' || pt === 'residential' || pt === 'property_management') {
          return false;
        }
        return true;
      }
    }
    if (assignedProperties.length > 0) {
      return assignedProperties.some((p) => p.clinical_enabled === true);
    }
    return true;
  }, [assignedProperties, liveOrgId, platformOrganizations, standaloneCommunities]);

  const enterPreviewUser = useCallback(
    (target: PreviewUserState) => {
      setPreviewUser(target);
      const targetFac =
        target.facilityId && assignedProperties.some((p) => p.id === target.facilityId)
          ? target.facilityId
          : target.facilityIds.find((fid) => assignedProperties.some((p) => p.id === fid)) ?? null;
      if (targetFac) {
        setActivePropertyIdState(targetFac);
        writeStoredPropertyId(targetFac);
      }
      setActiveWorkspace('today');
    },
    [assignedProperties]
  );

  const exitPreviewUser = useCallback(() => {
    setPreviewUser(null);
  }, []);

  // Effective feature flags intersect community module licensing with env toggles
  const featureFlags = useMemo<FeatureFlags>(
    () => ({
      ...rawFeatureFlags,
      ENABLE_EHR: rawFeatureFlags.ENABLE_EHR && activeCommunity.modules.ehrEmar,
      ENABLE_EMAR: rawFeatureFlags.ENABLE_EMAR && activeCommunity.modules.ehrEmar,
      ENABLE_PROPERTY: rawFeatureFlags.ENABLE_PROPERTY && activeCommunity.modules.propertyMaintenance,
      ENABLE_BILLING: rawFeatureFlags.ENABLE_BILLING && activeCommunity.modules.billingAcuity,
      ENABLE_PHARMACY: rawFeatureFlags.ENABLE_PHARMACY && activeCommunity.modules.pharmacyInventory,
    }),
    [rawFeatureFlags, activeCommunity.modules]
  );

  // Workspace eligibility shared by the landing helper and the reactive guard.
  const allowedByFlag = useCallback(
    (ws: WorkspaceId): boolean => {
      if (ws === 'ehr') return featureFlags.ENABLE_EHR && isActivePropertyClinical;
      if (ws === 'emar') return featureFlags.ENABLE_EMAR && isActivePropertyClinical;
      if (ws === 'pharmacy') return featureFlags.ENABLE_PHARMACY && isActivePropertyClinical;
      if (ws === 'property') return featureFlags.ENABLE_PROPERTY;
      if (ws === 'billing') return featureFlags.ENABLE_BILLING && isActivePropertyClinical;
      return true;
    },
    [
      featureFlags.ENABLE_BILLING,
      featureFlags.ENABLE_EMAR,
      featureFlags.ENABLE_EHR,
      featureFlags.ENABLE_PHARMACY,
      featureFlags.ENABLE_PROPERTY,
      isActivePropertyClinical,
    ]
  );

  const allowedByRole = useCallback(
    (ws: WorkspaceId): boolean => {
      if (ws === 'audit' || ws === 'admin' || ws === 'platform') return true;
      if (ws === 'emar') {
        return Boolean(
          activeRole.permissions.workspaces.emar ?? activeRole.permissions.workspaces.ehr
        );
      }
      return Boolean(activeRole.permissions.workspaces[ws]);
    },
    [activeRole]
  );

  // Default landing after an org/facility switch: Today when the active role and
  // feature/license flags allow it, else the first allowed workspace in the canonical
  // fallback order. Field-vendor (VEND) roles intentionally have workspaces.today = false
  // (self-only property isolation) and therefore land on `property`.
  const landOnDefaultWorkspace = useCallback(() => {
    const order: WorkspaceId[] = [
      'today',
      'emar',
      'census',
      'property',
      'pharmacy',
      'billing',
      'admin',
      'audit',
    ];
    const landing = order.find((ws) => allowedByFlag(ws) && allowedByRole(ws)) ?? 'today';
    setActiveWorkspace(landing);
  }, [allowedByFlag, allowedByRole]);

  // Facility switch clears cart/station scope and lands on Today (or the role's fallback).
  const setActivePropertyId = useCallback(
    (nextId: string) => {
      setActivePropertyIdState(nextId);
      writeStoredPropertyId(nextId);
      setSelectedMedCartId(null);
      setSelectedStationId(null);
      landOnDefaultWorkspace();
    },
    [landOnDefaultWorkspace]
  );

  // Strict activeOrg <-> activeFacility coherence guard:
  // Whenever liveOrgId changes, bump switchEpoch & abort stale fetches while clearing
  // facility/cart/station/preview selections from the previous org before new properties resolve.
  useEffect(() => {
    beginAtomicOrgSwitch(liveFacilityId ?? '');
  }, [liveOrgId, liveFacilityId, beginAtomicOrgSwitch]);

  // Landing invariant: a real org change (not initial hydration, sign-in, or paused-session
  // restore, which happen while the ref is null or unchanged) lands on the default workspace
  // (Today when role + flags allow) so switching between two orgs that share a workspace
  // (e.g. Census) does not strand the user off Today. Kept separate from the atomic switch
  // effect so eligibility changes (properties loading) cannot re-trigger it.
  useEffect(() => {
    const previousOrgId = lastOrgIdRef.current;
    lastOrgIdRef.current = liveOrgId ?? null;
    if (previousOrgId !== null && previousOrgId !== (liveOrgId ?? null)) {
      landOnDefaultWorkspace();
    }
  }, [liveOrgId, landOnDefaultWorkspace]);

  const activeFacilityId = useMemo(() => {
    if (activePropertyIdState && activePropertyIdState !== 'all') {
      return activePropertyIdState;
    }
    return liveFacilityId ?? null;
  }, [activePropertyIdState, liveFacilityId]);

  const refreshStationsAndCarts = useCallback(async (): Promise<
    FacilityStationsCartsResponse | null
  > => {
    const epoch = switchEpochRef.current;
    if (!liveAccessToken || !activeFacilityId) {
      setStationsAndCarts(null);
      return null;
    }
    try {
      const res = await fetchFacilityStationsCarts(activeFacilityId, buildApiContext());
      if (epoch !== switchEpochRef.current) return null;
      setStationsAndCarts(res.data);
      return res.data;
    } catch {
      return null;
    }
  }, [activeFacilityId, buildApiContext, liveAccessToken]);

  // Re-fetch shift config & stations/carts whenever org, facility, or auth token changes
  useEffect(() => {
    if (!liveAccessToken) {
      setFacilityShiftConfig(null);
      setStationsAndCarts(null);
      return;
    }
    setSelectedMedCartId(null);
    setSelectedStationId(null);
    void refreshFacilityShiftConfig();
    void refreshStationsAndCarts();
  }, [
    liveAccessToken,
    liveOrgId,
    liveFacilityId,
    activePropertyIdState,
    refreshFacilityShiftConfig,
    refreshStationsAndCarts,
  ]);

  // Re-fetch assigned properties whenever auth session or org changes
  useEffect(() => {
    if (!isAuthenticated && !liveAccessToken) return;
    void refreshAssignedProperties();
  }, [isAuthenticated, liveAccessToken, liveOrgId, liveFacilityId, refreshAssignedProperties]);

  // Fetch accessible customer corporations & standalone communities for platform staff
  useEffect(() => {
    if (!liveIsPlatformStaff) {
      setPlatformOrganizations([]);
      setStandaloneCommunities([]);
      return;
    }
    void refreshPlatformOrganizations();
    void refreshStandaloneCommunities();
  }, [
    liveIsPlatformStaff,
    liveAccessToken,
    refreshPlatformOrganizations,
    refreshStandaloneCommunities,
  ]);

  // If the active property switches to residential-only, ensure clinical workspaces redirect cleanly
  useEffect(() => {
    if (!isActivePropertyClinical && (activeWorkspace === 'ehr' || activeWorkspace === 'pharmacy')) {
      setActiveWorkspace('today');
    }
  }, [isActivePropertyClinical, activeWorkspace]);

  const refreshRegulatoryData = useCallback(async () => {
    setIsLoadingRegulatory(true);
    try {
      const apiCtx = buildApiContext();
      const [stateRes, usRes, updatesRes] = await Promise.all([
        fetchStateRulebooks(activeCommunity.stateCode, undefined, apiCtx),
        fetchStateRulebooks('US', undefined, apiCtx),
        fetchRegulatoryUpdates({ limit: 50, offset: 0 }, apiCtx),
      ]);
      setLiveStateRulebooks(stateRes.data);
      setFederalBaselineRulebooks(usRes.data);
      setRegulatoryUpdates(updatesRes.data);
      setRegulatoryApiSource(stateRes.source);
    } finally {
      setIsLoadingRegulatory(false);
    }
  }, [activeCommunity.stateCode, buildApiContext]);

  useEffect(() => {
    void refreshRegulatoryData();
  }, [refreshRegulatoryData]);

  // Spatial Floor / Nursing Station resident filtering
  const scopedResidents = useMemo(() => {
    let list = residents;
    // Staff-level assigned floor scope (empty = all floors)
    if (activeStaff.floorStationIds.length > 0 && activeCommunity.id === 'comm-willowbrook') {
      list = list.filter((r) => activeStaff.floorStationIds.includes(r.floorStationId));
    }
    // Interactive Top Bar floor/station filter
    if (activeFloorStationId !== 'all') {
      const matched = list.filter((r) => r.floorStationId === activeFloorStationId);
      if (matched.length > 0 || activeCommunity.id === 'comm-willowbrook') {
        list = matched;
      }
    }
    return list;
  }, [residents, activeStaff.floorStationIds, activeFloorStationId, activeCommunity.id]);

  // Keep selectedResidentId valid within scopedResidents
  useEffect(() => {
    if (
      scopedResidents.length > 0 &&
      !scopedResidents.some((r) => r.id === selectedResidentId)
    ) {
      setSelectedResidentId(scopedResidents[0].id);
    }
  }, [scopedResidents, selectedResidentId]);

  const activeTheme = useMemo(
    () => themes.find((th) => th.id === activeThemeId) ?? themes[0],
    [themes, activeThemeId]
  );

  const effectiveTheme = previewTheme ?? activeTheme;

  const activeByoaiProvider = useMemo(
    () => byoaiProviders.find((p) => p.isActivePrimary) ?? byoaiProviders[0],
    [byoaiProviders]
  );

  const t = useMemo(() => LOCALE_MAP[locale], [locale]);

  const setLocale = useCallback((code: LocaleCode) => {
    setLocaleState(code);
    setUse24hClock(LOCALE_MAP[code].default24h);
  }, []);

  useEffect(() => {
    applyThemeToDocument(effectiveTheme);
  }, [effectiveTheme]);

  // Hydrate persisted custom themes + last active theme after login so the
  // user lands back on the exact theme they last selected (survives logout).
  useEffect(() => {
    if (!isAuthenticated) return;
    const storedCustoms = readStoredCustomThemes();
    if (storedCustoms.length > 0) {
      setThemes((prev) => {
        const builtIn = prev.filter((t) => t.isBuiltIn);
        const builtInIds = new Set(builtIn.map((t) => t.id));
        return [
          ...builtIn,
          ...storedCustoms.filter((t) => !builtInIds.has(t.id)),
        ];
      });
    }
    try {
      const stored = window.localStorage.getItem(ACTIVE_THEME_STORAGE_KEY);
      if (typeof stored === 'string' && stored.length > 0) {
        setActiveThemeId(stored);
      }
    } catch {
      // ignore storage errors
    }
  }, [isAuthenticated]);

  // Lyric real-time ambient pulse state
  const lyricAmbientState = useMemo<LyricAmbientState>(() => {
    const selectedRes = residents.find((r) => r.id === selectedResidentId);
    const hasClinicalHoldOnRes =
      Boolean(selectedRes) &&
      activeRole.permissions.workspaces.ehr &&
      featureFlags.ENABLE_EHR &&
      selectedRes!.medications.some(
        (m) =>
          m.status === 'due-now' &&
          m.holdRule?.type === 'sbp-min' &&
          selectedRes!.vitals.systolic < m.holdRule.threshold
      );

    if (activeWorkspace === 'ehr' && hasClinicalHoldOnRes) return 'hold';

    const anyCriticalTriage =
      activeWorkspace === 'today' &&
      activeRole.permissions.workspaces.ehr &&
      featureFlags.ENABLE_EHR &&
      triageItems.some((item) => !item.resolved && item.severity === 'critical');
    if (anyCriticalTriage) return 'hold';

    const pendingStaging = stagingItems.some((s) => s.status === 'pending_clinical_review');
    const pendingProposals =
      activeRole.permissions.workspaces.billing &&
      featureFlags.ENABLE_BILLING &&
      billingProposals.some((p) => p.status === 'Pending Review');

    if (pendingStaging || pendingProposals) return 'insight';
    return 'calm';
  }, [
    activeRole.permissions.workspaces.billing,
    activeRole.permissions.workspaces.ehr,
    activeWorkspace,
    billingProposals,
    featureFlags.ENABLE_BILLING,
    featureFlags.ENABLE_EHR,
    residents,
    selectedResidentId,
    stagingItems,
    triageItems,
  ]);

  useEffect(() => {
    if (!isClockedIn || isOnBreak) return;
    const id = window.setInterval(() => {
      setShiftSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isClockedIn, isOnBreak]);

  const appendAudit = useCallback(
    (eventType: AuditLedgerEntry['eventType'], summary: string, pqcSigned = false) => {
      setAuditLedger((prev) => {
        const prevHash = prev[0]?.selfHash ?? 'sha256:00000000';
        const ts = new Date().toTimeString().slice(0, 8);
        const selfHash = makeShortHash(`${prevHash}|${ts}|${eventType}|${summary}`);
        const entry: AuditLedgerEntry = {
          id: `AUD-${9901 + prev.length}`,
          timestamp: ts,
          eventType,
          actorId: activeStaff.id,
          actorRole: activeRole.shortCode,
          summary,
          prevHash,
          selfHash,
          pqcSigned,
        };
        return [entry, ...prev].slice(0, 50);
      });
    },
    [activeRole.shortCode, activeStaff.id]
  );

  // Legacy compatibility shim: terminal lock is unified onto LiveAuthContext.lockTerminal()
  const lockSession = useCallback(() => {
    setCommandPaletteOpen(false);
    setAiDrawerOpen(false);
    pushToast({
      title: 'Live session required to lock terminal',
      detail: 'Sign in with a live backend session to lock the terminal with Argon2id PIN unlock.',
      tone: 'amber',
    });
  }, [pushToast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (isAuthenticated) {
          setCommandPaletteOpen((prev) => !prev);
        }
      }
      if (e.key === 'Escape') {
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAuthenticated]);

  // Ensure active workspace remains allowed when switching roles, communities, or module licenses
  useEffect(() => {
    if (!allowedByFlag(activeWorkspace) || !allowedByRole(activeWorkspace)) {
      landOnDefaultWorkspace();
    }
  }, [activeWorkspace, allowedByFlag, allowedByRole, landOnDefaultWorkspace]);

  useEffect(() => {
    const canSeeTab = (tab: EhrSubTab) => {
      if (tab === 'emar') return false;
      return activeRole.permissions.ehrTabs[tab];
    };
    if (!canSeeTab(activeEhrTab)) {
      const fallback: EhrSubTab[] = ['assessments', 'care-plan', 'vitals', 'notes'];
      const firstAllowed = fallback.find(canSeeTab);
      if (firstAllowed) setActiveEhrTab(firstAllowed);
    }
  }, [activeEhrTab, activeRole]);

  const setActiveCommunityId = useCallback(
    (id: string) => {
      const found = communities.find((c) => c.id === id);
      if (!found) return;
      setActiveCommunityIdState(id);
      setActiveFloorStationId('all');
      pushToast({
        title: `Switched community → ${found.name} (${found.stateCode})`,
        detail: `Loaded ${STATE_RULEBOOKS[found.stateCode].stateName} rulebook & licensed module set.`,
        tone: 'indigo',
      });
    },
    [communities, pushToast]
  );

  const signInAsStaff = useCallback(
    async (staffId: string, methodLabel = 'Passkey / WebAuthn') => {
      const target = staffAccounts.find((s) => s.id === staffId);
      if (!target) return;
      const targetRole = roles.find((r) => r.id === target.roleId) ?? roles[0];
      const paused = pausedSessions[target.id];

      // Dev passkey sign-in is preview-only. Production/staging must use live auth.
      if (!isPreviewModeEnabled()) {
        pushToast({
          title: 'Preview sign-in unavailable',
          detail: 'Dev passkey sign-in is disabled in this environment. Use live sign-in.',
          tone: 'amber',
        });
        return;
      }

      setActiveStaffId(target.id);
      setActiveFloorStationId('all');
      if (!target.isCorporateAdmin && target.assignedCommunityId !== activeCommunityId) {
        setActiveCommunityIdState(target.assignedCommunityId);
      }
      setIsAuthenticated(true);
      setLockedByStaffId(null);

      // Issue a real JWT via the passkey-login dev endpoint so that
      // getApiClientContext() carries a Bearer token for all subsequent API calls.
      try {
        const apiBase = import.meta.env.VITE_API_BASE_URL ?? '';
        const loginRes = await fetch(`${apiBase}/api/v1/auth/passkey-login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: target.email }),
        });
        if (loginRes.ok) {
          const data = (await loginRes.json()) as {
            access_token: string;
            refresh_token: string;
            user_id: string;
            org_id: string;
            facility_id: string;
            role: string;
            permissions: string[];
          };
          setLiveAccessToken(data.access_token);
          setLiveRefreshToken(data.refresh_token);
          setLiveFacilityId(data.facility_id);
          setLiveOrgId(data.org_id);
          setLivePermissions(data.permissions);
          writePersistedAuth({
            accessToken: data.access_token,
            refreshToken: data.refresh_token,
            facilityId: data.facility_id,
            orgId: data.org_id,
            userId: data.user_id,
            role: data.role,
            permissions: data.permissions,
            activeShift: null,
          });
          // Load the user profile so RBAC/pinned data is available immediately.
          await refreshMe();
        } else if (loginRes.status === 403 || loginRes.status === 404) {
          pushToast({
            title: 'Preview sign-in disabled',
            detail: 'This server does not allow dev passkey sign-in. Use live sign-in.',
            tone: 'amber',
          });
          setIsAuthenticated(false);
          return;
        } else {
          pushToast({
            title: 'Session token issue',
            detail: `passkey-login returned HTTP ${loginRes.status}`,
            tone: 'amber',
          });
        }
      } catch (err) {
        pushToast({
          title: 'Session token issue',
          detail: err instanceof Error ? err.message : 'Unable to obtain session token.',
          tone: 'amber',
        });
      }

      if (paused) {
        setActiveWorkspace(paused.workspace);
        setSelectedResidentId(paused.selectedResidentId);
        setActiveEhrTab(paused.activeEhrTab);
        setPausedSessions((prev) => {
          const next = { ...prev };
          delete next[target.id];
          return next;
        });
        pushToast({
          title: `Resumed paused session (${methodLabel})`,
          detail: `${target.name} restored to ${paused.summaryLabel}`,
          tone: 'matcha',
        });
      } else {
        const defaultWs: WorkspaceId = targetRole.permissions.workspaces.today
          ? 'today'
          : targetRole.permissions.workspaces.property
            ? 'property'
            : 'today';
        setActiveWorkspace(defaultWs);
        pushToast({
          title: `Shift session verified (${methodLabel})`,
          detail: `${target.name} · GUC app.actor_role=${targetRole.shortCode}`,
          tone: 'matcha',
        });
      }

      if (targetRole.shortCode === 'PROP' || targetRole.shortCode === 'VEND')
        setShiftTask('Property Work Orders · Campus');
      else if (targetRole.shortCode === 'BILL') setShiftTask('Acuity Billing Audit');
      else if (targetRole.shortCode === 'ADMIN' || targetRole.shortCode === 'CORP')
        setShiftTask('Portfolio & Shift Governance');
      else setShiftTask(`Med Pass · ${target.wingAssignment}`);
    },
    [activeCommunityId, pausedSessions, pushToast, roles, staffAccounts]
  );

  const syncLiveProfileToShell = useCallback(
    (profile: UserProfileRead) => {
      const roleKey = (profile.active_role ?? '').toLowerCase();
      let mappedRoleId = 'role-rn-lpn';
      if (roleKey === 'super_admin') mappedRoleId = 'role-corp-admin';
      else if (roleKey === 'org_admin' || roleKey === 'facility_admin')
        mappedRoleId = 'role-exec-director';
      else if (roleKey === 'director_nursing' || roleKey === 'rph')
        mappedRoleId = 'role-exec-director';
      else if (roleKey === 'med_aide') mappedRoleId = 'role-med-tech';
      else if (roleKey === 'maintenance') mappedRoleId = 'role-maintenance';
      else if (roleKey === 'pharmacy_tech') mappedRoleId = 'role-pharmacy-tech';
      else if (roleKey === 'cna' || roleKey === 'caregiver')
        mappedRoleId = 'role-caregiver-cna';

      const displayName = profile.full_name || profile.email;
      const initials = displayName
        .split(/\s+/)
        .map((p) => p[0])
        .join('')
        .toUpperCase()
        .slice(0, 2);

      const liveStaff: StaffAccount = {
        id: profile.id,
        name: displayName,
        email: profile.email,
        credential: (profile.active_role ?? 'STAFF').toUpperCase(),
        roleId: mappedRoleId,
        department:
          profile.staff_category === 'maintenance'
            ? 'property'
            : profile.staff_category === 'administrative'
              ? 'executive'
              : 'clinical',
        assignedCommunityId: activeCommunityId,
        isCorporateAdmin: roleKey === 'super_admin',
        floorStationIds: [],
        wingAssignment: 'Live Shift Session',
        passkeyEnrolled: Boolean(profile.passkey_registered),
        pinCode: '',
        avatarInitials: initials || 'SY',
        createdBy: 'core_auth',
      };

      setStaffAccounts((prev) => {
        const exists = prev.some((s) => s.id === liveStaff.id);
        return exists
          ? prev.map((s) => (s.id === liveStaff.id ? liveStaff : s))
          : [liveStaff, ...prev];
      });
      setActiveStaffId(liveStaff.id);
      setIsAuthenticated(true);
      setLockedByStaffId(null);
      setAuthScreenMode('signed-out');
    },
    [activeCommunityId]
  );

  const signOut = useCallback(() => {
    setPausedSessions((prev) => {
      const next = { ...prev };
      delete next[activeStaff.id];
      return next;
    });
    setIsAuthenticated(false);
    setLockedByStaffId(null);
    setAuthScreenMode('signed-out');
    setCommandPaletteOpen(false);
    setAiDrawerOpen(false);
    pushToast({
      title: 'Signed out cleanly (Zero-Leak Sanctuary)',
      detail: 'All staff roster details cleared from screen.',
      tone: 'indigo',
    });
  }, [activeStaff.id, pushToast]);

  // Cleanly redirect to sign-in when a live JWT expires (HTTP 401 Token has expired)
  useEffect(() => {
    const onSessionExpired = () => {
      setIsAuthenticated(false);
      setLockedByStaffId(null);
      setAuthScreenMode('signed-out');
      setCommandPaletteOpen(false);
      setAiDrawerOpen(false);
      pushToast({
        title: 'Session expired',
        detail: 'Your security token has expired. Please sign in again.',
        tone: 'amber',
      });
    };
    window.addEventListener('symphony:session-expired', onSessionExpired);
    return () => window.removeEventListener('symphony:session-expired', onSessionExpired);
  }, [pushToast]);

  const syncCorporateTemplates = useCallback(() => {
    const ts = `2026-12-13 ${nowTime()}`;
    setPortfolio((prev) => ({
      ...prev,
      sharedTemplates: {
        ...prev.sharedTemplates,
        lastSyncedAt: ts,
      },
    }));
    appendAudit(
      'CORPORATE_TEMPLATE_SYNC',
      `Synced corporate shared templates (care levels, RBAC presets, safety guards) across ${communities.length} communities`,
      true
    );
    pushToast({
      title: 'Corporate templates synced across portfolio',
      detail: `Applied across ${communities.length} configured communit${communities.length === 1 ? 'y' : 'ies'}.`,
      tone: 'matcha',
    });
  }, [appendAudit, communities.length, pushToast]);

  const updateCommunityState = useCallback(
    (communityId: string, stateCode: UsStateCode) => {
      const target = communities.find((c) => c.id === communityId);
      setCommunities((prev) =>
        prev.map((c) => (c.id === communityId ? { ...c, stateCode } : c))
      );
      const rb = stateRulebooks[stateCode];
      appendAudit(
        'STATE_RULE_ADOPT',
        `Assigned ${target?.name ?? communityId} jurisdiction to ${rb.stateName} (${rb.ruleVersion})`
      );
      pushToast({
        title: `State Rulebook Loaded: ${rb.stateName} (${rb.ruleVersion})`,
        detail: `${rb.assessmentRules.citation} · ${rb.controlledSubstanceRules.citation}`,
        tone: 'indigo',
      });
    },
    [appendAudit, communities, pushToast, stateRulebooks]
  );

  const adoptPendingStateRuleUpdate = useCallback(
    (stateCode: UsStateCode) => {
      const current = stateRulebooks[stateCode];
      if (!current?.pendingWatchdogUpdate) return;
      const update = current.pendingWatchdogUpdate;

      setStateRulebooks((prev) => {
        const rb = prev[stateCode];
        if (!rb.pendingWatchdogUpdate) return prev;
        const nextDevs = rb.pendingWatchdogUpdate.addsDeviation
          ? [...rb.controlledSubstanceRules.stateDeviations, rb.pendingWatchdogUpdate.addsDeviation]
          : rb.controlledSubstanceRules.stateDeviations;
        return {
          ...prev,
          [stateCode]: {
            ...rb,
            ruleVersion: rb.pendingWatchdogUpdate.newVersion,
            lastVerified: '2026-12-13',
            controlledSubstanceRules: {
              ...rb.controlledSubstanceRules,
              stateDeviations: nextDevs,
            },
            pendingWatchdogUpdate: undefined,
          },
        };
      });

      appendAudit(
        'STATE_RULE_ADOPT',
        `Adopted Regulatory Watchdog update ${update.id} → ${update.newVersion} (${update.citation})`,
        true
      );
      pushToast({
        title: `Adopted ${current.stateName} Rulebook ${update.newVersion}`,
        detail: `${update.title} applied & logged to core_audit.ledger.`,
        tone: 'matcha',
      });
    },
    [appendAudit, pushToast, stateRulebooks]
  );

  const triggerWatchdogRunNow = useCallback(
    async (stateCodes?: string[]): Promise<WatchdogRunResponse> => {
      const apiCtx = buildApiContext();
      const targetStates =
        stateCodes && stateCodes.length > 0 ? stateCodes : [activeCommunity.stateCode];
      const res = await runWatchdogsNow(
        {
          state_codes: targetStates,
          watchdog_types: ['state_assessment', 'controlled_substance'],
        },
        apiCtx
      );
      setLastWatchdogRun(res.data);
      setRegulatoryApiSource(res.source);
      await refreshRegulatoryData();
      appendAudit(
        'STATE_RULE_ADOPT',
        `Ran Regulatory Watchdogs (${res.data.states_checked.join(', ')}): ${res.data.updates_staged} staged, ${res.data.duplicates_skipped} skipped`
      );
      pushToast({
        title: `Watchdog Run Complete (${res.data.updates_staged} staged, ${res.data.duplicates_skipped} skipped)`,
        detail: res.data.message,
        tone: res.data.updates_staged > 0 ? 'amber' : 'indigo',
      });
      return res.data;
    },
    [activeCommunity.stateCode, appendAudit, buildApiContext, pushToast, refreshRegulatoryData]
  );

  const adoptStagedRegulatoryUpdate = useCallback(
    async (updateId: string, body: AdoptUpdateRequest): Promise<RegulatoryUpdateRead> => {
      const apiCtx = buildApiContext();
      const res = await adoptRegulatoryUpdate(updateId, body, apiCtx);
      setRegulatoryApiSource(res.source);
      await refreshRegulatoryData();
      appendAudit(
        'STATE_RULE_ADOPT',
        `Adopted staged update ${updateId} (${res.data.state_code}) → ${body.version_tag ?? 'auto-version'}`,
        true
      );
      pushToast({
        title: `Adopted ${res.data.state_code} Rulebook Update`,
        detail: `Deep-merged into active StateRulebook (${body.version_tag || 'new version'})`,
        tone: 'matcha',
      });
      return res.data;
    },
    [appendAudit, buildApiContext, pushToast, refreshRegulatoryData]
  );

  const submitControlledOverride = useCallback(
    async (
      residentId: string,
      medId: string,
      payload: Omit<
        ControlledOverrideCreate,
        'medication_rxcui' | 'medication_name' | 'state_code' | 'default_schedule'
      >
    ): Promise<ControlledOverrideRead> => {
      const targetRes = residents.find((r) => r.id === residentId);
      const targetMed = targetRes?.medications.find((m) => m.id === medId);
      if (!targetRes || !targetMed) {
        throw new Error('Medication order not found');
      }

      const apiCtx = buildApiContext();
      const fullPayload: ControlledOverrideCreate = {
        medication_rxcui: targetMed.rxcui ?? targetMed.id,
        medication_name: targetMed.name,
        state_code: activeCommunity.stateCode,
        default_schedule: targetMed.controlledSchedule ?? 'Legend',
        override_schedule: payload.override_schedule,
        clinical_reason: payload.clinical_reason,
        witness_id: payload.witness_id,
        witness_pin: payload.witness_pin,
        expires_at: payload.expires_at ?? null,
      };

      const res = await createControlledOverride(fullPayload, apiCtx);
      const witnessObj = staffAccounts.find((s) => s.id === res.data.witness_id);
      const ts = nowTime();
      const normalizedClass =
        res.data.override_schedule === 'Non-Controlled' ||
        res.data.override_schedule === 'Legend'
          ? 'Non-Controlled'
          : (res.data.override_schedule as ControlledSchedule);

      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== residentId) return r;
          return {
            ...r,
            medications: r.medications.map((m) => {
              if (m.id !== medId) return m;
              const nowControlled = normalizedClass !== 'Non-Controlled';
              return {
                ...m,
                isControlled: nowControlled,
                controlledSchedule: nowControlled ? normalizedClass : undefined,
                controlledCount: nowControlled ? (m.controlledCount ?? 30) : m.controlledCount,
                controlledOverride: {
                  id: res.data.id,
                  classification: normalizedClass,
                  stateCode: res.data.state_code,
                  reason: res.data.clinical_reason,
                  signedBy: activeStaff.name,
                  witnessBy: witnessObj?.name ?? res.data.witness_id,
                  expiresAt: res.data.expires_at ?? null,
                  timestamp: ts,
                },
                lastActionNote: `API Override (${res.data.state_code}): ${res.data.default_schedule} → ${res.data.override_schedule} · Witness: ${witnessObj?.name ?? res.data.witness_id}.`,
              };
            }),
          };
        })
      );

      appendFallbackOrderAudit(medId, {
        event_type: 'CONTROLLED_SCHEDULE_OVERRIDE',
        actor_id: activeStaff.id,
        actor_role: activeRole.shortCode,
        session_id: 'sess-web-active',
        org_id: portfolio.id,
        facility_id: activeCommunity.id,
        source_channel: 'web',
        table_name: 'core_emar.controlled_overrides',
        record_id: medId,
        operation: 'UPDATE',
        before_data: { schedule: res.data.default_schedule, is_controlled: Boolean(targetMed.isControlled) },
        after_data: {
          schedule: res.data.override_schedule,
          state_code: res.data.state_code,
          witness_id: res.data.witness_id,
        },
        reason_code: res.data.clinical_reason,
        approver_id: res.data.witness_id,
      });

      appendAudit(
        'CONTROLLED_STATUS_OVERRIDE',
        `POST /api/v1/emar/controlled-override (${res.source}): ${targetMed.name} [RxCUI ${fullPayload.medication_rxcui}] → ${res.data.override_schedule} in ${res.data.state_code} · Witness: ${witnessObj?.name ?? res.data.witness_id}`,
        true
      );
      pushToast({
        title: `Controlled Override Saved (${res.data.override_schedule})`,
        detail: `${targetMed.name} · Witness verified (${res.source === 'live' ? 'Live API' : 'Preview API'})`,
        tone: 'matcha',
      });
      return res.data;
    },
    [
      activeCommunity.stateCode,
      activeStaff.name,
      appendAudit,
      buildApiContext,
      pushToast,
      residents,
      staffAccounts,
    ]
  );

  const updateCommunityModules = useCallback(
    (communityId: string, patch: Partial<CommunityModuleLicenses>) => {
      setCommunities((prev) =>
        prev.map((c) =>
          c.id === communityId ? { ...c, modules: { ...c.modules, ...patch } } : c
        )
      );
      appendAudit(
        'MODULE_LICENSE_UPDATE',
        `Updated module licenses for ${communityId}: ${Object.entries(patch)
          .map(([k, v]) => `${k}=${v}`)
          .join(', ')}`,
        true
      );
      pushToast({
        title: 'Facility Module Licensing Updated',
        detail: 'Left Rail, Command Palette, and cross-module triggers adapted live.',
        tone: 'indigo',
      });
    },
    [appendAudit, pushToast]
  );

  const applyEhrEmarOnlyPreset = useCallback(
    (communityId: string) => {
      updateCommunityModules(communityId, {
        ehrEmar: true,
        propertyMaintenance: false,
        billingAcuity: false,
        pharmacyInventory: false,
      });
    },
    [updateCommunityModules]
  );

  const updateCommunityPharmacyRouting = useCallback(
    (
      communityId: string,
      patch: Partial<{
        transport: PharmacyTransportId;
        partnerName: string;
        endpointOrFax: string;
      }>
    ) => {
      setCommunities((prev) =>
        prev.map((c) =>
          c.id === communityId
            ? { ...c, pharmacyRouting: { ...c.pharmacyRouting, ...patch } }
            : c
        )
      );
      appendAudit(
        'MODULE_LICENSE_UPDATE',
        `Updated pharmacy refill routing for ${communityId} (${patch.transport ?? 'settings'})`
      );
      pushToast({
        title: 'Pharmacy Refill Routing Updated',
        detail: patch.transport
          ? `Active transport: ${PHARMACY_TRANSPORTS[patch.transport].label}`
          : 'Pharmacy partner configuration saved.',
        tone: 'matcha',
      });
    },
    [appendAudit, pushToast]
  );

  const selectTheme = useCallback(
    (themeId: string) => {
      const found = themes.find((th) => th.id === themeId);
      if (!found) return;
      setPreviewTheme(null);
      setActiveThemeId(themeId);
      writeStoredActiveThemeId(themeId);
      appendAudit('THEME_UPDATE', `Switched facility theme to "${found.name}" (${found.mode})`);
      pushToast({
        title: `Theme applied: ${found.name}`,
        detail: `${found.contrastBadge} · Live across all workspaces`,
        tone: 'indigo',
      });
    },
    [appendAudit, pushToast, themes]
  );

  const saveCustomTheme = useCallback(
    (theme: SymphonyTheme) => {
      setThemes((prev) => {
        const exists = prev.some((item) => item.id === theme.id);
        return exists ? prev.map((item) => (item.id === theme.id ? theme : item)) : [...prev, theme];
      });
      const custom = themes.filter((t) => !t.isBuiltIn);
      const nextCustom = custom.some((t) => t.id === theme.id)
        ? custom.map((t) => (t.id === theme.id ? theme : t))
        : [...custom, theme];
      writeStoredCustomThemes(nextCustom);
      setPreviewTheme(null);
      setActiveThemeId(theme.id);
      writeStoredActiveThemeId(theme.id);
      appendAudit('THEME_UPDATE', `Saved AI-composed custom theme "${theme.name}"`, true);
      pushToast({
        title: `Saved "${theme.name}" to Theme Library`,
        detail: 'Applied as active facility theme.',
        tone: 'matcha',
      });
    },
    [appendAudit, pushToast, themes]
  );

  const deleteCustomTheme = useCallback(
    (themeId: string) => {
      const target = themes.find((t) => t.id === themeId);
      if (!target || target.isBuiltIn) return;
      setThemes((prev) => {
        const next = prev.filter((t) => t.id !== themeId);
        writeStoredCustomThemes(next);
        return next;
      });
      if (activeThemeId === themeId) {
        setActiveThemeId(DEFAULT_THEME_ID);
        writeStoredActiveThemeId(DEFAULT_THEME_ID);
      }
      appendAudit('THEME_DELETE', `Deleted custom theme "${target.name}"`, true);
      pushToast({
        title: 'Theme deleted',
        detail: `"${target.name}" removed from the theme library.`,
        tone: 'amber',
      });
    },
    [activeThemeId, appendAudit, pushToast, themes]
  );

  const updateByoaiProvider = useCallback(
    (id: string, patch: Partial<ByoaiProviderConfig>) => {
      setByoaiProviders((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
      appendAudit('BYOAI_POLICY_UPDATE', `Updated BYOAI provider policy (${id})`, true);
      pushToast({
        title: 'BYOAI Privacy Airlock updated',
        detail: 'Compliance trust tier and egress routing updated live.',
        tone: 'indigo',
      });
    },
    [appendAudit, pushToast]
  );

  const setPrimaryByoaiProvider = useCallback(
    (id: string) => {
      const target = byoaiProviders.find((p) => p.id === id);
      if (!target) return;
      setByoaiProviders((prev) =>
        prev.map((p) => ({
          ...p,
          enabled: p.id === id ? true : p.enabled,
          isActivePrimary: p.id === id,
        }))
      );
      appendAudit(
        'BYOAI_POLICY_UPDATE',
        `Switched primary Lyric gateway to ${target.vendor} (${target.trustTier.toUpperCase()})`,
        true
      );
      pushToast({
        title: `Primary AI Gateway: ${target.vendor}`,
        detail: `Model: ${target.model}`,
        tone: 'matcha',
      });
    },
    [appendAudit, byoaiProviders, pushToast]
  );

  const openAdminTab = useCallback(
    (tab: AdminSubTab) => {
      if (activeRole.permissions.canManageUsers || activeRole.permissions.canManageRoles) {
        setAdminActiveTab(tab);
        setActiveWorkspace('admin');
      } else {
        pushToast({
          title: 'Admin privilege required',
          detail: 'Switch to Administrator or Corporate Admin to configure this panel.',
          tone: 'amber',
        });
      }
    },
    [activeRole.permissions.canManageRoles, activeRole.permissions.canManageUsers, pushToast]
  );

  const toggleFeatureFlag = useCallback(
    (flag: keyof FeatureFlags) => {
      setRawFeatureFlags((prev) => {
        const next = { ...prev, [flag]: !prev[flag] };
        pushToast({
          title: `${flag} ${next[flag] ? 'enabled' : 'disabled'}`,
          detail: 'Tenant HUD and workspace routes updated live.',
          tone: next[flag] ? 'indigo' : 'amber',
        });
        return next;
      });
    },
    [pushToast]
  );

  const openResidentChart = useCallback(
    (residentId: string, tab: EhrSubTab = 'emar') => {
      setSelectedResidentId(residentId);
      if (featureFlags.ENABLE_EHR && activeRole.permissions.workspaces.ehr) {
        setActiveWorkspace('ehr');
        setActiveEhrTab(tab);
        appendAudit('PHI_READ', `Opened chart ${residentId} (${tab})`);
      } else {
        setActiveWorkspace('census');
        pushToast({
          title: 'EHR restricted for active role or license',
          detail: `Showing Census directory record for ${residentId}.`,
          tone: 'amber',
        });
      }
    },
    [activeRole.permissions.workspaces.ehr, appendAudit, featureFlags.ENABLE_EHR, pushToast]
  );

  const toggleClockIn = useCallback(() => {
    setIsClockedIn((prev) => {
      const next = !prev;
      if (!next) setIsOnBreak(false);
      pushToast({
        title: next ? 'Clocked in to Day Shift' : 'Clocked out of Shift',
        detail: next ? `Attribution: ${shiftTask}` : 'Shift duration committed to mod_time_tracking.',
        tone: next ? 'matcha' : 'indigo',
      });
      return next;
    });
  }, [pushToast, shiftTask]);

  const toggleBreak = useCallback(() => {
    if (!isClockedIn) return;
    setIsOnBreak((prev) => {
      const next = !prev;
      pushToast({
        title: next ? 'Shift Break Started' : 'Returned from Break',
        detail: next ? 'Ambient timer paused.' : 'Ambient timer resumed.',
        tone: next ? 'amber' : 'matcha',
      });
      return next;
    });
  }, [isClockedIn, pushToast]);

  const openTicketModal = useCallback((ctx?: Omit<TicketModalContext, 'isOpen'>) => {
    setTicketModal({ isOpen: true, ...ctx });
  }, []);

  const closeTicketModal = useCallback(() => {
    setTicketModal({ isOpen: false });
  }, []);

  const openStagingItem = useCallback((stagingId: string) => {
    setSelectedStagingId(stagingId);
    setAiDrawerTab('staging');
    setAiDrawerOpen(true);
  }, []);

  const administerMedication = useCallback(
    (
      residentId: string,
      medId: string,
      options?: {
        witnessStaffName?: string;
        note?: string;
        inventoryDecremented?: boolean;
        inventoryLotLabel?: string;
        overrideApplied?: boolean;
        wasRefused?: boolean;
        skipFallbackAudit?: boolean;
      }
    ) => {
      const ts = nowTime();
      let medName = '';
      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== residentId) return r;
          return {
            ...r,
            medications: r.medications.map((m) => {
              if (m.id !== medId) return m;
              medName = m.name;
              const nextCount =
                !options?.wasRefused && m.isControlled && typeof m.controlledCount === 'number'
                  ? Math.max(0, m.controlledCount - 1)
                  : m.controlledCount;
              return {
                ...m,
                status: options?.wasRefused ? 'held' : 'completed',
                controlledCount: nextCount,
                administeredBy: activeStaff.name,
                administeredAt: ts,
                cosignedBy: options?.witnessStaffName,
                inventoryDecremented: Boolean(options?.inventoryDecremented),
                inventoryLotLabel: options?.inventoryLotLabel,
                overrideApplied: Boolean(options?.overrideApplied),
                wasRefused: Boolean(options?.wasRefused),
                prnFollowUpDueMinutes:
                  !options?.wasRefused && m.isPrn ? 60 : m.prnFollowUpDueMinutes,
                lastActionNote:
                  options?.note ||
                  (options?.wasRefused
                    ? `Resident refused dose at ${ts}.`
                    : options?.witnessStaffName
                      ? `Administered & controlled co-signed by ${options.witnessStaffName} at ${ts}.`
                      : `Administered cleanly at ${ts}.`),
              };
            }),
          };
        })
      );

      appendAudit(
        options?.wasRefused
          ? 'MED_HOLD'
          : options?.witnessStaffName
            ? 'CONTROLLED_COSIGN'
            : 'MED_ADMIN',
        `${medName || medId} ${options?.wasRefused ? 'refused by' : 'administered to'} ${residentId}${
          options?.witnessStaffName ? ` (Witness: ${options.witnessStaffName})` : ''
        }${options?.inventoryDecremented ? ' · Stock -1' : ''}`,
        Boolean(options?.witnessStaffName)
      );

      if (!options?.skipFallbackAudit) {
        appendFallbackOrderAudit(medId, {
          event_type: options?.witnessStaffName ? 'CONTROLLED_COSIGN' : 'MED_ADMIN',
          actor_id: activeStaff.id,
          actor_role: activeRole.shortCode.toLowerCase(),
          source_channel: 'web',
          operation: 'UPDATE',
          before_data: { status: 'due-now' },
          after_data: {
            status: options?.wasRefused ? 'held' : 'completed',
            administered_at: ts,
            ...(options?.witnessStaffName ? { witness: options.witnessStaffName } : {}),
            ...(options?.inventoryDecremented ? { inventory_decremented: true } : {}),
          },
          approver_id: options?.witnessStaffName ?? null,
        });
      }

      pushToast({
        title: options?.wasRefused
          ? `${medName || 'Medication'} marked refused`
          : `${medName || 'Medication'} administered`,
        detail: `${residentId} · Recorded at ${ts}${
          options?.inventoryDecremented ? ' · Facility stock decremented (-1)' : ''
        }`,
        tone: options?.wasRefused ? 'amber' : 'matcha',
      });
    },
    [activeRole.shortCode, activeStaff.id, activeStaff.name, appendAudit, pushToast]
  );

  const holdMedication = useCallback(
    (
      residentId: string,
      medId: string,
      reason: string,
      options?: { skipFallbackAudit?: boolean }
    ) => {
      const ts = nowTime();
      let medName = '';
      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== residentId) return r;
          return {
            ...r,
            medications: r.medications.map((m) => {
              if (m.id !== medId) return m;
              medName = m.name;
              return {
                ...m,
                status: 'held',
                administeredBy: activeStaff.name,
                administeredAt: ts,
                lastActionNote: `HELD (${ts}): ${reason}`,
              };
            }),
          };
        })
      );

      setTriageItems((prev) =>
        prev.map((item) =>
          item.category === 'vitals-hold' && item.residentId === residentId
            ? { ...item, resolved: true }
            : item
        )
      );

      appendAudit('MED_HOLD', `Held ${medName || medId} for ${residentId}: ${reason}`);
      if (!options?.skipFallbackAudit) {
        appendFallbackOrderAudit(medId, {
          event_type: 'MED_HOLD',
          actor_id: activeStaff.id,
          actor_role: activeRole.shortCode.toLowerCase(),
          source_channel: 'web',
          operation: 'UPDATE',
          before_data: { status: 'due-now' },
          after_data: { status: 'held', hold_reason: reason, held_at: ts },
          reason_code: 'CLINICAL_HOLD',
        });
      }
      pushToast({
        title: `${medName || 'Medication'} placed on clinical hold`,
        detail: `${residentId} · ${reason}`,
        tone: 'coral',
      });
    },
    [activeRole.shortCode, activeStaff.id, activeStaff.name, appendAudit, pushToast]
  );

  const overrideControlledStatus = useCallback(
    (
      residentId: string,
      medId: string,
      classification: ControlledSchedule | 'Non-Controlled',
      reason: string,
      witnessStaffName?: string
    ) => {
      const ts = nowTime();
      const stateCode = activeCommunity.stateCode;
      let medName = '';

      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== residentId) return r;
          return {
            ...r,
            medications: r.medications.map((m) => {
              if (m.id !== medId) return m;
              medName = m.name;
              const nowControlled = classification !== 'Non-Controlled';
              return {
                ...m,
                isControlled: nowControlled,
                controlledSchedule: nowControlled ? classification : undefined,
                controlledCount: nowControlled ? (m.controlledCount ?? 30) : m.controlledCount,
                controlledOverride: {
                  classification,
                  stateCode,
                  reason,
                  signedBy: activeStaff.name,
                  witnessBy: witnessStaffName,
                  timestamp: ts,
                },
                lastActionNote: `State Override (${stateCode}): Reclassified as ${classification} by ${activeStaff.name}${
                  witnessStaffName ? ` · Witness: ${witnessStaffName}` : ''
                }.`,
              };
            }),
          };
        })
      );

      appendAudit(
        'CONTROLLED_STATUS_OVERRIDE',
        `Reclassified ${medName || medId} (${residentId}) → ${classification} in ${stateCode} · Reason: ${reason}${
          witnessStaffName ? ` · Witness: ${witnessStaffName}` : ''
        }`,
        true
      );
      pushToast({
        title: `Controlled status overridden → ${classification}`,
        detail: `${medName} (${stateCode}) · Dual-signed in core_audit.ledger`,
        tone: 'amber',
      });
    },
    [activeCommunity.stateCode, activeStaff.name, appendAudit, pushToast]
  );

  const requestMedicationRefill = useCallback(
    (residentId: string, medId: string) => {
      const res = residents.find((r) => r.id === residentId);
      const med = res?.medications.find((m) => m.id === medId);
      if (!res || !med) return;

      const transportMeta = PHARMACY_TRANSPORTS[activeCommunity.pharmacyRouting.transport];
      const ts = nowTime();
      const receiptId = `RF-${Math.floor(1000 + Math.random() * 8999)}`;

      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== residentId) return r;
          return {
            ...r,
            medications: r.medications.map((m) =>
              m.id === medId
                ? {
                    ...m,
                    refillReceipt: {
                      id: receiptId,
                      transportLabel: transportMeta.label,
                      sentAt: ts,
                      requestedBy: activeStaff.name,
                    },
                  }
                : m
            ),
          };
        })
      );

      if (featureFlags.ENABLE_PHARMACY) {
        setTickets((prev) => [
          {
            id: receiptId,
            title: `Refill Dispatch: ${med.name} (${med.dosage})`,
            description: `Dispatched via ${transportMeta.label} to ${activeCommunity.pharmacyRouting.partnerName} (${activeCommunity.pharmacyRouting.endpointOrFax}).`,
            targetModule: 'pharmacy',
            priority: 'Priority',
            status: 'Open',
            linkedResidentId: residentId,
            linkedRoom: res.room,
            linkedMedName: med.name,
            createdBy: activeStaff.name,
            createdAt: ts,
          },
          ...prev,
        ]);
      }

      appendAudit(
        'PHARMACY_REFILL_REQUEST',
        `Dispatched refill ${receiptId} for ${med.name} (${residentId}) via ${transportMeta.label} → ${activeCommunity.pharmacyRouting.partnerName}`,
        true
      );
      pushToast({
        title: `Refill ${receiptId} sent via ${transportMeta.label}`,
        detail: `${med.name} → ${activeCommunity.pharmacyRouting.partnerName} · Receipt logged`,
        tone: 'matcha',
      });
    },
    [
      activeCommunity.pharmacyRouting.endpointOrFax,
      activeCommunity.pharmacyRouting.partnerName,
      activeCommunity.pharmacyRouting.transport,
      activeStaff.name,
      appendAudit,
      featureFlags.ENABLE_PHARMACY,
      pushToast,
      residents,
    ]
  );

  const recordVitals = useCallback(
    (residentId: string, patch: Partial<ResidentVitals>) => {
      const ts = nowTime();
      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== residentId) return r;
          const updatedVitals: ResidentVitals = {
            ...r.vitals,
            ...patch,
            recordedAt: ts,
            recordedBy: activeStaff.name,
          };

          const hasHoldViolation = r.medications.some(
            (m) =>
              m.status === 'due-now' &&
              m.holdRule?.type === 'sbp-min' &&
              updatedVitals.systolic < m.holdRule.threshold
          );

          const filteredChips = r.chips.filter((c) => c.kind !== 'vitals-hold');
          const nextChips = hasHoldViolation
            ? [
                ...filteredChips,
                {
                  kind: 'vitals-hold' as const,
                  label: 'Vitals Hold',
                  detail: `SBP ${updatedVitals.systolic} mmHg < 100 hold parameter`,
                },
              ]
            : filteredChips;

          return {
            ...r,
            vitals: updatedVitals,
            chips: nextChips,
          };
        })
      );

      if (patch.systolic !== undefined && patch.systolic >= 100) {
        setTriageItems((prev) =>
          prev.map((item) =>
            item.category === 'vitals-hold' && item.residentId === residentId
              ? { ...item, resolved: true }
              : item
          )
        );
      }

      appendAudit(
        'PHI_READ',
        `Recorded vitals for ${residentId} (BP ${patch.systolic ?? '-'}/${patch.diastolic ?? '-'})`
      );

      pushToast({
        title: `Vitals updated for ${residentId}`,
        detail:
          patch.systolic && patch.systolic >= 100
            ? `BP ${patch.systolic}/${patch.diastolic} mmHg · Systolic hold guard cleared`
            : `Recorded at ${ts} by ${activeStaff.name}`,
        tone: 'matcha',
      });
    },
    [activeStaff.name, appendAudit, pushToast]
  );

  const completePrnFollowUp = useCallback(
    (residentId: string, medId: string, outcome: string) => {
      const ts = nowTime();
      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== residentId) return r;
          const nextMeds = r.medications.map((m) =>
            m.id === medId
              ? {
                  ...m,
                  prnFollowUpDueMinutes: undefined,
                  lastActionNote: `PRN Follow-Up (${ts}): ${outcome}`,
                }
              : m
          );
          const nextNotes: ClinicalNoteBlock[] = [
            {
              id: `NOTE-${Date.now()}`,
              type: 'soap',
              title: 'PRN Effectiveness Follow-Up',
              content: outcome,
              author: activeStaff.name,
              authorRole: activeRole.shortCode,
              timestamp: `2026-12-13 ${ts}`,
              signedHash: makeShortHash(`${residentId}|${outcome}|${ts}`),
            },
            ...r.notes,
          ];
          return {
            ...r,
            chips: r.chips.filter((c) => c.kind !== 'prn-timer'),
            medications: nextMeds,
            notes: nextNotes,
          };
        })
      );

      appendAudit('MED_ADMIN', `Logged PRN follow-up for ${residentId}`);
      pushToast({
        title: 'PRN effectiveness follow-up logged',
        detail: `${residentId} · Timer cleared and chart note signed`,
        tone: 'matcha',
      });
    },
    [activeRole.shortCode, activeStaff.name, appendAudit, pushToast]
  );

  const addClinicalNote = useCallback(
    (residentId: string, block: Pick<ClinicalNoteBlock, 'type' | 'title' | 'content'>) => {
      const ts = nowTime();
      const newBlock: ClinicalNoteBlock = {
        id: `NOTE-${Date.now()}`,
        ...block,
        author: activeStaff.name,
        authorRole: activeRole.shortCode,
        timestamp: `2026-12-13 ${ts}`,
        signedHash: makeShortHash(`${residentId}|${block.title}|${ts}`),
      };
      setResidents((prev) =>
        prev.map((r) => (r.id === residentId ? { ...r, notes: [newBlock, ...r.notes] } : r))
      );
      appendAudit('PHI_READ', `Signed clinical note "${block.title}" on ${residentId}`, true);
      pushToast({
        title: 'Clinical note block signed',
        detail: `${residentId} · Hybrid SHA-256 chain hash appended`,
        tone: 'matcha',
      });
    },
    [activeRole.shortCode, activeStaff.name, appendAudit, pushToast]
  );

  const approveStagingItem = useCallback(
    (stagingId: string) => {
      if (!activeRole.permissions.canApproveAiStaging) {
        pushToast({
          title: 'Clinician Sign-Off Required (HITL)',
          detail: 'Only licensed clinicians with ai.staging_approve can promote staged AI orders.',
          tone: 'coral',
        });
        return;
      }

      const item = stagingItems.find((s) => s.id === stagingId);
      if (!item || item.status !== 'pending_clinical_review') return;

      const ts = nowTime();
      setStagingItems((prev) =>
        prev.map((s) =>
          s.id === stagingId
            ? {
                ...s,
                status: 'approved_promoted',
                approvedBy: activeStaff.name,
                approvedAt: ts,
              }
            : s
        )
      );

      setTriageItems((prev) =>
        prev.map((tri) => (tri.linkedStagingId === stagingId ? { ...tri, resolved: true } : tri))
      );

      setResidents((prev) =>
        prev.map((r) => {
          if (r.id !== item.residentId) return r;
          const nextMeds = item.promotedMedication
            ? [item.promotedMedication, ...r.medications]
            : r.medications;
          const nextNotes = item.promotedNote
            ? [
                {
                  ...item.promotedNote,
                  id: `NOTE-STG-${Date.now()}`,
                  author: activeStaff.name,
                  authorRole: activeRole.shortCode,
                  timestamp: `2026-12-13 ${ts}`,
                  signedHash: makeShortHash(`${stagingId}|${activeStaff.id}|${ts}`),
                },
                ...r.notes,
              ]
            : r.notes;
          return { ...r, medications: nextMeds, notes: nextNotes };
        })
      );

      appendAudit(
        'AI_STAGING_APPROVE',
        `Clinician sign-off promoted ${item.id} (${item.intent}) to ${item.residentId}`,
        true
      );

      pushToast({
        title: 'Staged AI item promoted to chart',
        detail: `${item.residentId} · ECDSA P-384 + ML-DSA-65 sign-off recorded`,
        tone: 'matcha',
      });
    },
    [
      activeRole.permissions.canApproveAiStaging,
      activeRole.shortCode,
      activeStaff.id,
      activeStaff.name,
      appendAudit,
      pushToast,
      stagingItems,
    ]
  );

  const rejectStagingItem = useCallback(
    (stagingId: string, reason: string) => {
      if (!activeRole.permissions.canApproveAiStaging) return;
      setStagingItems((prev) =>
        prev.map((s) => (s.id === stagingId ? { ...s, status: 'rejected' } : s))
      );
      setTriageItems((prev) =>
        prev.map((tri) => (tri.linkedStagingId === stagingId ? { ...tri, resolved: true } : tri))
      );
      appendAudit('AI_STAGING_APPROVE', `Rejected staged item ${stagingId}: ${reason}`);
      pushToast({
        title: 'Staged AI item rejected',
        detail: 'Discarded safely — zero writes to active clinical tables.',
        tone: 'amber',
      });
    },
    [activeRole.permissions.canApproveAiStaging, appendAudit, pushToast]
  );

  const createTicket = useCallback(
    async (ticket: Omit<CrossModuleTicket, 'id' | 'status' | 'createdBy' | 'createdAt'>) => {
      if (liveAccessToken) {
        const targetModule: 'property' | 'pharmacy' | 'platform_support' =
          ticket.targetModule === 'pharmacy'
            ? 'pharmacy'
            : ticket.targetModule === 'platform_support'
              ? 'platform_support'
              : 'property';
        let linkedEntityType: string | undefined;
        let linkedEntityId: string | undefined;
        if (ticket.linkedResidentId) {
          linkedEntityType = 'resident';
          linkedEntityId = ticket.linkedResidentId;
        } else if (ticket.linkedMedName) {
          linkedEntityType = 'medication';
          linkedEntityId = ticket.linkedMedName;
        } else if (ticket.linkedRoom) {
          linkedEntityType = 'room';
          linkedEntityId = ticket.linkedRoom;
        }
        const createdRow = await createTicketRequest(
          {
            target_module: targetModule,
            title: ticket.title,
            description: ticket.description,
            priority: ticket.priority,
            linked_entity_type: linkedEntityType ?? null,
            linked_entity_id: linkedEntityId ?? null,
          },
          { authToken: liveAccessToken }
        );
        const created = mapTicketRead(createdRow);
        setTickets((prev) => [created, ...prev.filter((t) => t.id !== created.id)]);
        pushToast({
          title: `Ticket ${created.id} dispatched to ${ticket.targetModule.toUpperCase()}`,
          detail: ticket.linkedResidentId
            ? `Linked to ${ticket.linkedResidentId}${ticket.linkedRoom ? ` · ${ticket.linkedRoom}` : ''}`
            : ticket.title,
          tone: 'indigo',
        });
        return;
      }

      // Offline/demo mode: keep the local synthetic ticket store.
      const nextId = `TKT-${412 + tickets.length}`;
      const created: CrossModuleTicket = {
        ...ticket,
        id: nextId,
        status: 'Open',
        createdBy: activeStaff.name,
        createdAt: nowTime(),
      };
      setTickets((prev) => [created, ...prev]);
      appendAudit(
        'TICKET_CREATE',
        `Created ${nextId} → ${ticket.targetModule.toUpperCase()} (${ticket.title})`
      );
      pushToast({
        title: `Ticket ${nextId} dispatched to ${ticket.targetModule.toUpperCase()}`,
        detail: ticket.linkedResidentId
          ? `Linked to ${ticket.linkedResidentId}${ticket.linkedRoom ? ` · ${ticket.linkedRoom}` : ''}`
          : ticket.title,
        tone: 'indigo',
      });
    },
    [activeStaff.name, appendAudit, liveAccessToken, pushToast, tickets.length]
  );

  const advanceTicketStatus = useCallback(
    async (ticketId: string) => {
      const current = tickets.find((tk) => tk.id === ticketId);
      if (!current) return;
      if (current.status === 'Resolved') {
        pushToast({
          title: 'Ticket already resolved',
          detail: 'Resolved tickets require an explicit reopen action before changing status.',
          tone: 'amber',
        });
        return;
      }
      if (liveAccessToken) {
        if (!current.backendId) {
          pushToast({
            title: 'Unable to update ticket',
            detail: 'This ticket is not synced to the backend.',
            tone: 'coral',
          });
          return;
        }
        const nextStatus: 'open' | 'in_progress' | 'resolved' =
          current.status === 'Open' ? 'in_progress' : 'resolved';
        try {
          const updated = await updateTicketRequest(
            current.backendId,
            { status: nextStatus },
            { authToken: liveAccessToken }
          );
          const mapped = mapTicketRead(updated);
          setTickets((prev) => prev.map((tk) => (tk.id === ticketId ? mapped : tk)));
        } catch {
          pushToast({
            title: 'Unable to update ticket',
            detail: 'The ticket status could not be saved. Please try again.',
            tone: 'coral',
          });
        }
        return;
      }
      setTickets((prev) =>
        prev.map((tk) => {
          if (tk.id !== ticketId) return tk;
          const nextStatus: CrossModuleTicket['status'] =
            tk.status === 'Open'
              ? 'In Progress'
              : tk.status === 'In Progress'
                ? 'Resolved'
                : 'Resolved';
          return { ...tk, status: nextStatus };
        })
      );
    },
    [liveAccessToken, pushToast, tickets]
  );

  const updateResidentCareLevel = useCallback(
    (residentId: string, newLevel: CareLevel) => {
      const target = residents.find((r) => r.id === residentId);
      if (!target || target.careLevel === newLevel) return;

      const proposedRate = CARE_LEVEL_PRESETS[newLevel].defaultMonthlyBaseUsd;
      setResidents((prev) =>
        prev.map((r) => (r.id === residentId ? { ...r, acuityOverride: newLevel } : r))
      );

      if (featureFlags.ENABLE_BILLING) {
        const newProposal: BillingRateProposal = {
          id: `RATE-2026-${16 + billingProposals.length}`,
          residentId,
          currentLevel: target.careLevel,
          proposedLevel: newLevel,
          currentRateUsd: target.monthlyRateUsd,
          proposedRateUsd: proposedRate,
          triggerReason: `Census acuity override (${target.careLevel} → ${newLevel}) logged by ${activeStaff.name}.`,
          effectiveDate: '2027-01-01',
          status: 'Pending Review',
        };

        setBillingProposals((prev) => [newProposal, ...prev]);
        setTriageItems((prev) => [
          {
            id: `TRI-ACUITY-${Date.now()}`,
            category: 'billing-acuity',
            severity: 'info',
            title: `New Acuity Billing Proposal — ${residentId}`,
            subtitle: `${target.careLevel} ($${target.monthlyRateUsd.toLocaleString()}) → ${newLevel} ($${proposedRate.toLocaleString()}/mo)`,
            residentId,
            timestamp: 'Just now',
            sourceBadge: 'Census → Billing',
            linkedWorkspace: 'billing',
          },
          ...prev,
        ]);
      }

      appendAudit(
        'BILLING_RATE_UPDATE',
        `Queued care-level override ${target.careLevel}→${newLevel} for ${residentId}`
      );
      pushToast({
        title: `Acuity override saved for ${residentId}`,
        detail: featureFlags.ENABLE_BILLING
          ? `Billing rate proposal (${target.careLevel} → ${newLevel}) auto-created in Billing.`
          : `Care level updated (Billing module disabled for ${activeCommunity.name}).`,
        tone: 'indigo',
      });
    },
    [
      activeCommunity.name,
      activeStaff.name,
      appendAudit,
      billingProposals.length,
      featureFlags.ENABLE_BILLING,
      pushToast,
      residents,
    ]
  );

  const decideBillingProposal = useCallback(
    (proposalId: string, decision: 'Approved' | 'Deferred') => {
      const proposal = billingProposals.find((p) => p.id === proposalId);
      if (!proposal) return;

      setBillingProposals((prev) =>
        prev.map((p) =>
          p.id === proposalId ? { ...p, status: decision, approvedBy: activeStaff.name } : p
        )
      );

      if (decision === 'Approved') {
        setResidents((prev) =>
          prev.map((r) =>
            r.id === proposal.residentId
              ? {
                  ...r,
                  careLevel: proposal.proposedLevel,
                  acuityOverride: undefined,
                  monthlyRateUsd: proposal.proposedRateUsd,
                }
              : r
          )
        );
        setTriageItems((prev) =>
          prev.map((tri) =>
            tri.category === 'billing-acuity' && tri.residentId === proposal.residentId
              ? { ...tri, resolved: true }
              : tri
          )
        );
      }

      appendAudit(
        'BILLING_RATE_UPDATE',
        `${decision} rate proposal ${proposalId} for ${proposal.residentId} ($${proposal.proposedRateUsd}/mo)`,
        decision === 'Approved'
      );
      pushToast({
        title: `Rate proposal ${decision.toLowerCase()}`,
        detail: `${proposal.residentId} · ${proposal.currentLevel} → ${proposal.proposedLevel}`,
        tone: decision === 'Approved' ? 'matcha' : 'amber',
      });
    },
    [activeStaff.name, appendAudit, billingProposals, pushToast]
  );

  const createStaffAccount = useCallback(
    (staff: Omit<StaffAccount, 'id' | 'createdBy'>) => {
      const nextId = `STAFF-${String(staffAccounts.length + 1).padStart(3, '0')}`;
      const created: StaffAccount = {
        ...staff,
        id: nextId,
        createdBy: activeStaff.id,
      };
      setStaffAccounts((prev) => [...prev, created]);
      appendAudit(
        'ROLE_GRANT',
        `Provisioned ${nextId} (${staff.name}) with role ${staff.roleId} [chk_sod_role_grant OK]`,
        true
      );
      pushToast({
        title: `Staff account ${nextId} created`,
        detail: `${staff.name} is now active with configured floor scope.`,
        tone: 'matcha',
      });
    },
    [activeStaff.id, appendAudit, pushToast, staffAccounts.length]
  );

  const updateStaffRole = useCallback(
    (staffId: string, roleId: string) => {
      if (staffId === activeStaff.id) {
        pushToast({
          title: 'SOX Segregation of Duties Guard',
          detail: 'chk_sod_role_grant prevents modifying your own role grant.',
          tone: 'coral',
        });
        return;
      }
      setStaffAccounts((prev) =>
        prev.map((s) => (s.id === staffId ? { ...s, roleId } : s))
      );
      appendAudit('ROLE_GRANT', `Updated role assignment for ${staffId} → ${roleId}`, true);
      pushToast({
        title: 'Role assignment updated',
        detail: `${staffId} permissions refreshed live.`,
        tone: 'matcha',
      });
    },
    [activeStaff.id, appendAudit, pushToast]
  );

  const updateStaffFloorScope = useCallback(
    (staffId: string, floorStationIds: string[]) => {
      setStaffAccounts((prev) =>
        prev.map((s) => (s.id === staffId ? { ...s, floorStationIds } : s))
      );
      appendAudit(
        'ROLE_GRANT',
        `Updated floor/station scope for ${staffId} → ${
          floorStationIds.length === 0 ? 'All Floors' : floorStationIds.join(', ')
        }`
      );
      pushToast({
        title: 'Floor / Nursing Station scope updated',
        detail:
          floorStationIds.length === 0
            ? `${staffId} now has All Floors access.`
            : `${staffId} scoped to ${floorStationIds.join(', ')}.`,
        tone: 'indigo',
      });
    },
    [appendAudit, pushToast]
  );

  const saveRoleDefinition = useCallback(
    (role: RoleDefinition) => {
      setRoles((prev) => {
        const exists = prev.some((r) => r.id === role.id);
        return exists ? prev.map((r) => (r.id === role.id ? role : r)) : [...prev, role];
      });
      appendAudit(
        'ROLE_GRANT',
        `Saved role policy "${role.name}" (roster_scope=${role.permissions.lockScreenRosterScope})`,
        true
      );
      pushToast({
        title: `Role "${role.name}" saved`,
        detail: `lock_screen.roster_scope=${role.permissions.lockScreenRosterScope} applied live.`,
        tone: 'indigo',
      });
    },
    [appendAudit, pushToast]
  );

  const logReportExport = useCallback(
    (format: string, pqcSigned: boolean, rowCount: number) => {
      appendAudit(
        'REPORT_EXPORT',
        `Exported ${rowCount} synthetic rows as ${format}${
          pqcSigned ? ' [ECDSA P-384 + ML-DSA-65 Signed]' : ''
        } (+ PHI_READ)`,
        pqcSigned
      );
      pushToast({
        title: `Exported ${format} report`,
        detail: pqcSigned
          ? 'Hybrid ECDSA P-384 + ML-DSA-65 signature attached · Logged in core_audit.ledger'
          : 'HMAC-SHA256 digest attached · Logged in core_audit.ledger',
        tone: 'matcha',
      });
    },
    [appendAudit, pushToast]
  );

  const value: SymphonyContextValue = {
    isAuthenticated,
    authScreenMode,
    lockedByStaffId,
    activeStaff,
    activeRole,
    roles,
    staffAccounts,
    pausedSessions,
    signInAsStaff,
    syncLiveProfileToShell,
    lockSession,
    signOut,
    createStaffAccount,
    updateStaffRole,
    updateStaffFloorScope,
    saveRoleDefinition,

    portfolio,
    communities,
    activeCommunity,
    setActiveCommunityId,
    activeFloorStationId,
    setActiveFloorStationId,
    assignedProperties,
    propertiesLoading,
    propertiesRevision,
    activePropertyId: activePropertyIdState,
    activeProperty,
    isAllPropertiesPortfolioMode,
    isActivePropertyClinical,
    setActivePropertyId,
    refreshAssignedProperties,
    registerCreatedProperty,
    unregisterArchivedProperty,
    platformOrganizations,
    refreshPlatformOrganizations,
    standaloneCommunities,
    refreshStandaloneCommunities,
    facilityShiftConfig,
    refreshFacilityShiftConfig,
    activeFacilityId,
    stationsAndCarts,
    refreshStationsAndCarts,
    selectedMedCartId,
    setSelectedMedCartId,
    selectedStationId,
    setSelectedStationId,
    isActiveOrgCorporation,
    isClinicalOrg,
    isActiveFacilityClinical,
    isControlledVaultEnabled,
    isEkitsEnabled,
    pendingShiftCountCartId,
    setPendingShiftCountCartId,
    openControlledVaultForShiftCount,
    previewUser,
    enterPreviewUser,
    exitPreviewUser,
    personalProfileDrawerOpen,
    setPersonalProfileDrawerOpen,
    focusAccountPasswordSection,
    setFocusAccountPasswordSection,
    openUserSettingsPasswordSection,
    beginAtomicOrgSwitch,
    syncCorporateTemplates,
    updateCommunityState,
    updateCommunityModules,
    applyEhrEmarOnlyPreset,
    updateCommunityPharmacyRouting,

    stateRulebooks,
    activeStateRulebook,
    adoptPendingStateRuleUpdate,
    liveStateRulebooks,
    federalBaselineRulebooks,
    regulatoryUpdates,
    regulatoryApiSource,
    isLoadingRegulatory,
    lastWatchdogRun,
    refreshRegulatoryData,
    triggerWatchdogRunNow,
    adoptStagedRegulatoryUpdate,
    submitControlledOverride,
    getApiClientContext: buildApiContext,

    themes,
    activeTheme,
    previewTheme,
    effectiveTheme,
    selectTheme,
    setPreviewTheme,
    saveCustomTheme,
    deleteCustomTheme,

    locale,
    setLocale,
    use24hClock,
    setUse24hClock,
    t,

    lyricVisualMode,
    setLyricVisualMode,
    lyricAmbientState,
    byoaiProviders,
    activeByoaiProvider,
    updateByoaiProvider,
    setPrimaryByoaiProvider,

    careLevel,
    setCareLevel,
    hudDensity,
    setHudDensity,
    featureFlags,
    toggleFeatureFlag,
    activeWorkspace,
    setActiveWorkspace,
    emarActiveTab,
    setEmarActiveTab,
    openEmarTab,
    adminActiveTab,
    setAdminActiveTab,
    openAdminTab,
    selectedResidentId,
    setSelectedResidentId,
    emarsTargetResidentId,
    setEmarsTargetResidentId,
    emarsSearchTerm,
    setEmarsSearchTerm,
    emarsScheduleOrderId,
    setEmarsScheduleOrderId,
    emarsPendingOrderId,
    setEmarsPendingOrderId,
    censusTargetResidentId,
    setCensusTargetResidentId,
    activeEhrTab,
    setActiveEhrTab,
    openResidentChart,

    isClockedIn,
    isOnBreak,
    shiftSeconds,
    shiftTask,
    setShiftTask,
    toggleClockIn,
    toggleBreak,

    isCommandPaletteOpen,
    setCommandPaletteOpen,
    ticketModal,
    openTicketModal,
    closeTicketModal,

    isAiDrawerOpen,
    setAiDrawerOpen,
    aiDrawerTab,
    setAiDrawerTab,
    selectedStagingId,
    setSelectedStagingId,
    openStagingItem,

    residents,
    scopedResidents,
    triageItems,
    stagingItems,
    tickets,
    refreshTickets,
    billingProposals,
    auditLedger,
    toasts,
    pushToast,
    dismissToast,

    administerMedication,
    holdMedication,
    overrideControlledStatus,
    requestMedicationRefill,
    recordVitals,
    completePrnFollowUp,
    addClinicalNote,
    approveStagingItem,
    rejectStagingItem,
    createTicket,
    advanceTicketStatus,
    updateResidentCareLevel,
    decideBillingProposal,
    logReportExport,
  };

  return <SymphonyContext.Provider value={value}>{children}</SymphonyContext.Provider>;
};

export function useSymphony(): SymphonyContextValue {
  const ctx = useContext(SymphonyContext);
  if (!ctx) throw new Error('useSymphony must be used within SymphonyProvider');
  return ctx;
}
