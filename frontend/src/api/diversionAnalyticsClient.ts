import {
  SymphonyApiError,
  type ApiClientContext,
  type ApiResult,
} from './regulatoryClient';
import { isPreviewModeEnabled } from '../utils/previewMode';
import {
  buildFallbackAnomalies,
  buildFallbackSummary,
  buildFallbackTrends,
  fallbackDiversionState,
  isRoleAuthorizedForDiversion,
  type DiversionAlertRead,
  type DiversionAlertReviewRequest,
  type DiversionAlertReviewResponse,
  type DiversionAlertScanRequest,
  type DiversionAlertScanResponse,
  type DiversionAlertsListRead,
  type DiversionAnomaliesRead,
  type DiversionAnomalyFlag,
  type DiversionSummaryRead,
  type DiversionTrendEntry,
  type DiversionTrendsRead,
} from './diversionAnalyticsMockStore';

export type {
  DiversionAlertRead,
  DiversionAlertReviewRequest,
  DiversionAlertReviewResponse,
  DiversionAlertScanRequest,
  DiversionAlertScanResponse,
  DiversionAlertsListRead,
  DiversionAnomaliesRead,
  DiversionAnomalyFlag,
  DiversionSummaryRead,
  DiversionTrendEntry,
  DiversionTrendsRead,
};

export {
  AUTHORIZED_DIVERSION_ROLES,
  isRoleAuthorizedForDiversion,
  type DiversionAlertSeverity,
  type DiversionAlertStatus,
  type DiversionReviewTransition,
} from './diversionAnalyticsMockStore';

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

function validateFallbackAccessAndDays(days: number | null, ctx?: ApiClientContext): void {
  if (ctx && !ctx.actorId) {
    throw new SymphonyApiError(401, 'Authentication required to access diversion analytics.');
  }
  if (ctx?.actorRole && !isRoleAuthorizedForDiversion(ctx.actorRole)) {
    throw new SymphonyApiError(
      403,
      `Role "${ctx.actorRole}" is not authorized for controlled-substance diversion analytics (requires director_nursing, rph, org_admin, or super_admin).`
    );
  }
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) {
    throw new SymphonyApiError(422, 'Lookback window "days" must be an integer between 1 and 365.');
  }
}

function severityForAnomalyType(anomalyType: string): 'medium' | 'high' | 'critical' {
  switch (anomalyType) {
    case 'unresolved_discrepancy':
      return 'critical';
    case 'high_waste_frequency':
    case 'reciprocal_witness_pair':
      return 'high';
    default:
      return 'medium';
  }
}

// ============================================================================
// Step 6 Controlled-Substance Diversion Analytics Endpoints
// ============================================================================

/**
 * GET /api/v1/analytics/diversion-summary?days={days}
 */
