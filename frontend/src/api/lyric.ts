import { SymphonyApiError, type ApiClientContext, type ApiResult } from './regulatoryClient';
import { isPreviewModeEnabled } from '../utils/previewMode';

// ============================================================================
// Step 8E-A: Conversational Mode-Aware Lyric Co-Pilot API
// Mirrors backend/app/api/v1/lyric.py
// ============================================================================

export interface LyricLiveCensusCounts {
  total_units: number;
  occupied_units: number;
  available_units: number;
  maintenance_units?: number;
  isolation_units?: number;
  occupied_residents?: number;
  loa_residents?: number;
  occupancy_pct: number;
}

export interface LyricStagingQueueItem {
  id: string;
  intent_type: string;
  source_channel?: string | null;
  confidence?: number | null;
  status: string;
  created_at?: string | null;
  clinician_role?: string | null;
}

export interface LyricClinicalHold {
  id: string;
  intent_type: string;
  payload?: Record<string, unknown>;
  created_at?: string | null;
}

export interface LyricMakeReadyCounts {
  ready: number;
  cleaning: number;
  maintenance_turn: number;
  inspection_pending: number;
}

export interface LyricMaintenanceTicket {
  id: string;
  intent_type: string;
  payload?: Record<string, unknown>;
  confidence?: number | null;
  created_at?: string | null;
}

export interface LyricContextRead {
  mode: 'clinical' | 'residential' | string;
  facility_id?: string | null;
  facility_name?: string | null;
  clinical_enabled: boolean;
  // Clinical mode fields
  live_census_counts?: LyricLiveCensusCounts | null;
  staging_queue_items?: LyricStagingQueueItem[] | null;
  clinical_holds?: LyricClinicalHold[] | null;
  // Residential mode fields
  unit_occupancy?: LyricLiveCensusCounts | null;
  make_ready_turn_counts?: LyricMakeReadyCounts | null;
  maintenance_tickets?: LyricMaintenanceTicket[] | null;
  // Effective AI governance state
  ai_enabled?: boolean;
  offline_mode?: boolean;
  ai_provider?: string;
  ai_model?: string | null;
}

export interface LyricMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface LyricChatRequest {
  messages: LyricMessage[];
  facility_id?: string | null;
  intent?: string | null;
}

export interface ParsedOrderSlidingTier {
  bg_low: number;
  bg_high: number;
  dose_units: number;
}

export interface ParsedOrderPart {
  part_number?: number;
  tq1_sequence?: number;
  part_label?: string | null;
  part_type?: string | null;
  medication?: string | null;
  strength?: string | null;
  dosage?: string | null;
  dose?: string | null;
  route?: string | null;
  frequency?: string | null;
  schedules?: string[];
  scheduled_times?: string[];
  weekly_weekdays?: string[] | null;
  sliding_scale?: ParsedOrderSlidingTier[] | null;
  part_instructions?: string | null;
  prn_indication?: string | null;
  prn_max_doses_per_day?: number | null;
  prn_min_interval_minutes?: number | null;
  prn_repeat_hold_rules?: string | null;
  max_24h_dose_amount?: number | null;
  max_24h_dose_unit?: string | null;
  hold_rules?: Array<{metric?: string; operator?: string; threshold?: number; free_text?: string}> | null;
  start_date?: string | null;
  end_date?: string | null;
}

export interface ParsedOrder {
  medication?: string | null;
  strength?: string | null;
  dosage?: string | null;
  route?: string | null;
  frequency?: string | null;
  schedules: string[];
  sliding_scale?: ParsedOrderSlidingTier[] | null;
  sliding_scale_ranges?: Array<{ min_bg?: number; max_bg?: number; dose_units?: number; action?: string }> | null;
  instructions?: string | null;
  parts?: ParsedOrderPart[] | null;
  prn_repeat_hold_rules?: string | null;
  requires_clinician_signoff: boolean;
  provider_used?: string | null;
  fallback_reason?: string | null;
  hitl_confidence_threshold?: number | null;
}

