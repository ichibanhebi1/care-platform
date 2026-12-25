import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  Building2,
  AlertTriangle,
  Check,
  ClipboardList,
  Clock,
  Cpu,
  Eye,
  FileCheck2,
  Fingerprint,
  Globe2,
  Layers,
  MapPin,
  Palette,
  Pill,
  Plus,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  Scale,
  Pencil,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  Wand2,
  X,
} from 'lucide-react';
import {
  composeTheme,
  fetchAISettings,
  fetchFacilitySettings,
  fetchOrgUsersWithGeo,
  fetchSecurityPolicy,
  formatFriendlyApiError,
  provisionOrgStaffUser,
  resetStaffPassword,
  updateFacilitySettings,
  updateOrgUserGeoAndFacilities,
  updateStaffAccountStatus,
  updateStaffProfile,
  type FacilitySettingsRead,
  type OrgAISettingsRead,
  type SecurityPolicyRead,
  type StaffProfileUpdatePayload,
  type UserGeoPolicy,
  type UserWithGeo,
} from '../api';
import { useSymphony } from '../context/SymphonyContext';
import {
  formatRatio,
  verifyThemeContrast,
  type ContrastResult,
} from '../utils/contrast';
import { type SymphonyTheme, type SymphonyThemeTokens } from '../data/themes';
import { AuditLedgerConsole } from '../features/audit/AuditLedgerConsole';
import { useLiveAuth } from '../features/auth/LiveAuthContext';
import { RegulatoryLogPanel } from '../features/compliance/RegulatoryLogPanel';
import type {
  EhrSubTab,
  LockScreenRosterScope,
  RoleDefinition,
  RolePermissions,
  StaffDepartment,
  WorkspaceId,
} from '../types';
import {
  SecurityPoliciesPreviewTab,
  UserSettingsTab,
} from './admin/AdminSubTabsPanels';
import { CorporateAndStateTab } from './admin/CorporateAndStateTab';
import { ModulesAndPharmacyTab } from './admin/ModulesAndPharmacyTab';
import { AISettingsTab } from './admin/AISettingsTab';
import { AgenticGovernanceTab } from './admin/AgenticGovernanceTab';
import { SanctuaryStaffRolesPanel } from './admin/SanctuaryStaffRolesPanel';
import { CommunitiesPropertiesTab } from './admin/CommunitiesPropertiesTab';
import { ShiftsPassWindowsTab } from './admin/ShiftsPassWindowsTab';
import { StationsMedCartsTab } from './admin/StationsMedCartsTab';
import { ClinicalLibrariesTab } from './admin/ClinicalLibrariesTab';
import { JoinCorporationCard } from '../features/platform/CorpAffiliationPanel';
import { StaffProfileDrawer } from './admin/StaffProfileDrawer';

type PrimaryAdminTab =
  | 'user-settings'
  | 'audit-ledger'
  | 'staff-roles'
  | 'communities-properties'
  | 'shifts-pass-windows'
  | 'stations-carts'
  | 'clinical-libraries'
  | 'modules-integrations'
  | 'ai-models'
  | 'agentic-governance'
  | 'regulatory-log'
  | 'security-policies'
  | 'facility-settings';

function resolveCanonicalAdminRole(
  liveRole: string | null | undefined,
  fallbackRole: RoleDefinition
): string {
  if (liveRole && liveRole.trim()) return liveRole.trim().toLowerCase();
  const id = fallbackRole.id.toLowerCase();
  const code = fallbackRole.shortCode.toLowerCase();
  if (id === 'role-corp-admin' || code === 'corp') return 'super_admin';
  if (id === 'role-exec-director' || code === 'admin') return 'org_admin';
  if (code === 'don') return 'director_nursing';
  if (code === 'rph') return 'rph';
  if (id === 'role-rn-lpn' || code === 'rn') return 'rn';
  if (id === 'role-med-tech' || code === 'qma') return 'med_tech';
  return code;
}

const LIVE_STAFF_ROLE_LABELS: Record<string, string> = {
  org_admin: 'Corporate Portfolio Admin',
  facility_admin: 'Executive Director',
  director_nursing: 'Director of Nursing',
  rn: 'Registered Nurse',
  lpn: 'Licensed Practical Nurse',
  np: 'Nurse Practitioner',
  pa: 'Physician Assistant',
  md: 'Physician',
  do: 'Physician',
  rph: 'Pharmacist',
  cna: 'Certified Nursing Assistant',
  med_aide: 'Medication Aide',
  caregiver: 'Caregiver',
  pharmacy_tech: 'Pharmacy Technician',
  billing: 'Billing Specialist',
  maintenance: 'Facilities / Maintenance',
};

const LIVE_ROLE_TO_SHORTCODE: Record<string, string> = {
  org_admin: 'corp',
  facility_admin: 'admin',
  director_nursing: 'don',
  rn: 'rn',
  lpn: 'rn',
  np: 'rn',
  pa: 'rn',
  md: 'rn',
  do: 'rn',
  rph: 'rn',
  cna: 'cna',
  med_aide: 'qma',
  caregiver: 'cna',
  pharmacy_tech: 'cpht',
  billing: 'bill',
  maintenance: 'prop',
};

function formatLiveStaffRole(roleKey: string | null | undefined, roles: RoleDefinition[]): string {
  const key = roleKey || 'org_admin';
  const shortCode = LIVE_ROLE_TO_SHORTCODE[key];
  const matched = shortCode
    ? roles.find((r) => r.shortCode.toLowerCase() === shortCode)
    : undefined;
  if (matched) return `${matched.name} (${matched.shortCode})`;
  return LIVE_STAFF_ROLE_LABELS[key] ?? key.replace(/_/g, ' ');
}

const DEFAULT_STAFF_GEO: UserGeoPolicy = {
  geo_restriction_enabled: false,
  geo_enforcement_mode: 'enforce',
  geo_allowed_countries: ['US'],
  geo_allowed_states: [],
  geo_allowed_cidrs: [],
  geo_allow_private_lan: true,
};

const WORKSPACE_LABELS: Array<{ id: WorkspaceId; label: string }> = [
  { id: 'today', label: 'Today Hub' },
  { id: 'census', label: 'Census' },
  { id: 'ehr', label: 'EHR Charts' },
  { id: 'pharmacy', label: 'Pharmacy' },
  { id: 'property', label: 'Property' },
  { id: 'billing', label: 'Billing' },
  { id: 'admin', label: 'Admin & Security' },
];

const EHR_TAB_LABELS: Array<{ id: EhrSubTab; label: string }> = [
  { id: 'emar', label: 'eMAR Med Pass' },
  { id: 'care-plan', label: 'Care Plan' },
  { id: 'assessments', label: 'Assessments' },
  { id: 'vitals', label: 'Vitals' },
  { id: 'notes', label: 'Block Notes' },
];

const CAPABILITY_LABELS: Array<{
  key: keyof Omit<
    RolePermissions,
    'workspaces' | 'ehrTabs' | 'lockScreenRosterScope' | 'canManageCorporatePortfolio'
  >;
  label: string;
  desc: string;
}> = [
  {
    key: 'canAdministerMeds',
    label: 'Administer Medications',
    desc: 'Sign eMAR passes & document clinical holds',
  },
  {
    key: 'canCosignControlled',
    label: 'Controlled-Substance Co-Sign',
    desc: 'Serve as distinct SOX witness for C-II pulls',
  },
  {
    key: 'canApproveAiStaging',
    label: 'AI Staging Approval (HITL)',
    desc: 'Promote core_ai.staging_queue records to active charts',
  },
  {
    key: 'canExportCrossModuleReports',
    label: 'Cross-Module Report Export',
    desc: 'Query core_reports & export PDF/CSV/XLSX/DOCX/FHIR',
  },
  {
    key: 'canManageUsers',
    label: 'admin.manage_users',
    desc: 'Provision staff accounts & assign shift roles',
  },
  {
    key: 'canManageRoles',
    label: 'admin.manage_roles',
    desc: 'Create & customize RBAC matrices, themes & BYOAI',
  },
  {
    key: 'canViewFinancials',
    label: 'Unmasked Financial Columns',
    desc: 'View resident billing amounts in reports',
  },
  {
    key: 'canViewClinicalNarratives',
    label: 'Unmasked Clinical Narratives',
    desc: 'View unmasked clinical notes in cross-module exports',
  },
];

const THEME_PROMPT_SUGGESTIONS = [
  'Warm Kyoto autumn maple with soft parchment',
  'High-contrast night shift cobalt',
  'Sakura washi morning studio',
  'Moonlit wisteria twilight sanctuary',
];

function emptyPermissions(): RolePermissions {
  return {
    workspaces: {
      today: true,
      census: true,
      ehr: false,
      pharmacy: false,
      property: false,
      billing: false,
      admin: false,
      crm: false,
      'vitals-reports': false,
    },
    ehrTabs: {
      emar: false,
      'care-plan': false,
      assessments: false,
      vitals: false,
      notes: false,
    },
    lockScreenRosterScope: 'department_only',
    canAdministerMeds: false,
    canCosignControlled: false,
    canApproveAiStaging: false,
    canExportCrossModuleReports: false,
    canManageUsers: false,
    canManageRoles: false,
    canViewFinancials: false,
    canViewClinicalNarratives: false,
  };
}