export async function fetchDiversionSummary(
  days = 30,
  ctx?: ApiClientContext
): Promise<ApiResult<DiversionSummaryRead>> {
  const qs = `?days=${encodeURIComponent(days)}`;
  const live = await requestLiveJson<DiversionSummaryRead>(
    `/api/v1/analytics/diversion-summary${qs}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  validateFallbackAccessAndDays(days, ctx);
  const facilityId = ctx?.facilityId ?? 'comm-willowbrook';
  return { data: buildFallbackSummary(facilityId, days), source: 'fallback' };
}

/**
 * GET /api/v1/analytics/diversion-trends?days={days}
 */
export async function fetchDiversionTrends(
  days = 30,
  ctx?: ApiClientContext
): Promise<ApiResult<DiversionTrendsRead>> {
  const qs = `?days=${encodeURIComponent(days)}`;
  const live = await requestLiveJson<DiversionTrendsRead>(
    `/api/v1/analytics/diversion-trends${qs}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  validateFallbackAccessAndDays(days, ctx);
  const facilityId = ctx?.facilityId ?? 'comm-willowbrook';
  return { data: buildFallbackTrends(facilityId, days), source: 'fallback' };
}

/**
 * GET /api/v1/analytics/diversion-anomalies?days={days}
 */
export async function fetchDiversionAnomalies(
  days = 30,
  ctx?: ApiClientContext
): Promise<ApiResult<DiversionAnomaliesRead>> {
  const qs = `?days=${encodeURIComponent(days)}`;
  const live = await requestLiveJson<DiversionAnomaliesRead>(
    `/api/v1/analytics/diversion-anomalies${qs}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  validateFallbackAccessAndDays(days, ctx);
  const facilityId = ctx?.facilityId ?? 'comm-willowbrook';
  return { data: buildFallbackAnomalies(facilityId, days), source: 'fallback' };
}

/**
 * POST /api/v1/analytics/diversion-alerts/scan
 */
export async function scanDiversionAlerts(
  payload: DiversionAlertScanRequest,
  ctx?: ApiClientContext
): Promise<ApiResult<DiversionAlertScanResponse>> {
  const live = await requestLiveJson<DiversionAlertScanResponse>(
    '/api/v1/analytics/diversion-alerts/scan',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  validateFallbackAccessAndDays(payload.days, ctx);
  const facilityId = ctx?.facilityId ?? 'comm-willowbrook';
  const anomalies = buildFallbackAnomalies(facilityId, payload.days);
  const nowIso = new Date().toISOString();

  let alertsCreated = 0;
  let alertsSkippedDuplicate = 0;

  for (const flag of anomalies.flags) {
    const duplicate = fallbackDiversionState.alerts.find(
      (a) =>
        a.alert_type === flag.anomaly_type &&
        (a.subject_clinician_id ?? null) === (flag.clinician_id ?? null) &&
        (a.medication_rxcui ?? null) === (flag.medication_rxcui ?? null) &&
        (a.status === 'open' || a.status === 'investigating')
    );

    if (duplicate) {
      alertsSkippedDuplicate += 1;
      continue;
    }

    const newAlert: DiversionAlertRead = {
      id: `div-alert-${Date.now().toString(36)}-${alertsCreated + 1}`,
      facility_id: facilityId,
      alert_type: flag.anomaly_type,
      severity: severityForAnomalyType(flag.anomaly_type),
      subject_clinician_id: flag.clinician_id ?? null,
      medication_rxcui: flag.medication_rxcui ?? null,
      metric_payload_jsonb: {
        description: flag.description,
        metric_value: flag.metric_value,
        threshold: flag.threshold,
        medication_name: flag.medication_name ?? null,
        clinician_name: flag.clinician_name ?? null,
        evidence: flag.evidence,
      },
      status: 'open',
      reviewed_by: null,
      reviewed_at: null,
      review_notes: null,
      created_at: nowIso,
      updated_at: nowIso,
    };
    fallbackDiversionState.alerts.unshift(newAlert);
    alertsCreated += 1;
  }

  return {
    data: {
      facility_id: facilityId,
      days: payload.days,
      alerts_created: alertsCreated,
      alerts_skipped_duplicate: alertsSkippedDuplicate,
    },
    source: 'fallback',
  };
}

/**
 * GET /api/v1/analytics/diversion-alerts
 */
export async function fetchDiversionAlerts(
  params?: { status?: string | null; severity?: string | null },
  ctx?: ApiClientContext
): Promise<ApiResult<DiversionAlertsListRead>> {
  const sp = new URLSearchParams();
  if (params?.status) sp.set('status', params.status);
  if (params?.severity) sp.set('severity', params.severity);
  const qs = sp.toString() ? `?${sp.toString()}` : '';

  const live = await requestLiveJson<DiversionAlertsListRead>(
    `/api/v1/analytics/diversion-alerts${qs}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  validateFallbackAccessAndDays(null, ctx);
  const facilityId = ctx?.facilityId ?? 'comm-willowbrook';
  let rows = fallbackDiversionState.alerts;
  if (params?.status) {
    rows = rows.filter((a) => a.status === params.status);
  }
  if (params?.severity) {
    rows = rows.filter((a) => a.severity === params.severity);
  }

  return {
    data: {
      facility_id: facilityId,
      alerts: rows.map((a) => structuredClone(a)),
    },
    source: 'fallback',
  };
}

/**
 * PATCH /api/v1/analytics/diversion-alerts/{alert_id}/review
 */
export async function reviewDiversionAlert(
  alertId: string,
  payload: DiversionAlertReviewRequest,
  ctx?: ApiClientContext
): Promise<ApiResult<DiversionAlertReviewResponse>> {
  const live = await requestLiveJson<DiversionAlertReviewResponse>(
    `/api/v1/analytics/diversion-alerts/${encodeURIComponent(alertId)}/review`,
    { method: 'PATCH', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  validateFallbackAccessAndDays(null, ctx);

  const validStatuses = new Set(['investigating', 'dismissed', 'escalated_dea']);
  if (!validStatuses.has(payload.status)) {
    throw new SymphonyApiError(
      400,
      'Invalid status. Must be one of: dismissed, escalated_dea, investigating.'
    );
  }

  const target = fallbackDiversionState.alerts.find((a) => a.id === alertId);
  if (!target) {
    throw new SymphonyApiError(404, 'Diversion alert not found.');
  }

  const reviewedBy = ctx?.actorId ?? 'STAFF-001';
  const nowIso = new Date().toISOString();

  target.status = payload.status;
  target.reviewed_by = reviewedBy;
  target.reviewed_at = nowIso;
  target.review_notes = payload.review_notes ?? null;
  target.updated_at = nowIso;

  return {
    data: {
      alert_id: target.id,
      status: target.status,
      reviewed_by: reviewedBy,
      reviewed_at: nowIso,
      review_notes: target.review_notes ?? null,
    },
    source: 'fallback',
  };
}
