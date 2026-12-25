import { SymphonyApiError, type ApiClientContext, type ApiResult } from './regulatoryClient';
import { isPreviewModeEnabled } from '../utils/previewMode';

// ============================================================================
// Step 8D-A: Symphony Platform Console, SOX Support Access, Security Policies
// & Per-User Geo-Security Types (mirrors backend/app/schemas/platform.py)
// ============================================================================

export const SYMPHONY_ROOT_ORG_ID = '00000000-0000-0000-0000-000000000001';
export const SYMPHONY_ROOT_ORG_NAME = 'Symphony Orchestrator';

export type OrgType = 'senior_living' | 'property_management' | 'ltc_pharmacy';

export interface PlatformOrganizationRead {
  id: string;
  name: string;
  legal_name?: string | null;
  org_type: OrgType | string;
  is_corporation?: boolean;
  account_number?: string | null;
  corp_code?: string | null;
  facility_count?: number;
  sox_access_gate_enabled: boolean;
  sox_max_grant_days: number;
  is_active: boolean;
  created_at: string;
  has_active_support_access: boolean;
  active_grant_expires_at?: string | null;
}

export interface PlatformOrganizationCreate {
  name: string;
  legal_name?: string | null;
  ein?: string | null;
  org_type?: OrgType | string;
  address_line1?: string | null;
  city?: string | null;
  state?: string | null;
  zip_code?: string | null;
  phone?: string | null;
  email?: string | null;
  timezone?: string;
  // Initial property (optional — omit to create a bare CORP ID with 0 communities)
  property_name?: string | null;
  property_type?: string;
  clinical_enabled?: boolean | null;
  // Initial corporate admin (optional)
  admin_email?: string | null;
  admin_password?: string | null;
  admin_full_name?: string | null;
  admin_phone?: string | null;
  admin_pin?: string;
}

export interface StandaloneCommunityCreate {
  name: string;
  property_type?: string;
  org_type?: OrgType | string | null;
  address_line1?: string | null;
  city?: string | null;
  state?: string | null;
  zip_code?: string | null;
  phone?: string | null;
  email?: string | null;
  timezone?: string;
  admin_email?: string | null;
  admin_password?: string | null;
  admin_full_name?: string | null;
  admin_phone?: string | null;
  admin_pin?: string;
}

export interface StandaloneCommunityRead {
  facility_id: string;
  fac_code?: string | null;
  name: string;
  property_type: string;
  clinical_enabled: boolean;
  org_id: string;
  org_name?: string | null;
  org_type: string;
  corp_code?: string | null;
  is_corporation: boolean;
  address_line1?: string | null;
  city?: string | null;
  state?: string | null;
  zip_code?: string | null;
  timezone?: string;
  sox_access_gate_enabled: boolean;
  has_active_support_access: boolean;
  is_active: boolean;
  created_at?: string | null;
}

export interface AssignFacilityCorpRequest {
  corp_id?: string | null;
  corp_code?: string | null;
  reason_note?: string | null;
}

export interface AssignFacilityCorpResponse {
  facility_id: string;
  fac_code?: string | null;
  name: string;
  from_org_id: string;
  org_id: string;
  corp_code?: string | null;
  target_corp_name: string;
  old_org_deactivated: boolean;
  reparented_tables: Record<string, number>;
}

export interface SoxGateUpdate {
  sox_access_gate_enabled: boolean;
  sox_max_grant_days?: number | null;
}

export interface SoxGateResponse {
  org_id: string;
  sox_access_gate_enabled: boolean;
  sox_max_grant_days: number;
}

export type PlatformRoleType = 'platform_super_admin' | 'platform_impl' | 'platform_support';

export interface PlatformStaffRead {
  id: string;
  email: string;
  full_name: string;
  is_active: boolean;
  is_platform_staff: boolean;
  platform_role?: PlatformRoleType | string | null;
  org_id: string;
  scopes: string[];
}

export interface PlatformStaffCreate {
  email: string;
  password: string;
  full_name: string;
  phone?: string | null;
  platform_role: PlatformRoleType | string;
  scope_org_ids: string[];
}

export interface SupportAccessRequestRead {
  id: string;
  platform_user_id: string;
  platform_user_email: string;
  target_org_id: string;
  target_org_name: string;
  reason: string;
  duration_hours: number;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'revoked' | string;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  expires_at: string;
  created_at: string;
}

export type SupportDurationUnit = 'hours' | 'days' | 'weeks' | 'months';

export interface SupportAccessRequestCreate {
  target_org_id: string;
  reason: string;
  duration_hours: number;
  duration_unit?: SupportDurationUnit;
  duration_value?: number | null;
}

export interface SupportAccessRequestReview {
  status: 'approved' | 'denied' | 'revoked';
  expires_at?: string | null;
}

export interface EnterOrgResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  org_id: string;
  facility_id: string | null;
  has_active_facility?: boolean;
  sox_grant_id?: string | null;
  effective_permissions?: string[];
  role: string;
}

export interface PlatformTodayZeroFacilityOrg {
  id: string;
  name: string;
  account_number?: string | null;
  org_type: string;
}

export interface PlatformTodaySummaryRead {
  root_org_id: string;
  pending_sox_requests_count: number;
  zero_facility_orgs: PlatformTodayZeroFacilityOrg[];
  unmatched_pharmacy_feeds_count: number;
  recent_audit_alerts_count: number;
}

export interface SecurityPolicyRead {
  id: string;
  org_id: string;
  min_password_length: number;
  require_uppercase: boolean;
  require_lowercase: boolean;
  require_number: boolean;
  require_special: boolean;
  password_max_age_days: number;
  password_history_count: number;
  session_idle_timeout_minutes: number;
  mfa_required: boolean;
  created_at: string;
  updated_at: string;
}

export interface SecurityPolicyUpdate {
  min_password_length?: number;
  require_uppercase?: boolean;
  require_lowercase?: boolean;
  require_number?: boolean;
  require_special?: boolean;
  password_max_age_days?: number;
  password_history_count?: number;
  session_idle_timeout_minutes?: number;
  mfa_required?: boolean;
}

export interface UserGeoPolicy {
  geo_restriction_enabled: boolean;
  geo_enforcement_mode: 'enforce' | 'audit_only';
  geo_allowed_countries: string[];
  geo_allowed_states: string[];
  geo_allowed_cidrs: string[];
  geo_allow_private_lan: boolean;
}

export interface UserWithGeo {
  id: string;
  email: string;
  full_name: string;
  phone?: string | null;
  title_credential?: string | null;
  address?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_relationship?: string | null;
  emergency_contact_phone?: string | null;
  is_active: boolean;
  is_platform_staff: boolean;
  platform_role?: string | null;
  org_id: string;
  facility_id?: string | null;
  facility_ids: string[];
  assigned_facilities?: string[];
  role?: string | null;
  geo_policy: UserGeoPolicy;
  password_expires_at?: string | null;
  force_password_change: boolean;
  must_change_password?: boolean;
  has_password?: boolean;
  has_shift_pin?: boolean;
  webauthn_enrolled?: boolean;
}

// ============================================================================
// HTTP Helper
// ============================================================================