export interface LyricChatRead {
  mode: 'clinical' | 'residential' | string;
  reply: string;
  tokenized_prompt: string;
  parsed_order?: ParsedOrder | null;
  suggested_followups: string[];
  model_route: string;
  privacy_tier: string;
  ai_enabled?: boolean;
  deterministic?: boolean;
  offline_mode?: boolean;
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

async function requestLyricJson<T>(
  path: string,
  init: RequestInit,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>,
  signal?: AbortSignal
): Promise<T> {
  const base = ctx?.baseUrl ?? DEFAULT_BASE_URL;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    ...(ctx?.authToken ? { Authorization: `Bearer ${ctx.authToken}` } : {}),
  };

  let res: Response;
  const timeoutCtrl = new AbortController();
  const timer = window.setTimeout(() => timeoutCtrl.abort(), 75000);
  const onExternalAbort = () => timeoutCtrl.abort();
  if (signal) {
    if (signal.aborted) timeoutCtrl.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    res = await fetch(`${base}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
      signal: timeoutCtrl.signal,
    });
  } catch (err) {
    // Let AbortError pass through so callers can distinguish cancellation from network failure.
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new SymphonyApiError(
      0,
      err instanceof Error ? err.message : 'Backend API unreachable.',
      'NETWORK'
    );
  } finally {
    window.clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }

  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new SymphonyApiError(res.status, detail);
  }

  return (await res.json()) as T;
}

function isNetworkOrNoAuth(err: unknown, ctx?: ApiClientContext): boolean {
  if (!isPreviewModeEnabled()) return false;
  if (!ctx?.authToken) return true;
  if (err instanceof SymphonyApiError) {
    return err.code === 'NETWORK' || err.status === 404;
  }
  return false;
}

export function maskFallbackPrompt(raw: string): string {
  return raw
    .replace(/\bSYNTH-\d{4}\b/gi, '[RESIDENT_A]')
    .replace(/\bRS-\d{4}\b/gi, '[TENANT_A]')
    .replace(/\b(?:Unit|Room|Apt|AL|MC|SNF)[-\s#]?[A-Z0-9-]{2,6}\b/gi, '[UNIT_1]');
}

function parseFallbackSig(text: string): ParsedOrder | null {
  const lower = text.toLowerCase();
  if (
    !lower.includes('sig') &&
    !lower.includes('sliding') &&
    !lower.includes('insulin') &&
    !lower.includes('mg') &&
    !lower.includes('units') &&
    !lower.includes('medication') &&
    !lower.includes('titration') &&
    !lower.includes('days')
  ) {
    return null;
  }

  // Multi-step titration pattern (e.g. "30 mg daily days 1-5, 20 mg daily days 6-10, 10 mg daily days 11-15")
  const titrationMatches = Array.from(
    text.matchAll(/(\d+(?:\.\d+)?\s*(?:mg|mcg|tablet|tablets))\s*(?:daily|bid|po)?\s*days?\s*(\d+)\s*[-–to]+\s*(\d+)/gi)
  );
  if (titrationMatches.length >= 2) {
    const medMatchTit = text.match(/\b(Prednisone|Methylprednisolone|Gabapentin|[A-Z][a-z]{3,})\b/);
    const today = Date.now();
    const parts: ParsedOrderPart[] = titrationMatches.map((m, idx) => {
      const startDay = Math.max(1, Number(m[2]) || idx * 5 + 1);
      const endDay = Math.max(startDay, Number(m[3]) || startDay + 4);
      const startDate = new Date(today + (startDay - 1) * 86_400_000).toISOString().slice(0, 10);
      const endDate = new Date(today + (endDay - 1) * 86_400_000).toISOString().slice(0, 10);
      return {
        part_number: idx + 1,
        tq1_sequence: idx + 1,
        part_label: `Step ${idx + 1} · Days ${startDay}-${endDay}`,
        part_type: 'titration',
        dose: m[1].trim(),
        frequency: 'daily',
        schedules: ['08:00'],
        part_instructions: `Take ${m[1].trim()} by mouth daily (Days ${startDay}–${endDay}).`,
        start_date: startDate,
        end_date: endDate,
      };
    });
    return {
      medication: medMatchTit ? medMatchTit[1] : 'Prednisone',
      strength: '10 mg',
      dosage: parts[0].dose ?? '1 tablet',
      route: 'PO',
      frequency: 'daily',
      schedules: ['08:00'],
      parts,
      requires_clinician_signoff: true,
    };
  }

  // Multi-part routine + PRN pattern (split on " and " or ". ")
  if ((lower.includes(' and ') || lower.includes('prn')) && (lower.includes('daily') || lower.includes('twice') || lower.includes('bid')) && lower.includes('prn')) {
    const medMatchMulti = text.match(/([A-Za-z][A-Za-z0-9-]+)\s+(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml)\b/i);
    const medName = medMatchMulti ? medMatchMulti[1] : 'Tramadol HCl';
    const strengthStr = medMatchMulti ? `${medMatchMulti[2]} ${medMatchMulti[3]}` : '50 mg';
    const isBid = lower.includes('twice') || lower.includes('bid');
    return {
      medication: medName,
      strength: strengthStr,
      dosage: '1 tablet',
      route: 'PO',
      frequency: isBid ? 'twice daily' : 'daily',
      schedules: isBid ? ['08:00', '20:00'] : ['08:00'],
      parts: [
        {
          part_number: 1,
          tq1_sequence: 1,
          part_label: 'TQ1-1 Routine',
          part_type: 'scheduled',
          dose: strengthStr,
          frequency: isBid ? 'twice daily' : 'daily',
          schedules: isBid ? ['08:00', '20:00'] : ['08:00'],
          part_instructions: `Take 1 tablet (${strengthStr}) by mouth ${isBid ? 'twice daily at 08:00 and 20:00' : 'once daily at 08:00'}.`,
        },
        {
          part_number: 2,
          tq1_sequence: 2,
          part_label: 'TQ1-2 PRN',
          part_type: 'prn',
          dose: strengthStr,
          frequency: 'every 6 hours as needed',
          schedules: [],
          prn_indication: 'Breakthrough pain',
          part_instructions: `Take 1 tablet (${strengthStr}) by mouth every 6 hours as needed for breakthrough pain.`,
        },
      ],
      requires_clinician_signoff: true,
    };
  }

  const isSliding = lower.includes('sliding') || lower.includes('insulin');
  if (isSliding) {
    return {
      medication: 'Insulin Lispro (Humalog)',
      strength: '100 units/mL',
      dosage: 'Per Blood Glucose Tier',
      route: 'SUBQ',
      frequency: 'AC & HS (Before Meals & Bedtime)',
      schedules: ['07:30', '11:30', '17:00', '21:00'],
      sliding_scale: [
        { bg_low: 150, bg_high: 200, dose_units: 2 },
        { bg_low: 201, bg_high: 250, dose_units: 4 },
        { bg_low: 251, bg_high: 300, dose_units: 6 },
        { bg_low: 301, bg_high: 350, dose_units: 8 },
      ],
      requires_clinician_signoff: true,
    };
  }

  const medMatch = text.match(/([A-Za-z][A-Za-z0-9-]+)\s+(\d+(?:\.\d+)?)\s*(mg|mcg|g|ml|units?)\b/i);
  if (medMatch) {
    return {
      medication: medMatch[1],
      strength: `${medMatch[2]}${medMatch[3]}`,
      dosage: `${medMatch[2]}${medMatch[3]}`,
      route: /\bsubq\b/i.test(text) ? 'SUBQ' : /\bim\b/i.test(text) ? 'IM' : 'PO',
      frequency: /\bbid|twice\b/i.test(text) ? 'twice daily' : 'daily',
      schedules: /\bbid|twice\b/i.test(text) ? ['08:00', '20:00'] : ['08:00'],
      sliding_scale: null,
      requires_clinician_signoff: true,
    };
  }

  return null;
}

export async function fetchLyricContext(
  facilityId: string | null | undefined,
  ctx?: ApiClientContext,
  fallbackMeta?: { clinicalEnabled: boolean; facilityName: string }
): Promise<ApiResult<LyricContextRead>> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  try {
    const data = await requestLyricJson<LyricContextRead>(
      `/api/v1/lyric/context${qs}`,
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isNetworkOrNoAuth(err, ctx)) {
      const clinical = fallbackMeta?.clinicalEnabled ?? true;
      const facName = fallbackMeta?.facilityName ?? (clinical ? 'Willowbrook Community' : 'Riverstone Flats');
      const fallback: LyricContextRead = clinical
        ? {
            mode: 'clinical',
            facility_id: facilityId ?? null,
            facility_name: facName,
            clinical_enabled: true,
            live_census_counts: {
              total_units: 8,
              occupied_units: 5,
              available_units: 2,
              maintenance_units: 1,
              isolation_units: 1,
              occupied_residents: 5,
              loa_residents: 0,
              occupancy_pct: 62.5,
            },
            staging_queue_items: [
              {
                id: 'STG-001',
                intent_type: 'vision-ocr',
                source_channel: 'pharmacy_ocr',
                confidence: 0.96,
                status: 'pending_clinical_review',
                clinician_role: 'RN',
              },
            ],
            clinical_holds: [
              {
                id: 'HOLD-001',
                intent_type: 'vitals_hold',
                payload: { resident: 'SYNTH-0001', rule: 'SBP < 100 mmHg' },
              },
            ],
          }
        : {
            mode: 'residential',
            facility_id: facilityId ?? null,
            facility_name: facName,
            clinical_enabled: false,
            unit_occupancy: {
              total_units: 6,
              occupied_units: 4,
              available_units: 1,
              maintenance_units: 1,
              occupancy_pct: 66.7,
            },
            make_ready_turn_counts: {
              ready: 5,
              cleaning: 0,
              maintenance_turn: 1,
              inspection_pending: 0,
            },
            maintenance_tickets: [],
          };
      return { data: fallback, source: 'fallback' };
    }
    throw err;
  }
}

export async function sendLyricChat(
  payload: LyricChatRequest,
  ctx?: ApiClientContext,
  fallbackMeta?: { clinicalEnabled: boolean; facilityName: string }
): Promise<ApiResult<LyricChatRead>> {
  try {
    const data = await requestLyricJson<LyricChatRead>(
      '/api/v1/lyric/chat',
      { method: 'POST', body: JSON.stringify(payload) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isNetworkOrNoAuth(err, ctx)) {
      const clinical = fallbackMeta?.clinicalEnabled ?? true;
      const latest =
        [...payload.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const tokenized = maskFallbackPrompt(latest);
      const parsed = clinical ? parseFallbackSig(latest) : null;
      const facName = fallbackMeta?.facilityName ?? (clinical ? 'Willowbrook Community' : 'Riverstone Flats');

      let reply: string;
      if (clinical) {
        reply = parsed
          ? `I parsed that medication instruction for ${facName} into a structured schedule preview below. No active clinical orders were modified — licensed clinician sign-off is required before promotion.`
          : `Live clinical overview for ${facName}: census and pending core_ai.staging_queue items are synced through the HIPAA/SOX Privacy Airlock. Would you like me to parse a complex Sig or review active shift holds?`;
      } else {
        reply = latest.toLowerCase().includes('renewal')
          ? `Here is a concise renewal notice draft for ${facName}:\n\n"Dear Resident, Your lease renewal window for [UNIT_1] is now open. Please review your upcoming 12-month renewal options at the leasing office or reply with your preferred term."`
          : `Operations summary for ${facName}: occupancy, available units, make-ready turns, and open maintenance tickets are synchronized. Which unit turn or vacancy report should we review next?`;
      }

      return {
        data: {
          mode: clinical ? 'clinical' : 'residential',
          reply,
          tokenized_prompt: tokenized,
          parsed_order: parsed,
          suggested_followups: clinical
            ? [
                'Parse complex / sliding-scale Sig',
                'Summarize shift holds & census',
                'Review pending OCR orders',
              ]
            : [
                'Which units need make-ready turns?',
                'Summarize occupancy & vacancies',
                'Draft tenant renewal notice',
              ],
          model_route: 'lyric-local',
          privacy_tier: 'hipaa_sox_airlock',
        },
        source: 'fallback',
      };
    }
    throw err;
  }
}

export async function askLyric(
  payload: { question: string; facility_id?: string; screen_context?: string },
  ctx?: ApiClientContext,
  signal?: AbortSignal
): Promise<{
  data: {
    answer: string;
    provider_used: string;
    fallback: boolean;
    fallback_reason?: string | null;
    ai_enabled?: boolean;
    offline_mode?: boolean;
  };
  source: 'live' | 'fallback';
}> {
  try {
    const data = await requestLyricJson<{
      answer: string;
      provider_used: string;
      fallback: boolean;
      fallback_reason?: string | null;
      ai_enabled?: boolean;
      offline_mode?: boolean;
    }>(
      '/api/v1/lyric/ask',
      { method: 'POST', body: JSON.stringify(payload) },
      ctx,
      signal
    );
    return { data, source: 'live' };
  } catch (err) {
    // Re-throw AbortError so callers can distinguish cancellation/timeout from other failures.
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    // Surface the real provider error instead of a generic dead-end message,
    // while still never dead-ending on "Unable to reach Lyric".
    if (!isPreviewModeEnabled()) throw err;
    const detail =
      err instanceof SymphonyApiError
        ? err.detail
        : err instanceof Error
          ? err.message
          : typeof err === 'string'
            ? err
            : String(err ?? '');
    return {
      data: {
        answer:
          "I'm unable to reach the AI provider right now." +
          (detail ? ` Reason: ${detail}` : '') +
          ' Please try again later or contact your administrator.',
        provider_used: 'local',
        fallback: true,
      },
      source: 'fallback',
    };
  }
}

export interface OrgAISettingsRead {
  id?: string | null;
  org_id: string;
  facility_id?: string | null;
  source?: 'org_default' | 'facility_override' | 'platform_default' | string;
  effective_scope?: 'org_default' | 'facility_override' | 'platform_default' | string;
  platform_default_inherited?: boolean;
  is_corporation?: boolean;
  org_type?: string;
  clinical_enabled?: boolean;
  resident_scoped_only?: boolean;
  provider: string;
  model: string;
  base_url?: string | null;
  has_api_key: boolean;
  api_key_masked?: string | null;
  is_enabled: boolean;
  allow_facility_ai_override?: boolean;
  override_facility_ids?: string[];
  facility_override_allowed?: boolean;
  is_child_community?: boolean;
  parent_corp_name?: string | null;
  baa_verified?: boolean;
  baa_confirmed?: boolean;
  zdr_confirmed?: boolean;
  allowed_region?: string | null;
  feature_toggles?: Record<string, boolean>;
  compliance_trust_tier: string;
  reasoning_effort: string;
  hitl_confidence_threshold: number;
  intent_routing: Record<string, { provider?: string; model?: string }>;
  system1_provider?: string | null;
  system1_model?: string | null;
  system2_provider?: string | null;
  system2_model?: string | null;
  routing_escalation_threshold?: number;
  ai_deployment_mode?: 'managed_baa' | 'enterprise_byo_ai' | string;
  hipaa_strict_mode?: boolean;
  phi_minimization_enabled?: boolean;
  zdr_attestation_confirmed?: boolean;
  baa_provider_attestations?: Record<
    string,
    {
      baa_signed?: boolean;
      zdr_enabled?: boolean;
      region?: string | null;
      attested_at?: string | null;
      attested_by_user_id?: string | null;
    }
  >;
  allow_synthetic_sandbox_keys?: boolean;
  // Baton D — Progressive disclosure / dormant enterprise flags (Migration 049).
  advanced_governance_enabled?: boolean;
  enable_mcp_console?: boolean;
  enable_skill_certifications?: boolean;
  // Computed read-only: honest AI degradation signal. Never exposes key material.
  has_live_llm_key?: boolean;
  can_edit_credentials?: boolean;
  can_edit_corp_defaults?: boolean;
  updated_by?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
}

export interface OrgAISettingsUpdate {
  provider?: string;
  model?: string | null;
  base_url?: string | null;
  api_key?: string | null;
  is_enabled?: boolean;
  allow_facility_ai_override?: boolean;
  override_facility_ids?: string[];
  baa_verified?: boolean;
  allowed_region?: string | null;
  feature_toggles?: Record<string, boolean>;
  compliance_trust_tier?: string;
  reasoning_effort?: string;
  hitl_confidence_threshold?: number;
  intent_routing?: Record<string, { provider?: string; model?: string }>;
  system1_provider?: string | null;
  system1_model?: string | null;
  system2_provider?: string | null;
  system2_model?: string | null;
  routing_escalation_threshold?: number;
  ai_deployment_mode?: 'managed_baa' | 'enterprise_byo_ai' | string;
  hipaa_strict_mode?: boolean;
  phi_minimization_enabled?: boolean;
  zdr_attestation_confirmed?: boolean;
  baa_provider_attestations?: Record<
    string,
    {
      baa_signed?: boolean;
      zdr_enabled?: boolean;
      region?: string | null;
      attested_at?: string | null;
      attested_by_user_id?: string | null;
    }
  >;
  allow_synthetic_sandbox_keys?: boolean;
  // Baton D — Progressive disclosure / dormant enterprise flags (Migration 049).
  advanced_governance_enabled?: boolean;
  enable_mcp_console?: boolean;
  enable_skill_certifications?: boolean;
}

export interface AIUsageRowRead {
  facility_id?: string | null;
  fac_code?: string | null;
  facility_name?: string | null;
  model: string;
  feature_key: string;
  call_count: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
}

export interface AIUsageSummaryRead {
  org_id: string;
  scoped_facility_id?: string | null;
  days: number;
  total_calls: number;
  total_tokens: number;
  total_estimated_cost_usd: number;
  rows: AIUsageRowRead[];
}

export interface AITestRequest {
  provider: string;
  model?: string | null;
  base_url?: string | null;
  api_key?: string | null;
}

export interface AITestResponse {
  success: boolean;
  latency_ms?: number | null;
  error?: string | null;
  provider: string;
}

export async function fetchAISettings(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>,
  facilityId?: string | null
): Promise<{ data: OrgAISettingsRead; source: 'live' | 'fallback' }> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  const live = await requestLyricJson<OrgAISettingsRead>(
    `/api/v1/settings/ai${qs}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };
  if (!isPreviewModeEnabled()) {
    throw new SymphonyApiError(0, 'Backend API unreachable.', 'NETWORK');
  }
  return {
    data: {
      id: '',
      org_id: ctx?.baseUrl ?? '',
      source: 'org_default',
      is_corporation: true,
      allow_facility_ai_override: false,
      baa_verified: false,
      allowed_region: null,
      feature_toggles: {
        lyric_staging: true,
        voice_scribing: true,
        ai_reports: true,
        emar_copilot: true,
      },
      provider: 'local',
      model: '',
      base_url: null,
      has_api_key: false,
      api_key_masked: null,
      is_enabled: false,
      compliance_trust_tier: 'tier_c_standard',
      reasoning_effort: 'medium',
      hitl_confidence_threshold: 0.85,
      intent_routing: {},
    },
    source: 'fallback',
  };
}

export async function updateAIOrgDefaults(
  payload: OrgAISettingsUpdate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<{ data: OrgAISettingsRead; source: 'live' | 'fallback' }> {
  const live = await requestLyricJson<OrgAISettingsRead>(
    '/api/v1/settings/ai/org-defaults',
    { method: 'PUT', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };
  throw new SymphonyApiError(500, 'Corporate AI settings update failed.');
}

export async function updateAIFacilityOverride(
  payload: OrgAISettingsUpdate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>,
  facilityId?: string | null
): Promise<{ data: OrgAISettingsRead; source: 'live' | 'fallback' }> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  const live = await requestLyricJson<OrgAISettingsRead>(
    `/api/v1/settings/ai/facility-override${qs}`,
    { method: 'PUT', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };
  throw new SymphonyApiError(500, 'Facility AI settings update failed.');
}

export async function deleteAIFacilityOverride(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>,
  facilityId?: string | null
): Promise<{ data: OrgAISettingsRead; source: 'live' | 'fallback' }> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  const live = await requestLyricJson<OrgAISettingsRead>(
    `/api/v1/settings/ai/facility-override${qs}`,
    { method: 'DELETE' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };
  throw new SymphonyApiError(500, 'Revert to Corporate AI defaults failed.');
}

export async function fetchAIUsageAttribution(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>,
  days = 30,
  facilityId?: string | null
): Promise<{ data: AIUsageSummaryRead; source: 'live' | 'fallback' }> {
  const params = new URLSearchParams({ days: String(days) });
  if (facilityId) params.set('facility_id', facilityId);
  const live = await requestLyricJson<AIUsageSummaryRead>(
    `/api/v1/settings/ai/usage?${params.toString()}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };
  if (!isPreviewModeEnabled()) {
    throw new SymphonyApiError(0, 'Backend API unreachable.', 'NETWORK');
  }
  return {
    data: {
      org_id: '',
      scoped_facility_id: facilityId ?? null,
      days,
      total_calls: 0,
      total_tokens: 0,
      total_estimated_cost_usd: 0,
      rows: [],
    },
    source: 'fallback',
  };
}

export async function updateAISettings(
  payload: OrgAISettingsUpdate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<{ data: OrgAISettingsRead; source: 'live' | 'fallback' }> {
  const live = await requestLyricJson<OrgAISettingsRead>(
    '/api/v1/settings/ai',
    { method: 'PUT', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };
  throw new SymphonyApiError(500, 'AI settings update failed (offline mode unsupported).');
}

export async function testAISettingsConnection(
  payload: AITestRequest,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<{ data: AITestResponse; source: 'live' | 'fallback' }> {
  const live = await requestLyricJson<AITestResponse>(
    '/api/v1/settings/ai/test',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };
  if (!isPreviewModeEnabled()) {
    throw new SymphonyApiError(0, 'Backend API unreachable.', 'NETWORK');
  }
  return {
    data: {
      success: false,
      latency_ms: null,
      error: 'Live API unreachable',
      provider: payload.provider,
    },
    source: 'fallback',
  };
}

// ---------------------------------------------------------------------------
// Structured order parsing — hits /api/v1/lyric/parse-order which resolves
// org-scoped LyricLLMClient (org_ai_settings DB -> .env -> local regex fallback)
// ---------------------------------------------------------------------------

export interface ParseOrderRequest {
  instruction: string;
  use_llm?: boolean;
  screen_context?: string;
}

export interface ParseOrderPartOut {
  part_number: number;
  part_type: string;
  part_label: string;
  medication?: string | null;
  strength?: string | null;
  dosage?: string | null;
  route?: string | null;
  frequency?: string | null;
  schedules: string[];
  weekly_weekdays?: string[] | null;
  prn_max_doses_per_day?: number | null;
  prn_min_interval_minutes?: number | null;
  prn_repeat_hold_rules?: string | null;
  max_24h_dose_amount?: number | null;
  max_24h_dose_unit?: string | null;
  hold_rules?: Array<{metric?: string; operator?: string; threshold?: number; free_text?: string}> | null;
  sliding_scale?: any[] | null;
  part_instructions?: string | null;
  start_date?: string | null;
  end_date?: string | null;
}

export interface ParseOrderResponse {
  medication?: string | null;
  strength?: string | null;
  dosage?: string | null;
  route?: string | null;
  frequency?: string | null;
  schedules: string[];
  weekly_weekdays?: boolean[] | null;
  sliding_scale?: any[] | null;
  sliding_scale_ranges?: Array<{ min_bg?: number; max_bg?: number; dose_units?: number; action?: string }> | null;
  instructions?: string | null;
  parts: ParseOrderPartOut[];
  prn_repeat_hold_rules?: string | null;
  requires_clinician_signoff: boolean;
  provider_used: string;
  raw_response?: string | null;
  fallback_reason?: string | null;
  hitl_confidence_threshold?: number | null;
  multi_medication?: boolean;
  vitals_hold_rules?: Array<{metric: string; operator: string; threshold: number}> | null;
  hold_match?: 'any' | 'all';
  require_vitals?: Array<{metric: string; indication: string}> | null;
}

export async function parseOrder(
  payload: ParseOrderRequest,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<{ data: ParseOrderResponse; source: 'live' | 'fallback' }> {
  const live = await requestLyricJson<ParseOrderResponse>(
    '/api/v1/lyric/parse-order',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };
  if (!isPreviewModeEnabled()) {
    throw new SymphonyApiError(0, 'Backend API unreachable.', 'NETWORK');
  }
  return {
    data: {
      medication: null,
      strength: null,
      dosage: null,
      route: null,
      frequency: null,
      schedules: [],
      sliding_scale: null,
      parts: [],
      prn_repeat_hold_rules: null,
      requires_clinician_signoff: false,
      provider_used: 'local',
      raw_response: null,
      fallback_reason: 'Live API unreachable — regex fallback only',
    },
    source: 'fallback',
  };
}
