import type {
  AdoptUpdateRequest,
  ControlledOverrideCreate,
  ControlledOverrideRead,
  RegulatoryUpdateRead,
  RulebookRead,
  WatchdogRunRequest,
  WatchdogRunResponse,
} from './regulatoryMockStore';
import {
  createWatchdogCandidate,
  deepMergeJson,
  fallbackRegulatoryState,
} from './regulatoryMockStore';
import { isPreviewModeEnabled } from '../utils/previewMode';

export type {
  AdoptUpdateRequest,
  ControlledOverrideCreate,
  ControlledOverrideRead,
  RegulatoryUpdateRead,
  RulebookRead,
  WatchdogRunRequest,
  WatchdogRunResponse,
};

export type ApiErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION'
  | 'NETWORK'
  | 'UNKNOWN';

export class SymphonyApiError extends Error {
  status: number;
  code: ApiErrorCode;
  detail: string;

  constructor(status: number, detail: string, code?: ApiErrorCode) {
    super(detail);
    this.name = 'SymphonyApiError';
    this.status = status;
    this.detail = detail;
    this.code =
      code ??
      (status === 401
        ? 'UNAUTHORIZED'
        : status === 403
          ? 'FORBIDDEN'
          : status === 404
            ? 'NOT_FOUND'
            : status === 409
              ? 'CONFLICT'
              : status === 422
                ? 'VALIDATION'
                : status === 0
                  ? 'NETWORK'
                  : 'UNKNOWN');

    // Notify shell auth listeners when a live JWT expires so views cleanly sign out
    // instead of spamming 401 / Failed to fetch errors.
    if (
      typeof window !== 'undefined' &&
      status === 401 &&
      /token has expired|session expired|token expired/i.test(detail)
    ) {
      window.dispatchEvent(new CustomEvent('symphony:session-expired', { detail }));
    }
  }
}

/**
 * Strips raw "HTTP 400:" / "HTTP 500:" technical prefixes and returns a calm,
 * plain-English message suitable for clinical & operations UI banners.
 */
export function formatFriendlyApiError(
  err: unknown,
  fallback = 'Something went wrong. Please try again.'
): string {
  let raw = '';
  let status: number | undefined;
  if (err instanceof SymphonyApiError) {
    status = err.status;
    raw = err.detail;
  } else if (err instanceof Error) {
    raw = err.message;
  } else if (typeof err === 'string') {
    raw = err;
  }
  const cleaned = raw
    .replace(/^HTTP\s+\d{3}(?:\s+[A-Za-z -]+)?\s*[:·-]\s*/i, '')
    .trim();
  const message = cleaned || fallback;
  return status ? `${message} (HTTP ${status})` : message;
}

export interface ApiClientContext {
  baseUrl?: string;
  authToken?: string | null;
  actorId?: string;
  actorRole?: string;
  facilityId?: string;
  /** Used only by standalone preview fallback to validate witness PIN & same-facility clinical role */
  fallbackWitnessVerifier?: {
    isValidWitness: (witnessId: string, facilityId: string) => boolean;
    verifyPin: (witnessId: string, pin: string) => boolean;
    hasFormularyRxcui: (rxcui: string) => boolean;
    isAdminRole: boolean;
    isClinicalRole: boolean;
    tenantStates: string[];
  };
}

export interface ApiResult<T> {
  data: T;
  source: 'live' | 'fallback';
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
    // ignore non-JSON error body
  }
  return `HTTP ${res.status} ${res.statusText}`;
}

async function requestLiveJson<T>(
  path: string,
  init: RequestInit,
  ctx?: ApiClientContext
): Promise<T | null> {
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
    // Backend unreachable: only explicit preview builds may fall back to mock data.
    if (isPreviewModeEnabled()) return null;
    throw err instanceof SymphonyApiError
      ? err
      : new SymphonyApiError(
          0,
          err instanceof Error ? err.message : 'Backend API unreachable.',
          'NETWORK'
        );
  }

  const contentType = res.headers.get('content-type') ?? '';
  // When running standalone Vite dev server without a FastAPI proxy, `/api/v1/*` returns 404 text/html
  if (!contentType.includes('application/json')) {
    if (
      isPreviewModeEnabled() &&
      (res.status === 404 || res.status === 502 || res.status === 503 || res.status === 504)
    ) {
      return null;
    }
  }

  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new SymphonyApiError(res.status, detail);
  }

  return (await res.json()) as T;
}

