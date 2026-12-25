import { SymphonyApiError, type ApiClientContext, type ApiResult } from './regulatoryClient';
import { safeRandomUUID } from '../utils/uuid';
import { isPreviewModeEnabled } from '../utils/previewMode';

// ============================================================================
// Step 10A/10B: eMAR Pass, Receive Meds HL7 Intake Queue, PID-3 Resident Linking,
// and Manual / Sliding-Scale Order Entry
// Mirrors backend/app/schemas/emar.py & backend/app/api/v1/emar.py
// ============================================================================

export type EmarOrderType = 'scheduled' | 'prn' | 'sliding_scale';
export type EmarPartType = 'scheduled' | 'prn' | 'titration' | 'sliding_scale';
export type EmarPartStatus = 'active' | 'upcoming' | 'completed' | 'held' | 'discontinued';
export type EmarAdminStatus = 'given' | 'held' | 'refused' | 'missed';
export type InboundOrderStatus = 'unmatched' | 'pending_review' | 'accepted' | 'rejected';
export type EmarShiftWindow =
  | 'due_now'
  | 'overdue'
  | 'am'
  | 'midday'
  | 'pm'
  | 'hs'
  | 'prn'
  | 'all';

export interface FetchEmarBoardParams {
  facility_id: string;
  resident_id?: string | null;
  wing_id?: string | null;
  med_cart?: string | null;
  med_cart_id?: string | null;
  station_id?: string | null;
  shift_window?: EmarShiftWindow | string | null;
  local_hour?: number | null;
}

export interface MedicationOrderPartCreate {
  part_number: number;
  tq1_sequence: number;
  part_label: string;
  part_type: EmarPartType | string;
  dose: string;
  frequency: string;
  scheduled_times: string[];
  part_instructions: string;
  prn_indication?: string | null;
  hold_rules?: Array<{free_text?: string; metric?: string; operator?: string; threshold?: number}> | null;
  max_24h_dose_amount?: number | null;
  max_24h_dose_unit?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  status?: EmarPartStatus | string;
}

export interface MedicationOrderPartRead extends MedicationOrderPartCreate {
  id: string;
  org_id: string;
  facility_id: string;
  order_id: string;
  status: EmarPartStatus | string;
  created_at: string;
  updated_at: string;
  last_administration?: MedAdministrationRead | null;
  due_bucket?: string | null;
  weekly_weekdays?: string[] | null;
  min_interval_minutes?: number | null;
  max_doses_per_24h?: number | null;
  timing_mode?: 'standard' | 'liberal' | 'strict_time_critical';
  liberal_window_before_min?: number | null;
  liberal_window_after_min?: number | null;
  prn_max_frequency?: string | null;
  prn_reason_for_admin?: string | null;
  template_id?: string | null;
  last_given_at?: string | null;
  last_given_by?: string | null;
  next_eligible_at?: string | null;
  cooldown_total_seconds?: number;
  cooldown_remaining_seconds?: number;
  cooldown_active?: boolean;
  doses_given_24h?: number;
  cooldown_reason?: 'min_interval' | 'max_24h_reached' | string | null;
}

export interface VitalsHoldRuleCriterion {
  metric: 'sbp' | 'dbp' | 'hr' | 'bg' | string;
  operator: '<' | '>' | '<=' | '>=' | '==' | string;
  threshold: number;
}

export interface VitalsHoldRule {
  match: 'any' | 'all';
  rules: VitalsHoldRuleCriterion[];
}

export interface SlidingScaleTier {
  bg_low: number;
  bg_high: number;
  dose_units: number;
}

export interface VitalsSnapshot {
  sbp?: number;
  dbp?: number;
  hr?: number;
  bg?: number;
  [key: string]: number | string | undefined;
}

export interface InboundPharmacyOrderRead {
  id: string;
  org_id: string;
  facility_id: string;
  pharmacy_source: string;
  hl7_message_type: string;
  external_order_id: string;
  external_patient_id: string;
  patient_name_raw: string;
  resident_id?: string | null;
  matched_resident_name?: string | null;
  matched_resident_preferred_name?: string | null;
  matched_resident_mrn?: string | null;
  matched_room_label?: string | null;
  medication_name: string;
  ndc?: string | null;
  strength: string;
  dosage: string;
  route: string;
  frequency: string;
  raw_sig: string;
  structured_schedules: string[];
  sliding_scale?: SlidingScaleTier[] | null;
  is_controlled: boolean;
  is_stat?: boolean;
  dea_schedule?: string | null;
  status: InboundOrderStatus | string;
  match_conflict?: string | null;
  raw_hl7_payload?: string | null;
  rx_number?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  rejection_reason?: string | null;
  reviewed_by_name?: string | null;
  created_at: string;
}

export interface IngestPharmacyOrder {
  pharmacy_source: string;
  hl7_message_type: string;
  external_order_id: string;
  external_patient_id: string;
  patient_name_raw: string;
  medication_name: string;
  ndc?: string | null;
  strength: string;
  dosage: string;
  route: string;
  frequency: string;
  raw_sig: string;
  structured_schedules?: string[];
  sliding_scale?: SlidingScaleTier[] | null;
  is_controlled?: boolean;
  dea_schedule?: string | null;
  raw_hl7_payload?: string | null;
}

export interface LinkAndAcceptOrder {
  resident_id: string;
  linked_by: string;
  medication_name?: string | null;
  strength?: string | null;
  dosage?: string | null;
  route?: string | null;
  frequency?: string | null;
  schedules?: string[] | null;
  sliding_scale?: SlidingScaleTier[] | null;
  vitals_hold_rule?: VitalsHoldRule | null;
  is_controlled?: boolean;
  is_stat?: boolean;
  dea_schedule?: string | null;
  instructions?: string | null;
  prescriber_name?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  parts?: MedicationOrderPartCreate[] | null;
  rx_number?: string | null;
  lyric_assisted?: boolean;
  required_vital_ids?: string[] | null;
}

export interface CreateMedicationOrder {
  resident_id: string;
  inbound_order_id?: string | null;
  order_source?: string;
  medication_name: string;
  ndc?: string | null;
  strength: string;
  dosage: string;
  route: string;
  frequency: string;
  order_type: EmarOrderType | string;
  schedules?: string[];
  sliding_scale?: SlidingScaleTier[] | null;
  vitals_hold_rule?: VitalsHoldRule | null;
  is_controlled?: boolean;
  is_stat?: boolean;
  dea_schedule?: string | null;
  instructions?: string | null;
  prescriber_name?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  parts?: MedicationOrderPartCreate[] | null;
  rx_number?: string | null;
  lyric_assisted?: boolean;
  required_vital_ids?: string[] | null;
  timing_mode?: 'standard' | 'liberal' | 'strict_time_critical';
  liberal_window_before_min?: number | null;
  liberal_window_after_min?: number | null;
  prn_max_frequency?: string | null;
  prn_reason_for_admin?: string | null;
  template_id?: string | null;
}

