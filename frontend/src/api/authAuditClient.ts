import type { components, operations } from '../types/api';
import { SymphonyApiError, type ApiClientContext } from './regulatoryClient';

// Strictly generated OpenAPI types from src/types/api.d.ts
export type AuthLoginRequest = components['schemas']['AuthLoginRequest'];
export type AuthLoginResponse = components['schemas']['AuthLoginResponse'];
export type AuthLogoutRequest = components['schemas']['AuthLogoutRequest'];
export type AuthLogoutResponse = components['schemas']['AuthLogoutResponse'];
export type UserProfileRead = components['schemas']['UserProfileRead'];
export type AuthMeResponse = components['schemas']['AuthMeResponse'];
export type ShiftCheckinRequest = components['schemas']['ShiftCheckinRequest'];
export type ShiftCheckinResponse = components['schemas']['ShiftCheckinResponse'];
export type ShiftCheckoutRequest = components['schemas']['ShiftCheckoutRequest'];
export type ShiftCheckoutResponse = components['schemas']['ShiftCheckoutResponse'];
export type AuthLockRequest = components['schemas']['AuthLockRequest'];
export type AuthLockResponse = components['schemas']['AuthLockResponse'];
export type AuthUnlockPinRequest = components['schemas']['AuthUnlockPinRequest'];
export type AuthUnlockPinResponse = components['schemas']['AuthUnlockPinResponse'];
export type ShiftRosterEntryRead = components['schemas']['ShiftRosterEntryRead'];
export type ShiftRosterRead = components['schemas']['ShiftRosterRead'];
export type PasskeyOptionsRequest = components['schemas']['PasskeyOptionsRequest'];
export type PasskeyOptionsResponse = components['schemas']['PasskeyOptionsResponse'];
export type PasskeyVerifyRequest = components['schemas']['PasskeyVerifyRequest'];
export type PasskeyVerifyResponse = components['schemas']['PasskeyVerifyResponse'];

export type LedgerEntryRead = components['schemas']['LedgerEntryRead'];
export type AuditLedgerRead = components['schemas']['AuditLedgerRead'];
export type AuditVerifyChainResponse = components['schemas']['AuditVerifyChainResponse'];
export type AuditStatsRead = components['schemas']['AuditStatsRead'];

export type AuditLedgerQueryParams = NonNullable<
  operations['get_audit_ledger_api_v1_audit_ledger_get']['parameters']['query']
>;
export type AuditVerifyChainQueryParams = NonNullable<
  operations['verify_audit_chain_api_v1_audit_verify_chain_post']['parameters']['query']
>;

export const AUDIT_CONSOLE_ROLES = [
  'director_nursing',
  'rph',
  'facility_admin',
  'org_admin',
  'super_admin',
] as const;

export function isRoleAuthorizedForAuditConsole(
  roleCodeOrName: string | undefined | null
): boolean {
  if (!roleCodeOrName) return false;
  const norm = roleCodeOrName.trim().toLowerCase();
  if (
    norm === 'director_nursing' ||
    norm === 'don' ||
    norm === 'rph' ||
    norm === 'facility_admin' ||
    norm === 'org_admin' ||
    norm === 'super_admin' ||
    norm === 'corp' ||
    norm === 'admin' ||
    norm === 'role-corp-admin' ||
    norm === 'role-exec-director'
  ) {
    return true;
  }
  return norm.includes('director of nursing') || norm.includes('pharmacist');
}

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

async function requestJsonStrict<T>(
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
      err instanceof Error
        ? `Backend API unreachable (${err.message}). Verify the Symphony API server is running.`
        : 'Backend API unreachable.',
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
// Step 7 Auth & Active Shift Roster Endpoints (/api/v1/auth/*)
// ============================================================================

export async function authLogin(
  payload: AuthLoginRequest,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AuthLoginResponse> {
  return requestJsonStrict<AuthLoginResponse>(
    '/api/v1/auth/login',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function authLogout(
  payload: AuthLogoutRequest = { source_channel: 'api' },
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AuthLogoutResponse> {
  return requestJsonStrict<AuthLogoutResponse>(
    '/api/v1/auth/logout',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function authMe(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AuthMeResponse> {
  return requestJsonStrict<AuthMeResponse>('/api/v1/auth/me', { method: 'GET' }, ctx);
}

export async function shiftCheckin(
  payload: ShiftCheckinRequest,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ShiftCheckinResponse> {
  return requestJsonStrict<ShiftCheckinResponse>(
    '/api/v1/auth/shift-checkin',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function shiftCheckout(
  payload: ShiftCheckoutRequest = { source_channel: 'api' },
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ShiftCheckoutResponse> {
  return requestJsonStrict<ShiftCheckoutResponse>(
    '/api/v1/auth/shift-checkout',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function authLock(
  payload: AuthLockRequest = { source_channel: 'api' },
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AuthLockResponse> {
  return requestJsonStrict<AuthLockResponse>(
    '/api/v1/auth/lock',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function authUnlockPin(
  payload: AuthUnlockPinRequest,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AuthUnlockPinResponse> {
  return requestJsonStrict<AuthUnlockPinResponse>(
    '/api/v1/auth/unlock-pin',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function fetchShiftRoster(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ShiftRosterRead> {
  return requestJsonStrict<ShiftRosterRead>('/api/v1/auth/shift-roster', { method: 'GET' }, ctx);
}

export async function requestPasskeyOptions(
  payload: PasskeyOptionsRequest = {},
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<PasskeyOptionsResponse> {
  return requestJsonStrict<PasskeyOptionsResponse>(
    '/api/v1/auth/passkey/options',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function verifyPasskeyAssertion(
  payload: PasskeyVerifyRequest,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<PasskeyVerifyResponse> {
  return requestJsonStrict<PasskeyVerifyResponse>(
    '/api/v1/auth/passkey/verify',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

// ============================================================================
// Step 7 Tamper-Evident Audit Ledger & Chain Verification (/api/v1/audit/*)
// ============================================================================

export async function fetchAuditStats(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AuditStatsRead> {
  return requestJsonStrict<AuditStatsRead>('/api/v1/audit/stats', { method: 'GET' }, ctx);
}

export async function verifyAuditChain(
  params?: AuditVerifyChainQueryParams,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AuditVerifyChainResponse> {
  const sp = new URLSearchParams();
  if (params?.limit != null) sp.set('limit', String(params.limit));
  if (params?.offset != null) sp.set('offset', String(params.offset));
  const qs = sp.toString() ? `?${sp.toString()}` : '';
  return requestJsonStrict<AuditVerifyChainResponse>(
    `/api/v1/audit/verify-chain${qs}`,
    { method: 'POST' },
    ctx
  );
}

export async function fetchAuditLedger(
  params?: AuditLedgerQueryParams,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AuditLedgerRead> {
  const sp = new URLSearchParams();
  if (params?.event_type) sp.set('event_type', params.event_type);
  if (params?.table_name) sp.set('table_name', params.table_name);
  if (params?.actor_id) sp.set('actor_id', params.actor_id);
  if (params?.source_channel) sp.set('source_channel', params.source_channel);
  if (params?.limit != null) sp.set('limit', String(params.limit));
  if (params?.offset != null) sp.set('offset', String(params.offset));
  const qs = sp.toString() ? `?${sp.toString()}` : '';
  return requestJsonStrict<AuditLedgerRead>(
    `/api/v1/audit/ledger${qs}`,
    { method: 'GET' },
    ctx
  );
}