/**
 * GET /api/v1/regulatory/rulebooks/{state_code}
 */
export async function fetchStateRulebooks(
  stateCode: string,
  ruleCategory?: 'assessment' | 'controlled_substance',
  ctx?: ApiClientContext
): Promise<ApiResult<RulebookRead[]>> {
  const upper = stateCode.toUpperCase();
  const qs = ruleCategory ? `?rule_category=${encodeURIComponent(ruleCategory)}` : '';
  const live = await requestLiveJson<RulebookRead[]>(
    `/api/v1/regulatory/rulebooks/${encodeURIComponent(upper)}${qs}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) {
    return { data: live, source: 'live' };
  }

  const filtered = fallbackRegulatoryState.rulebooks.filter(
    (rb) =>
      rb.is_active &&
      rb.state_code === upper &&
      (!ruleCategory || rb.rule_category === ruleCategory)
  );
  return { data: filtered.map((r) => structuredClone(r)), source: 'fallback' };
}

export interface RegulatoryUpdatesQuery {
  state_code?: string;
  watchdog_type?: 'state_assessment' | 'controlled_substance';
  status?: string;
  limit?: number;
  offset?: number;
}

/**
 * GET /api/v1/regulatory/updates
 */
export async function fetchRegulatoryUpdates(
  params?: RegulatoryUpdatesQuery,
  ctx?: ApiClientContext
): Promise<ApiResult<RegulatoryUpdateRead[]>> {
  const sp = new URLSearchParams();
  if (params?.state_code) sp.set('state_code', params.state_code.toUpperCase());
  if (params?.watchdog_type) sp.set('watchdog_type', params.watchdog_type);
  if (params?.status) sp.set('status', params.status);
  if (typeof params?.limit === 'number') sp.set('limit', String(params.limit));
  if (typeof params?.offset === 'number') sp.set('offset', String(params.offset));
  const qs = sp.toString() ? `?${sp.toString()}` : '';

  const live = await requestLiveJson<RegulatoryUpdateRead[]>(
    `/api/v1/regulatory/updates${qs}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) {
    return { data: live, source: 'live' };
  }

  let list = [...fallbackRegulatoryState.updates];
  if (params?.state_code) {
    const sc = params.state_code.toUpperCase();
    list = list.filter((u) => u.state_code === sc);
  }
  if (params?.watchdog_type) {
    list = list.filter((u) => u.watchdog_type === params.watchdog_type);
  }
  if (params?.status) {
    list = list.filter((u) => u.status === params.status);
  }
  const offset = params?.offset ?? 0;
  const limit = params?.limit ?? 50;
  return {
    data: list.slice(offset, offset + limit).map((u) => structuredClone(u)),
    source: 'fallback',
  };
}

/**
 * POST /api/v1/regulatory/watchdogs/run-now
 */