export interface MedicationOrderRead {
  id: string;
  org_id: string;
  facility_id: string;
  resident_id: string;
  inbound_order_id?: string | null;
  order_source: string;
  medication_name: string;
  ndc?: string | null;
  strength: string;
  dosage: string;
  route: string;
  frequency: string;
  order_type: EmarOrderType | string;
  schedules: string[];
  sliding_scale?: SlidingScaleTier[] | null;
  vitals_hold_rule?: VitalsHoldRule | null;
  is_controlled: boolean;
  is_stat?: boolean;
  dea_schedule?: string | null;
  instructions?: string | null;
  prescriber_name?: string | null;
  start_date: string;
  end_date?: string | null;
  status: string;
  rx_number?: string | null;
  parts: MedicationOrderPartRead[];
  signed_off_by?: string | null;
  signed_off_at?: string | null;
  weekly_weekdays?: string[] | null;
  lyric_assisted?: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface AdminVitalReadingInput {
  vital_definition_id: string;
  value_numeric?: number | null;
  value_text?: string | null;
  unit?: string | null;
  notes?: string | null;
}

export interface CreateMedAdministration {
  order_id: string;
  order_part_id?: string | null;
  scheduled_time?: string | null;
  idempotency_key?: string | null;
  status: EmarAdminStatus | string;
  dose_given?: string | null;
  vitals_snapshot?: VitalsSnapshot | null;
  vital_readings?: AdminVitalReadingInput[] | null;
  hold_override_reason?: string | null;
  witness_user_id?: string | null;
  witness_name?: string | null;
  witness_pin?: string | null;
  waste_quantity?: string | null;
  waste_reason?: string | null;
  prn_reason?: string | null;
  prn_baseline_score?: number | null;
  prn_followup_minutes?: number | null;
  prn_followup_note?: string | null;
  notes?: string | null;
  is_late_entry?: boolean;
  late_entry_reason?: string | null;
  cooldown_override?: boolean;
  cooldown_override_reason?: string | null;
  med_cart_id?: string | null;
  administered_by: string;
  administered_by_name: string;
  client_recorded_at?: string | null;
  offline_recorded?: boolean;
}

export interface MedAdministrationRead {
  id: string;
  org_id: string;
  facility_id: string;
  resident_id: string;
  order_id: string;
  order_part_id?: string | null;
  scheduled_time?: string | null;
  administered_at: string;
  client_recorded_at?: string | null;
  offline_recorded: boolean;
  idempotency_key: string;
  status: EmarAdminStatus | string;
  dose_given?: string | null;
  vitals_snapshot?: VitalsSnapshot | null;
  hold_override_reason?: string | null;
  witness_user_id?: string | null;
  witness_name?: string | null;
  witnessed_at?: string | null;
  waste_quantity?: string | null;
  waste_reason?: string | null;
  prn_reason?: string | null;
  prn_baseline_score?: number | null;
  prn_followup_due_at?: string | null;
  prn_followup_outcome?: 'effective' | 'partially_effective' | 'ineffective' | string | null;
  prn_followup_score?: number | null;
  prn_followup_note?: string | null;
  prn_followup_by?: string | null;
  prn_followup_at?: string | null;
  notes?: string | null;
  is_late_entry?: boolean;
  late_entry_reason?: string | null;
  cooldown_override?: boolean;
  cooldown_override_reason?: string | null;
  med_cart_id?: string | null;
  administered_by: string;
  administered_by_name: string;
  created_at: string;
}

export type PrnFollowupOutcome = 'effective' | 'partially_effective' | 'ineffective';

export interface PrnFollowupPayload {
  prn_followup_outcome?: PrnFollowupOutcome;
  prn_followup_score?: number | null;
  prn_followup_note: string;
  prn_followup_at?: string | null;
}

export interface DuePrnFollowupRead {
  administration_id: string;
  order_id: string;
  resident_id: string;
  resident_name: string;
  resident_mrn?: string | null;
  medication_name: string;
  dose_given?: string | null;
  prn_reason?: string | null;
  prn_baseline_score?: number | null;
  administered_at: string;
  prn_followup_due_at: string;
  is_overdue: boolean;
  overdue_minutes: number;
}

export interface MarBoardSummary {
  facility_id: string;
  due_now: number;
  holds_active: number;
  prn_followups_due: number;
  receive_meds_pending: number;
  controlled_count: number;
}

export interface MarBoardOrder {
  order_id: string;
  resident_id: string;
  resident_mrn?: string | null;
  wing_id?: string | null;
  wing_name?: string | null;
  med_cart_id?: string | null;
  med_cart_name?: string | null;
  station_name?: string | null;
  resident_has_photo?: boolean;
  resident_photo_url?: string | null;
  medication_name: string;
  ndc?: string | null;
  order_source?: string | null;
  strength: string;
  dosage: string;
  route: string;
  frequency: string;
  order_type: EmarOrderType | string;
  schedules: string[];
  sliding_scale?: SlidingScaleTier[] | null;
  vitals_hold_rule?: VitalsHoldRule | null;
  is_controlled: boolean;
  is_stat?: boolean;
  dea_schedule?: string | null;
  status: string;
  rx_number?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  weekly_weekdays?: string[] | null;
  parts: MedicationOrderPartRead[];
  last_administered_at?: string | null;
  last_status?: string | null;
  required_vital_ids?: string[];
  min_interval_minutes?: number | null;
  max_doses_per_24h?: number | null;
  timing_mode?: 'standard' | 'liberal' | 'strict_time_critical';
  liberal_window_before_min?: number | null;
  liberal_window_after_min?: number | null;
  prn_max_frequency?: string | null;
  prn_reason_for_admin?: string | null;
  template_id?: string | null;
  last_given_at?: string | null;
  last_given_by?: string | null;
  next_eligible_at?: string | null;
  cooldown_total_seconds?: number;
  cooldown_remaining_seconds?: number;
  cooldown_active?: boolean;
  doses_given_24h?: number;
  cooldown_reason?: 'min_interval' | 'max_24h_reached' | string | null;
}

export interface MarBoardRead {
  summary: MarBoardSummary;
  orders: MarBoardOrder[];
}

const DEFAULT_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';

async function parseErrorDetail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: string | Array<{ msg?: string }> };
    if (typeof body.detail === 'string') return body.detail;
    if (Array.isArray(body.detail) && body.detail[0]?.msg) {
      return body.detail
        .map((d) => d.msg)
        .filter(Boolean)
        .join('; ');
    }
  } catch {
    // ignore non-JSON body
  }
  return `HTTP ${res.status} ${res.statusText}`;
}

