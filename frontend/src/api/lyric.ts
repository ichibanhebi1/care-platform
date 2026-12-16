import { SymphonyApiError, type ApiClientContext, type ApiResult } from './regulatoryClient';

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
  sliding_scale?: ParsedOrderSlidingTier[] | null;
  part_instructions?: string | null;
  prn_indication?: string | null;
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
  parts?: ParsedOrderPart[] | null;
  requires_clinician_signoff: boolean;
}

export interface LyricChatRead {
  mode: 'clinical' | 'residential' | string;
  reply: string;
  tokenized_prompt: string;
  parsed_order?: ParsedOrder | null;
  suggested_followups: string[];
  model_route: string;
  privacy_tier: string;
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

function isNetworkOrNoAuth(err: unknown, ctx?: ApiClientContext): boolean {
  if (!ctx?.authToken) return true;
  if (err instanceof SymphonyApiError) {
    return err.code === 'NETWORK' || err.status === 404;
  }
  return false;
}

function maskFallbackPrompt(raw: string): string {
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