export async function runWatchdogsNow(
  request: WatchdogRunRequest,
  ctx?: ApiClientContext
): Promise<ApiResult<WatchdogRunResponse>> {
  const live = await requestLiveJson<WatchdogRunResponse>(
    '/api/v1/regulatory/watchdogs/run-now',
    { method: 'POST', body: JSON.stringify(request) },
    ctx
  );
  if (live !== null) {
    return { data: live, source: 'live' };
  }

  // Enforce backend RBAC parity in standalone fallback
  if (ctx?.fallbackWitnessVerifier && !ctx.fallbackWitnessVerifier.isAdminRole) {
    throw new SymphonyApiError(
      403,
      'Admin role (org_admin / super_admin) required to trigger regulatory watchdogs.'
    );
  }

  const states =
    request.state_codes && request.state_codes.length > 0
      ? request.state_codes.map((s) => s.toUpperCase())
      : (ctx?.fallbackWitnessVerifier?.tenantStates ?? ['ID', 'OH', 'WA']);

  let updatesStaged = 0;
  let duplicatesSkipped = 0;
  const findings: string[] = [];

  for (const sc of states) {
    const candidate = createWatchdogCandidate(sc);
    const isDuplicate = fallbackRegulatoryState.updates.some(
      (u) =>
        u.state_code === candidate.state_code &&
        u.watchdog_type === candidate.watchdog_type &&
        u.summary === candidate.summary &&
        u.status === 'pending_review'
    );
    if (isDuplicate) {
      duplicatesSkipped += 1;
      findings.push(`${sc}: Duplicate pending advisory skipped (idempotent).`);
    } else {
      fallbackRegulatoryState.updates.unshift(candidate);
      updatesStaged += 1;
      findings.push(`${sc}: Staged ${candidate.watchdog_type} advisory (${candidate.source_citation}).`);
    }
  }

  return {
    data: {
      triggered: true,
      states_checked: states,
      updates_staged: updatesStaged,
      duplicates_skipped: duplicatesSkipped,
      findings,
      message:
        updatesStaged > 0
          ? `Watchdog scan completed: ${updatesStaged} new update(s) staged, ${duplicatesSkipped} duplicate(s) skipped.`
          : `Watchdog scan idempotent: 0 new updates (${duplicatesSkipped} duplicate(s) skipped).`,
    },
    source: 'fallback',
  };
}

/**
 * POST /api/v1/regulatory/updates/{update_id}/adopt
 */
export async function adoptRegulatoryUpdate(
  updateId: string,
  body: AdoptUpdateRequest,
  ctx?: ApiClientContext
): Promise<ApiResult<RegulatoryUpdateRead>> {
  const live = await requestLiveJson<RegulatoryUpdateRead>(
    `/api/v1/regulatory/updates/${encodeURIComponent(updateId)}/adopt`,
    { method: 'POST', body: JSON.stringify(body) },
    ctx
  );
  if (live !== null) {
    return { data: live, source: 'live' };
  }

  if (ctx?.fallbackWitnessVerifier && !ctx.fallbackWitnessVerifier.isAdminRole) {
    throw new SymphonyApiError(
      403,
      'Only org_admin or super_admin may adopt staged regulatory rulebook updates.'
    );
  }

  const update = fallbackRegulatoryState.updates.find((u) => u.id === updateId);
  if (!update) {
    throw new SymphonyApiError(404, `Regulatory update ${updateId} not found.`);
  }
  if (update.status !== 'pending_review') {
    throw new SymphonyApiError(409, `Update ${updateId} is already ${update.status}.`);
  }

  const targetCategory =
    update.watchdog_type === 'state_assessment' ? 'assessment' : 'controlled_substance';
  const currentActive = fallbackRegulatoryState.rulebooks.find(
    (rb) =>
      rb.state_code === update.state_code &&
      rb.rule_category === targetCategory &&
      rb.is_active
  );

  // Deactivate prior active version & deep-merge diff_jsonb into new active RulebookRead
  const baseRules = currentActive ? currentActive.rules_jsonb : {};
  const mergedRules = deepMergeJson(baseRules, update.diff_jsonb);
  if (currentActive) {
    currentActive.is_active = false;
  }

  const nowIso = new Date().toISOString();
  const nextRulebook: RulebookRead = {
    id: `rb-${update.state_code.toLowerCase()}-${targetCategory}-${Date.now().toString(36)}`,
    state_code: update.state_code,
    rule_category: targetCategory,
    version_tag:
      body.version_tag?.trim() ||
      `${update.state_code}-${targetCategory === 'assessment' ? 'ASSESS' : 'BOP'}-2027.1`,
    effective_date: body.effective_date?.trim() || new Date().toISOString().slice(0, 10),
    source_citation: update.source_citation ?? currentActive?.source_citation ?? 'State Directive',
    source_url: update.source_url ?? currentActive?.source_url ?? null,
    rules_jsonb: mergedRules,
    is_active: true,
    created_at: nowIso,
    updated_at: nowIso,
  };
  fallbackRegulatoryState.rulebooks.unshift(nextRulebook);

  update.status = 'adopted';
  update.reviewed_by = ctx?.actorId ?? 'ADMIN';
  update.reviewed_at = nowIso;
  update.review_notes = body.review_notes?.trim() || 'Adopted via Symphony Watchdog Drawer.';
  update.updated_at = nowIso;

  return { data: structuredClone(update), source: 'fallback' };
}