const DEFAULT_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';

async function parseErrorDetail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: string | Array<{ msg?: string }> };
    if (typeof body.detail === 'string') return body.detail;
    if (Array.isArray(body.detail) && body.detail[0]?.msg) {
      return body.detail.map((d) => d.msg).filter(Boolean).join('; ');
    }
  } catch {
    // ignore non-JSON body
  }
  return `HTTP ${res.status} ${res.statusText}`;
}

async function requestPlatformJson<T>(
  path: string,
  init: RequestInit,
  ctx?: ApiClientContext
): Promise<T> {
  const base = ctx?.baseUrl ?? DEFAULT_BASE_URL;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    ...(ctx?.authToken ? { Authorization: `Bearer ${ctx.authToken}` } : {}),
  };

  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
    });
  } catch (err) {
    throw new SymphonyApiError(
      0,
      err instanceof Error ? err.message : 'Backend API unreachable.',
      'NETWORK'
    );
  }

  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new SymphonyApiError(res.status, detail);
  }

  return (await res.json()) as T;
}

function isNetworkUnavailable(err: unknown): boolean {
  return err instanceof SymphonyApiError && err.code === 'NETWORK';
}

// ============================================================================
// Standalone Preview Fallback Store (strictly synthetic, zero PHI)
// ============================================================================

const WILLOW_ORG_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const RIVERSTONE_ORG_ID = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
const WILLOW_FAC_ID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const RIVERSTONE_FAC_ID = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

let fallbackAccountSeq = 10003;

let fallbackOrgs: PlatformOrganizationRead[] = [
  {
    id: WILLOW_ORG_ID,
    name: 'Willowbrook Senior Living Corp',
    legal_name: 'Willowbrook Senior Living, LLC',
    org_type: 'senior_living',
    account_number: 'SYM-10001',
    sox_access_gate_enabled: false,
    sox_max_grant_days: 180,
    is_active: true,
    created_at: '2026-01-15T10:00:00Z',
    has_active_support_access: false,
    active_grant_expires_at: null,
  },
  {
    id: RIVERSTONE_ORG_ID,
    name: 'Riverstone Residential Group',
    legal_name: 'Riverstone Residential Group, LLC',
    org_type: 'property_management',
    account_number: 'SYM-10002',
    sox_access_gate_enabled: false,
    sox_max_grant_days: 90,
    is_active: true,
    created_at: '2026-04-02T14:30:00Z',
    has_active_support_access: false,
    active_grant_expires_at: null,
  },
];

let fallbackPlatformStaff: PlatformStaffRead[] = [
  {
    id: '77777777-7777-7777-7777-777777777777',
    email: 'peter@symphony.io',
    full_name: 'Peter Admin',
    is_active: true,
    is_platform_staff: true,
    platform_role: 'platform_super_admin',
    org_id: RIVERSTONE_ORG_ID,
    scopes: [WILLOW_ORG_ID, RIVERSTONE_ORG_ID],
  },
  {
    id: '77777777-7777-7777-7777-777777777702',
    email: 'maya.impl@symphony.io',
    full_name: 'Maya Sato (Implementation)',
    is_active: true,
    is_platform_staff: true,
    platform_role: 'platform_impl',
    org_id: WILLOW_ORG_ID,
    scopes: [WILLOW_ORG_ID],
  },
  {
    id: '77777777-7777-7777-7777-777777777703',
    email: 'liam.support@symphony.io',
    full_name: 'Liam O’Connor (Tier 2 Support)',
    is_active: true,
    is_platform_staff: true,
    platform_role: 'platform_support',
    org_id: RIVERSTONE_ORG_ID,
    scopes: [RIVERSTONE_ORG_ID],
  },
];

let fallbackSupportRequests: SupportAccessRequestRead[] = [
  {
    id: '99999999-1111-2222-3333-444444444401',
    platform_user_id: '77777777-7777-7777-7777-777777777702',
    platform_user_email: 'maya.impl@symphony.io',
    target_org_id: WILLOW_ORG_ID,
    target_org_name: 'Willowbrook Senior Living',
    reason: 'Assist with HL7 ADT wing mapping verification for Maple Wing.',
    duration_hours: 4,
    status: 'pending',
    reviewed_by: null,
    reviewed_at: null,
    expires_at: new Date(Date.now() + 4 * 3600 * 1000).toISOString(),
    created_at: new Date(Date.now() - 18 * 60 * 1000).toISOString(),
  },
];

const fallbackSecurityPolicies: Record<string, SecurityPolicyRead> = {
  [WILLOW_ORG_ID]: {
    id: 'sec-pol-willow',
    org_id: WILLOW_ORG_ID,
    min_password_length: 10,
    require_uppercase: true,
    require_lowercase: true,
    require_number: true,
    require_special: true,
    password_max_age_days: 90,
    password_history_count: 5,
    session_idle_timeout_minutes: 15,
    mfa_required: false,
    created_at: '2026-01-15T10:00:00Z',
    updated_at: '2026-12-10T16:00:00Z',
  },
  [RIVERSTONE_ORG_ID]: {
    id: 'sec-pol-riverstone',
    org_id: RIVERSTONE_ORG_ID,
    min_password_length: 10,
    require_uppercase: true,
    require_lowercase: true,
    require_number: true,
    require_special: true,
    password_max_age_days: 0,
    password_history_count: 5,
    session_idle_timeout_minutes: 15,
    mfa_required: false,
    created_at: '2026-04-02T14:30:00Z',
    updated_at: '2026-12-10T16:00:00Z',
  },
};

let fallbackOrgUsers: UserWithGeo[] = [
  {
    id: 'a1111111-2222-3333-4444-555555555555',
    email: 'don@willowbrook.test',
    full_name: 'Elena Vance, RN (DON)',
    is_active: true,
    is_platform_staff: false,
    platform_role: null,
    org_id: WILLOW_ORG_ID,
    facility_ids: [WILLOW_FAC_ID],
    geo_policy: {
      geo_restriction_enabled: true,
      geo_enforcement_mode: 'enforce',
      geo_allowed_countries: ['US'],
      geo_allowed_states: ['ID'],
      geo_allowed_cidrs: ['10.24.0.0/16'],
      geo_allow_private_lan: true,
    },
    password_expires_at: new Date(Date.now() + 62 * 86400 * 1000).toISOString(),
    force_password_change: false,
  },
  {
    id: 'c3333333-4444-5555-6666-777777777777',
    email: 'rn@willowbrook.test',
    full_name: 'Marcus Chen, RN',
    is_active: true,
    is_platform_staff: false,
    platform_role: null,
    org_id: WILLOW_ORG_ID,
    facility_ids: [WILLOW_FAC_ID],
    geo_policy: {
      geo_restriction_enabled: true,
      geo_enforcement_mode: 'audit_only',
      geo_allowed_countries: ['US'],
      geo_allowed_states: ['ID', 'WA'],
      geo_allowed_cidrs: [],
      geo_allow_private_lan: true,
    },
    password_expires_at: new Date(Date.now() + 45 * 86400 * 1000).toISOString(),
    force_password_change: false,
  },
  {
    id: 'b2222222-3333-4444-5555-666666666666',
    email: 'rph@willowbrook.test',
    full_name: 'Priya Nair, PharmD',
    is_active: true,
    is_platform_staff: false,
    platform_role: null,
    org_id: WILLOW_ORG_ID,
    facility_ids: [WILLOW_FAC_ID],
    geo_policy: {
      geo_restriction_enabled: false,
      geo_enforcement_mode: 'enforce',
      geo_allowed_countries: ['US'],
      geo_allowed_states: [],
      geo_allowed_cidrs: [],
      geo_allow_private_lan: true,
    },
    password_expires_at: new Date(Date.now() + 81 * 86400 * 1000).toISOString(),
    force_password_change: false,
  },
  {
    id: '66666666-6666-6666-6666-666666666666',
    email: 'pm@riverstone.test',
    full_name: 'Hannah Brooks (Property Mgr)',
    is_active: true,
    is_platform_staff: false,
    platform_role: null,
    org_id: RIVERSTONE_ORG_ID,
    facility_ids: [RIVERSTONE_FAC_ID],
    geo_policy: {
      geo_restriction_enabled: false,
      geo_enforcement_mode: 'enforce',
      geo_allowed_countries: ['US'],
      geo_allowed_states: ['ID'],
      geo_allowed_cidrs: [],
      geo_allow_private_lan: true,
    },
    password_expires_at: null,
    force_password_change: false,
  },
];