async function requestEmarJson<T>(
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

function isOfflineFallback(err: unknown, ctx?: ApiClientContext): boolean {
  if (!isPreviewModeEnabled()) return false;
  if (!ctx?.authToken) return true;
  if (err instanceof SymphonyApiError) {
    return err.code === 'NETWORK';
  }
  return false;
}

export function evaluateVitalsHoldRule(
  rule: VitalsHoldRule | null | undefined,
  snapshot: VitalsSnapshot | null | undefined
): boolean {
  if (!rule || !snapshot) return false;
  const criteria = rule.rules || [];
  if (criteria.length === 0) {
    // Backward compat: old single-rule shape {metric, operator, threshold}
    const single = rule as unknown as VitalsHoldRuleCriterion & { match?: string };
    if (
      single.metric &&
      single.operator !== undefined &&
      single.threshold !== undefined
    ) {
      return evalCriterion(single, snapshot);
    }
    return false;
  }
  const results = criteria.map((c) => evalCriterion(c, snapshot));
  if (rule.match === 'all') return results.every(Boolean);
  return results.some(Boolean);
}

function evalCriterion(
  c: VitalsHoldRuleCriterion,
  snapshot: VitalsSnapshot
): boolean {
  // Vital codes may arrive in any case (catalog codes are often uppercase like
  // SBP/HR, while snapshot keys are lowercase sbp/hr). Normalize so they match.
  const metric = c.metric.toLowerCase();
  const actual = snapshot[metric];
  if (typeof actual !== 'number' || Number.isNaN(actual)) return false;
  switch (c.operator) {
    case '<':
      return actual < c.threshold;
    case '>':
      return actual > c.threshold;
    case '<=':
      return actual <= c.threshold;
    case '>=':
      return actual >= c.threshold;
    case '==':
      return actual === c.threshold;
    default:
      return false;
  }
}

export function formatVitalsHoldRule(rule: VitalsHoldRule | null | undefined): string {
  if (!rule) return '';
  const criteria = rule.rules || [];
  if (criteria.length === 0) {
    // Backward compat: old single-rule shape
    const single = rule as unknown as VitalsHoldRuleCriterion & { match?: string };
    if (
      single.metric &&
      single.operator !== undefined &&
      single.threshold !== undefined
    ) {
      return formatCriterion(single);
    }
    return '';
  }
  const conj = rule.match === 'all' ? ' AND ' : ' OR ';
  return criteria.map(formatCriterion).join(conj);
}

function formatCriterion(c: VitalsHoldRuleCriterion): string {
  const metricLabel =
    c.metric === 'sbp'
      ? 'SBP'
      : c.metric === 'dbp'
        ? 'DBP'
        : c.metric === 'hr'
          ? 'HR'
          : c.metric === 'bg'
            ? 'BG'
            : c.metric.toUpperCase();
  const unit =
    c.metric === 'sbp' || c.metric === 'dbp'
      ? 'mmHg'
      : c.metric === 'hr'
        ? 'bpm'
        : c.metric === 'bg'
          ? 'mg/dL'
          : '';
  return `Hold if ${metricLabel} ${c.operator} ${c.threshold}${unit ? ` ${unit}` : ''}`;
}

export interface NdcBreakdown {
  formatted: string;
  labeler: string;
  product: string;
  packageCode: string;
}

const KNOWN_SEED_NDCS: Record<string, string> = {
  'metoprolol tartrate': '00378-3250-01',
  acetaminophen: '55154-3322-01',
  'insulin lispro': '00002-7523-01',
  'oxycodone ir': '00406-0552-01',
  lisinopril: '00378-0032-01',
  eliquis: '50458-0331-01',
  'atorvastatin calcium': '00071-0156-23',
  furosemide: '00591-5534-01',
  'tramadol hcl': '00093-0058-01',
  prednisone: '00054-0018-25',
};

export function resolveOrderNdc(ndc?: string | null, medicationName?: string): string | null {
  if (ndc && ndc.trim()) return ndc.trim();
  if (medicationName) {
    const match = KNOWN_SEED_NDCS[medicationName.trim().toLowerCase()];
    if (match) return match;
  }
  return null;
}

export function formatNdcBreakdown(rawNdc?: string | null): NdcBreakdown | null {
  if (!rawNdc) return null;
  const trimmed = rawNdc.trim();
  if (!trimmed) return null;
  const parts = trimmed.split('-').filter(Boolean);
  if (parts.length === 3) {
    const labeler = parts[0].padStart(5, '0');
    const product = parts[1].padStart(4, '0');
    const packageCode = parts[2].padStart(2, '0');
    return {
      formatted: `${labeler}-${product}-${packageCode}`,
      labeler,
      product,
      packageCode,
    };
  }
  if (parts.length === 2) {
    const labeler = parts[0].padStart(5, '0');
    const product = parts[1].padStart(4, '0');
    const packageCode = '01';
    return {
      formatted: `${labeler}-${product}-${packageCode}`,
      labeler,
      product,
      packageCode,
    };
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length >= 9) {
    const padded = digits.padStart(11, '0').slice(-11);
    const labeler = padded.slice(0, 5);
    const product = padded.slice(5, 9);
    const packageCode = padded.slice(9, 11);
    return {
      formatted: `${labeler}-${product}-${packageCode}`,
      labeler,
      product,
      packageCode,
    };
  }
  return {
    formatted: trimmed,
    labeler: trimmed,
    product: '—',
    packageCode: '—',
  };
}

// ============================================================================
// Standalone Zero-PHI Offline Preview Store (mirrors Migration 014 seeds)
// ============================================================================

const FALLBACK_FACILITY_ID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const FALLBACK_ORG_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

const FALLBACK_RESIDENT_MRNS: Record<string, string> = {
  '33333333-3333-3333-3333-333333333331': 'SYNTH-0001',
  '33333333-3333-3333-3333-333333333332': 'SYNTH-0002',
  '33333333-3333-3333-3333-333333333333': 'SYNTH-0003',
  '33333333-3333-3333-3333-333333333334': 'SYNTH-0004',
  '33333333-3333-3333-3333-333333333335': 'SYNTH-0005',
  '33333333-3333-3333-3333-333333333336': 'SYNTH-0006',
};

const FALLBACK_PID3_LINKS = new Map<string, string>([
  ['FrameworkLTC::SYNTH-0001', '33333333-3333-3333-3333-333333333331'],
]);

function isoDayOffset(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

const FALLBACK_NOW_ISO = new Date().toISOString();

function makeFallbackParts(
  orderId: string,
  parts: MedicationOrderPartCreate[] | null | undefined,
  fallbackDefaults: {
    dose: string;
    frequency: string;
    partType: string;
    schedules: string[];
    instructions: string;
    startDate?: string | null;
    endDate?: string | null;
  }
): MedicationOrderPartRead[] {
  const sourceParts: MedicationOrderPartCreate[] =
    parts && parts.length > 0
      ? parts
      : [
          {
            part_number: 1,
            tq1_sequence: 1,
            part_label:
              fallbackDefaults.partType === 'prn'
                ? 'TQ1-1 PRN'
                : fallbackDefaults.partType === 'sliding_scale'
                  ? 'TQ1-1 Sliding Scale'
                  : 'TQ1-1 Routine',
            part_type: fallbackDefaults.partType,
            dose: fallbackDefaults.dose,
            frequency: fallbackDefaults.frequency,
            scheduled_times: fallbackDefaults.schedules,
            part_instructions: fallbackDefaults.instructions,
            start_date: fallbackDefaults.startDate ?? isoDayOffset(0),
            end_date: fallbackDefaults.endDate ?? null,
            status: 'active',
          },
        ];

  return sourceParts.map((p, idx) => ({
    id: safeRandomUUID(),
    org_id: FALLBACK_ORG_ID,
    facility_id: FALLBACK_FACILITY_ID,
    order_id: orderId,
    part_number: p.part_number || idx + 1,
    tq1_sequence: p.tq1_sequence || idx + 1,
    part_label: p.part_label || `TQ1-${idx + 1}`,
    part_type: p.part_type || 'scheduled',
    dose: p.dose,
    frequency: p.frequency,
    scheduled_times: p.scheduled_times ?? [],
    part_instructions: p.part_instructions,
    prn_indication: p.prn_indication ?? null,
    start_date: p.start_date ?? null,
    end_date: p.end_date ?? null,
    status: p.status ?? 'active',
    created_at: FALLBACK_NOW_ISO,
    updated_at: FALLBACK_NOW_ISO,
    last_administration: null,
  }));
}

let FALLBACK_BOARD_ORDERS: MarBoardOrder[] = [
  {
    order_id: '10000000-0000-0000-0000-000000000011',
    resident_id: '33333333-3333-3333-3333-333333333331',
    resident_mrn: 'SYNTH-0001',
    wing_id: 'w-willow-maple',
    wing_name: 'Maple Wing',
    med_cart_name: 'Maple Med Cart',
    resident_has_photo: false,
    resident_photo_url: null,
    rx_number: 'RX-440812',
    medication_name: 'Tramadol HCl',
    ndc: '00093-0058-01',
    order_source: 'pharmacy_hl7',
    strength: '50 mg',
    dosage: '1 tablet',
    route: 'PO',
    frequency: 'twice daily',
    order_type: 'scheduled',
    schedules: ['08:00', '20:00'],
    sliding_scale: null,
    vitals_hold_rule: { match: 'any', rules: [{ metric: 'sbp', operator: '<', threshold: 90 }] },
    is_controlled: true,
    dea_schedule: 'C-IV',
    status: 'active',
    start_date: isoDayOffset(-3),
    end_date: isoDayOffset(27),
    parts: [
      {
        id: '11000000-0000-0000-0000-000000000001',
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        order_id: '10000000-0000-0000-0000-000000000011',
        part_number: 1,
        tq1_sequence: 1,
        part_label: 'TQ1-1 Routine',
        part_type: 'scheduled',
        dose: '50 mg (1 tablet)',
        frequency: 'twice daily',
        scheduled_times: ['08:00', '20:00'],
        part_instructions:
          'Take 1 tablet (50 mg) by mouth twice daily at 08:00 and 20:00 for chronic osteoarthritis pain.',
        prn_indication: null,
        start_date: isoDayOffset(-3),
        end_date: isoDayOffset(27),
        status: 'active',
        created_at: FALLBACK_NOW_ISO,
        updated_at: FALLBACK_NOW_ISO,
        last_administration: null,
      },
      {
        id: '11000000-0000-0000-0000-000000000002',
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        order_id: '10000000-0000-0000-0000-000000000011',
        part_number: 2,
        tq1_sequence: 2,
        part_label: 'TQ1-2 PRN',
        part_type: 'prn',
        dose: '50 mg (1 tablet)',
        frequency: 'every 6 hours as needed',
        scheduled_times: [],
        part_instructions:
          'Take 1 tablet (50 mg) by mouth every 6 hours as needed for breakthrough pain > 5/10 (Max 4 tablets/24h).',
        prn_indication: 'Breakthrough pain > 5/10',
        start_date: isoDayOffset(-3),
        end_date: isoDayOffset(11),
        status: 'active',
        created_at: FALLBACK_NOW_ISO,
        updated_at: FALLBACK_NOW_ISO,
        last_administration: null,
      },
    ],
    last_administered_at: null,
    last_status: null,
  },
  {
    order_id: '10000000-0000-0000-0000-000000000012',
    resident_id: '33333333-3333-3333-3333-333333333331',
    resident_mrn: 'SYNTH-0001',
    wing_id: 'w-willow-maple',
    wing_name: 'Maple Wing',
    med_cart_name: 'Maple Med Cart',
    resident_has_photo: false,
    resident_photo_url: null,
    rx_number: 'RX-440915',
    medication_name: 'Prednisone',
    ndc: '00054-0018-25',
    order_source: 'pharmacy_hl7',
    strength: '10 mg',
    dosage: '1-3 tablets',
    route: 'PO',
    frequency: 'daily',
    order_type: 'scheduled',
    schedules: ['08:00'],
    sliding_scale: null,
    vitals_hold_rule: null,
    is_controlled: false,
    dea_schedule: null,
    status: 'active',
    start_date: isoDayOffset(-2),
    end_date: isoDayOffset(12),
    parts: [
      {
        id: '11000000-0000-0000-0000-000000000003',
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        order_id: '10000000-0000-0000-0000-000000000012',
        part_number: 1,
        tq1_sequence: 1,
        part_label: 'Step 1 · Days 1-5',
        part_type: 'titration',
        dose: '30 mg (3 tablets)',
        frequency: 'daily',
        scheduled_times: ['08:00'],
        part_instructions:
          'Take 3 tablets (30 mg) by mouth every morning at 08:00 with breakfast.',
        prn_indication: null,
        start_date: isoDayOffset(-2),
        end_date: isoDayOffset(2),
        status: 'active',
        created_at: FALLBACK_NOW_ISO,
        updated_at: FALLBACK_NOW_ISO,
        last_administration: null,
      },
      {
        id: '11000000-0000-0000-0000-000000000004',
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        order_id: '10000000-0000-0000-0000-000000000012',
        part_number: 2,
        tq1_sequence: 2,
        part_label: 'Step 2 · Days 6-10',
        part_type: 'titration',
        dose: '20 mg (2 tablets)',
        frequency: 'daily',
        scheduled_times: ['08:00'],
        part_instructions:
          'Take 2 tablets (20 mg) by mouth every morning at 08:00 with breakfast.',
        prn_indication: null,
        start_date: isoDayOffset(3),
        end_date: isoDayOffset(7),
        status: 'upcoming',
        created_at: FALLBACK_NOW_ISO,
        updated_at: FALLBACK_NOW_ISO,
        last_administration: null,
      },
      {
        id: '11000000-0000-0000-0000-000000000005',
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        order_id: '10000000-0000-0000-0000-000000000012',
        part_number: 3,
        tq1_sequence: 3,
        part_label: 'Step 3 · Days 11-15',
        part_type: 'titration',
        dose: '10 mg (1 tablet)',
        frequency: 'daily',
        scheduled_times: ['08:00'],
        part_instructions:
          'Take 1 tablet (10 mg) by mouth every morning at 08:00 with breakfast.',
        prn_indication: null,
        start_date: isoDayOffset(8),
        end_date: isoDayOffset(12),
        status: 'upcoming',
        created_at: FALLBACK_NOW_ISO,
        updated_at: FALLBACK_NOW_ISO,
        last_administration: null,
      },
    ],
    last_administered_at: null,
    last_status: null,
  },
  {
    order_id: '10000000-0000-0000-0000-000000000001',
    resident_id: '33333333-3333-3333-3333-333333333331',
    resident_mrn: 'SYNTH-0001',
    wing_id: 'w-willow-maple',
    wing_name: 'Maple Wing',
    med_cart_name: 'Maple Med Cart',
    resident_has_photo: false,
    resident_photo_url: null,
    rx_number: 'RX-440101',
    medication_name: 'Metoprolol Tartrate',
    ndc: '00378-3250-01',
    order_source: 'manual_entry',
    strength: '25 mg',
    dosage: '1 tablet',
    route: 'PO',
    frequency: 'daily',
    order_type: 'scheduled',
    schedules: ['08:00', '20:00'],
    sliding_scale: null,
    vitals_hold_rule: { match: 'any', rules: [{ metric: 'sbp', operator: '<', threshold: 100 }] },
    is_controlled: false,
    dea_schedule: null,
    status: 'active',
    start_date: isoDayOffset(-14),
    end_date: null,
    parts: [
      {
        id: '11000000-0000-0000-0000-000000000011',
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        order_id: '10000000-0000-0000-0000-000000000001',
        part_number: 1,
        tq1_sequence: 1,
        part_label: 'TQ1-1 Routine',
        part_type: 'scheduled',
        dose: '1 tablet',
        frequency: 'twice daily',
        scheduled_times: ['08:00', '20:00'],
        part_instructions: 'Hold if systolic BP < 100 mmHg.',
        prn_indication: null,
        start_date: isoDayOffset(-14),
        end_date: null,
        status: 'active',
        created_at: FALLBACK_NOW_ISO,
        updated_at: FALLBACK_NOW_ISO,
        last_administration: null,
      },
    ],
    last_administered_at: null,
    last_status: null,
  },
  {
    order_id: '10000000-0000-0000-0000-000000000002',
    resident_id: '33333333-3333-3333-3333-333333333332',
    resident_mrn: 'SYNTH-0002',
    wing_id: 'w-willow-maple',
    wing_name: 'Maple Wing',
    med_cart_name: 'Maple Med Cart',
    resident_has_photo: false,
    resident_photo_url: null,
    rx_number: 'RX-440202',
    medication_name: 'Acetaminophen',
    ndc: '55154-3322-01',
    order_source: 'manual_entry',
    strength: '500 mg',
    dosage: '1-2 tablets',
    route: 'PO',
    frequency: 'q6h prn',
    order_type: 'prn',
    schedules: [],
    sliding_scale: null,
    vitals_hold_rule: null,
    is_controlled: false,
    dea_schedule: null,
    status: 'active',
    start_date: isoDayOffset(-10),
    end_date: null,
    parts: [
      {
        id: '11000000-0000-0000-0000-000000000012',
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        order_id: '10000000-0000-0000-0000-000000000002',
        part_number: 1,
        tq1_sequence: 1,
        part_label: 'TQ1-1 PRN',
        part_type: 'prn',
        dose: '1-2 tablets',
        frequency: 'q6h prn',
        scheduled_times: [],
        part_instructions: 'For mild pain or fever; max 4 doses in 24 hours.',
        prn_indication: 'Mild pain or fever',
        start_date: isoDayOffset(-10),
        end_date: null,
        status: 'active',
        created_at: FALLBACK_NOW_ISO,
        updated_at: FALLBACK_NOW_ISO,
        last_administration: null,
      },
    ],
    last_administered_at: null,
    last_status: null,
  },
  {
    order_id: '10000000-0000-0000-0000-000000000003',
    resident_id: '33333333-3333-3333-3333-333333333333',
    resident_mrn: 'SYNTH-0003',
    rx_number: 'RX-440303',
    medication_name: 'Insulin Lispro',
    ndc: '00002-7523-01',
    order_source: 'manual_entry',
    strength: '100 units/mL',
    dosage: 'per sliding scale',
    route: 'SUBQ',
    frequency: 'qac and hs',
    order_type: 'sliding_scale',
    schedules: ['07:30', '11:30', '17:00', '21:00'],
    sliding_scale: [
      { bg_low: 70, bg_high: 150, dose_units: 2 },
      { bg_low: 151, bg_high: 200, dose_units: 4 },
      { bg_low: 201, bg_high: 250, dose_units: 6 },
      { bg_low: 251, bg_high: 300, dose_units: 8 },
      { bg_low: 301, bg_high: 350, dose_units: 10 },
    ],
    vitals_hold_rule: null,
    is_controlled: false,
    dea_schedule: null,
    status: 'active',
    start_date: isoDayOffset(-7),
    end_date: null,
    parts: [
      {
        id: '11000000-0000-0000-0000-000000000013',
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        order_id: '10000000-0000-0000-0000-000000000003',
        part_number: 1,
        tq1_sequence: 1,
        part_label: 'TQ1-1 Sliding Scale',
        part_type: 'sliding_scale',
        dose: 'per sliding scale',
        frequency: 'qac and hs',
        scheduled_times: ['07:30', '11:30', '17:00', '21:00'],
        part_instructions: 'Check BG and administer per sliding scale before meals and at bedtime.',
        prn_indication: null,
        start_date: isoDayOffset(-7),
        end_date: null,
        status: 'active',
        created_at: FALLBACK_NOW_ISO,
        updated_at: FALLBACK_NOW_ISO,
        last_administration: null,
      },
    ],
    last_administered_at: null,
    last_status: null,
  },
  {
    order_id: '10000000-0000-0000-0000-000000000004',
    resident_id: '33333333-3333-3333-3333-333333333334',
    resident_mrn: 'SYNTH-0004',
    rx_number: 'RX-440404',
    medication_name: 'Oxycodone IR',
    ndc: '00406-0552-01',
    order_source: 'manual_entry',
    strength: '5 mg',
    dosage: '1 tablet',
    route: 'PO',
    frequency: 'q6h prn',
    order_type: 'prn',
    schedules: [],
    sliding_scale: null,
    vitals_hold_rule: null,
    is_controlled: true,
    dea_schedule: 'C-II',
    status: 'active',
    start_date: isoDayOffset(-5),
    end_date: isoDayOffset(25),
    parts: [
      {
        id: '11000000-0000-0000-0000-000000000014',
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        order_id: '10000000-0000-0000-0000-000000000004',
        part_number: 1,
        tq1_sequence: 1,
        part_label: 'TQ1-1 PRN',
        part_type: 'prn',
        dose: '1 tablet',
        frequency: 'q6h prn',
        scheduled_times: [],
        part_instructions: 'For breakthrough pain; requires witness co-sign on administration.',
        prn_indication: 'Breakthrough pain',
        start_date: isoDayOffset(-5),
        end_date: isoDayOffset(25),
        status: 'active',
        created_at: FALLBACK_NOW_ISO,
        updated_at: FALLBACK_NOW_ISO,
        last_administration: null,
      },
    ],
    last_administered_at: null,
    last_status: null,
  },
  {
    order_id: '10000000-0000-0000-0000-000000000005',
    resident_id: '33333333-3333-3333-3333-333333333335',
    resident_mrn: 'SYNTH-0005',
    rx_number: 'RX-440505',
    medication_name: 'Lisinopril',
    ndc: '00378-0032-01',
    order_source: 'pharmacy_hl7',
    strength: '10 mg',
    dosage: '1 tablet',
    route: 'PO',
    frequency: 'daily',
    order_type: 'scheduled',
    schedules: ['09:00'],
    sliding_scale: null,
    vitals_hold_rule: null,
    is_controlled: false,
    dea_schedule: null,
    status: 'active',
    start_date: isoDayOffset(-20),
    end_date: null,
    parts: [
      {
        id: '11000000-0000-0000-0000-000000000015',
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        order_id: '10000000-0000-0000-0000-000000000005',
        part_number: 1,
        tq1_sequence: 1,
        part_label: 'TQ1-1 Routine',
        part_type: 'scheduled',
        dose: '1 tablet',
        frequency: 'daily',
        scheduled_times: ['09:00'],
        part_instructions: 'Once daily in the morning.',
        prn_indication: null,
        start_date: isoDayOffset(-20),
        end_date: null,
        status: 'active',
        created_at: FALLBACK_NOW_ISO,
        updated_at: FALLBACK_NOW_ISO,
        last_administration: null,
      },
    ],
    last_administered_at: null,
    last_status: null,
  },
  {
    order_id: '10000000-0000-0000-0000-000000000006',
    resident_id: '33333333-3333-3333-3333-333333333331',
    resident_mrn: 'SYNTH-0001',
    wing_id: 'w-willow-maple',
    wing_name: 'Maple Wing',
    med_cart_name: 'Maple Med Cart',
    resident_has_photo: false,
    resident_photo_url: null,
    rx_number: 'RX-440606',
    medication_name: 'Methotrexate',
    ndc: '00093-0058-02',
    order_source: 'manual_entry',
    strength: '2.5 mg',
    dosage: '2.5 mg tablets',
    route: 'PO',
    frequency: 'once weekly',
    order_type: 'scheduled',
    schedules: ['08:00', '08:00', '08:00', '08:00'],
    sliding_scale: null,
    vitals_hold_rule: null,
    is_controlled: false,
    dea_schedule: null,
    status: 'active',
    start_date: isoDayOffset(-20),
    end_date: null,
    weekly_weekdays: ['Mon'],
    parts: [
      {
        id: '11000000-0000-0000-0000-000000000016',
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        order_id: '10000000-0000-0000-0000-000000000006',
        part_number: 1,
        tq1_sequence: 1,
        part_label: 'TQ1-1 Routine',
        part_type: 'scheduled',
        dose: '2.5 mg (2 tablets)',
        frequency: 'once weekly',
        scheduled_times: ['08:00', '08:00', '08:00', '08:00'],
        part_instructions:
          'Take 2.5 mg by mouth once weekly on Monday at 08:00 (same day each week).',
        prn_indication: null,
        start_date: isoDayOffset(-20),
        end_date: null,
        weekly_weekdays: ['Mon'],
        status: 'active',
        created_at: FALLBACK_NOW_ISO,
        updated_at: FALLBACK_NOW_ISO,
        last_administration: null,
      },
    ],
    last_administered_at: null,
    last_status: null,
  },
];

let FALLBACK_INBOUND: InboundPharmacyOrderRead[] = [
  {
    id: '20000000-0000-0000-0000-000000000001',
    org_id: FALLBACK_ORG_ID,
    facility_id: FALLBACK_FACILITY_ID,
    pharmacy_source: 'FrameworkLTC',
    hl7_message_type: 'OMP^O09',
    external_order_id: 'FW-ORD-99412',
    external_patient_id: 'FW-99412',
    patient_name_raw: 'Holloway, M.',
    resident_id: null,
    matched_resident_name: null,
    matched_resident_preferred_name: null,
    matched_resident_mrn: null,
    matched_room_label: null,
    medication_name: 'Eliquis',
    ndc: '50458-0331',
    strength: '5 mg',
    dosage: '1 tablet',
    route: 'PO',
    frequency: 'twice daily',
    raw_sig: 'Take 1 tablet by mouth twice daily',
    structured_schedules: ['08:00', '20:00'],
    sliding_scale: null,
    is_controlled: false,
    dea_schedule: null,
    status: 'unmatched',
    raw_hl7_payload:
      'MSH|^~\\&|FWPHARM|FWLTC|SYMPHONY|SYMPHONY|202612150800||OMP^O09|FW-ORD-99412|P|2.3|||AL|NE',
    reviewed_by: null,
    reviewed_at: null,
    created_at: new Date(Date.now() - 45 * 60_000).toISOString(),
  },
  {
    id: '20000000-0000-0000-0000-000000000002',
    org_id: FALLBACK_ORG_ID,
    facility_id: FALLBACK_FACILITY_ID,
    pharmacy_source: 'FrameworkLTC',
    hl7_message_type: 'RDE^O11',
    external_order_id: 'FW-ORD-88210',
    external_patient_id: 'SYNTH-0001',
    patient_name_raw: 'Vance, Eleanor',
    resident_id: '33333333-3333-3333-3333-333333333331',
    matched_resident_name: 'Eleanor Vance',
    matched_resident_preferred_name: 'Ellie',
    matched_resident_mrn: 'SYNTH-0001',
    matched_room_label: 'AL-102',
    medication_name: 'Lisinopril',
    ndc: '00378-0032',
    strength: '10 mg',
    dosage: '1 tablet',
    route: 'PO',
    frequency: 'daily',
    raw_sig: 'Take 1 tablet by mouth once daily',
    structured_schedules: ['09:00'],
    sliding_scale: null,
    is_controlled: false,
    dea_schedule: null,
    status: 'pending_review',
    raw_hl7_payload:
      'MSH|^~\\&|FWPHARM|FWLTC|SYMPHONY|SYMPHONY|202612150830||RDE^O11|FW-ORD-88210|P|2.3|||AL|NE',
    reviewed_by: null,
    reviewed_at: null,
    created_at: new Date(Date.now() - 20 * 60_000).toISOString(),
  },
];

const FALLBACK_ADMINS: MedAdministrationRead[] = [];

// ============================================================================
// Typed API Client Functions
// ============================================================================

function parseSlotHour(slot: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(slot.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mins = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(mins)) return null;
  return h + mins / 60;
}

function computePartDueBucket(
  part: MedicationOrderPartRead,
  localHour: number
): 'due_now' | 'overdue' | 'am' | 'midday' | 'pm' | 'hs' | 'prn' | 'upcoming' {
  if (part.part_type === 'prn') return 'prn';
  if (part.status === 'upcoming') return 'upcoming';
  const times = part.scheduled_times ?? [];
  if (times.length === 0) return 'due_now';
  const alreadyGivenToday =
    part.last_administration?.status === 'given' &&
    part.last_administration.administered_at.slice(0, 10) === new Date().toISOString().slice(0, 10);

  let hasOverdue = false;
  let hasDueNow = false;
  let primarySlotHour = 8;

  for (const t of times) {
    const h = parseSlotHour(t);
    if (h === null) continue;
    primarySlotHour = h;
    const diff = h - localHour;
    if (Math.abs(diff) <= 1.0) hasDueNow = true;
    else if (diff < -1.0 && !alreadyGivenToday) hasOverdue = true;
  }

  if (hasDueNow) return 'due_now';
  if (hasOverdue) return 'overdue';
  if (primarySlotHour < 11) return 'am';
  if (primarySlotHour < 15) return 'midday';
  if (primarySlotHour < 20) return 'pm';
  return 'hs';
}

function partMatchesShiftWindow(
  part: MedicationOrderPartRead,
  window: string,
  localHour: number
): boolean {
  if (!window || window === 'all') return true;
  const bucket = computePartDueBucket(part, localHour);
  if (window === 'prn') return part.part_type === 'prn';
  if (window === 'due_now') return bucket === 'due_now' || bucket === 'overdue';
  if (window === 'overdue') return bucket === 'overdue';
  const times = part.scheduled_times ?? [];
  if (window === 'am') return times.some((t) => { const h = parseSlotHour(t); return h !== null && h >= 5 && h < 11; });
  if (window === 'midday') return times.some((t) => { const h = parseSlotHour(t); return h !== null && h >= 11 && h < 15; });
  if (window === 'pm') return times.some((t) => { const h = parseSlotHour(t); return h !== null && h >= 15 && h < 20; });
  if (window === 'hs') return times.some((t) => { const h = parseSlotHour(t); return h !== null && (h >= 20 || h < 5); });
  return true;
}

export async function fetchEmarBoard(
  facilityIdOrParams: string | FetchEmarBoardParams,
  ctx?: ApiClientContext
): Promise<ApiResult<MarBoardRead>> {
  const params: FetchEmarBoardParams =
    typeof facilityIdOrParams === 'string'
      ? { facility_id: facilityIdOrParams, shift_window: 'all' }
      : facilityIdOrParams;

  const qs = new URLSearchParams({ facility_id: params.facility_id });
  if (params.resident_id) qs.set('resident_id', params.resident_id);
  if (params.wing_id) qs.set('wing_id', params.wing_id);
  if (params.med_cart) qs.set('med_cart', params.med_cart);
  if (params.med_cart_id) qs.set('med_cart_id', params.med_cart_id);
  if (params.station_id) qs.set('station_id', params.station_id);
  if (params.shift_window) qs.set('shift_window', params.shift_window);
  if (typeof params.local_hour === 'number') qs.set('local_hour', String(params.local_hour));

  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestEmarJson<MarBoardRead>(
      `/api/v1/emar/board?${qs.toString()}`,
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const localHour =
        typeof params.local_hour === 'number' ? params.local_hour : new Date().getHours();
      const shiftWindow = params.shift_window ?? 'all';

      let filtered = FALLBACK_BOARD_ORDERS.map((order) => ({
        ...order,
        parts: (order.parts ?? []).map((p) => ({
          ...p,
          due_bucket: computePartDueBucket(p, localHour),
        })),
      }));

      if (params.resident_id) {
        filtered = filtered.filter((o) => o.resident_id === params.resident_id);
      }
      if (params.wing_id) {
        filtered = filtered.filter((o) => o.wing_id === params.wing_id);
      }
      if (params.med_cart) {
        const needle = params.med_cart.trim().toLowerCase();
        filtered = filtered.filter(
          (o) =>
            (o.med_cart_name ?? '').toLowerCase() === needle ||
            (o.wing_name ?? '').toLowerCase() === needle
        );
      }
      if (shiftWindow && shiftWindow !== 'all') {
        filtered = filtered
          .map((o) => ({
            ...o,
            parts: o.parts.filter((p) => partMatchesShiftWindow(p, shiftWindow, localHour)),
          }))
          .filter((o) => o.parts.length > 0);
      }

      const pendingInbound = FALLBACK_INBOUND.filter(
        (o) => o.status === 'unmatched' || o.status === 'pending_review'
      ).length;
      const holdsActive = FALLBACK_BOARD_ORDERS.filter((o) => o.last_status === 'held').length;
      const prnDue = FALLBACK_ADMINS.filter(
        (a) => a.prn_followup_due_at && !a.prn_followup_at
      ).length;
      const dueNowCount = FALLBACK_BOARD_ORDERS.filter((o) =>
        (o.parts ?? []).some((p) => {
          const b = computePartDueBucket(p, localHour);
          return b === 'due_now' || b === 'overdue';
        })
      ).length;

      return {
        data: {
          summary: {
            facility_id: params.facility_id || FALLBACK_FACILITY_ID,
            due_now: dueNowCount,
            holds_active: holdsActive,
            prn_followups_due: prnDue,
            receive_meds_pending: pendingInbound,
            controlled_count: FALLBACK_BOARD_ORDERS.filter((o) => o.is_controlled).length,
          },
          orders: filtered,
        },
        source: 'fallback',
      };
    }
    throw err;
  }
}

export async function fetchReceiveMedsQueue(
  facilityId: string,
  ctx?: ApiClientContext,
  status?: 'unmatched' | 'pending_review' | 'rejected' | 'accepted'
): Promise<ApiResult<InboundPharmacyOrderRead[]>> {
  const qs = new URLSearchParams({ facility_id: facilityId });
  if (status) qs.set('status', status);
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestEmarJson<InboundPharmacyOrderRead[]>(
      `/api/v1/emar/receive-meds?${qs.toString()}`,
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      return {
        data: FALLBACK_INBOUND.filter(
          (o) => o.status === 'unmatched' || o.status === 'pending_review'
        ),
        source: 'fallback',
      };
    }
    throw err;
  }
}

