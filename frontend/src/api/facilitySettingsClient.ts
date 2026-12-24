// frontend/src/api/facilitySettingsClient.ts
// Symphony (care-platform) - Facility-level clinical settings client.
// Mirrors backend/app/api/v1/settings.py GET/PATCH /api/v1/settings/facility.
import {
  SymphonyApiError,
  type ApiClientContext,
  type ApiResult,
} from './regulatoryClient';

const DEFAULT_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';

async function requestJson<T>(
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
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({})) as { detail?: string };
    throw new SymphonyApiError(res.status, detail?.detail || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export interface FacilitySettingsRead {
  require_second_person_review_manual_orders: boolean;
  require_witness_controlled_admin: boolean;
}

export interface FacilitySettingsUpdate {
  require_second_person_review_manual_orders?: boolean;
  require_witness_controlled_admin?: boolean;
}

/** GET /api/v1/settings/facility */
export async function fetchFacilitySettings(
  ctx?: ApiClientContext
): Promise<ApiResult<FacilitySettingsRead>> {
  const data = await requestJson<FacilitySettingsRead>(
    '/api/v1/settings/facility',
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

/** PATCH /api/v1/settings/facility */
export async function updateFacilitySettings(
  payload: FacilitySettingsUpdate,
  ctx?: ApiClientContext
): Promise<ApiResult<FacilitySettingsRead>> {
  const data = await requestJson<FacilitySettingsRead>(
    '/api/v1/settings/facility',
    { method: 'PATCH', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}