// ============================================================================
// Platform Organizations & Team APIs
// ============================================================================

export async function fetchPlatformOrganizations(
  ctx?: ApiClientContext
): Promise<ApiResult<PlatformOrganizationRead[]>> {
  const onlyCustomerOrgs = (list: PlatformOrganizationRead[]) =>
    list.filter((o) => o.org_type !== 'platform' && o.id !== SYMPHONY_ROOT_ORG_ID);
  try {
    const data = await requestPlatformJson<PlatformOrganizationRead[]>(
      '/api/v1/platform/organizations',
      { method: 'GET' },
      ctx
    );
    return { data: onlyCustomerOrgs(data), source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      return { data: onlyCustomerOrgs([...fallbackOrgs]), source: 'fallback' };
    }
    throw err;
  }
}

export async function createPlatformOrganization(
  payload: PlatformOrganizationCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<PlatformOrganizationRead>> {
  try {
    const data = await requestPlatformJson<PlatformOrganizationRead>(
      '/api/v1/platform/organizations',
      { method: 'POST', body: JSON.stringify(payload) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      const created: PlatformOrganizationRead = {
        id: `org-${Date.now()}`,
        name: payload.name,
        legal_name: payload.legal_name ?? payload.name,
        org_type: payload.org_type ?? (payload.clinical_enabled ? 'senior_living' : 'property_management'),
        account_number: `SYM-${fallbackAccountSeq++}`,
        sox_access_gate_enabled: false,
        sox_max_grant_days: 180,
        is_active: true,
        created_at: new Date().toISOString(),
        has_active_support_access: false,
        active_grant_expires_at: null,
      };
      fallbackOrgs = [created, ...fallbackOrgs];
      return { data: created, source: 'fallback' };
    }
    throw err;
  }
}

export async function fetchPlatformStaff(
  ctx?: ApiClientContext
): Promise<ApiResult<PlatformStaffRead[]>> {
  try {
    const data = await requestPlatformJson<PlatformStaffRead[]>(
      '/api/v1/platform/staff',
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      return { data: [...fallbackPlatformStaff], source: 'fallback' };
    }
    throw err;
  }
}

export async function createPlatformStaff(
  payload: PlatformStaffCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<PlatformStaffRead>> {
  try {
    const data = await requestPlatformJson<PlatformStaffRead>(
      '/api/v1/platform/staff',
      { method: 'POST', body: JSON.stringify(payload) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      const created: PlatformStaffRead = {
        id: `pstaff-${Date.now()}`,
        email: payload.email,
        full_name: payload.full_name,
        is_active: true,
        is_platform_staff: true,
        platform_role: payload.platform_role,
        org_id: WILLOW_ORG_ID,
        scopes: [...payload.scope_org_ids],
      };
      fallbackPlatformStaff = [...fallbackPlatformStaff, created];
      return { data: created, source: 'fallback' };
    }
    throw err;
  }
}

export interface PlatformStaffUpdate {
  full_name?: string;
  platform_role?: PlatformRoleType | string;
  platform_scope_profile?: 'full' | 'clinical_only' | 'property_only';
  is_active?: boolean;
}

export async function updatePlatformStaff(
  userId: string,
  payload: PlatformStaffUpdate,
  ctx?: ApiClientContext
): Promise<ApiResult<PlatformStaffRead>> {
  try {
    const data = await requestPlatformJson<PlatformStaffRead>(
      `/api/v1/platform/staff/${encodeURIComponent(userId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      let updated: PlatformStaffRead | null = null;
      fallbackPlatformStaff = fallbackPlatformStaff.map((s) => {
        if (s.id === userId) {
          updated = {
            ...s,
            full_name: payload.full_name ?? s.full_name,
            platform_role: payload.platform_role ?? s.platform_role,
            is_active: payload.is_active ?? s.is_active,
          };
          return updated;
        }
        return s;
      });
      if (!updated) throw new SymphonyApiError(404, 'Platform staff user not found.');
      return { data: updated, source: 'fallback' };
    }
    throw err;
  }
}

export async function exitPlatformOrganization(
  ctx?: ApiClientContext
): Promise<ApiResult<EnterOrgResponse>> {
  try {
    const data = await requestPlatformJson<EnterOrgResponse>(
      '/api/v1/platform/exit-org',
      { method: 'POST' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      return {
        data: {
          access_token: ctx?.authToken ?? 'fallback-root-token',
          refresh_token: 'fallback-root-refresh',
          token_type: 'bearer',
          expires_in: 900,
          org_id: SYMPHONY_ROOT_ORG_ID,
          facility_id: null,
          has_active_facility: false,
          sox_grant_id: null,
          effective_permissions: ['*'],
          role: 'platform_super_admin',
        },
        source: 'fallback',
      };
    }
    throw err;
  }
}

export async function updatePlatformStaffScopes(
  userId: string,
  scopeOrgIds: string[],
  ctx?: ApiClientContext
): Promise<ApiResult<PlatformStaffRead>> {
  try {
    const data = await requestPlatformJson<PlatformStaffRead>(
      `/api/v1/platform/staff/${encodeURIComponent(userId)}/scopes`,
      { method: 'PUT', body: JSON.stringify({ scope_org_ids: scopeOrgIds }) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      let updated: PlatformStaffRead | null = null;
      fallbackPlatformStaff = fallbackPlatformStaff.map((s) => {
        if (s.id === userId) {
          updated = { ...s, scopes: [...scopeOrgIds] };
          return updated;
        }
        return s;
      });
      if (!updated) throw new SymphonyApiError(404, 'Platform staff user not found.');
      return { data: updated, source: 'fallback' };
    }
    throw err;
  }
}

// ============================================================================
// SOX Support Access Requests & Enter Org
// ============================================================================

export async function fetchSupportAccessRequests(
  ctx?: ApiClientContext
): Promise<ApiResult<SupportAccessRequestRead[]>> {
  try {
    const data = await requestPlatformJson<SupportAccessRequestRead[]>(
      '/api/v1/platform/support-requests',
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      return { data: [...fallbackSupportRequests], source: 'fallback' };
    }
    throw err;
  }
}

export async function createSupportAccessRequest(
  payload: SupportAccessRequestCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<SupportAccessRequestRead>> {
  try {
    const data = await requestPlatformJson<SupportAccessRequestRead>(
      '/api/v1/platform/support-requests',
      { method: 'POST', body: JSON.stringify(payload) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      const org = fallbackOrgs.find((o) => o.id === payload.target_org_id);
      const created: SupportAccessRequestRead = {
        id: `sar-${Date.now()}`,
        platform_user_id: ctx?.actorId ?? '77777777-7777-7777-7777-777777777702',
        platform_user_email: 'support@symphony.io',
        target_org_id: payload.target_org_id,
        target_org_name: org?.name ?? 'Customer Organization',
        reason: payload.reason,
        duration_hours: payload.duration_hours,
        status: 'pending',
        reviewed_by: null,
        reviewed_at: null,
        expires_at: new Date(Date.now() + payload.duration_hours * 3600 * 1000).toISOString(),
        created_at: new Date().toISOString(),
      };
      fallbackSupportRequests = [created, ...fallbackSupportRequests];
      return { data: created, source: 'fallback' };
    }
    throw err;
  }
}

export async function reviewSupportAccessRequest(
  requestId: string,
  review: SupportAccessRequestReview,
  ctx?: ApiClientContext
): Promise<ApiResult<SupportAccessRequestRead>> {
  try {
    const data = await requestPlatformJson<SupportAccessRequestRead>(
      `/api/v1/platform/support-requests/${encodeURIComponent(requestId)}/review`,
      { method: 'POST', body: JSON.stringify(review) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      let updated: SupportAccessRequestRead | null = null;
      fallbackSupportRequests = fallbackSupportRequests.map((r) => {
        if (r.id === requestId) {
          updated = {
            ...r,
            status: review.status,
            reviewed_by: ctx?.actorId ?? 'org-admin',
            reviewed_at: new Date().toISOString(),
            expires_at:
              review.expires_at ??
              new Date(Date.now() + r.duration_hours * 3600 * 1000).toISOString(),
          };
          return updated;
        }
        return r;
      });
      if (!updated) throw new SymphonyApiError(404, 'Support access request not found.');
      return { data: updated, source: 'fallback' };
    }
    throw err;
  }
}

export async function endSoxGrantEarly(
  grantId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<SupportAccessRequestRead>> {
  const data = await requestPlatformJson<SupportAccessRequestRead>(
    `/api/v1/platform/sox-grants/${encodeURIComponent(grantId)}/end-early`,
    { method: 'POST' },
    ctx
  );
  return { data, source: 'live' };
}

export async function patchOrganizationSoxGate(
  orgId: string,
  payload: SoxGateUpdate,
  ctx?: ApiClientContext
): Promise<ApiResult<SoxGateResponse>> {
  try {
    const data = await requestPlatformJson<SoxGateResponse>(
      `/api/v1/platform/organizations/${encodeURIComponent(orgId)}/sox-gate`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      let maxDays = payload.sox_max_grant_days ?? 180;
      fallbackOrgs = fallbackOrgs.map((o) => {
        if (o.id === orgId) {
          maxDays = payload.sox_max_grant_days ?? o.sox_max_grant_days ?? 180;
          return {
            ...o,
            sox_access_gate_enabled: payload.sox_access_gate_enabled,
            sox_max_grant_days: maxDays,
          };
        }
        return o;
      });
      return {
        data: {
          org_id: orgId,
          sox_access_gate_enabled: payload.sox_access_gate_enabled,
          sox_max_grant_days: maxDays,
        },
        source: 'fallback',
      };
    }
    throw err;
  }
}

export async function fetchPlatformTodaySummary(
  ctx?: ApiClientContext
): Promise<ApiResult<PlatformTodaySummaryRead>> {
  try {
    const data = await requestPlatformJson<PlatformTodaySummaryRead>(
      '/api/v1/platform/today-summary',
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      return {
        data: {
          root_org_id: '00000000-0000-0000-0000-000000000001',
          pending_sox_requests_count: 0,
          zero_facility_orgs: [],
          unmatched_pharmacy_feeds_count: 0,
          recent_audit_alerts_count: 0,
        },
        source: 'fallback',
      };
    }
    throw err;
  }
}

export async function enterPlatformOrganization(
  orgId: string,
  ctx?: ApiClientContext,
  facilityId?: string | null
): Promise<ApiResult<EnterOrgResponse>> {
  try {
    const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
    const data = await requestPlatformJson<EnterOrgResponse>(
      `/api/v1/platform/enter-org/${encodeURIComponent(orgId)}${qs}`,
      { method: 'POST' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      return {
        data: {
          access_token: ctx?.authToken ?? 'preview-token',
          refresh_token: 'preview-refresh',
          token_type: 'bearer',
          expires_in: 900,
          org_id: orgId,
          facility_id:
            facilityId ?? (orgId === RIVERSTONE_ORG_ID ? RIVERSTONE_FAC_ID : WILLOW_FAC_ID),
          role: 'platform_super_admin',
        },
        source: 'fallback',
      };
    }
    throw err;
  }
}

// ============================================================================
// Organization Security & Password Policy APIs
// Supports both /api/v1/admin/security-policy and /api/v1/platform/security-policy/{org_id}
// ============================================================================

export async function fetchSecurityPolicy(
  orgId: string | null | undefined,
  ctx?: ApiClientContext
): Promise<ApiResult<SecurityPolicyRead>> {
  const effectiveOrgId = orgId || WILLOW_ORG_ID;
  try {
    if (orgId) {
      try {
        const data = await requestPlatformJson<SecurityPolicyRead>(
          `/api/v1/platform/security-policy/${encodeURIComponent(orgId)}`,
          { method: 'GET' },
          ctx
        );
        return { data, source: 'live' };
      } catch (err) {
        if (err instanceof SymphonyApiError && err.status === 404) {
          const data = await requestPlatformJson<SecurityPolicyRead>(
            '/api/v1/admin/security-policy',
            { method: 'GET' },
            ctx
          );
          return { data, source: 'live' };
        }
        throw err;
      }
    }
    const data = await requestPlatformJson<SecurityPolicyRead>(
      '/api/v1/admin/security-policy',
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken || (err instanceof SymphonyApiError && err.status === 404))) {
      const existing = fallbackSecurityPolicies[effectiveOrgId] ?? fallbackSecurityPolicies[WILLOW_ORG_ID];
      return { data: { ...existing, org_id: effectiveOrgId }, source: 'fallback' };
    }
    throw err;
  }
}

export async function updateSecurityPolicy(
  orgId: string | null | undefined,
  patch: SecurityPolicyUpdate,
  ctx?: ApiClientContext
): Promise<ApiResult<SecurityPolicyRead>> {
  const effectiveOrgId = orgId || WILLOW_ORG_ID;
  try {
    if (orgId) {
      try {
        const data = await requestPlatformJson<SecurityPolicyRead>(
          `/api/v1/platform/security-policy/${encodeURIComponent(orgId)}`,
          { method: 'PUT', body: JSON.stringify(patch) },
          ctx
        );
        return { data, source: 'live' };
      } catch (err) {
        if (err instanceof SymphonyApiError && err.status === 404) {
          const data = await requestPlatformJson<SecurityPolicyRead>(
            '/api/v1/admin/security-policy',
            { method: 'PUT', body: JSON.stringify(patch) },
            ctx
          );
          return { data, source: 'live' };
        }
        throw err;
      }
    }
    const data = await requestPlatformJson<SecurityPolicyRead>(
      '/api/v1/admin/security-policy',
      { method: 'PUT', body: JSON.stringify(patch) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken || (err instanceof SymphonyApiError && err.status === 404))) {
      const base = fallbackSecurityPolicies[effectiveOrgId] ?? fallbackSecurityPolicies[WILLOW_ORG_ID];
      const updated: SecurityPolicyRead = {
        ...base,
        ...patch,
        org_id: effectiveOrgId,
        updated_at: new Date().toISOString(),
      };
      fallbackSecurityPolicies[effectiveOrgId] = updated;
      return { data: updated, source: 'fallback' };
    }
    throw err;
  }
}

// ============================================================================
// Org Users with Geo-Security & Property Assignments
// ============================================================================

export async function fetchOrgUsersWithGeo(
  orgId: string | null | undefined,
  ctx?: ApiClientContext,
  opts?: { facilityId?: string | null; includeOrgWide?: boolean }
): Promise<ApiResult<UserWithGeo[]>> {
  const effectiveOrgId = orgId || WILLOW_ORG_ID;
  const params = new URLSearchParams();
  if (opts?.facilityId) params.set('facility_id', opts.facilityId);
  if (opts?.includeOrgWide) params.set('include_org_wide', 'true');
  const qs = params.toString() ? `?${params.toString()}` : '';
  try {
    const data = await requestPlatformJson<UserWithGeo[]>(
      `/api/v1/platform/users/${encodeURIComponent(effectiveOrgId)}${qs}`,
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken || (err instanceof SymphonyApiError && err.status === 404))) {
      let matched = fallbackOrgUsers.filter((u) => u.org_id === effectiveOrgId && !u.is_platform_staff);
      if (opts?.facilityId && !opts?.includeOrgWide) {
        matched = matched.filter((u) => u.facility_ids.includes(opts.facilityId!));
      }
      return {
        data: matched,
        source: 'fallback',
      };
    }
    throw err;
  }
}

// ============================================================================
// Enterprise Multi-Tenant Hierarchy (CORP ID -> FAC ID) & Pharmacy Scoping APIs
// ============================================================================

export interface OrgFacilityRead {
  id: string;
  org_id: string;
  name: string;
  fac_code?: string | null;
  property_type: string;
  clinical_enabled: boolean;
  address_line1?: string | null;
  city?: string | null;
  state?: string | null;
  zip_code?: string | null;
  phone?: string | null;
  email?: string | null;
  timezone: string;
  is_active: boolean;
  created_at?: string | null;
}

export interface OrgFacilityCreate {
  name: string;
  property_type: string;
  clinical_enabled: boolean;
  address_line1?: string | null;
  city?: string | null;
  state?: string | null;
  zip_code?: string | null;
  phone?: string | null;
  email?: string | null;
  timezone?: string;
}

export interface FacilityPharmacyLinkRead {
  id: string;
  pharmacy_org_id: string;
  pharmacy_name: string;
  corp_code?: string | null;
  facility_id: string;
  fac_code?: string | null;
  pharmacy_source_code?: string | null;
  is_active: boolean;
  created_at?: string | null;
}

export interface ResidentPharmacyLinkRead {
  id: string;
  org_id: string;
  facility_id: string;
  resident_id: string;
  pharmacy_org_id: string;
  pharmacy_name: string;
  corp_code?: string | null;
  is_primary: boolean;
  assignment_source: 'manual' | 'auto_order_match' | string;
  is_active: boolean;
  created_at?: string | null;
}

export async function fetchOrgFacilities(
  orgId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<OrgFacilityRead[]>> {
  const data = await requestPlatformJson<OrgFacilityRead[]>(
    `/api/v1/orgs/${encodeURIComponent(orgId)}/facilities`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function createOrgFacility(
  orgId: string,
  payload: OrgFacilityCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<OrgFacilityRead>> {
  const data = await requestPlatformJson<OrgFacilityRead>(
    `/api/v1/orgs/${encodeURIComponent(orgId)}/facilities`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchFacilityPharmacies(
  facilityId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<FacilityPharmacyLinkRead[]>> {
  const data = await requestPlatformJson<FacilityPharmacyLinkRead[]>(
    `/api/v1/facilities/${encodeURIComponent(facilityId)}/pharmacies`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function linkPharmacyToFacility(
  facilityId: string,
  payload: { pharmacy_org_id: string; pharmacy_source_code?: string | null },
  ctx?: ApiClientContext
): Promise<ApiResult<FacilityPharmacyLinkRead>> {
  const data = await requestPlatformJson<FacilityPharmacyLinkRead>(
    `/api/v1/facilities/${encodeURIComponent(facilityId)}/pharmacies`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function unlinkPharmacyFromFacility(
  facilityId: string,
  pharmacyOrgId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<{ facility_id: string; pharmacy_org_id: string; is_active: boolean }>> {
  const data = await requestPlatformJson<{ facility_id: string; pharmacy_org_id: string; is_active: boolean }>(
    `/api/v1/facilities/${encodeURIComponent(facilityId)}/pharmacies/${encodeURIComponent(pharmacyOrgId)}`,
    { method: 'DELETE' },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchResidentPharmacies(
  residentId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<ResidentPharmacyLinkRead[]>> {
  const data = await requestPlatformJson<ResidentPharmacyLinkRead[]>(
    `/api/v1/residents/${encodeURIComponent(residentId)}/pharmacies`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function assignPharmacyToResident(
  residentId: string,
  payload: { pharmacy_org_id: string; is_primary?: boolean },
  ctx?: ApiClientContext
): Promise<ApiResult<ResidentPharmacyLinkRead>> {
  const data = await requestPlatformJson<ResidentPharmacyLinkRead>(
    `/api/v1/residents/${encodeURIComponent(residentId)}/pharmacies`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function removePharmacyFromResident(
  residentId: string,
  pharmacyOrgId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<{ resident_id: string; pharmacy_org_id: string; is_active: boolean }>> {
  const data = await requestPlatformJson<{ resident_id: string; pharmacy_org_id: string; is_active: boolean }>(
    `/api/v1/residents/${encodeURIComponent(residentId)}/pharmacies/${encodeURIComponent(pharmacyOrgId)}`,
    { method: 'DELETE' },
    ctx
  );
  return { data, source: 'live' };
}

export async function provisionOrgStaffUser(
  payload: {
    email: string;
    full_name: string;
    password?: string | null;
    initial_password?: string | null;
    must_change_password?: boolean;
    phone?: string | null;
    default_role?: string | null;
    org_id?: string | null;
    facility_id?: string | null;
    facility_ids?: string[];
    mfa_enabled?: boolean;
  },
  ctx?: ApiClientContext
): Promise<
  ApiResult<{
    id: string;
    email: string;
    full_name: string;
    org_id: string;
    facility_id: string | null;
    facility_ids: string[];
    role: string;
    is_active: boolean;
    mfa_enabled: boolean;
    must_change_password?: boolean;
    temporary_password_issued?: boolean;
    generated_temporary_password?: string | null;
  }>
> {
  const data = await requestPlatformJson<{
    id: string;
    email: string;
    full_name: string;
    org_id: string;
    facility_id: string | null;
    facility_ids: string[];
    role: string;
    is_active: boolean;
    mfa_enabled: boolean;
    must_change_password?: boolean;
    temporary_password_issued?: boolean;
    generated_temporary_password?: string | null;
  }>(
    '/api/v1/admin/users',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function updateOrgUserGeoAndFacilities(
  userId: string,
  payload: {
    facility_ids: string[];
    geo_policy: UserGeoPolicy;
  },
  ctx?: ApiClientContext
): Promise<ApiResult<UserWithGeo>> {
  try {
    const data = await requestPlatformJson<UserWithGeo>(
      `/api/v1/platform/users/${encodeURIComponent(userId)}/security`,
      { method: 'PUT', body: JSON.stringify(payload) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (
      isPreviewModeEnabled() &&
      (isNetworkUnavailable(err) ||
        !ctx?.authToken ||
        (err instanceof SymphonyApiError && (err.status === 404 || err.status === 405)))
    ) {
      let updated: UserWithGeo | null = null;
      fallbackOrgUsers = fallbackOrgUsers.map((u) => {
        if (u.id === userId) {
          updated = {
            ...u,
            facility_ids: [...payload.facility_ids],
            geo_policy: { ...payload.geo_policy },
          };
          return updated;
        }
        return u;
      });
      if (!updated) {
        updated = {
          id: userId,
          email: 'staff@symphony.test',
          full_name: 'Updated Staff Member',
          is_active: true,
          is_platform_staff: false,
          platform_role: null,
          org_id: WILLOW_ORG_ID,
          facility_ids: [...payload.facility_ids],
          geo_policy: { ...payload.geo_policy },
          password_expires_at: null,
          force_password_change: false,
        };
      }
      return { data: updated, source: 'fallback' };
    }
    throw err;
  }
}

export interface StaffProfileUpdatePayload {
  full_name?: string;
  title_credential?: string | null;
  phone?: string | null;
  address?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_relationship?: string | null;
  emergency_contact_phone?: string | null;
  role_key?: string | null;
  facility_ids?: string[];
}

export async function updateStaffProfile(
  userId: string,
  payload: StaffProfileUpdatePayload,
  ctx?: ApiClientContext
): Promise<ApiResult<UserWithGeo>> {
  try {
    const data = await requestPlatformJson<UserWithGeo>(
      `/api/v1/platform/users/${encodeURIComponent(userId)}/profile`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (
      isPreviewModeEnabled() &&
      (isNetworkUnavailable(err) ||
        !ctx?.authToken ||
        (err instanceof SymphonyApiError && (err.status === 404 || err.status === 405)))
    ) {
      let updated: UserWithGeo | null = null;
      fallbackOrgUsers = fallbackOrgUsers.map((u) => {
        if (u.id === userId) {
          updated = {
            ...u,
            ...payload,
            role: payload.role_key !== undefined ? payload.role_key : u.role,
            facility_ids: payload.facility_ids !== undefined ? [...payload.facility_ids] : u.facility_ids,
          } as UserWithGeo;
          return updated;
        }
        return u;
      });
      if (!updated) {
        updated = {
          id: userId,
          email: 'staff@symphony.test',
          full_name: payload.full_name || 'Updated Staff Member',
          is_active: true,
          is_platform_staff: false,
          platform_role: null,
          org_id: WILLOW_ORG_ID,
          facility_ids: [...(payload.facility_ids ?? [])],
          role: payload.role_key ?? null,
          geo_policy: {
            geo_restriction_enabled: false,
            geo_enforcement_mode: 'enforce',
            geo_allowed_countries: ['US'],
            geo_allowed_states: [],
            geo_allowed_cidrs: [],
            geo_allow_private_lan: true,
          },
          password_expires_at: null,
          force_password_change: false,
          ...payload,
        };
      }
      return { data: updated, source: 'fallback' };
    }
    throw err;
  }
}

export async function resetStaffPassword(
  userId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<{ id: string; email: string; temporary_password: string; must_change_password: boolean }>> {
  try {
    const data = await requestPlatformJson<{
      id: string;
      email: string;
      temporary_password: string;
      must_change_password: boolean;
    }>(
      `/api/v1/platform/users/${encodeURIComponent(userId)}/reset-password`,
      { method: 'POST' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (
      isPreviewModeEnabled() &&
      (isNetworkUnavailable(err) ||
        !ctx?.authToken ||
        (err instanceof SymphonyApiError && (err.status === 404 || err.status === 405)))
    ) {
      return {
        data: {
          id: userId,
          email: fallbackOrgUsers.find((u) => u.id === userId)?.email ?? 'staff@symphony.test',
          temporary_password: 'Offline-Reset-Not-Available',
          must_change_password: true,
        },
        source: 'fallback',
      };
    }
    throw err;
  }
}

export async function updateStaffAccountStatus(
  userId: string,
  isActive: boolean,
  ctx?: ApiClientContext
): Promise<ApiResult<UserWithGeo>> {
  try {
    const data = await requestPlatformJson<UserWithGeo>(
      `/api/v1/platform/users/${encodeURIComponent(userId)}/status`,
      { method: 'PATCH', body: JSON.stringify({ is_active: isActive }) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (
      isPreviewModeEnabled() &&
      (isNetworkUnavailable(err) ||
        !ctx?.authToken ||
        (err instanceof SymphonyApiError && (err.status === 404 || err.status === 405)))
    ) {
      let updated: UserWithGeo | null = null;
      fallbackOrgUsers = fallbackOrgUsers.map((u) => {
        if (u.id === userId) {
          updated = { ...u, is_active: isActive };
          return updated;
        }
        return u;
      });
      if (!updated) {
        return { data: null as unknown as UserWithGeo, source: 'fallback' };
      }
      return { data: updated, source: 'fallback' };
    }
    throw err;
  }
}


// ============================================================================
// Priority 1C: Standalone ("Mom & Pop") Communities & Dynamic CORP Assignment
// ============================================================================

export async function fetchPlatformCommunities(
  ctx?: ApiClientContext,
  scope: 'standalone' | 'all' = 'standalone'
): Promise<ApiResult<StandaloneCommunityRead[]>> {
  const data = await requestPlatformJson<StandaloneCommunityRead[]>(
    `/api/v1/platform/communities?scope=${encodeURIComponent(scope)}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function createStandaloneCommunity(
  payload: StandaloneCommunityCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<StandaloneCommunityRead>> {
  const data = await requestPlatformJson<StandaloneCommunityRead>(
    '/api/v1/platform/communities',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function assignFacilityToCorp(
  facilityId: string,
  payload: AssignFacilityCorpRequest,
  ctx?: ApiClientContext
): Promise<ApiResult<AssignFacilityCorpResponse>> {
  const data = await requestPlatformJson<AssignFacilityCorpResponse>(
    `/api/v1/facilities/${encodeURIComponent(facilityId)}/assign-corp`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export interface DetachFacilityResponse {
  facility_id: string;
  fac_code?: string | null;
  name: string;
  from_org_id: string;
  new_org_id: string;
  is_corporation: boolean;
  reparented_tables: Record<string, number>;
}

export async function detachFacilityToStandalone(
  facilityId: string,
  reasonNote?: string | null,
  ctx?: ApiClientContext
): Promise<ApiResult<DetachFacilityResponse>> {
  const data = await requestPlatformJson<DetachFacilityResponse>(
    `/api/v1/facilities/${encodeURIComponent(facilityId)}/detach-to-standalone`,
    {
      method: 'POST',
      body: JSON.stringify({ reason_note: reasonNote ?? null }),
    },
    ctx
  );
  return { data, source: 'live' };
}


// ============================================================================
// Priority 2: Custom Facility Shifts & Pass Windows (/api/v1/settings/shifts)
// ============================================================================

export interface ShiftTemplateInput {
  name: string;
  code?: string | null;
  start_time: string;
  end_time: string;
  display_order?: number;
}

export interface ShiftTemplateRead {
  id?: string | null;
  name: string;
  code: string;
  start_time: string;
  end_time: string;
  crosses_midnight: boolean;
  display_order: number;
}

export interface FacilityShiftConfigRead {
  org_id: string;
  facility_id?: string | null;
  source: 'facility_override' | 'org_default' | string;
  is_corporation: boolean;
  shifts: ShiftTemplateRead[];
  early_grace_minutes: number;
  late_grace_minutes: number;
  default_frequency_times: Record<string, string[]>;
}

export interface ShiftConfigUpdateRequest {
  shifts: ShiftTemplateInput[];
  early_grace_minutes: number;
  late_grace_minutes: number;
  default_frequency_times?: Record<string, string[]>;
}

export async function fetchFacilityShifts(
  ctx?: ApiClientContext,
  facilityId?: string | null
): Promise<ApiResult<FacilityShiftConfigRead>> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  const data = await requestPlatformJson<FacilityShiftConfigRead>(
    `/api/v1/settings/shifts${qs}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function putOrgDefaultShifts(
  payload: ShiftConfigUpdateRequest,
  ctx?: ApiClientContext
): Promise<ApiResult<FacilityShiftConfigRead>> {
  const data = await requestPlatformJson<FacilityShiftConfigRead>(
    '/api/v1/settings/shifts/org-defaults',
    { method: 'PUT', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function putFacilityOverrideShifts(
  payload: ShiftConfigUpdateRequest,
  ctx?: ApiClientContext,
  facilityId?: string | null
): Promise<ApiResult<FacilityShiftConfigRead>> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  const data = await requestPlatformJson<FacilityShiftConfigRead>(
    `/api/v1/settings/shifts/facility-override${qs}`,
    { method: 'PUT', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function deleteFacilityOverrideShifts(
  ctx?: ApiClientContext,
  facilityId?: string | null
): Promise<ApiResult<FacilityShiftConfigRead>> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  const data = await requestPlatformJson<FacilityShiftConfigRead>(
    `/api/v1/settings/shifts/facility-override${qs}`,
    { method: 'DELETE' },
    ctx
  );
  return { data, source: 'live' };
}


// ============================================================================
// Migration 037: Two-Sided Corporate Affiliation Handshake
// ============================================================================

export interface AffiliationRequestRead {
  id: string;
  facility_id: string;
  fac_code?: string | null;
  facility_name: string;
  source_org_id: string;
  target_corp_id: string;
  target_corp_code?: string | null;
  target_corp_name: string;
  direction: 'community_request' | 'corp_invite' | string;
  status: 'pending' | 'approved' | 'declined' | 'cancelled' | 'expired' | string;
  requested_by_user_id: string;
  requested_by_name?: string | null;
  reviewed_by_user_id?: string | null;
  request_note?: string | null;
  review_note?: string | null;
  expires_at: string;
  reviewed_at?: string | null;
  created_at: string;
  resident_count: number;
  active_order_count: number;
  facility_staff_count: number;
  policy_handoff_summary: string;
}

export interface AffiliationRequestListRead {
  incoming_approvals: AffiliationRequestRead[];
  outgoing_requests: AffiliationRequestRead[];
  history: AffiliationRequestRead[];
}

export async function fetchAffiliationRequests(
  ctx?: ApiClientContext
): Promise<ApiResult<AffiliationRequestListRead>> {
  const data = await requestPlatformJson<AffiliationRequestListRead>(
    '/api/v1/affiliation-requests',
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function createCommunityAffiliationRequest(
  payload: { corp_code: string; request_note?: string | null; shift_pin: string; facility_id?: string | null },
  ctx?: ApiClientContext
): Promise<ApiResult<AffiliationRequestRead>> {
  const data = await requestPlatformJson<AffiliationRequestRead>(
    '/api/v1/affiliation-requests/community-request',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function createCorpAffiliationInvite(
  payload: { fac_code: string; request_note?: string | null; shift_pin: string },
  ctx?: ApiClientContext
): Promise<ApiResult<AffiliationRequestRead>> {
  const data = await requestPlatformJson<AffiliationRequestRead>(
    '/api/v1/affiliation-requests/corp-invite',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function approveAffiliationRequest(
  requestId: string,
  payload: { shift_pin: string; review_note?: string | null },
  ctx?: ApiClientContext
): Promise<ApiResult<AssignFacilityCorpResponse>> {
  const data = await requestPlatformJson<AssignFacilityCorpResponse>(
    `/api/v1/affiliation-requests/${encodeURIComponent(requestId)}/approve`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function declineAffiliationRequest(
  requestId: string,
  payload: { review_note?: string | null },
  ctx?: ApiClientContext
): Promise<ApiResult<{ id: string; status: string }>> {
  const data = await requestPlatformJson<{ id: string; status: string }>(
    `/api/v1/affiliation-requests/${encodeURIComponent(requestId)}/decline`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function cancelAffiliationRequest(
  requestId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<{ id: string; status: string }>> {
  const data = await requestPlatformJson<{ id: string; status: string }>(
    `/api/v1/affiliation-requests/${encodeURIComponent(requestId)}/cancel`,
    { method: 'POST' },
    ctx
  );
  return { data, source: 'live' };
}

// ============================================================================
// Priority 3 — Nursing Stations & Med Carts APIs
// ============================================================================

export type MedCartType = 'standard' | 'narcotics_box' | 'emergency_kit' | 'mobile_rover';
export type StationCareLevel = 'IL' | 'AL' | 'MC' | 'SNF' | 'GENERAL';

export interface MedCartRead {
  id: string;
  org_id: string;
  facility_id: string;
  station_id?: string | null;
  station_name?: string | null;
  name: string;
  code: string;
  cart_type: MedCartType | string;
  lock_serial?: string | null;
  is_controlled_equipped: boolean;
  assigned_nurse_user_id?: string | null;
  assigned_nurse_name?: string | null;
  assigned_shift_at?: string | null;
  resident_count: number;
  is_active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface NursingStationRead {
  id: string;
  org_id: string;
  facility_id: string;
  name: string;
  code: string;
  floor_label?: string | null;
  wing_label?: string | null;
  care_level: StationCareLevel | string;
  room_range?: string | null;
  location_notes?: string | null;
  is_active: boolean;
  resident_count: number;
  carts: MedCartRead[];
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FacilityStationsCartsResponse {
  facility_id: string;
  stations: NursingStationRead[];
  unassigned_carts: MedCartRead[];
  unassigned_resident_count: number;
}

export async function fetchFacilityStationsCarts(
  facilityId?: string | null,
  ctx?: ApiClientContext
): Promise<ApiResult<FacilityStationsCartsResponse>> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  try {
    const data = await requestPlatformJson<FacilityStationsCartsResponse>(
      `/api/v1/facilities/stations-carts${qs}`,
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isPreviewModeEnabled() && (isNetworkUnavailable(err) || !ctx?.authToken)) {
      return {
        data: {
          facility_id: facilityId ?? WILLOW_FAC_ID,
          stations: [],
          unassigned_carts: [],
          unassigned_resident_count: 0,
        },
        source: 'fallback',
      };
    }
    throw err;
  }
}

export async function createNursingStation(
  payload: {
    facility_id?: string | null;
    name: string;
    code?: string | null;
    floor_label?: string | null;
    wing_label?: string | null;
    care_level?: StationCareLevel | string;
    room_range?: string | null;
    location_notes?: string | null;
  },
  ctx?: ApiClientContext
): Promise<ApiResult<NursingStationRead>> {
  const data = await requestPlatformJson<NursingStationRead>(
    '/api/v1/facilities/stations',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function updateNursingStation(
  stationId: string,
  payload: {
    name?: string;
    code?: string;
    floor_label?: string | null;
    wing_label?: string | null;
    care_level?: StationCareLevel | string;
    room_range?: string | null;
    location_notes?: string | null;
    is_active?: boolean;
  },
  ctx?: ApiClientContext
): Promise<ApiResult<NursingStationRead>> {
  const data = await requestPlatformJson<NursingStationRead>(
    `/api/v1/facilities/stations/${encodeURIComponent(stationId)}`,
    { method: 'PATCH', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function deactivateNursingStation(
  stationId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<{ id: string; is_active: boolean }>> {
  const data = await requestPlatformJson<{ id: string; is_active: boolean }>(
    `/api/v1/facilities/stations/${encodeURIComponent(stationId)}`,
    { method: 'DELETE' },
    ctx
  );
  return { data, source: 'live' };
}

export async function createMedCart(
  payload: {
    facility_id?: string | null;
    station_id?: string | null;
    name: string;
    code?: string | null;
    cart_type?: MedCartType | string;
    lock_serial?: string | null;
    is_controlled_equipped?: boolean;
  },
  ctx?: ApiClientContext
): Promise<ApiResult<MedCartRead>> {
  const data = await requestPlatformJson<MedCartRead>(
    '/api/v1/facilities/med-carts',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function updateMedCart(
  cartId: string,
  payload: {
    station_id?: string | null;
    name?: string;
    code?: string;
    cart_type?: MedCartType | string;
    lock_serial?: string | null;
    is_controlled_equipped?: boolean;
    is_active?: boolean;
  },
  ctx?: ApiClientContext
): Promise<ApiResult<MedCartRead>> {
  const data = await requestPlatformJson<MedCartRead>(
    `/api/v1/facilities/med-carts/${encodeURIComponent(cartId)}`,
    { method: 'PATCH', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function deactivateMedCart(
  cartId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<{ id: string; is_active: boolean }>> {
  const data = await requestPlatformJson<{ id: string; is_active: boolean }>(
    `/api/v1/facilities/med-carts/${encodeURIComponent(cartId)}`,
    { method: 'DELETE' },
    ctx
  );
  return { data, source: 'live' };
}

export async function checkoutMedCart(
  cartId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<MedCartRead>> {
  const data = await requestPlatformJson<MedCartRead>(
    `/api/v1/facilities/med-carts/${encodeURIComponent(cartId)}/checkout`,
    { method: 'POST' },
    ctx
  );
  return { data, source: 'live' };
}

export async function releaseMedCart(
  cartId: string,
  ctx?: ApiClientContext,
  bypassReason?: string | null
): Promise<ApiResult<MedCartRead>> {
  const data = await requestPlatformJson<MedCartRead>(
    `/api/v1/facilities/med-carts/${encodeURIComponent(cartId)}/release`,
    {
      method: 'POST',
      body: JSON.stringify({ bypass_reason: bypassReason ?? null }),
    },
    ctx
  );
  return { data, source: 'live' };
}

export async function assignResidentMedCart(
  residentId: string,
  medCartId: string | null,
  ctx?: ApiClientContext
): Promise<ApiResult<{ resident_id: string; med_cart_id: string | null; med_cart_name: string | null }>> {
  const data = await requestPlatformJson<{
    resident_id: string;
    med_cart_id: string | null;
    med_cart_name: string | null;
  }>(
    `/api/v1/residents/${encodeURIComponent(residentId)}/med-cart`,
    { method: 'PATCH', body: JSON.stringify({ med_cart_id: medCartId }) },
    ctx
  );
  return { data, source: 'live' };
}

export async function updateFacilityModules(
  facilityId: string,
  payload: {
    clinical_enabled?: boolean;
    enable_controlled_inventory_count?: boolean;
    enable_ekits?: boolean;
    modules?: Record<string, boolean>;
  },
  ctx?: ApiClientContext
): Promise<
  ApiResult<{
    facility_id: string;
    clinical_enabled: boolean;
    enable_controlled_inventory_count?: boolean;
    enable_ekits?: boolean;
    modules: Record<string, boolean>;
  }>
> {
  const data = await requestPlatformJson<{
    facility_id: string;
    clinical_enabled: boolean;
    enable_controlled_inventory_count?: boolean;
    enable_ekits?: boolean;
    modules: Record<string, boolean>;
  }>(
    `/api/v1/facilities/${encodeURIComponent(facilityId)}/modules`,
    { method: 'PATCH', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function copyCorpShiftDefaultsToCommunities(
  payload: { target_facility_ids: string[]; overwrite_custom_overrides?: boolean },
  ctx?: ApiClientContext
): Promise<ApiResult<{ copied_count: number; target_facility_ids: string[] }>> {
  const data = await requestPlatformJson<{ copied_count: number; target_facility_ids: string[] }>(
    '/api/v1/settings/shifts/copy-defaults',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}