export async function ingestReceiveMedOrder(
  payload: IngestPharmacyOrder,
  ctx?: ApiClientContext
): Promise<ApiResult<InboundPharmacyOrderRead>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestEmarJson<InboundPharmacyOrderRead>(
      '/api/v1/emar/receive-meds/ingest',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const linkKey = `${payload.pharmacy_source}::${payload.external_patient_id}`;
      const matchedResidentId = FALLBACK_PID3_LINKS.get(linkKey) ?? null;
      const created: InboundPharmacyOrderRead = {
        id: safeRandomUUID(),
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        pharmacy_source: payload.pharmacy_source,
        hl7_message_type: payload.hl7_message_type,
        external_order_id: payload.external_order_id,
        external_patient_id: payload.external_patient_id,
        patient_name_raw: payload.patient_name_raw,
        resident_id: matchedResidentId,
        matched_resident_name: matchedResidentId ? payload.patient_name_raw : null,
        matched_resident_preferred_name: null,
        matched_resident_mrn: matchedResidentId
          ? (FALLBACK_RESIDENT_MRNS[matchedResidentId] ?? null)
          : null,
        matched_room_label: matchedResidentId ? 'AL-102' : null,
        medication_name: payload.medication_name,
        ndc: payload.ndc ?? null,
        strength: payload.strength,
        dosage: payload.dosage,
        route: payload.route,
        frequency: payload.frequency,
        raw_sig: payload.raw_sig,
        structured_schedules: payload.structured_schedules ?? [],
        sliding_scale: payload.sliding_scale ?? null,
        is_controlled: Boolean(payload.is_controlled),
        dea_schedule: payload.dea_schedule ?? null,
        status: matchedResidentId ? 'pending_review' : 'unmatched',
        raw_hl7_payload: payload.raw_hl7_payload ?? null,
        reviewed_by: null,
        reviewed_at: null,
        created_at: new Date().toISOString(),
      };
      FALLBACK_INBOUND = [created, ...FALLBACK_INBOUND];
      return { data: created, source: 'fallback' };
    }
    throw err;
  }
}

