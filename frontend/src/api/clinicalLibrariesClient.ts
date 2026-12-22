// frontend/src/api/clinicalLibrariesClient.ts
// Track 2 (Migration 041): Clinical Order Libraries, Custom Dropdowns & Liberal Timing

import { SymphonyApiError, type ApiClientContext, type ApiResult } from './regulatoryClient';

export type OrderTemplateCategory = 'medication' | 'prn' | 'treatment' | 'sliding_scale' | 'supplement';
export type OrderTimingMode = 'standard' | 'liberal' | 'strict_time_critical';
export type CustomDropdownListType =
  | 'hold_reason'
  | 'prn_indication'
  | 'refusal_reason'
  | 'late_reason'
  | 'waste_reason'
  | 'route'
  | 'administration_site';

export interface ClinicalOrderTemplateRead {
  id: string;
  org_id: string;
  facility_id?: string | null;
  scope: 'corporate' | 'facility';
  template_name: string;
  category: OrderTemplateCategory;
  medication_name: string;
  strength?: string | null;
  dose?: string | null;
  route?: string | null;
  frequency?: string | null;
  timing_mode: OrderTimingMode;
  liberal_window_before_min?: number | null;
  liberal_window_after_min?: number | null;
  default_prn_indication?: string | null;
  default_prn_max_frequency?: string | null;
  hold_parameters_json?: Record<string, unknown> | null;
  instructions?: string | null;
  is_active: boolean;
  created_by?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface ClinicalOrderTemplateCreatePayload {
  scope: 'corporate' | 'facility';
  facility_id?: string | null;
  template_name: string;
  category: OrderTemplateCategory;
  medication_name: string;
  strength?: string | null;
  dose?: string | null;
  route?: string | null;
  frequency?: string | null;
  timing_mode?: OrderTimingMode;
  liberal_window_before_min?: number | null;
  liberal_window_after_min?: number | null;
  default_prn_indication?: string | null;
  default_prn_max_frequency?: string | null;
  hold_parameters_json?: Record<string, unknown> | null;
  instructions?: string | null;
}

export interface CustomDropdownOptionRead {
  id: string;
  org_id: string;
  facility_id?: string | null;
  scope: 'corporate' | 'facility';
  list_type: CustomDropdownListType;
  code: string;
  label: string;
  sort_order: number;
  requires_note: boolean;
  is_active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface CustomDropdownOptionCreatePayload {
  scope: 'corporate' | 'facility';
  facility_id?: string | null;
  list_type: CustomDropdownListType;
  code?: string | null;
  label: string;
  sort_order?: number;
  requires_note?: boolean;
}

const API_BASE =
  (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ?.VITE_API_BASE_URL) ||
  '';

async function requestLibJson<T>(
  path: string,
  init: RequestInit,
  ctx?: ApiClientContext
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (ctx?.authToken) {
    headers.Authorization = `Bearer ${ctx.authToken}`;
  }
  const resp = await fetch(`${API_BASE}${path}`, { ...init, headers });
  if (!resp.ok) {
    let detail = `HTTP ${resp.status}`;
    try {
      const body = (await resp.json()) as { detail?: string };
      if (body?.detail) {
        detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
      }
    } catch {
      // ignore
    }
    throw new SymphonyApiError(resp.status, detail);
  }
  return (await resp.json()) as T;
}

export async function fetchClinicalOrderTemplates(
  params?: { facility_id?: string | null; category?: string | null; include_inactive?: boolean },
  ctx?: ApiClientContext
): Promise<ApiResult<ClinicalOrderTemplateRead[]>> {
  const qs = new URLSearchParams();
  if (params?.facility_id) qs.set('facility_id', params.facility_id);
  if (params?.category) qs.set('category', params.category);
  if (params?.include_inactive) qs.set('include_inactive', 'true');
  const query = qs.toString() ? `?${qs.toString()}` : '';
  const data = await requestLibJson<ClinicalOrderTemplateRead[]>(
    `/api/v1/clinical-libraries/templates${query}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function createClinicalOrderTemplate(
  payload: ClinicalOrderTemplateCreatePayload,
  ctx?: ApiClientContext
): Promise<ApiResult<ClinicalOrderTemplateRead>> {
  const data = await requestLibJson<ClinicalOrderTemplateRead>(
    '/api/v1/clinical-libraries/templates',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function deactivateClinicalOrderTemplate(
  templateId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<{ id: string; is_active: boolean }>> {
  const data = await requestLibJson<{ id: string; is_active: boolean }>(
    `/api/v1/clinical-libraries/templates/${encodeURIComponent(templateId)}`,
    { method: 'DELETE' },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchCustomDropdowns(
  params?: { list_type?: CustomDropdownListType; facility_id?: string | null; include_inactive?: boolean },
  ctx?: ApiClientContext
): Promise<ApiResult<CustomDropdownOptionRead[]>> {
  const qs = new URLSearchParams();
  if (params?.list_type) qs.set('list_type', params.list_type);
  if (params?.facility_id) qs.set('facility_id', params.facility_id);
  if (params?.include_inactive) qs.set('include_inactive', 'true');
  const query = qs.toString() ? `?${qs.toString()}` : '';
  const data = await requestLibJson<CustomDropdownOptionRead[]>(
    `/api/v1/clinical-libraries/dropdowns${query}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function createCustomDropdown(
  payload: CustomDropdownOptionCreatePayload,
  ctx?: ApiClientContext
): Promise<ApiResult<CustomDropdownOptionRead>> {
  const data = await requestLibJson<CustomDropdownOptionRead>(
    '/api/v1/clinical-libraries/dropdowns',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function deactivateCustomDropdown(
  optionId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<{ id: string; is_active: boolean }>> {
  const data = await requestLibJson<{ id: string; is_active: boolean }>(
    `/api/v1/clinical-libraries/dropdowns/${encodeURIComponent(optionId)}`,
    { method: 'DELETE' },
    ctx
  );
  return { data, source: 'live' };
}

export type LibrarySourceMode = 'both' | 'corp_only' | 'facility_only';
export type ControlledWitnessPolicy = 'none' | 'c2_only' | 'all_controlled';

export interface PassTimeBucket {
  id: string;
  label: string;
  start: string;
  end: string;
}

export interface TimingWindowBounds {
  before_min: number;
  after_min: number;
}

export interface ClinicalPassPolicyRead {
  org_id: string;
  facility_id?: string | null;
  source: string;
  inherit_from_corp: boolean;
  library_source_mode: LibrarySourceMode;
  use_shifts_as_pass_rounds?: boolean;
  pass_time_buckets: PassTimeBucket[];
  timing_windows: {
    standard: TimingWindowBounds;
    liberal: TimingWindowBounds;
    strict_time_critical: TimingWindowBounds;
  };
  controlled_admin_witness_policy?: ControlledWitnessPolicy;
  updated_at?: string | null;
}

export interface ClinicalPassPolicyUpdatePayload {
  scope: 'corporate' | 'facility';
  facility_id?: string | null;
  inherit_from_corp?: boolean;
  library_source_mode: LibrarySourceMode;
  use_shifts_as_pass_rounds?: boolean;
  pass_time_buckets: PassTimeBucket[];
  timing_windows: {
    standard: TimingWindowBounds;
    liberal: TimingWindowBounds;
    strict_time_critical: TimingWindowBounds;
  };
  controlled_admin_witness_policy?: ControlledWitnessPolicy;
}

export async function fetchClinicalPassPolicy(
  facilityId?: string | null,
  ctx?: ApiClientContext
): Promise<ApiResult<ClinicalPassPolicyRead>> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  const data = await requestLibJson<ClinicalPassPolicyRead>(
    `/api/v1/clinical-libraries/policy${qs}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function saveClinicalPassPolicy(
  payload: ClinicalPassPolicyUpdatePayload,
  ctx?: ApiClientContext
): Promise<ApiResult<ClinicalPassPolicyRead>> {
  const data = await requestLibJson<ClinicalPassPolicyRead>(
    '/api/v1/clinical-libraries/policy',
    { method: 'PUT', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function copyClinicalPolicyToFacilities(
  ctx?: ApiClientContext
): Promise<ApiResult<{ reset_overrides_count: number }>> {
  const data = await requestLibJson<{ reset_overrides_count: number }>(
    '/api/v1/clinical-libraries/policy/copy-to-facilities',
    { method: 'POST' },
    ctx
  );
  return { data, source: 'live' };
}

export async function resetFacilityPolicyToCorp(
  facilityId?: string | null,
  ctx?: ApiClientContext
): Promise<ApiResult<ClinicalPassPolicyRead>> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  const data = await requestLibJson<ClinicalPassPolicyRead>(
    `/api/v1/clinical-libraries/policy/reset-to-corp${qs}`,
    { method: 'POST' },
    ctx
  );
  return { data, source: 'live' };
}

export async function copyCorpItemsToFacility(
  facilityId?: string | null,
  ctx?: ApiClientContext
): Promise<ApiResult<{ templates_copied: number; dropdowns_copied: number }>> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  const data = await requestLibJson<{ templates_copied: number; dropdowns_copied: number }>(
    `/api/v1/clinical-libraries/copy-corp-to-facility${qs}`,
    { method: 'POST' },
    ctx
  );
  return { data, source: 'live' };
}