export const AdminRolesView: React.FC = () => {
  const {
    roles,
    staffAccounts,
    activeRole,
    activeStaff,
    createStaffAccount,
    updateStaffRole,
    updateStaffFloorScope,
    saveRoleDefinition,
    signInAsStaff,
    adminActiveTab,
    setAdminActiveTab,
    setActiveWorkspace,
    activeCommunity,
    assignedProperties,
    activeProperty,
    activePropertyId,
    isActivePropertyClinical,
    isClinicalOrg,
    isActiveFacilityClinical,
    isActiveOrgCorporation,
    platformOrganizations,
    enterPreviewUser,
    getApiClientContext,
    pushToast,
    themes,
    activeTheme,
    previewTheme,
    selectTheme,
    setPreviewTheme,
    saveCustomTheme,
    deleteCustomTheme,
    activeByoaiProvider,
    t,
  } = useSymphony();
  const {
    profile: liveProfile,
    orgId: liveOrgId,
    facilityId: liveFacilityId,
    enteredOrgName,
    isLiveAuthenticated,
    isPlatformStaff,
    isPlatformSuperAdmin,
    isInPlatformRootOrg,
  } = useLiveAuth();

  const canonicalRole = useMemo(
    () =>
      isPlatformSuperAdmin
        ? 'platform_super_admin'
        : resolveCanonicalAdminRole(liveProfile?.active_role, activeRole),
    [isPlatformSuperAdmin, liveProfile?.active_role, activeRole]
  );

  // Inner sub-section selectors for Staff & Roles and Facility Settings
  const [staffRolesSub, setStaffRolesSub] = useState<'roles' | 'staff'>('roles');
  const [facilitySub, setFacilitySub] = useState<'corporate' | 'appearance' | 'settings'>('corporate');
  const [facilitySettings, setFacilitySettings] = useState<FacilitySettingsRead | null>(null);
  const [facilitySettingsLoading, setFacilitySettingsLoading] = useState(false);
  const [securityPolicy, setSecurityPolicy] = useState<SecurityPolicyRead | null>(null);

  // Org AI settings (progressive-disclosure flags + honest degradation signal)
  const [aiSettings, setAiSettings] = useState<OrgAISettingsRead | null>(null);

  const resolvedAdminFacilityId =
    activePropertyId && activePropertyId !== 'all' ? activePropertyId : activeProperty?.id ?? null;

  useEffect(() => {
    let cancelled = false;
    const ctx = getApiClientContext();
    void fetchAISettings(ctx, resolvedAdminFacilityId)
      .then((res) => {
        if (!cancelled) setAiSettings(res.data);
      })
      .catch(() => {
        if (!cancelled) setAiSettings(null);
      });
    return () => {
      cancelled = true;
    };
  }, [getApiClientContext, resolvedAdminFacilityId]);

  // Load facility-level clinical settings when the Settings sub-tab is open.
  useEffect(() => {
    if (facilitySub !== 'settings') return;
    let cancelled = false;
    const ctx = getApiClientContext();
    setFacilitySettingsLoading(true);
    void fetchFacilitySettings(ctx)
      .then((res) => {
        if (!cancelled) {
          setFacilitySettings(res.data);
          setFacilitySettingsLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setFacilitySettingsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [getApiClientContext, facilitySub]);

  // Read-only org security policy (idle auto-lock / MFA visibility) for the Session & Security card.
  useEffect(() => {
    if (facilitySub !== 'settings') return;
    let cancelled = false;
    void fetchSecurityPolicy(liveOrgId ?? liveProfile?.org_id ?? null, getApiClientContext())
      .then((res) => {
        if (!cancelled) setSecurityPolicy(res.data);
      })
      .catch(() => {
        if (!cancelled) setSecurityPolicy(null);
      });
    return () => {
      cancelled = true;
    };
  }, [facilitySub, getApiClientContext, liveOrgId, liveProfile?.org_id]);

  const handleSaveFacilitySettings = async () => {
    if (!facilitySettings) return;
    setFacilitySettingsLoading(true);
    try {
      const res = await updateFacilitySettings(
        {
          require_second_person_review_manual_orders:
            facilitySettings.require_second_person_review_manual_orders,
          require_witness_controlled_admin: facilitySettings.require_witness_controlled_admin,
        },
        getApiClientContext()
      );
      setFacilitySettings(res.data);
      pushToast({
        title: 'Facility settings saved',
        detail: 'Clinical review and controlled-witness policies updated.',
        tone: 'matcha',
      });
    } catch (err) {
      pushToast({
        title: 'Unable to save facility settings',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setFacilitySettingsLoading(false);
    }
  };

  const advancedGovernanceEnabled = Boolean(
    aiSettings?.advanced_governance_enabled
  );
  const hasLiveLlmKey = Boolean(aiSettings?.has_live_llm_key);

  // Lyric Intent-to-Model routing & confidence threshold state
  const [intentAssignments, setIntentAssignments] = useState<{
    'vision-ocr': string;
    'fast-extract': string;
    'deep-reasoning': string;
  }>({
    'vision-ocr': 'prov-local-vllm',
    'fast-extract': 'prov-local-vllm',
    'deep-reasoning': 'prov-gemini-vertex',
  });
  // Single source of truth for HITL confidence: org/community AI settings
  // (hitl_confidence_threshold, default 0.85 = 85%). No local hardcoded drift.
  const confidenceThreshold = Math.round(
    (typeof aiSettings?.hitl_confidence_threshold === 'number'
      ? aiSettings.hitl_confidence_threshold
      : 0.85) * 100,
  );

  const visibleTabs = useMemo(() => {
    const canAuditOrModules = [
      'director_nursing',
      'rph',
      'facility_admin',
      'org_admin',
      'super_admin',
      'platform_super_admin',
    ].includes(canonicalRole);
    const canStaffRoles = [
      'director_nursing',
      'facility_admin',
      'org_admin',
      'super_admin',
      'platform_super_admin',
    ].includes(canonicalRole);
    const canFacilityOrSec = [
      'facility_admin',
      'org_admin',
      'super_admin',
      'platform_super_admin',
    ].includes(canonicalRole);

    const list: Array<{
      id: PrimaryAdminTab;
      label: string;
      icon: React.FC<{ className?: string }>;
    }> = [];

    if (canAuditOrModules) {
      list.push({ id: 'audit-ledger', label: t.adminHub.tabAuditLedger, icon: FileCheck2 });
    }
    if (canStaffRoles) {
      list.push({ id: 'staff-roles', label: t.adminHub.tabStaffRoles, icon: Users });
    }
    if (canAuditOrModules) {
      list.push({
        id: 'modules-integrations',
        label: t.adminHub.tabModulesIntegrations,
        icon: Layers,
      });
      list.push({
        id: 'ai-models',
        label: t.adminHub.tabAiModels,
        icon: Cpu,
      });
      if (
        advancedGovernanceEnabled &&
        ['platform_super_admin', 'super_admin', 'org_admin', 'corp_admin'].includes(canonicalRole)
      ) {
        list.push({
          id: 'agentic-governance',
          label: 'Agentic Governance',
          icon: Bot,
        });
      }
      list.push({ id: 'regulatory-log', label: t.adminHub.tabRegulatoryLog, icon: Scale });
    }
    const canManageCommunities =
      !isInPlatformRootOrg &&
      isActiveOrgCorporation &&
      (isPlatformStaff ||
        ['corp_admin', 'org_admin', 'super_admin', 'platform_super_admin'].includes(canonicalRole));
    if (canFacilityOrSec) {
      list.push({
        id: 'security-policies',
        label: t.adminHub.tabSecurityPolicies,
        icon: ShieldAlert,
      });
      if (canManageCommunities) {
        list.push({
          id: 'communities-properties',
          label: 'Communities & Properties',
          icon: Building2,
        });
      }
      if (!isInPlatformRootOrg) {
        if (isClinicalOrg && (activeProperty === null || isActiveFacilityClinical)) {
          list.push({
            id: 'shifts-pass-windows',
            label: 'Shifts & Pass Windows',
            icon: Clock,
          });
          list.push({
            id: 'clinical-libraries',
            label: 'Clinical Libraries',
            icon: ClipboardList,
          });
        }
        if (activeProperty !== null && isActiveFacilityClinical) {
          list.push({
            id: 'stations-carts',
            label: 'Stations & Med Carts',
            icon: Layers,
          });
        }
        if (activeProperty !== null) {
          list.push({
            id: 'facility-settings',
            label: t.adminHub.tabFacilitySettings,
            icon: Building2,
          });
        }
      }
    }
    return list;
  }, [
    canonicalRole,
    advancedGovernanceEnabled,
    isActiveOrgCorporation,
    isClinicalOrg,
    isActiveFacilityClinical,
    activeProperty,
    isInPlatformRootOrg,
    isPlatformStaff,
    t.adminHub,
  ]);

  // Normalize legacy deep-links & enforce role-based tab fallback
  const activePrimaryTab: PrimaryAdminTab = useMemo(() => {
    let mapped: PrimaryAdminTab = 'user-settings';
    if (adminActiveTab === 'roles' || adminActiveTab === 'staff' || adminActiveTab === 'staff-roles') {
      mapped = 'staff-roles';
    } else if (adminActiveTab === 'modules' || adminActiveTab === 'modules-integrations') {
      mapped = 'modules-integrations';
    } else if (adminActiveTab === 'byoai' || adminActiveTab === 'ai-models') {
      mapped = 'ai-models';
    } else if (adminActiveTab === 'agentic-governance') {
      mapped = 'agentic-governance';
    } else if (
      adminActiveTab === 'corporate' ||
      adminActiveTab === 'appearance' ||
      adminActiveTab === 'facility-settings'
    ) {
      mapped = 'facility-settings';
    } else if (
      adminActiveTab === 'user-settings' ||
      adminActiveTab === 'audit-ledger' ||
      adminActiveTab === 'regulatory-log' ||
      adminActiveTab === 'security-policies' ||
      (adminActiveTab as string) === 'communities-properties' ||
      (adminActiveTab as string) === 'shifts-pass-windows' ||
      (adminActiveTab as string) === 'stations-carts' ||
      (adminActiveTab as string) === 'clinical-libraries'
    ) {
      mapped = adminActiveTab as PrimaryAdminTab;
    }

    if (visibleTabs.some((tab) => tab.id === mapped)) {
      return mapped;
    }
    return visibleTabs[0]?.id ?? 'audit-ledger';
  }, [adminActiveTab, visibleTabs]);

  useEffect(() => {
    if (adminActiveTab === 'roles' || adminActiveTab === 'staff') {
      setStaffRolesSub(adminActiveTab);
    } else if (adminActiveTab === 'corporate' || adminActiveTab === 'appearance') {
      setFacilitySub(adminActiveTab);
    }
  }, [adminActiveTab]);

  useEffect(() => {
    if (
      activePrimaryTab !== adminActiveTab &&
      !['roles', 'staff', 'modules', 'byoai', 'corporate', 'appearance'].includes(adminActiveTab)
    ) {
      setAdminActiveTab(activePrimaryTab);
    }
  }, [activePrimaryTab, adminActiveTab, setAdminActiveTab]);

  // Roles editor state
  const [selectedRoleId, setSelectedRoleId] = useState<string>(roles[0].id);
  const [draftRole, setDraftRole] = useState<RoleDefinition>(roles[0]);
  const [isCreatingNewRole, setIsCreatingNewRole] = useState(false);

  // Staff creation form state
  const [showCreateStaff, setShowCreateStaff] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newInitialPassword, setNewInitialPassword] = useState('');
  const [showInitialPassword, setShowInitialPassword] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(true);
  const [provisionedCredBanner, setProvisionedCredBanner] = useState<{
    email: string;
    fullName: string;
    password: string;
  } | null>(null);
  const [newCredential, setNewCredential] = useState('');
  const [newWing, setNewWing] = useState('All Floors');
  const [newRoleId, setNewRoleId] = useState(roles[2]?.id ?? roles[0].id);
  const [newDepartment, setNewDepartment] = useState<StaffDepartment>('clinical');
  const [newFloorScopeId, setNewFloorScopeId] = useState<string>('all');
  const [newPasskey, setNewPasskey] = useState(true);
  const [newAssignedPropertyIds, setNewAssignedPropertyIds] = useState<string[]>([]);
  const [newGeoEnabled, setNewGeoEnabled] = useState(false);
  const [newGeoMode, setNewGeoMode] = useState<'enforce' | 'audit_only'>('enforce');
  const [newGeoCountries, setNewGeoCountries] = useState('US');
  const [newGeoStates, setNewGeoStates] = useState('');
  const [newGeoCidrs, setNewGeoCidrs] = useState('');
  const [newGeoAllowLan, setNewGeoAllowLan] = useState(true);

  // Per-user Geo-Security & Property Assignment state (keyed by email / userId)
  const [liveCustomerUsers, setLiveCustomerUsers] = useState<UserWithGeo[] | null>(null);
  const [includeOrgWideStaff, setIncludeOrgWideStaff] = useState(false);
  const [userSecurityMap, setUserSecurityMap] = useState<
    Record<string, { id: string; facility_ids: string[]; geo_policy: UserGeoPolicy }>
  >({});
  const [editingStaffKey, setEditingStaffKey] = useState<string | null>(null);
  const [editFacilityIds, setEditFacilityIds] = useState<string[]>([]);
  const [editGeo, setEditGeo] = useState<UserGeoPolicy>({
    geo_restriction_enabled: false,
    geo_enforcement_mode: 'enforce',
    geo_allowed_countries: ['US'],
    geo_allowed_states: [],
    geo_allowed_cidrs: [],
    geo_allow_private_lan: true,
  });
  const [editCountriesText, setEditCountriesText] = useState('US');
  const [editStatesText, setEditStatesText] = useState('');
  const [editCidrsText, setEditCidrsText] = useState('');
  const [savingUserGeo, setSavingUserGeo] = useState(false);
  const [staffDrawerUser, setStaffDrawerUser] = useState<UserWithGeo | null>(null);

  const isCorpAdminLevel =
    isPlatformStaff ||
    ['corp_admin', 'org_admin', 'super_admin', 'platform_super_admin'].includes(canonicalRole);
  const isZeroFacilityCorp = Boolean(
    isLiveAuthenticated &&
      !isInPlatformRootOrg &&
      isActiveOrgCorporation &&
      assignedProperties.length === 0
  );
  const activeScopedFacilityId = activeProperty?.id ?? null;
  const isOrgLevelStaffView = activePropertyId === 'all' || !activeProperty;

  const refreshCustomerStaff = useCallback(async () => {
    if (isInPlatformRootOrg) return;
    const targetOrg = liveOrgId ?? liveProfile?.org_id;
    if (!targetOrg) return;
    try {
      const res = await fetchOrgUsersWithGeo(targetOrg, getApiClientContext(), {
        facilityId: activeScopedFacilityId,
        includeOrgWide: isZeroFacilityCorp || (isCorpAdminLevel && includeOrgWideStaff),
      });
      const filtered = res.data.filter(
        (u) =>
          !u.is_platform_staff &&
          !(
            u.platform_role &&
            ['platform_super_admin', 'platform_support', 'platform_impl', 'super_admin'].includes(
              u.platform_role
            )
          )
      );
      if (res.source === 'live' || isLiveAuthenticated) {
        setLiveCustomerUsers(filtered);
      }
      const map: Record<string, { id: string; facility_ids: string[]; geo_policy: UserGeoPolicy }> = {};
      for (const u of filtered) {
        map[u.email.toLowerCase()] = {
          id: u.id,
          facility_ids: u.facility_ids,
          geo_policy: u.geo_policy,
        };
        map[u.id] = {
          id: u.id,
          facility_ids: u.facility_ids,
          geo_policy: u.geo_policy,
        };
      }
      setUserSecurityMap((prev) => ({ ...prev, ...map }));
    } catch {
      if (isLiveAuthenticated) {
        setLiveCustomerUsers([]);
      }
    }
  }, [
    isInPlatformRootOrg,
    liveOrgId,
    liveProfile?.org_id,
    activeScopedFacilityId,
    isZeroFacilityCorp,
    isCorpAdminLevel,
    includeOrgWideStaff,
    isLiveAuthenticated,
    getApiClientContext,
  ]);

  // Clear stale customer users immediately when switching organizations
  useEffect(() => {
    setLiveCustomerUsers(null);
  }, [liveOrgId]);

  useEffect(() => {
    if (activePrimaryTab !== 'staff-roles' || isInPlatformRootOrg) return;
    void refreshCustomerStaff();
  }, [activePrimaryTab, isInPlatformRootOrg, refreshCustomerStaff]);

  const visibleStaffCount = useMemo(() => {
    if (isLiveAuthenticated && liveCustomerUsers !== null) {
      return liveCustomerUsers.length;
    }
    return staffAccounts.filter(
      (m) =>
        !m.email.toLowerCase().endsWith('@symphony.io') &&
        !m.email.toLowerCase().endsWith('@symphony.ai')
    ).length;
  }, [isLiveAuthenticated, liveCustomerUsers, staffAccounts]);

  const parseCsvTokens = (raw: string, upper = false): string[] =>
    raw
      .split(',')
      .map((s) => (upper ? s.trim().toUpperCase() : s.trim()))
      .filter(Boolean);

  const openGeoEditorForStaff = (staffKey: string, staffEmail: string, currentFacilityIds: string[], currentGeo?: UserGeoPolicy) => {
    const existing =
      userSecurityMap[staffKey] ??
      userSecurityMap[staffEmail.toLowerCase()];
    const facIds = existing?.facility_ids ?? currentFacilityIds;
    const geo: UserGeoPolicy = existing?.geo_policy ??
      currentGeo ?? {
        geo_restriction_enabled: false,
        geo_enforcement_mode: 'enforce',
        geo_allowed_countries: ['US'],
        geo_allowed_states: [],
        geo_allowed_cidrs: [],
        geo_allow_private_lan: true,
      };
    setEditingStaffKey(staffKey);
    setEditFacilityIds(facIds);
    setEditGeo(geo);
    setEditCountriesText(geo.geo_allowed_countries.join(', ') || 'US');
    setEditStatesText(geo.geo_allowed_states.join(', '));
    setEditCidrsText(geo.geo_allowed_cidrs.join(', '));
  };

  const handleSaveUserGeo = async (staffId: string, staffEmail: string) => {
    setSavingUserGeo(true);
    const nextGeo: UserGeoPolicy = {
      ...editGeo,
      geo_allowed_countries: parseCsvTokens(editCountriesText, true),
      geo_allowed_states: parseCsvTokens(editStatesText, true),
      geo_allowed_cidrs: parseCsvTokens(editCidrsText, false),
    };
    const backendUserId = userSecurityMap[staffEmail.toLowerCase()]?.id ?? staffId;
    try {
      await updateOrgUserGeoAndFacilities(
        backendUserId,
        { facility_ids: editFacilityIds, geo_policy: nextGeo },
        getApiClientContext()
      );
      setUserSecurityMap((prev) => ({
        ...prev,
        [staffId]: { id: backendUserId, facility_ids: editFacilityIds, geo_policy: nextGeo },
        [staffEmail.toLowerCase()]: {
          id: backendUserId,
          facility_ids: editFacilityIds,
          geo_policy: nextGeo,
        },
      }));
      pushToast({
        title: t.platformHud.userGeoSavedToast,
        detail: `${staffEmail} · ${
          nextGeo.geo_restriction_enabled
            ? `${t.platformHud.geoBadgePrefix}: ${nextGeo.geo_enforcement_mode}`
            : 'Geo-restriction off'
        }`,
        tone: 'matcha',
      });
      setEditingStaffKey(null);
    } catch (err) {
      pushToast({
        title: 'Unable to update user geo-security',
        detail: formatFriendlyApiError(err, 'Save failed.'),
        tone: 'coral',
      });
    } finally {
      setSavingUserGeo(false);
    }
  };

  const handleSaveStaffProfile = async (payload: StaffProfileUpdatePayload) => {
    if (!staffDrawerUser) return;
    await updateStaffProfile(staffDrawerUser.id, payload, getApiClientContext());
    pushToast({
      title: 'Staff Profile Updated',
      detail: `${payload.full_name || staffDrawerUser.full_name} · ${staffDrawerUser.email}`,
      tone: 'matcha',
    });
    setStaffDrawerUser(null);
    await refreshCustomerStaff();
  };

  const handleResetStaffPassword = async () => {
    if (!staffDrawerUser) throw new Error('No staff member selected.');
    const res = await resetStaffPassword(staffDrawerUser.id, getApiClientContext());
    pushToast({
      title: 'Password Reset Issued',
      detail: `${res.data.email} · temporary password must be changed at next login`,
      tone: 'matcha',
    });
    return { temporary_password: res.data.temporary_password, email: res.data.email };
  };

  const handleToggleStaffActive = async (nextActive: boolean) => {
    if (!staffDrawerUser) throw new Error('No staff member selected.');
    await updateStaffAccountStatus(staffDrawerUser.id, nextActive, getApiClientContext());
    pushToast({
      title: nextActive ? 'Staff Account Reactivated' : 'Staff Account Deactivated',
      detail: `${staffDrawerUser.email}${nextActive ? ' can sign in again.' : ' is blocked from sign-in; history is preserved.'}`,
      tone: nextActive ? 'matcha' : 'coral',
    });
    await refreshCustomerStaff();
  };

  // AI Theme Studio state
  const [themePrompt, setThemePrompt] = useState(THEME_PROMPT_SUGGESTIONS[0]);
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
  const [themeMode, setThemeMode] = useState<'auto' | 'light' | 'dark'>('auto');
  const [themeAccessibility, setThemeAccessibility] = useState<'aa' | 'aaa'>('aa');
  const [themeCircadian, setThemeCircadian] = useState<'morning' | 'afternoon' | 'evening' | 'night_shift' | null>(null);

  // Saved presets persisted in localStorage
  const [savedPresets, setSavedPresets] = useState<SymphonyTheme[]>([]);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem('symphony:theme-presets');
      if (raw) setSavedPresets(JSON.parse(raw) as SymphonyTheme[]);
    } catch {
      // ignore
    }
  }, []);
  const persistPresets = useCallback((next: SymphonyTheme[]) => {
    setSavedPresets(next);
    try {
      window.localStorage.setItem('symphony:theme-presets', JSON.stringify(next));
    } catch {
      // ignore
    }
  }, []);

  const canEditRoles = activeRole.permissions.canManageRoles;
  const canEditUsers = activeRole.permissions.canManageUsers;

  const selectRoleForEdit = (role: RoleDefinition) => {
    setSelectedRoleId(role.id);
    setDraftRole(structuredClone(role));
    setIsCreatingNewRole(false);
  };

  const startNewCustomRole = () => {
    const custom: RoleDefinition = {
      id: `role-custom-${Date.now()}`,
      name: 'Custom Clinical Coordinator',
      shortCode: 'COORD',
      isPreset: false,
      isLicensedClinician: true,
      description: 'Custom-tailored workspace access and delegated governance permissions.',
      accentColor: '#0F766E',
      permissions: {
        ...emptyPermissions(),
        workspaces: {
          today: true,
          census: true,
          ehr: true,
          pharmacy: true,
          property: true,
          billing: false,
          admin: false,
          crm: false,
          'vitals-reports': false,
        },
        ehrTabs: {
          emar: true,
          'care-plan': true,
          assessments: true,
          vitals: true,
          notes: true,
        },
        canAdministerMeds: true,
        canExportCrossModuleReports: true,
      },
    };
    setSelectedRoleId(custom.id);
    setDraftRole(custom);
    setIsCreatingNewRole(true);
  };

  const toggleWorkspacePerm = (ws: WorkspaceId) => {
    if (!canEditRoles) return;
    setDraftRole((prev) => ({
      ...prev,
      permissions: {
        ...prev.permissions,
        workspaces: {
          ...prev.permissions.workspaces,
          [ws]: !prev.permissions.workspaces[ws],
        },
      },
    }));
  };

  const toggleEhrTabPerm = (et: EhrSubTab) => {
    if (!canEditRoles) return;
    setDraftRole((prev) => ({
      ...prev,
      permissions: {
        ...prev.permissions,
        ehrTabs: {
          ...prev.permissions.ehrTabs,
          [et]: !prev.permissions.ehrTabs[et],
        },
      },
    }));
  };

  const toggleCapability = (
    key: keyof Omit<
      RolePermissions,
      'workspaces' | 'ehrTabs' | 'lockScreenRosterScope' | 'canManageCorporatePortfolio'
    >
  ) => {
    if (!canEditRoles) return;
    setDraftRole((prev) => {
      const nextVal = !prev.permissions[key];
      const nextWorkspaces = { ...prev.permissions.workspaces };
      if ((key === 'canManageUsers' || key === 'canManageRoles') && nextVal) {
        nextWorkspaces.admin = true;
      }
      return {
        ...prev,
        permissions: {
          ...prev.permissions,
          workspaces: nextWorkspaces,
          [key]: nextVal,
        },
      };
    });
  };

  const handleSaveRole = () => {
    if (!canEditRoles || !draftRole.name.trim()) return;
    saveRoleDefinition(draftRole);
    setIsCreatingNewRole(false);
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newEmail.trim()) return;
    const resolvedFacilityIds =
      newAssignedPropertyIds.length > 0
        ? newAssignedPropertyIds
        : activeScopedFacilityId
          ? [activeScopedFacilityId]
          : [];

    if (isLiveAuthenticated) {
      try {
        const selectedRoleDef = roles.find((r) => r.id === newRoleId);
        const roleSlug = (selectedRoleDef?.shortCode || (resolvedFacilityIds.length === 0 ? 'org_admin' : 'rn')).toLowerCase();
        const res = await provisionOrgStaffUser(
          {
            email: newEmail.trim(),
            full_name: newName.trim(),
            initial_password: newInitialPassword.trim() || null,
            must_change_password: mustChangePassword,
            default_role: roleSlug,
            org_id: liveOrgId ?? liveProfile?.org_id ?? null,
            facility_ids: resolvedFacilityIds,
            mfa_enabled: newPasskey,
          },
          getApiClientContext()
        );
        const issuedPassword = res.data.generated_temporary_password || newInitialPassword.trim();
        if (issuedPassword) {
          setProvisionedCredBanner({
            email: res.data.email,
            fullName: res.data.full_name,
            password: issuedPassword,
          });
        }
        pushToast({
          title: 'Staff Account Provisioned',
          detail:
            resolvedFacilityIds.length === 0
              ? `${res.data.full_name} added as org-wide Corporate staff.`
              : `${res.data.full_name} assigned to ${resolvedFacilityIds.length} facility(ies).`,
          tone: 'matcha',
        });
        setNewName('');
        setNewEmail('');
        setNewInitialPassword('');
        setShowInitialPassword(false);
        setMustChangePassword(true);
        setNewCredential('');
        setNewAssignedPropertyIds([]);
        setNewGeoEnabled(false);
        setNewGeoStates('');
        setNewGeoCidrs('');
        setShowCreateStaff(false);
        await refreshCustomerStaff();
      } catch (err) {
        pushToast({
          title: 'Unable to provision staff account',
          detail: formatFriendlyApiError(err, 'Provisioning failed.'),
          tone: 'coral',
        });
      }
      return;
    }

    const initials = newName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0]?.toUpperCase() ?? '')
      .join('');
    const createdGeoPolicy: UserGeoPolicy = {
      geo_restriction_enabled: newGeoEnabled,
      geo_enforcement_mode: newGeoMode,
      geo_allowed_countries: parseCsvTokens(newGeoCountries, true),
      geo_allowed_states: parseCsvTokens(newGeoStates, true),
      geo_allowed_cidrs: parseCsvTokens(newGeoCidrs, false),
      geo_allow_private_lan: newGeoAllowLan,
    };
    createStaffAccount({
      name: newName.trim(),
      email: newEmail.trim(),
      credential: newCredential.trim() || 'Delegated Staff Member',
      roleId: newRoleId,
      department: newDepartment,
      assignedCommunityId: activeCommunity.id,
      assignedFacilityIds: newAssignedPropertyIds,
      geoPolicy: createdGeoPolicy,
      floorStationIds: newFloorScopeId === 'all' ? [] : [newFloorScopeId],
      wingAssignment:
        newFloorScopeId === 'all'
          ? newWing
          : activeCommunity.floorStations.find((f) => f.id === newFloorScopeId)?.floor ?? newWing,
      passkeyEnrolled: newPasskey,
      pinCode: String(Math.floor(100000 + Math.random() * 900000)),
      avatarInitials: initials || 'ST',
    });
    setUserSecurityMap((prev) => ({
      ...prev,
      [newEmail.trim().toLowerCase()]: {
        id: `staff-${Date.now()}`,
        facility_ids: newAssignedPropertyIds,
        geo_policy: createdGeoPolicy,
      },
    }));
    setNewName('');
    setNewEmail('');
    setNewCredential('');
    setNewAssignedPropertyIds([]);
    setNewGeoEnabled(false);
    setNewGeoStates('');
    setNewGeoCidrs('');
    setShowCreateStaff(false);
  };

  const handleComposeTheme = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!themePrompt.trim()) return;
    setComposing(true);
    setComposeError(null);
    setContrastScore(null);
    try {
      const ctx = getApiClientContext();
      const composed = await composeTheme(
        {
          prompt: themePrompt.trim(),
          base_mode: themeMode,
          accessibility_target: themeAccessibility,
          circadian_hint: themeCircadian,
        },
        ctx
      );
      const tokens = composed.tokens as Record<string, string>;
      const theme: SymphonyTheme = {
        id: `custom-${Date.now()}`,
        name: composed.theme_name,
        mode: (composed.mode as 'light' | 'dark') ?? (themeMode === 'auto' ? 'light' : themeMode),
        isBuiltIn: false,
        description: composed.description,
        promptOrigin: themePrompt.trim(),
        source: composed.source,
        providerUsed: composed.provider_used,
        modelUsed: composed.model_used ?? null,
        fallbackReason: composed.fallback_reason ?? null,
        contrastBadge: `WCAG ${(composed.contrast_report as Record<string, unknown>).wcag_level?.toString()?.toUpperCase() ?? 'AA'} · ${(composed.contrast_report as Record<string, unknown>).body_ratio}:1`,
        tokens: (tokens as unknown) as SymphonyThemeTokens,
      };
      setComposedTheme(theme);
      setPreviewTheme(theme);
      setContrastScore(verifyThemeContrast(tokens, themeAccessibility));
    } catch (err) {
      setComposeError(formatFriendlyApiError(err, 'Unable to compose theme.'));
    } finally {
      setComposing(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-5 sm:p-6">
      {/* Header & Role-Filtered Admin Tab Bar */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-[var(--accent-primary)]">
            <Shield className="h-3.5 w-3.5" />
            core_auth · {canonicalRole}
          </div>
          <h1 className="mt-1 font-serif text-3xl text-[var(--text-primary)]">
            {t.adminHub.title}
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {t.adminHub.subtitle}
          </p>
        </div>

        <div className="flex flex-wrap rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 text-xs gap-1">
          {visibleTabs.map((item) => {
            const Icon = item.icon;
            const active = activePrimaryTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setAdminActiveTab(item.id)}
                style={
                  active
                    ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                    : undefined
                }
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 font-semibold transition cursor-pointer ${
                  active
                    ? ''
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {!isInPlatformRootOrg && !liveFacilityId && assignedProperties.length === 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/30 bg-amber-500/[0.08] px-4 py-3 text-xs text-amber-100">
          <div className="space-y-0.5">
            <div className="font-semibold text-amber-200">
              {enteredOrgName
                ? `${enteredOrgName} has no active facilities yet`
                : 'This organization has no active facilities yet'}
            </div>
            <p className="text-[11px] text-amber-100/80">
              You are viewing an org-scoped administrative session. Add this organization&apos;s
              first facility or property to enable unit census, clinical workflows, and shift rosters.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveWorkspace('census')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-500/20 px-3.5 py-2 text-xs font-semibold text-amber-100 hover:bg-amber-500/30 transition cursor-pointer shrink-0"
          >
            + Add First Facility
          </button>
        </div>
      )}

      {/* SUB-TAB: User Settings (ALL authenticated roles) */}
      {activePrimaryTab === 'user-settings' && <UserSettingsTab />}

      {/* SUB-TAB: Audit Ledger (director_nursing, rph, facility_admin, org_admin, super_admin) */}
      {activePrimaryTab === 'audit-ledger' && <AuditLedgerConsole embedded />}

      {/* SUB-TAB: Modules & Integrations (director_nursing, rph, facility_admin, org_admin, super_admin) */}
      {activePrimaryTab === 'modules-integrations' && <ModulesAndPharmacyTab />}

      {/* SUB-TAB: Agentic Governance & MCP Console (platform_super_admin, super_admin, org_admin, corp_admin) */}
      {activePrimaryTab === 'agentic-governance' &&
        advancedGovernanceEnabled &&
        ['platform_super_admin', 'super_admin', 'org_admin', 'corp_admin'].includes(
          canonicalRole
        ) && <AgenticGovernanceTab />}

      {/* SUB-TAB: Regulatory Log (director_nursing, rph, facility_admin, org_admin, super_admin) */}
      {activePrimaryTab === 'regulatory-log' && (
        <RegulatoryLogPanel
          facilityId={
            activePropertyId && activePropertyId !== 'all'
              ? activePropertyId
              : activeProperty?.id ?? null
          }
          clinicalEnabled={isActivePropertyClinical}
        />
      )}

      {/* SUB-TAB: Security & Access Policies (facility_admin, org_admin, super_admin) */}
      {activePrimaryTab === 'security-policies' && <SecurityPoliciesPreviewTab />}

      {/* SUB-TAB: Communities & Properties (Corporate Admins & Symphony Staff inside true Corporations only) */}
      {activePrimaryTab === 'communities-properties' && !isInPlatformRootOrg && isActiveOrgCorporation && (
        <CommunitiesPropertiesTab
          orgId={liveOrgId ?? liveProfile?.org_id ?? ''}
          orgName={enteredOrgName ?? (isLiveAuthenticated ? undefined : activeCommunity.name)}
        />
      )}

      {/* SUB-TAB: Shifts & Pass Windows (Customer Organizations & Standalone Communities) */}
      {activePrimaryTab === 'shifts-pass-windows' && !isInPlatformRootOrg && (
        <ShiftsPassWindowsTab />
      )}

      {/* SUB-TAB: Nursing Stations & Med Carts (Clinical Customer Communities) */}
      {activePrimaryTab === 'stations-carts' && !isInPlatformRootOrg && isActivePropertyClinical && (
        <StationsMedCartsTab />
      )}

      {/* SUB-TAB: Clinical Order Libraries, Custom Dropdowns & Liberal Timing (Clinical Orgs & Communities) */}
      {activePrimaryTab === 'clinical-libraries' &&
        !isInPlatformRootOrg &&
        isClinicalOrg &&
        (activeProperty === null || isActiveFacilityClinical) && <ClinicalLibrariesTab />}

      {/* SUB-TAB: Staff & Roles — Isolated Symphony Sanctuary vs Customer Community */}
      {activePrimaryTab === 'staff-roles' && isInPlatformRootOrg && <SanctuaryStaffRolesPanel />}

      {/* SUB-TAB: Staff & Roles Inner Switcher (Customer Organizations Only) */}
      {activePrimaryTab === 'staff-roles' && !isInPlatformRootOrg && (
        <div className="flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 w-fit text-xs">
          <button
            type="button"
            onClick={() => setStaffRolesSub('roles')}
            style={
              staffRolesSub === 'roles'
                ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                : undefined
            }
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
              staffRolesSub === 'roles' ? '' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Role Matrix ({roles.length})
          </button>
          <button
            type="button"
            onClick={() => setStaffRolesSub('staff')}
            style={
              staffRolesSub === 'staff'
                ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                : undefined
            }
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
              staffRolesSub === 'staff' ? '' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            Staff Accounts ({visibleStaffCount})
          </button>
        </div>
      )}

      {/* TAB 1: Role Presets & Custom Role Builder (Customer Organizations Only) */}
      {activePrimaryTab === 'staff-roles' && !isInPlatformRootOrg && staffRolesSub === 'roles' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="lg:col-span-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Standard Presets &amp; Custom Roles
              </span>
              {canEditRoles && (
                <button
                  type="button"
                  onClick={startNewCustomRole}
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Custom Role
                </button>
              )}
            </div>

            <div className="space-y-2">
              {roles.map((r) => {
                const selected = r.id === selectedRoleId && !isCreatingNewRole;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => selectRoleForEdit(r)}
                    className={`flex w-full items-start justify-between gap-2 rounded-xl border p-3.5 text-left transition cursor-pointer ${
                      selected
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: r.accentColor }}
                        />
                        <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                          {r.name}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-[var(--text-secondary)] line-clamp-2">
                        {r.description}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                        {r.shortCode}
                      </span>
                      <span className="text-[9.5px] text-[var(--text-muted)]">
                        {r.isPreset ? 'Preset' : 'Custom'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-8 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-5">
            {!canEditRoles && (
              <div
                style={{
                  backgroundColor: 'var(--accent-warm-soft)',
                  color: 'var(--accent-warm)',
                }}
                className="rounded-xl border border-[var(--border-subtle)] px-3.5 py-2.5 text-xs"
              >
                Your current role (<strong>{activeRole.name}</strong>) holds{' '}
                <code>admin.manage_users</code> without <code>admin.manage_roles</code>. Switch to{' '}
                <strong>Administrator</strong> to edit role matrices.
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  Role Display Name
                </label>
                <input
                  type="text"
                  disabled={!canEditRoles}
                  value={draftRole.name}
                  onChange={(e) => setDraftRole({ ...draftRole, name: e.target.value })}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-sm font-semibold text-[var(--text-primary)] disabled:opacity-70 focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  Short Code (GUC)
                </label>
                <input
                  type="text"
                  disabled={!canEditRoles}
                  value={draftRole.shortCode}
                  onChange={(e) =>
                    setDraftRole({
                      ...draftRole,
                      shortCode: e.target.value.toUpperCase().slice(0, 8),
                    })
                  }
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-sm text-[var(--text-primary)] disabled:opacity-70 focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-2.5">
                1. Per-Workspace Navigation Access
              </h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {WORKSPACE_LABELS.map(({ id, label }) => {
                  const active = draftRole.permissions.workspaces[id];
                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={!canEditRoles}
                      onClick={() => toggleWorkspacePerm(id)}
                      className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium transition cursor-pointer disabled:cursor-default ${
                        active
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                      }`}
                    >
                      <span>{label}</span>
                      <span
                        style={active ? { backgroundColor: 'var(--accent-primary)' } : undefined}
                        className={`flex h-4 w-4 items-center justify-center rounded ${
                          active
                            ? 'text-white'
                            : 'border border-[var(--border-strong)] bg-[var(--bg-card)]'
                        }`}
                      >
                        {active && <Check className="h-3 w-3" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-2.5">
                2. EHR Sub-Tab Visibility
              </h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {EHR_TAB_LABELS.map(({ id, label }) => {
                  const active = draftRole.permissions.ehrTabs[id];
                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={!canEditRoles}
                      onClick={() => toggleEhrTabPerm(id)}
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--accent-success-soft)',
                              color: 'var(--accent-success)',
                              borderColor: 'var(--accent-success)',
                            }
                          : undefined
                      }
                      className={`flex items-center justify-between rounded-xl border px-2.5 py-2 text-xs font-medium transition cursor-pointer disabled:cursor-default ${
                        active
                          ? ''
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                      }`}
                    >
                      <span className="truncate">{label}</span>
                      <span
                        style={active ? { backgroundColor: 'var(--accent-success)' } : undefined}
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded ${
                          active
                            ? 'text-white'
                            : 'border border-[var(--border-strong)] bg-[var(--bg-card)]'
                        }`}
                      >
                        {active && <Check className="h-3 w-3" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-2.5">
                3. Clinical, AI HITL, Export &amp; Administration Capabilities
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {CAPABILITY_LABELS.map(({ key, label, desc }) => {
                  const active = draftRole.permissions[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={!canEditRoles}
                      onClick={() => toggleCapability(key)}
                      className={`flex items-start justify-between gap-3 rounded-xl border p-3 text-left transition cursor-pointer disabled:cursor-default ${
                        active
                          ? 'border-[var(--accent-primary)]/50 bg-[var(--accent-primary-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60'
                      }`}
                    >
                      <div>
                        <div className="text-xs font-semibold text-[var(--text-primary)]">
                          {label}
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)]">{desc}</div>
                      </div>
                      <span
                        style={{
                          backgroundColor: active
                            ? 'var(--accent-primary)'
                            : 'var(--border-strong)',
                        }}
                        className="mt-0.5 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors"
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                            active ? 'translate-x-4.5' : 'translate-x-0.5'
                          }`}
                        />
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Matrix Section D: Lock Screen Roster Scope (Zero-Leak / RBAC-Scoped) */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-warm)]">
                    4. Locked Terminal Roster Scope (lock_screen.roster_scope)
                  </h3>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    Controls which staff tiles remain visible on the right panel when this role
                    locks a workstation via Alt+L. Signed-out terminals always hide all staff.
                  </p>
                </div>
                <span className="rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--accent-primary)]">
                  {draftRole.permissions.lockScreenRosterScope}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {(
                  [
                    {
                      id: 'all_staff',
                      title: 'all_staff',
                      desc: 'All active shift staff (Exec / Admin)',
                    },
                    {
                      id: 'clinical_peers',
                      title: 'clinical_peers',
                      desc: 'Clinical & eMAR peers only (RN / QMA / CNA)',
                    },
                    {
                      id: 'department_only',
                      title: 'department_only',
                      desc: 'Same department only (Prop / Bill / Rx)',
                    },
                    {
                      id: 'self_only',
                      title: 'self_only',
                      desc: 'Own tile only (External Vendor / Repair)',
                    },
                  ] as Array<{ id: LockScreenRosterScope; title: string; desc: string }>
                ).map((opt) => {
                  const active = draftRole.permissions.lockScreenRosterScope === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={!canEditRoles}
                      onClick={() =>
                        setDraftRole((prev) => ({
                          ...prev,
                          permissions: {
                            ...prev.permissions,
                            lockScreenRosterScope: opt.id,
                          },
                        }))
                      }
                      className={`rounded-xl border p-2.5 text-left transition cursor-pointer disabled:cursor-default ${
                        active
                          ? 'border-[var(--accent-warm)] bg-[var(--accent-warm-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="font-mono text-[11px] font-semibold text-[var(--text-primary)]">
                        {opt.title}
                      </div>
                      <div className="mt-0.5 text-[10px] text-[var(--text-secondary)] leading-snug">
                        {opt.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {canEditRoles && (
              <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-4">
                <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                  Changes apply immediately to active sessions &amp; core_audit.ledger
                </span>
                <button
                  type="button"
                  onClick={handleSaveRole}
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  {isCreatingNewRole ? 'Create Custom Role' : 'Save Role Matrix'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Staff Accounts (Customer Organizations Only) */}
      {activePrimaryTab === 'staff-roles' && !isInPlatformRootOrg && staffRolesSub === 'staff' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-secondary)]">
              <span>
                SOX Constraint{' '}
                <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
                  chk_sod_role_grant
                </code>{' '}
                {isZeroFacilityCorp ? (
                  <>
                    active — Organization-wide staff for{' '}
                    <strong className="text-[var(--text-primary)]">
                      {(() => {
                        const matched = liveOrgId
                          ? platformOrganizations.find((o) => o.id === liveOrgId)
                          : null;
                        const orgLabel = matched?.name || enteredOrgName || 'this corporation';
                        return matched?.corp_code ? `${orgLabel} (${matched.corp_code})` : orgLabel;
                      })()}
                    </strong>{' '}
                    — no properties added yet.
                  </>
                ) : (
                  <>
                    active — {isOrgLevelStaffView ? 'corporate / org-wide view showing' : 'scoped strictly to'}{' '}
                    <strong className="text-[var(--text-primary)]">
                      {isOrgLevelStaffView || (includeOrgWideStaff && isCorpAdminLevel)
                        ? 'All Communities · CORP'
                        : activeProperty?.fac_code
                          ? `${activeProperty.name} (${activeProperty.fac_code})`
                          : activeProperty?.name ?? 'current community'}
                    </strong>
                    .
                  </>
                )}
              </span>
              {isCorpAdminLevel && !isZeroFacilityCorp && !isOrgLevelStaffView && (
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeOrgWideStaff}
                    onChange={(e) => setIncludeOrgWideStaff(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                  />
                  Include org-wide staff
                </label>
              )}
            </div>
            {canEditUsers && (
              <button
                type="button"
                onClick={() => setShowCreateStaff((s) => !s)}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                <UserPlus className="h-3.5 w-3.5" />
                Provision Staff Account
              </button>
            )}
          </div>

          {showCreateStaff && (
            <form
              onSubmit={handleCreateStaff}
              className="rounded-2xl border border-[var(--accent-primary)]/40 bg-[var(--bg-card)] p-5 space-y-4"
            >
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                New Staff Account
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g., Jordan Patel, RN"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    Work Email
                  </label>
                  <input
                    type="email"
                    required
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="j.patel@company.com"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    Initial Password (Optional — auto-generated if blank)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type={showInitialPassword ? 'text' : 'password'}
                      value={newInitialPassword}
                      onChange={(e) => setNewInitialPassword(e.target.value)}
                      placeholder="Min 8 chars or generate"
                      className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowInitialPassword((v) => !v)}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {showInitialPassword ? 'Hide' : 'Show'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
                        let gen = 'Tmp!';
                        for (let i = 0; i < 10; i++) {
                          gen += chars[Math.floor(Math.random() * chars.length)];
                        }
                        setNewInitialPassword(gen);
                        setShowInitialPassword(true);
                      }}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-2 text-[11px] font-medium text-[var(--accent-primary)] hover:border-[var(--accent-primary)] cursor-pointer whitespace-nowrap"
                    >
                      Generate
                    </button>
                  </div>
                </div>
                <div className="flex items-end pb-1">
                  <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={mustChangePassword}
                      onChange={(e) => setMustChangePassword(e.target.checked)}
                      className="rounded accent-[var(--accent-primary)]"
                    />
                    Require password change on first login
                  </label>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    Title / Credential
                  </label>
                  <input
                    type="text"
                    value={newCredential}
                    onChange={(e) => setNewCredential(e.target.value)}
                    placeholder="Clinical Coordinator · RN"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    Assigned Role (Preset or Custom)
                  </label>
                  <select
                    value={newRoleId}
                    onChange={(e) => setNewRoleId(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  >
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.shortCode})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    Department (for Roster Scope)
                  </label>
                  <select
                    value={newDepartment}
                    onChange={(e) => setNewDepartment(e.target.value as StaffDepartment)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  >
                    <option value="clinical">Clinical / Nursing</option>
                    <option value="property">Property / Maintenance</option>
                    <option value="billing">Billing / Finance</option>
                    <option value="pharmacy">Pharmacy</option>
                    <option value="executive">Executive / Admin</option>
                    <option value="vendor">External Field Vendor</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    Floor / Nursing Station Scope
                  </label>
                  <select
                    value={newFloorScopeId}
                    onChange={(e) => {
                      setNewFloorScopeId(e.target.value);
                      if (e.target.value === 'all') setNewWing('All Floors');
                    }}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  >
                    <option value="all">All Floors &amp; Stations</option>
                    {activeCommunity.floorStations.map((fs) => (
                      <option key={fs.id} value={fs.id}>
                        {fs.floor} · {fs.nursingStation}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-end pb-1">
                  <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newPasskey}
                      onChange={(e) => setNewPasskey(e.target.checked)}
                      className="rounded accent-[var(--accent-primary)]"
                    />
                    Require Passkey / WebAuthn MFA
                  </label>
                </div>
              </div>

              {/* Multi-Property Assignment Checkboxes */}
              {assignedProperties.length > 0 && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-3.5 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {t.platformHud.assignedPropertiesLabel}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {assignedProperties.map((prop) => {
                      const checked = newAssignedPropertyIds.includes(prop.id);
                      return (
                        <label
                          key={prop.id}
                          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs cursor-pointer ${
                            checked
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)]'
                          }`}
                        >
                          <span className="truncate">{prop.name}</span>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setNewAssignedPropertyIds((prev) =>
                                prev.includes(prop.id)
                                  ? prev.filter((id) => id !== prop.id)
                                  : [...prev, prop.id]
                              )
                            }
                            className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                          />
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Individual Per-User Geo-Security Section */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                    <Globe2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                    {t.platformHud.geoSecuritySectionTitle}
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newGeoEnabled}
                      onChange={(e) => setNewGeoEnabled(e.target.checked)}
                      className="h-4 w-4 accent-[var(--accent-primary)]"
                    />
                    {t.platformHud.geoEnableToggle}
                  </label>
                </div>

                {newGeoEnabled && (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                        {t.platformHud.geoModeLabel}
                      </label>
                      <select
                        value={newGeoMode}
                        onChange={(e) => setNewGeoMode(e.target.value as 'enforce' | 'audit_only')}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                      >
                        <option value="enforce">{t.platformHud.geoModeEnforce}</option>
                        <option value="audit_only">{t.platformHud.geoModeAudit}</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                        {t.platformHud.geoAllowedCountries}
                      </label>
                      <input
                        type="text"
                        value={newGeoCountries}
                        onChange={(e) => setNewGeoCountries(e.target.value)}
                        placeholder="US, CA"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                        {t.platformHud.geoAllowedStates}
                      </label>
                      <input
                        type="text"
                        value={newGeoStates}
                        onChange={(e) => setNewGeoStates(e.target.value)}
                        placeholder="ID, WA, OH"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                        {t.platformHud.geoAllowedCidrs}
                      </label>
                      <input
                        type="text"
                        value={newGeoCidrs}
                        onChange={(e) => setNewGeoCidrs(e.target.value)}
                        placeholder="10.24.0.0/16"
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                      />
                    </div>
                    <label className="sm:col-span-2 inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newGeoAllowLan}
                        onChange={(e) => setNewGeoAllowLan(e.target.checked)}
                        className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                      />
                      {t.platformHud.geoAllowPrivateLan}
                    </label>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateStaff(false)}
                  className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  style={{ backgroundColor: 'var(--accent-success)' }}
                  className="rounded-lg px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                >
                  Create Account &amp; Enable Roster
                </button>
              </div>
            </form>
          )}

          {provisionedCredBanner && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-400/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-100">
              <div className="space-y-0.5">
                <div className="font-semibold text-emerald-200">
                  One-Time Initial Credentials Issued for {provisionedCredBanner.fullName}
                </div>
                <div className="font-mono text-[11px]">
                  Email: <strong>{provisionedCredBanner.email}</strong> · Password:{' '}
                  <strong>{provisionedCredBanner.password}</strong>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(
                      `Email: ${provisionedCredBanner.email}\nPassword: ${provisionedCredBanner.password}`
                    );
                    pushToast({
                      title: 'Credentials Copied',
                      detail: provisionedCredBanner.email,
                      tone: 'matcha',
                    });
                  }}
                  className="rounded-lg border border-[var(--accent-success)]/40 bg-[var(--accent-success)]/20 px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-success)] hover:bg-[var(--accent-success)]/30 cursor-pointer"
                >
                  Copy Credentials
                </button>
                <button
                  type="button"
                  onClick={() => setProvisionedCredBanner(null)}
                  className="rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          <div className="overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <tr>
                  <th className="px-4 py-3">Staff Member</th>
                  <th className="px-4 py-3">Community / Station Scope</th>
                  <th className="px-4 py-3">Assigned Role</th>
                  <th className="px-4 py-3">MFA Posture</th>
                  <th className="px-4 py-3 text-right">Session &amp; Edit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {(() => {
                  // Strict DB-backed staff isolation when live authenticated:
                  // NEVER fall back to hardcoded STAFF_ROSTER or inject Peter Admin / platform staff.
                  const displayedStaff =
                    isLiveAuthenticated && liveCustomerUsers !== null
                      ? liveCustomerUsers.map((u) => {
                          const existingMock = staffAccounts.find(
                            (m) => m.email.toLowerCase() === u.email.toLowerCase()
                          );
                          const initials = u.full_name
                            .split(/\s+/)
                            .filter(Boolean)
                            .map((p) => p[0])
                            .join('')
                            .slice(0, 2)
                            .toUpperCase();
                          return {
                            id: u.id,
                            name: u.full_name,
                            email: u.email,
                            avatarInitials: initials || 'ST',
                            department: existingMock?.department ?? ('clinical' as StaffDepartment),
                            roleId: existingMock?.roleId ?? roles[0].id,
                            liveRoleKey: u.role ?? 'org_admin',
                            floorStationIds: existingMock?.floorStationIds ?? [],
                            passkeyEnrolled: Boolean(u.webauthn_enrolled),
                            hasPassword: Boolean(u.has_password),
                            hasShiftPin: Boolean(u.has_shift_pin),
                            assignedFacilityIds: u.facility_ids,
                            geoPolicy: u.geo_policy,
                            liveUser: u,
                            isActive: u.is_active,
                            titleCredential: u.title_credential ?? '',
                            isLiveRow: true,
                          };
                        })
                      : staffAccounts.filter(
                          (m) =>
                            !m.email.toLowerCase().endsWith('@symphony.io') &&
                            !m.email.toLowerCase().endsWith('@symphony.ai')
                        ).map((m) => {
                          const mockRoleKey = resolveCanonicalAdminRole(
                            undefined,
                            roles.find((r) => r.id === m.roleId) ?? roles[0]
                          );
                          const mockLiveUser: UserWithGeo = {
                            id: m.id,
                            email: m.email,
                            full_name: m.name,
                            phone: null,
                            title_credential: m.credential,
                            address: null,
                            emergency_contact_name: null,
                            emergency_contact_relationship: null,
                            emergency_contact_phone: null,
                            is_active: true,
                            is_platform_staff: false,
                            platform_role: null,
                            org_id: liveOrgId ?? liveProfile?.org_id ?? '',
                            facility_id: m.assignedFacilityIds?.[0] ?? null,
                            facility_ids: m.assignedFacilityIds ?? [],
                            assigned_facilities: m.assignedFacilityIds ?? [],
                            role: mockRoleKey === 'med_tech' ? 'med_aide' : mockRoleKey,
                            geo_policy: m.geoPolicy ?? DEFAULT_STAFF_GEO,
                            password_expires_at: null,
                            force_password_change: false,
                            must_change_password: false,
                            has_password: true,
                            has_shift_pin: Boolean(m.pinCode),
                            webauthn_enrolled: Boolean(m.passkeyEnrolled),
                          };
                          return {
                            ...m,
                            liveRoleKey: roles.find((r) => r.id === m.roleId)?.shortCode ?? 'RN',
                            hasPassword: true,
                            hasShiftPin: Boolean(m.pinCode),
                            liveUser: mockLiveUser,
                            isActive: true,
                            titleCredential: m.credential,
                            isLiveRow: false,
                          };
                        });
                  if (displayedStaff.length === 0) {
                    return (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                          {isZeroFacilityCorp
                            ? 'No corporate-wide staff accounts provisioned for this organization yet. Click "Provision Staff Account" to add an org-wide Corporate Admin.'
                            : (
                              <>
                                No staff accounts assigned to this community yet. Provision a staff account or enable{' '}
                                <strong>Include org-wide staff</strong> (Corporate Admin).
                              </>
                            )}
                        </td>
                      </tr>
                    );
                  }
                  return displayedStaff.map((s) => {
                  const isSelf = s.id === activeStaff.id;
                  const rDef = roles.find((r) => r.id === s.roleId);
                  const secEntry =
                    userSecurityMap[s.id] ?? userSecurityMap[s.email.toLowerCase()];
                  const effectiveGeo = secEntry?.geo_policy ?? s.geoPolicy;
                  const effectiveFacs = secEntry?.facility_ids ?? s.assignedFacilityIds ?? [];
                  const isEditingThisUser = editingStaffKey === s.id;
                  const communityLabels = effectiveFacs.map((id) => {
                    const prop = assignedProperties.find((p) => p.id === id);
                    return prop
                      ? `${prop.name}${prop.fac_code ? ` (${prop.fac_code})` : ''}`
                      : `Community ${id.slice(0, 8)}`;
                  });

                  return (
                    <React.Fragment key={s.id}>
                      <tr
                        onClick={() => setStaffDrawerUser(s.liveUser)}
                        title="Click to edit staff member"
                        className="cursor-pointer hover:bg-[var(--bg-subtle)]/50"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <div
                              style={{ backgroundColor: rDef?.accentColor ?? '#4338CA' }}
                              className="flex h-8 w-8 items-center justify-center rounded-lg text-[11px] font-bold text-white"
                            >
                              {s.avatarInitials}
                            </div>
                            <div>
                              <div className="flex flex-wrap items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                                <span>{s.name}</span>
                                {isSelf && (
                                  <span
                                    style={{
                                      backgroundColor: 'var(--accent-primary-soft)',
                                      color: 'var(--accent-primary)',
                                    }}
                                    className="rounded px-1.5 py-0.5 text-[10px]"
                                  >
                                    You
                                  </span>
                                )}
                                {!s.isActive && (
                                  <span className="inline-flex items-center rounded-full border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-danger)]">
                                    Deactivated
                                  </span>
                                )}
                                {effectiveGeo?.geo_restriction_enabled && (
                                  <span
                                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${
                                      effectiveGeo.geo_enforcement_mode === 'enforce'
                                        ? 'border-emerald-400/30 bg-emerald-500/12 text-[var(--accent-success)]'
                                        : 'border-amber-400/30 bg-amber-500/12 text-[var(--accent-warm)]'
                                    }`}
                                    title={`${t.platformHud.geoSecuritySectionTitle}: ${effectiveGeo.geo_enforcement_mode}`}
                                  >
                                    <MapPin className="h-2.5 w-2.5" />
                                    {t.platformHud.geoBadgePrefix} ·{' '}
                                    {effectiveGeo.geo_enforcement_mode === 'enforce'
                                      ? t.platformHud.geoModeEnforce
                                      : t.platformHud.geoModeAudit}
                                  </span>
                                )}
                              </div>
                              <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                {s.titleCredential ? `${s.titleCredential} · ` : ''}{s.department} · {s.email}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          {s.isLiveRow ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {communityLabels.length > 0 ? (
                                communityLabels.map((label) => (
                                  <span
                                    key={label}
                                    title={label}
                                    className="inline-flex max-w-[240px] items-center gap-1 truncate rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)]"
                                  >
                                    <Building2 className="h-3 w-3 shrink-0 text-[var(--accent-primary)]" />
                                    <span className="truncate">{label}</span>
                                  </span>
                                ))
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-primary)]/30 bg-[var(--accent-primary-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-primary)]">
                                  <Building2 className="h-3 w-3" />
                                  All Communities · CORP
                                </span>
                              )}
                            </div>
                          ) : (
                            <select
                              onClick={(e) => e.stopPropagation()}
                              disabled={!canEditUsers}
                              value={s.floorStationIds[0] ?? 'all'}
                              onChange={(e) =>
                                updateStaffFloorScope(
                                  s.id,
                                  e.target.value === 'all' ? [] : [e.target.value]
                                )
                              }
                              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 text-[11px] text-[var(--text-primary)] disabled:opacity-60"
                            >
                              <option value="all">All Floors</option>
                              {activeCommunity.floorStations.map((fs) => (
                                <option key={fs.id} value={fs.id}>
                                  {fs.floor}
                                </option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {s.isLiveRow ? (
                            <span className="inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)]">
                              {formatLiveStaffRole(s.liveRoleKey, roles)}
                            </span>
                          ) : (
                            <select
                              onClick={(e) => e.stopPropagation()}
                              disabled={!canEditUsers || isSelf}
                              value={s.roleId}
                              onChange={(e) => updateStaffRole(s.id, e.target.value)}
                              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] disabled:opacity-60"
                            >
                              {roles.map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.name} ({r.shortCode})
                                </option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {s.passkeyEnrolled ? (
                              <span
                                style={{
                                  backgroundColor: 'var(--accent-success-soft)',
                                  color: 'var(--accent-success)',
                                }}
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 text-[11px] font-medium"
                              >
                                <Fingerprint className="h-3 w-3" />
                                WebAuthn Enrolled
                              </span>
                            ) : s.hasPassword ? (
                              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/12 px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent-warm)]">
                                <Fingerprint className="h-3 w-3" />
                                Password Only · No Passkey
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                                Pending Setup
                              </span>
                            )}
                            {s.hasShiftPin && (
                              <span className="inline-flex items-center rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--accent-primary)]">
                                Shift PIN Set
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1.5"
                          >
                            {canEditUsers && (
                              <button
                                type="button"
                                onClick={() => setStaffDrawerUser(s.liveUser)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-primary)] hover:text-[var(--text-primary)] cursor-pointer"
                              >
                                <Pencil className="h-3 w-3" />
                                Edit
                              </button>
                            )}
                            {canEditUsers && (
                              <button
                                type="button"
                                onClick={() =>
                                  isEditingThisUser
                                    ? setEditingStaffKey(null)
                                    : openGeoEditorForStaff(s.id, s.email, effectiveFacs, effectiveGeo)
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-primary)] hover:text-[var(--text-primary)] cursor-pointer"
                              >
                                <Globe2 className="h-3 w-3" />
                                {t.platformHud.editGeoAccessBtn}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isSelf}
                              data-preview-allow="true"
                              onClick={() => {
                                if (isLiveAuthenticated) {
                                  enterPreviewUser({
                                    id: s.id,
                                    fullName: s.name,
                                    email: s.email,
                                    role: s.liveRoleKey || rDef?.shortCode || 'rn',
                                    orgId: liveOrgId ?? liveProfile?.org_id ?? '',
                                    facilityId: effectiveFacs[0] ?? null,
                                    facilityIds: effectiveFacs,
                                    permissions: [],
                                  });
                                } else {
                                  signInAsStaff(s.id, 'Admin Impersonation Preview');
                                }
                              }}
                              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-primary)] hover:border-[var(--accent-primary)] disabled:opacity-40 cursor-pointer"
                            >
                              {isSelf ? 'Active' : 'Preview HUD'}
                            </button>
                          </div>
                        </td>
                      </tr>

                      {/* Inline Per-User Multi-Property & Geo-Security Editor Row */}
                      {isEditingThisUser && (
                        <tr className="bg-[var(--bg-subtle)]/40">
                          <td colSpan={5} className="p-4">
                            <div className="rounded-xl border border-white/10 bg-[var(--bg-card)] p-4 space-y-4">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                                  <Globe2 className="h-4 w-4 text-[var(--accent-primary)]" />
                                  {s.name} — {t.platformHud.geoSecuritySectionTitle} &amp;{' '}
                                  {t.platformHud.assignedPropertiesLabel}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setEditingStaffKey(null)}
                                  className="rounded-lg border border-white/10 p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>

                              {/* Multi-Property Assignment Checkboxes */}
                              {assignedProperties.length > 0 && (
                                <div className="space-y-1.5">
                                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    {t.platformHud.assignedPropertiesLabel}
                                  </div>
                                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                                    {assignedProperties.map((prop) => {
                                      const checked = editFacilityIds.includes(prop.id);
                                      return (
                                        <label
                                          key={prop.id}
                                          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs cursor-pointer ${
                                            checked
                                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                                              : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                                          }`}
                                        >
                                          <span className="truncate">{prop.name}</span>
                                          <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={() =>
                                              setEditFacilityIds((prev) =>
                                                prev.includes(prop.id)
                                                  ? prev.filter((id) => id !== prop.id)
                                                  : [...prev, prop.id]
                                              )
                                            }
                                            className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                                          />
                                        </label>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}

                              {/* Geo-Security Policy Controls */}
                              <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={editGeo.geo_restriction_enabled}
                                      onChange={(e) =>
                                        setEditGeo({
                                          ...editGeo,
                                          geo_restriction_enabled: e.target.checked,
                                        })
                                      }
                                      className="h-4 w-4 accent-[var(--accent-primary)]"
                                    />
                                    {t.platformHud.geoEnableToggle}
                                  </label>

                                  {editGeo.geo_restriction_enabled && (
                                    <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5 text-[11px]">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setEditGeo({ ...editGeo, geo_enforcement_mode: 'enforce' })
                                        }
                                        className={`rounded-md px-2.5 py-1 font-semibold cursor-pointer ${
                                          editGeo.geo_enforcement_mode === 'enforce'
                                            ? 'bg-emerald-600 text-white'
                                            : 'text-[var(--text-secondary)]'
                                        }`}
                                      >
                                        {t.platformHud.geoModeEnforce}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setEditGeo({
                                            ...editGeo,
                                            geo_enforcement_mode: 'audit_only',
                                          })
                                        }
                                        className={`rounded-md px-2.5 py-1 font-semibold cursor-pointer ${
                                          editGeo.geo_enforcement_mode === 'audit_only'
                                            ? 'bg-amber-600 text-white'
                                            : 'text-[var(--text-secondary)]'
                                        }`}
                                      >
                                        {t.platformHud.geoModeAudit}
                                      </button>
                                    </div>
                                  )}
                                </div>

                                {editGeo.geo_restriction_enabled && (
                                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                    <div>
                                      <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                                        {t.platformHud.geoAllowedCountries}
                                      </label>
                                      <input
                                        type="text"
                                        value={editCountriesText}
                                        onChange={(e) => setEditCountriesText(e.target.value)}
                                        placeholder="US, CA"
                                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                                      />
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                                        {t.platformHud.geoAllowedStates}
                                      </label>
                                      <input
                                        type="text"
                                        value={editStatesText}
                                        onChange={(e) => setEditStatesText(e.target.value)}
                                        placeholder="ID, WA, OH"
                                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                                      />
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                                        {t.platformHud.geoAllowedCidrs}
                                      </label>
                                      <input
                                        type="text"
                                        value={editCidrsText}
                                        onChange={(e) => setEditCidrsText(e.target.value)}
                                        placeholder="10.24.0.0/16"
                                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                                      />
                                    </div>
                                    <label className="sm:col-span-3 inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={editGeo.geo_allow_private_lan}
                                        onChange={(e) =>
                                          setEditGeo({
                                            ...editGeo,
                                            geo_allow_private_lan: e.target.checked,
                                          })
                                        }
                                        className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                                      />
                                      {t.platformHud.geoAllowPrivateLan}
                                    </label>
                                  </div>
                                )}
                              </div>

                              <div className="flex justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setEditingStaffKey(null)}
                                  className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer"
                                >
                                  {t.common.cancel}
                                </button>
                                <button
                                  type="button"
                                  disabled={savingUserGeo}
                                  onClick={() => void handleSaveUserGeo(s.id, s.email)}
                                  style={{ backgroundColor: 'var(--accent-primary)' }}
                                  className="inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                                >
                                  <Save className="h-3.5 w-3.5" />
                                  {savingUserGeo ? t.common.loading : t.common.save}
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                });
                })()}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* STAFF PROFILE SLIDE-OVER DRAWER */}
      <StaffProfileDrawer
        open={Boolean(staffDrawerUser)}
        staff={staffDrawerUser}
        roles={roles}
        properties={assignedProperties.map((p) => ({
          id: p.id,
          name: p.name,
          fac_code: p.fac_code,
        }))}
        isSelf={Boolean(
          staffDrawerUser &&
            (staffDrawerUser.id === activeStaff.id ||
              (staffDrawerUser.email &&
                activeStaff.email &&
                staffDrawerUser.email.toLowerCase() === activeStaff.email.toLowerCase()) ||
              (staffDrawerUser.email &&
                liveProfile?.email &&
                staffDrawerUser.email.toLowerCase() === liveProfile.email.toLowerCase()))
        )}
        canEdit={canEditUsers}
        onClose={() => setStaffDrawerUser(null)}
        onSave={handleSaveStaffProfile}
        onResetPassword={handleResetStaffPassword}
        onToggleActive={handleToggleStaffActive}
      />

      {/* SUB-TAB: Facility Settings Inner Switcher */}
      {activePrimaryTab === 'facility-settings' && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 w-fit text-xs">
          {(
            [
              { id: 'corporate', label: 'Corporate & State Setup', icon: Building2 },
              { id: 'appearance', label: 'AI Theme Studio', icon: Palette },
              { id: 'settings', label: 'Clinical Settings', icon: Settings },
            ] as const
          ).map((sub) => {
            const Icon = sub.icon;
            const active = facilitySub === sub.id;
            return (
              <button
                key={sub.id}
                type="button"
                onClick={() => setFacilitySub(sub.id)}
                style={
                  active
                    ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                    : undefined
                }
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
                  active ? '' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {sub.label}
              </button>
            );
          })}
        </div>
      )}

      {/* TAB 4: Facility Clinical Settings — grouped into scannable cards */}
      {activePrimaryTab === 'facility-settings' && facilitySub === 'settings' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">Clinical Settings</h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Order safety, controlled-substance witness policy, and session security at a glance.
              </p>
            </div>
            <button
              type="button"
              disabled={facilitySettingsLoading}
              onClick={handleSaveFacilitySettings}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              {facilitySettingsLoading ? 'Saving…' : 'Save Settings'}
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Card 1: Order & Med Safety */}
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-success-soft)] text-[var(--accent-success)]">
                    <ShieldCheck className="h-4 w-4" />
                  </span>
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">Order &amp; Med Safety</h3>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Manual orders require a clinician other than the order creator to review before administration.
                    </p>
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                    facilitySettings?.require_second_person_review_manual_orders
                      ? 'border-[var(--accent-success)] bg-[var(--accent-success-soft)] text-[var(--accent-success)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                  }`}
                >
                  {facilitySettings?.require_second_person_review_manual_orders
                    ? 'Required'
                    : 'Immediate activation'}
                </span>
              </div>
              <label className="flex items-start gap-2.5 cursor-pointer p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 hover:bg-[var(--bg-subtle)]">
                <input
                  type="checkbox"
                  checked={Boolean(facilitySettings?.require_second_person_review_manual_orders)}
                  onChange={() =>
                    setFacilitySettings((prev) => {
                      const next: FacilitySettingsRead = prev
                        ? { ...prev }
                        : {
                            require_second_person_review_manual_orders: false,
                            require_witness_controlled_admin: false,
                          };
                      next.require_second_person_review_manual_orders =
                        !next.require_second_person_review_manual_orders;
                      return next;
                    })
                  }
                  className="mt-0.5 rounded border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--accent-primary)] focus:ring-[var(--accent-primary)] cursor-pointer"
                />
                <span className="text-xs font-medium text-[var(--text-primary)]">
                  Require second-person clinical review for manually entered orders
                </span>
              </label>
              <p className="text-[11px] text-[var(--text-muted)]">
                Pharmacy-sent inbound orders (HL7 / NCPDP) always require clinical review before administration, regardless of this setting.
              </p>
            </section>

            {/* Card 2: Controlled Substances */}
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-warm-soft)] text-[var(--accent-warm)]">
                    <Pill className="h-4 w-4" />
                  </span>
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">Controlled Substances</h3>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Decide whether routine controlled administrations need a distinct licensed witness co-sign.
                    </p>
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                    facilitySettings?.require_witness_controlled_admin
                      ? 'border-[var(--accent-warm)] bg-[var(--accent-warm-soft)] text-[var(--accent-warm)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                  }`}
                >
                  {facilitySettings?.require_witness_controlled_admin
                    ? 'Routine witness required'
                    : 'Waste-only witness'}
                </span>
              </div>
              <label className="flex items-start gap-2.5 cursor-pointer p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 hover:bg-[var(--bg-subtle)]">
                <input
                  type="checkbox"
                  checked={Boolean(facilitySettings?.require_witness_controlled_admin)}
                  onChange={() =>
                    setFacilitySettings((prev) => {
                      const next: FacilitySettingsRead = prev
                        ? { ...prev }
                        : {
                            require_second_person_review_manual_orders: false,
                            require_witness_controlled_admin: false,
                          };
                      next.require_witness_controlled_admin =
                        !next.require_witness_controlled_admin;
                      return next;
                    })
                  }
                  className="mt-0.5 rounded border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--accent-primary)] focus:ring-[var(--accent-primary)] cursor-pointer"
                />
                <span className="text-xs font-medium text-[var(--text-primary)]">
                  Require witness for routine controlled-substance administration
                </span>
              </label>
              <div className="rounded-xl border border-[var(--accent-danger)]/40 bg-[var(--accent-danger-soft)] px-3 py-2 text-[11px] font-medium text-[var(--accent-danger)]">
                Controlled-substance waste / disposal always requires a distinct witness, even when the routine administration toggle is off.
              </div>
            </section>

            {/* Card 3: Session & Security */}
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3.5 lg:col-span-2">
              <div className="flex items-start gap-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
                  <Lock className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">Session &amp; Security</h3>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Idle auto-lock and sign-out visibility for this organization.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Idle Auto-Lock
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                    {securityPolicy?.session_idle_timeout_minutes != null
                      ? `${securityPolicy.session_idle_timeout_minutes} min`
                      : '15 min'}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">
                    JWT inactivity expiry · lock terminal with Ctrl+L
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    MFA Policy
                  </div>
                  <div className="mt-1 text-lg font-semibold text-[var(--text-primary)]">
                    {securityPolicy ? (securityPolicy.mfa_required ? 'Required' : 'Not required') : '—'}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">
                    Set in Admin &amp; Security → Security Policies
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Active Session
                  </div>
                  <div className="mt-1 truncate text-sm font-semibold text-[var(--text-primary)]">
                    {liveProfile?.full_name || liveProfile?.email || 'Preview / Offline'}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">
                    {isLiveAuthenticated
                      ? `${String(liveProfile?.active_role ?? 'authenticated')} · Sign out clears the local JWT immediately`
                      : 'Preview session · Sign out from the header menu'}
                  </div>
                </div>
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                Logout invalidates the local JWT immediately and records auth_logout in core_audit. Locking the terminal keeps the session on screen behind the Shift PIN overlay.
              </p>
            </section>
          </div>
        </div>
      )}


      {/* TAB 3: Corporate & Community Setup (State Rulebooks & Watchdog) */}
      {activePrimaryTab === 'facility-settings' && facilitySub === 'corporate' && (
        <div className="space-y-5">
          {!isActiveOrgCorporation && !isInPlatformRootOrg && <JoinCorporationCard />}
          <CorporateAndStateTab />
        </div>
      )}

      {/* TAB 5: Appearance & AI Theme Studio */}
      {activePrimaryTab === 'facility-settings' && facilitySub === 'appearance' && (
        <div className="space-y-5">
          {/* Built-in & Facility Custom Theme Library */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Facility Sanctuary Theme Library
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  One-click built-in presets and saved AI-composed palettes powered by CSS custom
                  properties.
                </p>
              </div>
              {previewTheme && (
                <button
                  type="button"
                  onClick={() => setPreviewTheme(null)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-warm)] bg-[var(--accent-warm-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-warm)] cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Exit Live Preview ({previewTheme.name})
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
              {themes.map((th) => {
                const isSelected = activeTheme.id === th.id && !previewTheme;
                return (
                  <button
                    key={th.id}
                    type="button"
                    onClick={() => selectTheme(th.id)}
                    className={`flex flex-col justify-between rounded-2xl border p-4 text-left transition cursor-pointer ${
                      isSelected
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] ring-1 ring-[var(--accent-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-[var(--text-primary)]">
                          {th.name}
                        </span>
                        <span className="rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[var(--text-secondary)]">
                          {th.isBuiltIn ? th.mode : 'AI Custom'}
                        </span>
                      </div>
                      <p className="mt-1.5 text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
                        {th.description}
                      </p>
                    </div>

                    <div className="mt-4 space-y-2.5">
                      {/* Swatch preview bar */}
                      <div className="flex items-center gap-1.5">
                        {[
                          th.tokens.bgCanvas,
                          th.tokens.bgCard,
                          th.tokens.accentPrimary,
                          th.tokens.accentWarm,
                          th.tokens.accentSuccess,
                          th.tokens.accentDanger,
                        ].map((hex, i) => (
                          <span
                            key={i}
                            style={{ backgroundColor: hex }}
                            className="h-5 flex-1 rounded-md border border-white/15 shadow-inner"
                            title={hex}
                          />
                        ))}
                      </div>
                      <div className="flex items-center justify-between text-[10.5px]">
                        <span className="font-mono text-[var(--text-muted)]">
                          {th.contrastBadge}
                        </span>
                        <span className="font-semibold text-[var(--accent-primary)]">
                          {isSelected ? '✓ Active' : 'Apply Theme'}
                        </span>
                      </div>
                      {!th.isBuiltIn && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteCustomTheme(th.id);
                          }}
                          className="mt-2 inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Delete Theme
                        </button>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Interactive AI Adaptive Theme Composer */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
                <Wand2 className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  AI Adaptive Theme Composer
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  Describe a mood, shift environment, or palette. Pure styling tokens — zero PHI leaves the app.
                </p>
              </div>
            </div>
            {!hasLiveLlmKey && (
              <div className="flex items-center gap-2 rounded-xl border border-amber-400/25 bg-amber-500/[0.05] p-3 text-xs text-amber-200 w-full">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>
                  Offline Mode · Connect an AI key in{' '}
                  <span
                    className="font-semibold underline underline-offset-4 hover:text-amber-200 cursor-pointer"
                    onClick={() => void setAdminActiveTab('ai-models')}
                  >
                    AI / Lyric Model Settings
                  </span>
                  → so composed themes never pretend to be a live LLM.
                </span>
              </div>
            )}

            {/* Compose controls */}
            <form onSubmit={handleComposeTheme} className="space-y-3">
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={themePrompt}
                  onChange={(e) => setThemePrompt(e.target.value)}
                  placeholder='e.g., "Warm Japanese Washi studio with deep sumi ink for bright morning med passes"'
                  className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={composing}
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60 cursor-pointer"
                >
                  {composing ? (
                    <>
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      Composing…
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3.5 w-3.5" />
                      Compose Theme
                    </>
                  )}
                </button>
              </div>

              {/* Mode / accessibility / circadian controls */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2">
                  <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1.5">Mode</div>
                  <div className="flex gap-1">
                    {(['auto', 'light', 'dark'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setThemeMode(m)}
                        className={`rounded-lg border px-2 py-1 text-[10px] font-medium transition cursor-pointer ${
                          themeMode === m
                            ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                            : 'border-transparent bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2">
                  <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1.5">WCAG Floor</div>
                  <div className="flex gap-1">
                    {(['aa', 'aaa'] as const).map((a) => (
                      <button
                        key={a}
                        type="button"
                        onClick={() => setThemeAccessibility(a)}
                        className={`rounded-lg border px-2 py-1 text-[10px] font-medium transition cursor-pointer ${
                          themeAccessibility === a
                            ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                            : 'border-transparent bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        WCAG {a.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2">
                  <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1.5">Shift / Circadian</div>
                  <div className="flex gap-1 flex-wrap">
                    {([
                      null,
                      'morning',
                      'afternoon',
                      'evening',
                      'night_shift',
                    ] as const).map((c) => (
                      <button
                        key={c ?? 'none'}
                        type="button"
                        onClick={() => setThemeCircadian(c)}
                        className={`rounded-lg border px-2 py-1 text-[10px] font-medium transition cursor-pointer ${
                          themeCircadian === c
                            ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                            : 'border-transparent bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {c ?? 'Auto'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2 flex items-center">
                  <span className="text-[10px] font-medium text-[var(--text-primary)]">
                    {composeError ? 'Error' : 'Ready'}
                  </span>
                </div>
              </div>

              {composeError && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                  <span>{composeError}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10.5px] text-[var(--text-muted)]">Try:</span>
                {THEME_PROMPT_SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => {
                      setThemePrompt(s);
                    }}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:border-[var(--accent-primary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    &ldquo;{s}&rdquo;
                  </button>
                ))}
              </div>
            </form>

            {/* Composed theme preview + contrast scorecard */}
            {composedTheme && (
              <div className="rounded-2xl border border-[var(--accent-primary)]/50 bg-[var(--bg-subtle)]/70 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-[var(--text-primary)]">
                        {composedTheme.name}
                        {composedTheme.source === 'llm' ? (
                          <span
                            title={`Live AI via ${composedTheme.providerUsed ?? 'provider'} (${composedTheme.modelUsed ?? activeByoaiProvider?.model ?? 'LLM'})`}
                            className="ml-1 inline-flex items-center gap-1 rounded bg-[var(--bg-card)] px-1.5 py-0.5 border border-[var(--border-subtle)]"
                          >
                            <span className="font-mono text-[9px] text-[var(--text-muted)] uppercase">Source: Live AI ({composedTheme.providerUsed ?? activeByoaiProvider?.model ?? 'LLM'})</span>
                          </span>
                        ) : (
                          <span
                            title={composedTheme.fallbackReason ?? 'Deterministic WCAG engine fallback'}
                            className="ml-1 inline-flex items-center gap-1 rounded bg-[var(--bg-card)] px-1.5 py-0.5 border border-[var(--border-subtle)]"
                          >
                            <span className="font-mono text-[9px] text-[var(--text-muted)] uppercase">Source: Deterministic WCAG Engine — {composedTheme.fallbackReason ?? 'automatic fallback'}</span>
                          </span>
                        )}
                      </span>
                      <span
                        style={{
                          backgroundColor: 'var(--accent-success-soft)',
                          color: 'var(--accent-success)',
                        }}
                        className="rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold"
                      >
                        {composedTheme.contrastBadge}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      {composedTheme.description}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPreviewTheme(previewTheme ? null : composedTheme)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {previewTheme ? 'Revert Preview' : 'Live Preview'}
                    </button>
                    <button
                      type="button"
                      onClick={() => saveCustomTheme(composedTheme)}
                      style={{ backgroundColor: 'var(--accent-success)' }}
                      className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                    >
                      <Save className="h-3.5 w-3.5" />
                      Apply & Save
                    </button>
                  </div>
                </div>

                {/* WCAG Contrast Scorecard */}
                {contrastScore && (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 space-y-2">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        WCAG Contrast Scorecard
                      </span>
                      <span className={`font-mono text-[10px] font-semibold ${
                        contrastScore.allPassed
                          ? 'text-[var(--accent-success)]'
                          : 'text-[var(--accent-danger)]'
                      }`}>
                        {contrastScore.allPassed ? 'All Passed' : 'Review Needed'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                      <div className="flex items-center gap-2 p-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50">
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">Ink (textPrimary)</span>
                        <span className="flex-1 text-right font-mono text-[10px] text-[var(--text-primary)]">
                          {formatRatio(contrastScore.body)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 p-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50">
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">Muted (textMuted)</span>
                        <span className="flex-1 text-right font-mono text-[10px] text-[var(--text-primary)]">
                          {formatRatio(contrastScore.muted)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 p-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50">
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">Accent (accentPrimary)</span>
                        <span className="flex-1 text-right font-mono text-[10px] text-[var(--text-primary)]">
                          {formatRatio(contrastScore.accent)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 p-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50">
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">Amber Alert</span>
                        <span className="flex-1 text-right font-mono text-[10px] text-[var(--text-primary)]">
                          {formatRatio(contrastScore.amber)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 p-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50">
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">Rose Allergy</span>
                        <span className="flex-1 text-right font-mono text-[10px] text-[var(--text-primary)]">
                          {formatRatio(contrastScore.rose)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 p-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50">
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">Emerald Med</span>
                        <span className="flex-1 text-right font-mono text-[10px] text-[var(--text-primary)]">
                          {formatRatio(contrastScore.emerald)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 p-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50">
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">Card Border</span>
                        <span className="flex-1 text-right font-mono text-[10px] text-[var(--text-primary)]">
                          {formatRatio(contrastScore.border)}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Swatch preview bar */}
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 font-mono text-[10px]">
                  {[
                    { name: 'Canvas', hex: composedTheme.tokens.bgCanvas },
                    { name: 'Card', hex: composedTheme.tokens.bgCard },
                    { name: 'Primary', hex: composedTheme.tokens.accentPrimary },
                    { name: 'Warm', hex: composedTheme.tokens.accentWarm },
                    { name: 'Verified', hex: composedTheme.tokens.accentSuccess },
                    { name: 'Clinical Hold', hex: composedTheme.tokens.accentDanger },
                  ].map((sw) => (
                    <div
                      key={sw.name}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2"
                    >
                      <div
                        style={{ backgroundColor: sw.hex }}
                        className="h-7 w-full rounded border border-white/15"
                      />
                      <div className="mt-1 font-semibold text-[var(--text-primary)]">{sw.name}</div>
                      <div className="text-[var(--text-muted)]">{sw.hex}</div>
                    </div>
                  ))}
                </div>

                {/* Action row: save preset / revert / delete */}
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => {
                      const next = [composedTheme, ...savedPresets.filter((p) => p.id !== composedTheme.id)];
                      persistPresets(next);
                      pushToast({ title: 'Preset saved', detail: composedTheme.name, tone: 'matcha' });
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                  >
                    <Save className="h-3 w-3" />
                    Save Preset
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewTheme(null)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Revert
                  </button>
                  {savedPresets.some((p) => p.id === composedTheme.id) && (
                    <button
                      type="button"
                      onClick={() => {
                        persistPresets(savedPresets.filter((p) => p.id !== composedTheme.id));
                        pushToast({ title: 'Preset deleted', detail: composedTheme.name, tone: 'amber' });
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                      Delete Preset
                    </button>
                  )}
                </div>

                {/* Saved presets list */}
                {savedPresets.length > 0 && (
                  <div className="mt-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">Saved Presets</span>
                      <button
                        type="button"
                        onClick={() => {
                          persistPresets([]);
                          pushToast({ title: 'Presets cleared', tone: 'amber' });
                        }}
                        className="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer underline"
                      >
                        Clear All
                      </button>
                    </div>
                    <div className="space-y-1">
                      {savedPresets.map((p) => (
                        <div
                          key={p.id}
                          className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2"
                        >
                          <div className="flex-1 min-w-0">
                            <div className="text-xs font-semibold text-[var(--text-primary)] truncate">{p.name}</div>
                            <div className="text-[10px] text-[var(--text-muted)] truncate">{p.description}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setComposedTheme(p);
                              setPreviewTheme(p);
                              setContrastScore(verifyThemeContrast((p.tokens as unknown) as Record<string, string>, themeAccessibility));
                            }}
                            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] cursor-pointer hover:border-[var(--accent-primary)]"
                          >
                            Apply
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              persistPresets(savedPresets.filter((x) => x.id !== p.id));
                              pushToast({ title: 'Preset deleted', detail: p.name, tone: 'amber' });
                            }}
                            className="text-[10px] text-[var(--text-muted)] hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* SUB-TAB: AI & Lyric Models (BYOAI Providers, Intent Routing, Confidence Floor & Privacy Airlock) */}
      {activePrimaryTab === 'ai-models' && (
        <div className="space-y-5">
          {/* AI / Lyric Settings (org-scoped BYO-model configuration) */}
          <AISettingsTab onSettingsUpdated={(next) => setAiSettings(next)} />

          {advancedGovernanceEnabled && (
            <>
          {/* Lyric Intent-to-Model Assignment & HITL Confidence Floor */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  {t.adminHub.aiIntentRoutingTitle}
                </h2>
                <p className="text-xs text-[var(--text-secondary)]">
                  {t.adminHub.aiIntentRoutingSubtitle}
                </p>
              </div>
              <span
                style={{
                  backgroundColor: 'var(--accent-primary-soft)',
                  color: 'var(--accent-primary)',
                }}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] px-3 py-1 font-mono text-[10.5px] font-semibold tabular-nums"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {t.adminHub.aiConfidenceFloorLabel}: {confidenceThreshold}%
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {(
                [
                  {
                    intent: 'vision-ocr' as const,
                    label: 'vision-ocr',
                    desc: 'Blister-pack photos & handwritten orders',
                  },
                  {
                    intent: 'fast-extract' as const,
                    label: 'fast-extract',
                    desc: 'Structured HL7 / FHIR / NCPDP parsing',
                  },
                  {
                    intent: 'deep-reasoning' as const,
                    label: 'deep-reasoning',
                    desc: 'Complex hybrid order & care-plan synthesis',
                  },
                ] as const
              ).map((item) => (
                <div
                  key={item.intent}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-3.5 space-y-2"
                >
                  <div className="font-mono text-xs font-semibold text-[var(--accent-primary)]">
                    {item.label}
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)]">{item.desc}</p>
                  <select
                    value={intentAssignments[item.intent]}
                    onChange={(e) =>
                      setIntentAssignments((prev) => ({
                        ...prev,
                        [item.intent]: e.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    <option value="">No providers configured</option>
                  </select>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-4 py-3">
              <div className="min-w-[220px] flex-1">
                <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-primary)]">
                  <span>{t.adminHub.aiConfidenceFloorLabel}</span>
                  <span className="font-mono text-[var(--accent-warm)] tabular-nums">
                    ≥ {confidenceThreshold}% auto-stage · &lt; {confidenceThreshold}% manual flag
                  </span>
                </div>
                <p className="mt-1.5 text-[10.5px] text-[var(--text-muted)]">
                  Single source of truth: adjust HITL Confidence Threshold in AI / Lyric Model
                  Settings above.
                </p>
              </div>
              <div className="text-[11px] text-[var(--text-secondary)] max-w-xs">
                All extracted clinical payloads still land in{' '}
                <code className="font-mono text-[var(--text-primary)]">core_ai.staging_queue</code>{' '}
                for licensed clinician sign-off (RN/LPN/NP/PA/MD/DO/RPh).
              </div>
            </div>
          </section>

            </>
          )}
        </div>
      )}
    </div>
  );
};