export async function linkAndAcceptInboundOrder(
  inboundId: string,
  payload: LinkAndAcceptOrder,
  ctx?: ApiClientContext
): Promise<ApiResult<MedicationOrderRead>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestEmarJson<MedicationOrderRead>(
      `/api/v1/emar/receive-meds/${encodeURIComponent(inboundId)}/link-and-accept`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const inbound = FALLBACK_INBOUND.find((o) => o.id === inboundId);
      if (!inbound) {
        throw new SymphonyApiError(404, 'Inbound pharmacy order not found.');
      }
      const nowIso = new Date().toISOString();
      FALLBACK_PID3_LINKS.set(
        `${inbound.pharmacy_source}::${inbound.external_patient_id}`,
        payload.resident_id
      );
      FALLBACK_INBOUND = FALLBACK_INBOUND.map((o) =>
        o.id === inboundId
          ? { ...o, status: 'accepted', resident_id: payload.resident_id, reviewed_at: nowIso }
          : o
      );
      const orderId = safeRandomUUID();
      const createdParts = makeFallbackParts(orderId, payload.parts, {
        dose: payload.dosage || inbound.dosage,
        frequency: payload.frequency || inbound.frequency,
        partType:
          payload.sliding_scale && payload.sliding_scale.length > 0 ? 'sliding_scale' : 'scheduled',
        schedules: payload.schedules ?? inbound.structured_schedules ?? [],
        instructions: payload.instructions ?? inbound.raw_sig,
        startDate: payload.start_date ?? nowIso.slice(0, 10),
        endDate: payload.end_date ?? null,
      });
      const created: MedicationOrderRead = {
        id: orderId,
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        resident_id: payload.resident_id,
        inbound_order_id: inboundId,
        order_source: 'pharmacy_hl7',
        medication_name: payload.medication_name || inbound.medication_name,
        ndc: inbound.ndc ?? null,
        strength: payload.strength || inbound.strength,
        dosage: payload.dosage || inbound.dosage,
        route: payload.route || inbound.route,
        frequency: payload.frequency || inbound.frequency,
        order_type: payload.sliding_scale && payload.sliding_scale.length > 0 ? 'sliding_scale' : 'scheduled',
        schedules: payload.schedules ?? inbound.structured_schedules ?? [],
        sliding_scale: payload.sliding_scale ?? inbound.sliding_scale ?? null,
        vitals_hold_rule: payload.vitals_hold_rule ?? null,
        is_controlled: payload.is_controlled ?? inbound.is_controlled,
        dea_schedule: payload.dea_schedule ?? inbound.dea_schedule ?? null,
        instructions: payload.instructions ?? inbound.raw_sig,
        prescriber_name: payload.prescriber_name ?? null,
        start_date: payload.start_date ?? nowIso.slice(0, 10),
        end_date: payload.end_date ?? null,
        status: 'active',
        rx_number: payload.rx_number ?? inbound.rx_number ?? null,
        parts: createdParts,
        signed_off_by: null,
        signed_off_at: null,
        created_by: payload.linked_by,
        created_at: nowIso,
        updated_at: nowIso,
      };
      FALLBACK_BOARD_ORDERS = [
        {
          order_id: created.id,
          resident_id: created.resident_id,
          resident_mrn: FALLBACK_RESIDENT_MRNS[created.resident_id] ?? 'SYNTH-0001',
          rx_number: created.rx_number,
          medication_name: created.medication_name,
          ndc: created.ndc,
          order_source: created.order_source,
          strength: created.strength,
          dosage: created.dosage,
          route: created.route,
          frequency: created.frequency,
          order_type: created.order_type,
          schedules: created.schedules,
          sliding_scale: created.sliding_scale,
          vitals_hold_rule: created.vitals_hold_rule,
          is_controlled: created.is_controlled,
          dea_schedule: created.dea_schedule,
          status: created.status,
          start_date: created.start_date,
          end_date: created.end_date,
          parts: createdParts,
          last_administered_at: null,
          last_status: null,
        },
        ...FALLBACK_BOARD_ORDERS,
      ];
      return { data: created, source: 'fallback' };
    }
    throw err;
  }
}