/**
 * POST /api/v1/emar/controlled-override
 * Enforces 401 (invalid witness PIN), 403 (self-witnessing / non-clinical or out-of-facility witness / RBAC),
 * 404 (formulary mismatch), and 409 (duplicate active override).
 */
export async function createControlledOverride(
  payload: ControlledOverrideCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<ControlledOverrideRead>> {
  const live = await requestLiveJson<ControlledOverrideRead>(
    '/api/v1/emar/controlled-override',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) {
    return { data: live, source: 'live' };
  }

  const clinicianId = ctx?.actorId ?? '';
  const facilityId = ctx?.facilityId ?? 'comm-willowbrook';
  const verifier = ctx?.fallbackWitnessVerifier;

  if (!clinicianId) {
    throw new SymphonyApiError(401, 'user_id missing from request context');
  }
  if (verifier && !verifier.isClinicalRole) {
    throw new SymphonyApiError(
      403,
      'Licensed clinical role (RN, LPN, NP, PA, MD, DO, RPh) required to override controlled schedules.'
    );
  }
  if (payload.witness_id === clinicianId) {
    throw new SymphonyApiError(
      403,
      'Clinician cannot witness their own controlled schedule override (Segregation of Duties).'
    );
  }
  if (verifier && !verifier.isValidWitness(payload.witness_id, facilityId)) {
    throw new SymphonyApiError(
      403,
      'Witness must be an active clinical staff member assigned to this facility.'
    );
  }
  if (!payload.witness_pin || (verifier && !verifier.verifyPin(payload.witness_id, payload.witness_pin))) {
    throw new SymphonyApiError(
      401,
      'Invalid witness shift PIN. Enter the selected witness’s 6-digit shift PIN (or 123456 in synthetic preview).'
    );
  }
  if (verifier && !verifier.hasFormularyRxcui(payload.medication_rxcui)) {
    throw new SymphonyApiError(
      404,
      `Medication RxCUI ${payload.medication_rxcui} not found in facility formulary.`
    );
  }

  const upperState = payload.state_code.toUpperCase();
  const duplicate = fallbackRegulatoryState.activeOverrides.find(
    (ov) =>
      ov.facility_id === facilityId &&
      ov.medication_rxcui === payload.medication_rxcui &&
      ov.state_code === upperState &&
      ov.is_active
  );
  if (duplicate) {
    throw new SymphonyApiError(
      409,
      `Active override already exists for RxCUI ${payload.medication_rxcui} in ${upperState} at this facility.`
    );
  }

  const nowIso = new Date().toISOString();
  const created: ControlledOverrideRead = {
    id: `ov-${Date.now().toString(36)}`,
    facility_id: facilityId,
    medication_rxcui: payload.medication_rxcui,
    medication_name: payload.medication_name ?? payload.medication_rxcui,
    state_code: upperState,
    default_schedule: payload.default_schedule,
    override_schedule: payload.override_schedule,
    clinical_reason: payload.clinical_reason,
    clinician_id: clinicianId,
    witness_id: payload.witness_id,
    signed_at: nowIso,
    expires_at: payload.expires_at ?? null,
    is_active: true,
    created_at: nowIso,
    updated_at: nowIso,
  };
  fallbackRegulatoryState.activeOverrides.unshift(created);

  return { data: structuredClone(created), source: 'fallback' };
}
