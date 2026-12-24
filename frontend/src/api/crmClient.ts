// frontend/src/api/crmClient.ts
// Symphony (care-platform) — Typed API client for /api/v1/crm (Track 3: CRM & Move-In Pipeline, Migration 048).
// Mirrors backend/app/api/v1/crm.py and backend/app/schemas/crm.py verbatim.
// All endpoints are facility-scoped and require admin roles (rbac.require_admin_role).
//
// UUIDs are typed as `string` to match the JSON wire format (FastAPI serializes
// UUIDs as strings) and the rest of the frontend API clients.

import { SymphonyApiError, type ApiClientContext } from './regulatoryClient';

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

async function requestJson<T>(
  path: string,
  init: RequestInit,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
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

// ============================================================================
// Types (mirror backend/app/schemas/crm.py)
// ============================================================================

export type ProspectStage =
  | 'inquiry'
  | 'contacted'
  | 'tour_scheduled'
  | 'toured'
  | 'application'
  | 'deposit_hold'
  | 'move_in_ready'
  | 'moved_in'
  | 'lost';

export type ProspectPriority = 'hot' | 'warm' | 'cold';

export type ActivityType =
  | 'inquiry_logged'
  | 'call'
  | 'email'
  | 'tour_scheduled'
  | 'tour_completed'
  | 'stage_change'
  | 'hold_placed'
  | 'hold_released'
  | 'checklist_update'
  | 'converted'
  | 'note';

export type HoldType = 'soft' | 'deposit_hard';

export type ChecklistStatus = 'pending' | 'in_progress' | 'completed' | 'waived';

export interface ReferralSourceOut {
  id: string;
  org_id: string;
  facility_id: string | null;
  name: string;
  source_type: string;
  contact_name: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  commission_notes: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ReferralSourceCreate {
  name: string;
  source_type: string;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  commission_notes?: string | null;
  is_active?: boolean;
  facility_id?: string | null;
}

export interface ReferralSourceUpdate {
  name?: string | null;
  source_type?: string | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_email?: string | null;
  commission_notes?: string | null;
  is_active?: boolean | null;
  facility_id?: string | null;
}

export interface ProspectOut {
  id: string;
  org_id: string;
  facility_id: string;
  converted_resident_id: string | null;
  converted_at: string | null;
  created_at: string;
  updated_at: string;
  first_name: string;
  last_name: string;
  preferred_name: string | null;
  phone: string | null;
  email: string | null;
  primary_contact_name: string | null;
  primary_contact_relation: string | null;
  primary_contact_phone: string | null;
  care_level_interest: string;
  stage: string;
  priority: string;
  target_move_in_date: string | null;
  monthly_budget_cents: number | null;
  referral_source_id: string | null;
  assigned_user_id: string | null;
  lost_reason: string | null;
  intake_summary_json: Record<string, unknown> | null;
}

export interface ProspectDetailOut extends ProspectOut {
  activities: ActivityOut[];
  active_hold: HoldOut | null;
  checklist: ChecklistItemOut[];
  pairing_session: PairingSessionStartOut | null;
}

export interface ProspectCreate {
  first_name: string;
  last_name: string;
  preferred_name?: string | null;
  phone?: string | null;
  email?: string | null;
  primary_contact_name?: string | null;
  primary_contact_relation?: string | null;
  primary_contact_phone?: string | null;
  care_level_interest: string;
  stage?: string | null;
  priority?: string | null;
  target_move_in_date: string | null;
  monthly_budget_cents: number | null;
  referral_source_id?: string | null;
  assigned_user_id?: string | null;
  lost_reason?: string | null;
  intake_summary_json?: Record<string, unknown> | null;
  facility_id: string;
}

export interface ProspectUpdate {
  first_name?: string | null;
  last_name?: string | null;
  preferred_name?: string | null;
  phone?: string | null;
  email?: string | null;
  primary_contact_name?: string | null;
  primary_contact_relation?: string | null;
  primary_contact_phone?: string | null;
  care_level_interest?: string | null;
  stage?: string | null;
  priority?: string | null;
  target_move_in_date?: string | null;
  monthly_budget_cents?: number | null;
  referral_source_id?: string | null;
  assigned_user_id?: string | null;
  lost_reason?: string | null;
  intake_summary_json?: Record<string, unknown> | null;
}

export interface ActivityIn {
  activity_type: ActivityType;
  title: string;
  notes?: string | null;
  scheduled_at?: string | null;
  completed_at?: string | null;
  outcome?: string | null;
}

export interface ActivityOut extends ActivityIn {
  id: string;
  org_id: string;
  facility_id: string;
  prospect_id: string;
  actor_user_id: string | null;
  created_at: string;
}

export interface TourScheduleIn {
  scheduled_at: string;
  notes?: string | null;
}

export interface HoldOut {
  id: string;
  org_id: string;
  facility_id: string;
  prospect_id: string;
  bed_id: string;
  hold_type: string;
  deposit_amount_cents: number;
  status: string;
  expires_at: string | null;
  placed_by_user_id: string | null;
  released_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface HoldPlaceIn {
  bed_id: string;
  hold_type?: HoldType;
  deposit_amount_cents: number;
  expires_at?: string | null;
}

export interface HoldReleaseOut {
  hold_id: string;
  status: string;
  released_at: string;
}

export interface ChecklistItemUpdate {
  status?: ChecklistStatus | null;
  notes?: string | null;
  document_ref?: string | null;
}

export interface ChecklistItemOut {
  item_id: string;
  status: string;
  ready_for_conversion: boolean;
}

export interface PairingSessionStartOut {
  session_id: string;
  org_id: string;
  facility_id: string | null;
  entity_type: string;
  entity_id: string;
  status: string;
  active_turn: string;
  version: number;
}

export interface ConvertIn {
  bed_id?: string | null;
  override_incomplete_checklist: boolean;
  resident_overrides?: Record<string, unknown> | null;
}

export interface ConvertOut {
  resident_id: string;
  bed_id: string;
  hold_id: string | null;
  prospect_id: string;
  mrn: string;
  stage: string;
}

export interface PipelineSummaryOut {
  org_id: string;
  facility_id: string;
  total_prospects: number;
  counts_by_stage: Record<string, number>;
  active_unit_holds: number;
  upcoming_scheduled_tours: number;
  move_in_ready_count: number;
  conversion_rate_percent: number;
}

// ============================================================================
// Query-param helpers
// ============================================================================

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    search.set(key, String(value));
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : '';
}

// ============================================================================
// Pipeline summary
// ============================================================================

export async function fetchPipelineSummary(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<PipelineSummaryOut> {
  return requestJson<PipelineSummaryOut>('/api/v1/crm/pipeline/summary', { method: 'GET' }, ctx);
}

// ============================================================================
// Referral sources
// ============================================================================

export interface FetchReferralSourcesParams {
  facility_id?: string | null;
  is_active?: boolean | null;
  source_type?: string | null;
  limit?: number;
  offset?: number;
}

export async function fetchReferralSources(
  params: FetchReferralSourcesParams = {},
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ReferralSourceOut[]> {
  return requestJson<ReferralSourceOut[]>(
    `/api/v1/crm/referral-sources${qs({
      facility_id: params.facility_id,
      is_active: params.is_active,
      source_type: params.source_type,
      limit: params.limit,
      offset: params.offset,
    })}`,
    { method: 'GET' },
    ctx
  );
}

export async function createReferralSource(
  body: ReferralSourceCreate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ReferralSourceOut> {
  return requestJson<ReferralSourceOut>(
    '/api/v1/crm/referral-sources',
    { method: 'POST', body: JSON.stringify(body) },
    ctx
  );
}

export async function updateReferralSource(
  sourceId: string,
  body: ReferralSourceUpdate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ReferralSourceOut> {
  return requestJson<ReferralSourceOut>(
    `/api/v1/crm/referral-sources/${encodeURIComponent(sourceId)}`,
    { method: 'PATCH', body: JSON.stringify(body) },
    ctx
  );
}

// ============================================================================
// Prospects
// ============================================================================

export interface FetchProspectsParams {
  stage?: string | null;
  priority?: string | null;
  assigned_user_id?: string | null;
  search?: string | null;
  limit?: number;
  offset?: number;
}

export async function fetchProspects(
  params: FetchProspectsParams = {},
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ProspectOut[]> {
  return requestJson<ProspectOut[]>(
    `/api/v1/crm/prospects${qs({
      stage: params.stage,
      priority: params.priority,
      assigned_user_id: params.assigned_user_id,
      search: params.search,
      limit: params.limit,
      offset: params.offset,
    })}`,
    { method: 'GET' },
    ctx
  );
}

export async function createProspect(
  body: ProspectCreate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ProspectDetailOut> {
  return requestJson<ProspectDetailOut>(
    '/api/v1/crm/prospects',
    { method: 'POST', body: JSON.stringify(body) },
    ctx
  );
}

export async function fetchProspectDetail(
  prospectId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ProspectDetailOut> {
  return requestJson<ProspectDetailOut>(
    `/api/v1/crm/prospects/${encodeURIComponent(prospectId)}`,
    { method: 'GET' },
    ctx
  );
}

export async function updateProspect(
  prospectId: string,
  body: ProspectUpdate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ProspectDetailOut> {
  return requestJson<ProspectDetailOut>(
    `/api/v1/crm/prospects/${encodeURIComponent(prospectId)}`,
    { method: 'PATCH', body: JSON.stringify(body) },
    ctx
  );
}

// ============================================================================
// Activities & tours
// ============================================================================

export async function logProspectActivity(
  prospectId: string,
  body: ActivityIn,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ActivityOut> {
  return requestJson<ActivityOut>(
    `/api/v1/crm/prospects/${encodeURIComponent(prospectId)}/activities`,
    { method: 'POST', body: JSON.stringify(body) },
    ctx
  );
}

export async function scheduleProspectTour(
  prospectId: string,
  body: TourScheduleIn,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ActivityOut> {
  return requestJson<ActivityOut>(
    `/api/v1/crm/prospects/${encodeURIComponent(prospectId)}/tours`,
    { method: 'POST', body: JSON.stringify(body) },
    ctx
  );
}

// ============================================================================
// Unit holds
// ============================================================================

export async function placeUnitHold(
  prospectId: string,
  body: HoldPlaceIn,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<HoldOut> {
  return requestJson<HoldOut>(
    `/api/v1/crm/prospects/${encodeURIComponent(prospectId)}/holds`,
    { method: 'POST', body: JSON.stringify(body) },
    ctx
  );
}

export async function releaseUnitHold(
  holdId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<HoldReleaseOut> {
  return requestJson<HoldReleaseOut>(
    `/api/v1/crm/holds/${encodeURIComponent(holdId)}/release`,
    { method: 'POST' },
    ctx
  );
}

// ============================================================================
// Move-in checklist
// ============================================================================

export async function updateChecklistItem(
  prospectId: string,
  itemId: string,
  body: ChecklistItemUpdate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ChecklistItemOut> {
  return requestJson<ChecklistItemOut>(
    `/api/v1/crm/prospects/${encodeURIComponent(prospectId)}/checklist/${encodeURIComponent(itemId)}`,
    { method: 'PATCH', body: JSON.stringify(body) },
    ctx
  );
}

// ============================================================================
// Shared-canvas AI pairing (crm_move_in)
// ============================================================================

export async function startOrGetCrmPairingSession(
  prospectId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<PairingSessionStartOut> {
  return requestJson<PairingSessionStartOut>(
    `/api/v1/crm/prospects/${encodeURIComponent(prospectId)}/pairing-session`,
    { method: 'POST' },
    ctx
  );
}

// ============================================================================
// One-click atomic conversion
// ============================================================================

export async function convertProspectToResident(
  prospectId: string,
  body: ConvertIn,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ConvertOut> {
  return requestJson<ConvertOut>(
    `/api/v1/crm/prospects/${encodeURIComponent(prospectId)}/convert`,
    { method: 'POST', body: JSON.stringify(body) },
    ctx
  );
}