export async function rejectInboundOrder(
  inboundId: string,
  reason: string,
  ctx?: ApiClientContext
): Promise<ApiResult<{ id: string; status: string; reason: string | null; rejected_by: string | null; rejected_at: string | null }>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestEmarJson<any>(
      `/api/v1/emar/receive-meds/${encodeURIComponent(inboundId)}/reject`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const inbound = FALLBACK_INBOUND.find((o) => o.id === inboundId);
      if (!inbound) {
        throw new SymphonyApiError(404, 'Inbound pharmacy order not found.');
      }
      const nowIso = new Date().toISOString();
      FALLBACK_INBOUND = FALLBACK_INBOUND.map((o) =>
        o.id === inboundId ? { ...o, status: 'rejected', reviewed_at: nowIso } : o
      );
      return {
        data: { id: inboundId, status: 'rejected', reason, rejected_by: null, rejected_at: nowIso },
        source: 'fallback',
      };
    }
    throw err;
  }
}

export async function createEmarOrder(
  payload: CreateMedicationOrder,
  ctx?: ApiClientContext
): Promise<ApiResult<MedicationOrderRead>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestEmarJson<MedicationOrderRead>(
      '/api/v1/emar/orders',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const nowIso = new Date().toISOString();
      const orderId = safeRandomUUID();
      const createdParts = makeFallbackParts(orderId, payload.parts, {
        dose: payload.dosage,
        frequency: payload.frequency,
        partType: payload.order_type,
        schedules: payload.schedules ?? [],
        instructions: payload.instructions ?? `${payload.dosage} ${payload.route} ${payload.frequency}`,
        startDate: payload.start_date ?? nowIso.slice(0, 10),
        endDate: payload.end_date ?? null,
      });
      const created: MedicationOrderRead = {
        id: orderId,
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        resident_id: payload.resident_id,
        inbound_order_id: payload.inbound_order_id ?? null,
        order_source: payload.order_source ?? 'manual_entry',
        medication_name: payload.medication_name,
        ndc: payload.ndc ?? null,
        strength: payload.strength,
        dosage: payload.dosage,
        route: payload.route,
        frequency: payload.frequency,
        order_type: payload.order_type,
        schedules: payload.schedules ?? [],
        sliding_scale: payload.sliding_scale ?? null,
        vitals_hold_rule: payload.vitals_hold_rule ?? null,
        is_controlled: Boolean(payload.is_controlled),
        dea_schedule: payload.dea_schedule ?? null,
        instructions: payload.instructions ?? null,
        prescriber_name: payload.prescriber_name ?? null,
        start_date: payload.start_date ?? nowIso.slice(0, 10),
        end_date: payload.end_date ?? null,
        status: 'active',
        rx_number: payload.rx_number ?? null,
        parts: createdParts,
        signed_off_by: null,
        signed_off_at: null,
        created_by: 'a1111111-2222-3333-4444-555555555555',
        created_at: nowIso,
        updated_at: nowIso,
      };
      FALLBACK_BOARD_ORDERS = [
        {
          order_id: created.id,
          resident_id: created.resident_id,
          resident_mrn: FALLBACK_RESIDENT_MRNS[created.resident_id] ?? 'SYNTH-0001',
          rx_number: created.rx_number,
          medication_name: created.medication_name,
          ndc: created.ndc,
          order_source: created.order_source,
          strength: created.strength,
          dosage: created.dosage,
          route: created.route,
          frequency: created.frequency,
          order_type: created.order_type,
          schedules: created.schedules,
          sliding_scale: created.sliding_scale,
          vitals_hold_rule: created.vitals_hold_rule,
          is_controlled: created.is_controlled,
          dea_schedule: created.dea_schedule,
          status: created.status,
          start_date: created.start_date,
          end_date: created.end_date,
          parts: createdParts,
          last_administered_at: null,
          last_status: null,
        },
        ...FALLBACK_BOARD_ORDERS,
      ];
      return { data: created, source: 'fallback' };
    }
    throw err;
  }
}

export async function recordEmarAdministration(
  payload: CreateMedAdministration,
  ctx?: ApiClientContext
): Promise<ApiResult<MedAdministrationRead>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestEmarJson<MedAdministrationRead>(
      '/api/v1/emar/administrations',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const order = FALLBACK_BOARD_ORDERS.find((o) => o.order_id === payload.order_id);
      if (!order) {
        throw new SymphonyApiError(404, 'Medication order not found.');
      }
      if (payload.idempotency_key) {
        const existing = FALLBACK_ADMINS.find((a) => a.idempotency_key === payload.idempotency_key);
        if (existing) return { data: existing, source: 'fallback' };
      }
      const holdViolated = evaluateVitalsHoldRule(order.vitals_hold_rule, payload.vitals_snapshot);
      let effectiveStatus = payload.status;
      if (holdViolated && payload.status === 'given' && !payload.hold_override_reason?.trim()) {
        effectiveStatus = 'held';
      }
      if (order.is_controlled && effectiveStatus === 'given' && !payload.witness_name?.trim()) {
        throw new SymphonyApiError(
          400,
          'Witness name is required for controlled substance administration.'
        );
      }
      const matchedPart = payload.order_part_id
        ? order.parts.find((p) => p.id === payload.order_part_id)
        : null;
      const isPrnPart = (matchedPart?.part_type ?? order.order_type) === 'prn';
      const nowIso = new Date().toISOString();
      const rec: MedAdministrationRead = {
        id: safeRandomUUID(),
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        resident_id: order.resident_id,
        order_id: order.order_id,
        order_part_id: payload.order_part_id ?? null,
        scheduled_time: payload.scheduled_time ?? null,
        administered_at: nowIso,
        client_recorded_at: payload.client_recorded_at ?? null,
        offline_recorded: Boolean(payload.offline_recorded),
        idempotency_key: payload.idempotency_key ?? safeRandomUUID(),
        status: effectiveStatus,
        dose_given: payload.dose_given ?? matchedPart?.dose ?? order.dosage,
        vitals_snapshot: payload.vitals_snapshot ?? null,
        hold_override_reason: payload.hold_override_reason ?? null,
        witness_user_id: payload.witness_user_id ?? null,
        witness_name: payload.witness_name ?? null,
        prn_reason: payload.prn_reason ?? null,
        prn_followup_due_at: isPrnPart && effectiveStatus === 'given' ? nowIso : null,
        prn_followup_note: payload.prn_followup_note ?? null,
        prn_followup_at: null,
        notes: payload.notes ?? null,
        administered_by: payload.administered_by,
        administered_by_name: payload.administered_by_name,
        created_at: nowIso,
      };
      FALLBACK_ADMINS.unshift(rec);
      FALLBACK_BOARD_ORDERS = FALLBACK_BOARD_ORDERS.map((o) =>
        o.order_id === order.order_id
          ? {
              ...o,
              last_administered_at: nowIso,
              last_status: effectiveStatus,
              parts: o.parts.map((p) =>
                payload.order_part_id && p.id === payload.order_part_id
                  ? { ...p, last_administration: rec }
                  : p
              ),
            }
          : o
      );
      return { data: rec, source: 'fallback' };
    }
    throw err;
  }
}

export async function fetchDuePrnFollowups(
  facilityId?: string | null,
  ctx?: ApiClientContext
): Promise<ApiResult<DuePrnFollowupRead[]>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
    const data = await requestEmarJson<DuePrnFollowupRead[]>(
      `/api/v1/emar/prn-followups/due${qs}`,
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      return { data: [], source: 'fallback' };
    }
    throw err;
  }
}

export async function recordEmarPrnFollowup(
  adminId: string,
  payload: PrnFollowupPayload,
  ctx?: ApiClientContext
): Promise<ApiResult<MedAdministrationRead>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestEmarJson<MedAdministrationRead>(
      `/api/v1/emar/administrations/${encodeURIComponent(adminId)}/prn-followup`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const idx = FALLBACK_ADMINS.findIndex((a) => a.id === adminId);
      if (idx === -1) {
        throw new SymphonyApiError(404, 'Administration record not found.');
      }
      const nowIso = payload.prn_followup_at ?? new Date().toISOString();
      const updated: MedAdministrationRead = {
        ...FALLBACK_ADMINS[idx],
        prn_followup_note: payload.prn_followup_note,
        prn_followup_at: nowIso,
      };
      FALLBACK_ADMINS[idx] = updated;
      return { data: updated, source: 'fallback' };
    }
    throw err;
  }
}

// ============================================================================
// Step 10B: Related Medications + Vital Definitions / Vital Readings
// Mirrors backend/app/api/v1/emar.py (related_medications, vital_definitions,
// vital_readings)
// ============================================================================

export interface RelatedMedicationCreate {
  resident_id: string;
  primary_order_id: string;
  related_order_id: string;
  relationship_label?: 'Companion' | 'Co-therapy' | 'Combined Dose' | 'Other';
  relationship_note?: string | null;
}

export interface RelatedMedicationRead {
  id: string;
  org_id: string;
  facility_id: string;
  resident_id: string;
  primary_order_id: string;
  related_order_id: string;
  relationship_label: string;
  relationship_note?: string | null;
  is_active: boolean;
  unlinked_at?: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface RelatedMedicationUpdate {
  is_active?: boolean;
  relationship_label?: string;
  relationship_note?: string | null;
}

export interface VitalDefinitionCreate {
  org_id?: string | null;
  code: string;
  name: string;
  unit?: string;
  input_type?: 'numeric' | 'boolean' | 'text' | 'select';
  normal_range_low?: number | null;
  normal_range_high?: number | null;
  is_composite?: boolean;
  is_active?: boolean;
}

export interface VitalDefinitionUpdate {
  code?: string;
  name?: string;
  unit?: string;
  input_type?: 'numeric' | 'boolean' | 'text' | 'select';
  normal_range_low?: number | null;
  normal_range_high?: number | null;
  is_composite?: boolean;
  is_active?: boolean;
}

export interface VitalDefinitionRead {
  id: string;
  org_id?: string | null;
  code: string;
  name: string;
  unit: string;
  input_type: string;
  normal_range_low?: number | null;
  normal_range_high?: number | null;
  is_composite: boolean;
  is_active: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface VitalReadingCreate {
  resident_id: string;
  vital_definition_id: string;
  value_numeric?: number | null;
  value_text?: string | null;
  unit?: string | null;
  order_id?: string | null;
  order_part_id?: string | null;
  notes?: string | null;
}

export interface VitalReadingRead {
  id: string;
  org_id: string;
  facility_id: string;
  resident_id: string;
  vital_definition_id: string;
  value_numeric?: number | null;
  value_text?: string | null;
  unit?: string | null;
  recorded_at: string;
  recorded_by: string;
  order_id?: string | null;
  order_part_id?: string | null;
  notes?: string | null;
  created_at: string;
}

export function vitalLabelForCode(code?: string | null): string {
  if (!code) return '';
  const labels: Record<string, string> = {
    sbp: 'Systolic BP',
    dbp: 'Diastolic BP',
    hr: 'Heart Rate',
    temp: 'Temperature',
    SBP: 'Systolic BP',
    DBP: 'Diastolic BP',
    HR: 'Heart Rate',
    TEMP: 'Temperature',
    SPO2: 'Oxygen Saturation',
    RR: 'Respiratory Rate',
    BG: 'Blood Glucose',
    WEIGHT: 'Weight',
    PAIN: 'Pain Score',
  };
  return labels[code] || code;
}

export function vitalUnitForCode(code?: string | null): string {
  if (!code) return '';
  const units: Record<string, string> = {
    sbp: 'mmHg',
    dbp: 'mmHg',
    hr: 'bpm',
    temp: '°F',
    SBP: 'mmHg',
    DBP: 'mmHg',
    HR: 'bpm',
    TEMP: '°F',
    SPO2: '%',
    RR: 'breaths/min',
    BG: 'mg/dL',
    WEIGHT: 'lbs',
    PAIN: '0-10',
  };
  return units[code] || '';
}

export async function fetchRelatedMedications(
  residentId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<RelatedMedicationRead[]>> {
  const qs = new URLSearchParams({ resident_id: residentId });
  const data = await requestEmarJson<RelatedMedicationRead[]>(
    `/api/v1/emar/related-medications?${qs.toString()}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function createRelatedMedication(
  payload: RelatedMedicationCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<RelatedMedicationRead>> {
  const data = await requestEmarJson<RelatedMedicationRead>(
    '/api/v1/emar/related-medications',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function updateRelatedMedication(
  relatedId: string,
  updateData: RelatedMedicationUpdate,
  ctx?: ApiClientContext
): Promise<ApiResult<RelatedMedicationRead>> {
  const data = await requestEmarJson<RelatedMedicationRead>(
    `/api/v1/emar/related-medications/${encodeURIComponent(relatedId)}`,
    { method: 'PATCH', body: JSON.stringify(updateData) },
    ctx
  );
  return { data, source: 'live' };
}

export async function softUnlinkRelatedMedication(
  relatedId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<RelatedMedicationRead>> {
  return updateRelatedMedication(relatedId, { is_active: false }, ctx);
}

export async function fetchVitalDefinitions(
  ctx?: ApiClientContext
): Promise<ApiResult<VitalDefinitionRead[]>> {
  const data = await requestEmarJson<VitalDefinitionRead[]>(
    '/api/v1/emar/vital-definitions',
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function createVitalDefinition(
  payload: VitalDefinitionCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<VitalDefinitionRead>> {
  const data = await requestEmarJson<VitalDefinitionRead>(
    '/api/v1/emar/vital-definitions',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function updateVitalDefinition(
  vdId: string,
  updateData: VitalDefinitionUpdate,
  ctx?: ApiClientContext
): Promise<ApiResult<VitalDefinitionRead>> {
  const data = await requestEmarJson<VitalDefinitionRead>(
    `/api/v1/emar/vital-definitions/${encodeURIComponent(vdId)}`,
    { method: 'PATCH', body: JSON.stringify(updateData) },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchVitalReadings(
  residentId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<VitalReadingRead[]>> {
  const qs = new URLSearchParams({ resident_id: residentId });
  const data = await requestEmarJson<VitalReadingRead[]>(
    `/api/v1/emar/vital-readings?${qs.toString()}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function recordVitalReading(
  payload: VitalReadingCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<VitalReadingRead>> {
  const data = await requestEmarJson<VitalReadingRead>(
    '/api/v1/emar/vital-readings',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

// ============================================================================
// Step 10F: Order Schedule Update (PATCH /emar/orders/{order_id}/schedule)
// ============================================================================

export interface EmarScheduleUpdatePayload {
  scheduled_times?: string[];
  weekly_weekdays?: string[];
  start_date?: string | null;
  end_date?: string | null;
  min_interval_minutes?: number | null;
  max_doses_per_24h?: number | null;
  reason: string; // required audit-trail reason (e.g. "Resident requested time change")
}

export async function updateEmarOrderSchedule(
  orderId: string,
  payload: EmarScheduleUpdatePayload,
  ctx?: ApiClientContext
): Promise<ApiResult<MedicationOrderRead>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestEmarJson<MedicationOrderRead>(
      `/api/v1/emar/orders/${encodeURIComponent(orderId)}/schedule`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const order = FALLBACK_BOARD_ORDERS.find((o) => o.order_id === orderId);
      if (!order) {
        throw new SymphonyApiError(404, 'Medication order not found.');
      }
      const normalized = dedupeTimes(payload.scheduled_times ?? []);
      order.schedules = normalized;
      order.weekly_weekdays = payload.weekly_weekdays ?? null;
      if (payload.start_date !== undefined) order.start_date = payload.start_date;
      if (payload.end_date !== undefined) order.end_date = payload.end_date ?? null;
      for (const p of order.parts ?? []) {
        if (payload.scheduled_times !== undefined) p.scheduled_times = normalized;
        if (payload.weekly_weekdays !== undefined)
          p.weekly_weekdays = payload.weekly_weekdays ?? null;
      }
      const updated: MedicationOrderRead = {
        id: order.order_id,
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        resident_id: order.resident_id,
        inbound_order_id: null,
        order_source: order.order_source ?? 'manual_entry',
        medication_name: order.medication_name,
        ndc: order.ndc ?? null,
        strength: order.strength,
        dosage: order.dosage,
        route: order.route,
        frequency: order.frequency,
        order_type: order.order_type,
        schedules: normalized,
        sliding_scale: order.sliding_scale ?? null,
        vitals_hold_rule: order.vitals_hold_rule ?? null,
        is_controlled: Boolean(order.is_controlled),
        dea_schedule: order.dea_schedule ?? null,
        instructions: null,
        prescriber_name: null,
        start_date: order.start_date ?? new Date().toISOString().slice(0, 10),
        end_date: order.end_date ?? null,
        status: order.status,
        rx_number: order.rx_number ?? null,
        weekly_weekdays: order.weekly_weekdays ?? null,
        parts: (order.parts ?? []).map((p) => ({
          ...p,
          scheduled_times: payload.scheduled_times !== undefined ? normalized : p.scheduled_times,
          weekly_weekdays:
            payload.weekly_weekdays !== undefined
              ? (payload.weekly_weekdays ?? null)
              : p.weekly_weekdays ?? null,
        })),
        signed_off_by: null,
        signed_off_at: null,
        lyric_assisted: false,
        created_by: 'a1111111-2222-3333-4444-555555555555',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      return { data: updated, source: 'fallback' };
    }
    throw err;
  }
}

// ============================================================================
// Global Search (GET /api/v1/search) — Command Palette backend
// ============================================================================

export interface SearchResident {
  id: string;
  mrn?: string | null;
  name: string;
  preferred_name?: string | null;
  status?: string | null;
  room?: string | null;
  wing?: string | null;
  facility?: string | null;
  facility_id?: string | null;
}

export interface SearchMedication {
  order_id: string;
  medication_name: string;
  generic_name?: string | null;
  rx_number?: string | null;
  dea_schedule?: string | null;
  is_controlled: boolean;
  status?: string | null;
  frequency?: string | null;
  order_type?: string | null;
  schedules: string[];
  weekly_weekdays?: string[] | null;
  vitals_hold_rule?: Record<string, unknown> | null;
  instructions?: string | null;
  prescriber_name?: string | null;
  strength?: string | null;
  dosage?: string | null;
  route?: string | null;
  resident_id?: string | null;
  resident_name?: string | null;
  resident_mrn?: string | null;
  facility_name?: string | null;
}

export interface SearchPendingOrder {
  id: string;
  rx_number?: string | null;
  medication_name: string;
  strength?: string | null;
  route?: string | null;
  resident_name?: string | null;
  mrn?: string | null;
  source_pharmacy?: string | null;
  received_at?: string | null;
  status: string; // "Unmatched" | "Pending Review"
  raw_status: string; // "unmatched" | "pending_review"
  instructions?: string | null;
  is_controlled: boolean;
  dea_schedule?: string | null;
  facility_name?: string | null;
}

export interface SearchModule {
  id: string;
  label: string;
  description: string;
  workspace_id: string;
}

export interface SearchRead {
  query: string;
  residents: SearchResident[];
  medications: SearchMedication[];
  pending_orders?: SearchPendingOrder[];
  modules: SearchModule[];
}

export async function fetchGlobalSearch(
  q: string,
  ctx?: ApiClientContext
): Promise<ApiResult<SearchRead>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const qs = new URLSearchParams({ q, limit: '8' });
    const data = await requestEmarJson<SearchRead>(
      `/api/v1/search?${qs.toString()}`,
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const query = q.trim().toLowerCase();
      const meds: SearchMedication[] = [];
      const seenMed = new Set<string>();
      for (const o of FALLBACK_BOARD_ORDERS) {
        const hay = `${o.medication_name} ${o.rx_number ?? ''}`.toLowerCase();
        if (!query || hay.includes(query)) {
          const key = `${o.medication_name}|${o.rx_number ?? ''}`;
          if (seenMed.has(key)) continue;
          seenMed.add(key);
          meds.push({
            order_id: o.order_id,
            medication_name: o.medication_name,
            rx_number: o.rx_number ?? null,
            dea_schedule: o.dea_schedule ?? null,
            is_controlled: Boolean(o.is_controlled),
            schedules: o.schedules ?? [],
            strength: o.strength,
            dosage: o.dosage,
            route: o.route,
          });
          if (meds.length >= 8) break;
        }
      }
      const mods: SearchModule[] = [
        {
          id: 'emar',
          label: 'eMAR — Medication Pass',
          description: 'Active orders & MAR history',
          workspace_id: 'emar',
        },
        {
          id: 'census',
          label: 'Census — Resident Roster',
          description: 'Unit board & roster',
          workspace_id: 'census',
        },
      ];
      return {
        data: { query, residents: [], medications: meds, pending_orders: [], modules: mods },
        source: 'fallback',
      };
    }
    throw err;
  }
}

export interface OrderFieldChange {
  field: string;
  from_value?: unknown;
  to_value?: unknown;
}

export interface OrderChangeLogEntry {
  event_id: string;
  timestamp: string;
  actor_type: 'pharmacy_interface' | 'manual_user' | 'system' | string;
  actor_label: string;
  action: string;
  reason?: string | null;
  changes: OrderFieldChange[];
}

export interface EmarOrderUpdate {
  medication_name?: string;
  strength?: string;
  dosage?: string;
  route?: string;
  frequency?: string;
  rx_number?: string;
  ndc?: string;
  prescriber_name?: string;
  instructions?: string;
  dea_schedule?: string;
  vitals_hold_rule?: Record<string, unknown> | null;
  is_related_med?: boolean;
  reason?: string;
}

export interface OrderDetailRead {
  order: MedicationOrderRead;
  is_related_med: boolean;
  administration_count: number;
  is_clinically_locked: boolean;
  change_log: OrderChangeLogEntry[];
  admin_history: MedAdministrationRead[];
}

export async function fetchEmarOrderDetail(
  orderId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<OrderDetailRead>> {
  try {
    if (!ctx?.authToken) throw new SymphonyApiError(0, 'Offline preview', 'NETWORK');
    const data = await requestEmarJson<OrderDetailRead>(
      `/api/v1/emar/orders/${encodeURIComponent(orderId)}/detail`,
      { method: 'GET' },
      ctx
    );
    return { data, source: 'live' };
  } catch (err) {
    if (isOfflineFallback(err, ctx)) {
      const order = FALLBACK_BOARD_ORDERS.find((o) => o.order_id === orderId);
      if (!order) {
        throw new SymphonyApiError(404, 'Medication order not found.');
      }
      const adminHistory = FALLBACK_ADMINS.filter((a) => a.order_id === orderId);
      const orderRead: MedicationOrderRead = {
        id: order.order_id,
        org_id: FALLBACK_ORG_ID,
        facility_id: FALLBACK_FACILITY_ID,
        resident_id: order.resident_id,
        inbound_order_id: null,
        order_source: order.order_source ?? 'manual_entry',
        medication_name: order.medication_name,
        ndc: order.ndc ?? null,
        strength: order.strength,
        dosage: order.dosage,
        route: order.route,
        frequency: order.frequency,
        order_type: order.order_type,
        schedules: order.schedules ?? [],
        sliding_scale: order.sliding_scale ?? null,
        vitals_hold_rule: order.vitals_hold_rule ?? null,
        is_controlled: Boolean(order.is_controlled),
        dea_schedule: order.dea_schedule ?? null,
        instructions: null,
        prescriber_name: null,
        start_date: order.start_date ?? new Date().toISOString().slice(0, 10),
        end_date: order.end_date ?? null,
        status: order.status,
        rx_number: order.rx_number ?? null,
        weekly_weekdays: order.weekly_weekdays ?? null,
        parts: order.parts ?? [],
        signed_off_by: null,
        signed_off_at: null,
        lyric_assisted: false,
        created_by: 'a1111111-2222-3333-4444-555555555555',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      return {
        data: {
          order: orderRead,
          is_related_med: false,
          administration_count: adminHistory.length,
          is_clinically_locked: adminHistory.length > 0,
          change_log: [],
          admin_history: adminHistory,
        },
        source: 'fallback',
      };
    }
    throw err;
  }
}

export async function updateEmarOrder(
  orderId: string,
  payload: EmarOrderUpdate,
  ctx?: ApiClientContext
): Promise<ApiResult<MedicationOrderRead>> {
  const data = await requestEmarJson<MedicationOrderRead>(
    `/api/v1/emar/orders/${encodeURIComponent(orderId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
    ctx
  );
  return { data, source: 'live' };
}

export function dedupeTimes(times: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of times) {
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out.sort();
}
