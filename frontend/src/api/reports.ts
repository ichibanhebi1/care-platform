import { SymphonyApiError, type ApiClientContext, type ApiResult } from './regulatoryClient';

async function requestJson<T>(
  path: string,
  init: RequestInit,
  ctx?: ApiClientContext
): Promise<T> {
  const baseUrl = (ctx?.baseUrl ?? '').replace(/\/$/, '');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(ctx?.authToken ? { Authorization: `Bearer ${ctx.authToken}` } : {}),
  };
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let detail = text || `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { detail?: string };
      if (parsed?.detail) detail = parsed.detail;
    } catch {
      // plain text
    }
    throw new SymphonyApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

export interface MarGridCell {
  day: number;
  administration_id?: string | null;
  status: string;
  code: string;
  initials: string;
  administered_by_name: string;
  administered_at: string;
  dose_given?: string | null;
  hold_reason?: string | null;
  notes?: string | null;
  witness_name?: string | null;
  witnessed_at?: string | null;
  waste_quantity?: string | null;
  waste_reason?: string | null;
}

export interface MarGridRow {
  resident_id: string;
  resident_name: string;
  resident_mrn?: string | null;
  order_id: string;
  medication_name: string;
  strength?: string | null;
  dosage?: string | null;
  route?: string | null;
  frequency?: string | null;
  order_type: string;
  scheduled_time: string;
  is_controlled: boolean;
  dea_schedule?: string | null;
  vitals_hold_rule?: Record<string, unknown> | null;
  cells: Record<string, MarGridCell>;
}

export interface MonthlyMarReportRead {
  facility_id: string;
  year: number;
  month: number;
  days_in_month: number;
  rows: MarGridRow[];
}

export interface ExceptionReportItem {
  administration_id: string;
  order_id: string;
  resident_id: string;
  resident_name: string;
  resident_mrn?: string | null;
  medication_name: string;
  strength?: string | null;
  status: string;
  administered_at: string;
  administered_by_name: string;
  vitals_hold_rule?: Record<string, unknown> | null;
  vitals_snapshot?: Record<string, unknown> | null;
  hold_rule_tripped: boolean;
  hold_rule_reason?: string | null;
  hold_rule_overridden: boolean;
  hold_override_reason?: string | null;
  notes?: string | null;
}

export interface ExceptionReportRead {
  facility_id: string;
  start_date: string;
  end_date: string;
  total: number;
  missed: number;
  late: number;
  held: number;
  refused: number;
  hold_rule_tripped_count: number;
  hold_rule_overridden_count: number;
  items: ExceptionReportItem[];
}

export interface PrnEffectivenessItem {
  administration_id: string;
  order_id: string;
  resident_id: string;
  resident_name: string;
  resident_mrn?: string | null;
  medication_name: string;
  dose_given?: string | null;
  administered_at: string;
  administered_by_name: string;
  prn_reason?: string | null;
  prn_baseline_score?: number | null;
  prn_followup_due_at?: string | null;
  prn_followup_at?: string | null;
  prn_followup_outcome?: string | null;
  prn_followup_score?: number | null;
  prn_followup_note?: string | null;
  is_overdue: boolean;
  completed_on_time?: boolean | null;
}

export interface PrnEffectivenessReportRead {
  facility_id: string;
  start_date: string;
  end_date: string;
  total_prn: number;
  completed_count: number;
  pending_count: number;
  overdue_count: number;
  on_time_count: number;
  compliance_rate_pct: number;
  outcome_counts: Record<string, number>;
  items: PrnEffectivenessItem[];
}

export interface ControlledAdminReportItem {
  administration_id: string;
  order_id: string;
  rx_number?: string | null;
  resident_id: string;
  resident_name: string;
  resident_mrn?: string | null;
  medication_name: string;
  dea_schedule?: string | null;
  status: string;
  dose_given?: string | null;
  administered_at: string;
  administered_by_name: string;
  witness_user_id?: string | null;
  witness_name?: string | null;
  witnessed_at?: string | null;
  waste_quantity?: string | null;
  waste_reason?: string | null;
}

export interface ControlledDiscrepancyItem {
  event_id: string;
  event_type: string;
  created_at: string;
  actor_role?: string | null;
  details: Record<string, unknown>;
}

export interface ControlledSubstanceReportRead {
  facility_id: string;
  start_date: string;
  end_date: string;
  total_controlled_doses: number;
  witnessed_count: number;
  waste_events_count: number;
  discrepancy_count: number;
  administrations: ControlledAdminReportItem[];
  discrepancies: ControlledDiscrepancyItem[];
}

export interface VitalReportItem {
  reading_id: string;
  resident_id: string;
  resident_name: string;
  resident_mrn?: string | null;
  vital_definition_id: string;
  vital_code: string;
  vital_name: string;
  value_numeric?: number | null;
  value_text?: string | null;
  unit?: string | null;
  bp_display?: string | null;
  order_id?: string | null;
  medication_name?: string | null;
  recorded_at: string;
  notes?: string | null;
}

export interface VitalsReportRead {
  facility_id: string;
  start_date: string;
  end_date: string;
  total_readings: number;
  items: VitalReportItem[];
}

export interface MissedVariancesSummary {
  expected_slots: number;
  charted_slots: number;
  open_mar_holes: number;
  documented_missed: number;
  timing_variances: number;
  completion_rate_pct: number;
}

export interface MissedVarianceRow {
  variance_type: 'mar_hole' | 'documented_missed' | 'late' | 'early' | string;
  resident_id: string;
  resident_name: string;
  mrn?: string | null;
  order_id: string;
  order_part_id?: string | null;
  medication_name: string;
  rx_number?: string | null;
  scheduled_date: string;
  scheduled_time: string;
  administered_at?: string | null;
  minutes_variance?: number | null;
  clinician_name?: string | null;
  reason?: string | null;
  is_late_entry: boolean;
}

export interface MissedVariancesReportRead {
  facility_id: string;
  start_date: string;
  end_date: string;
  summary: MissedVariancesSummary;
  rows: MissedVarianceRow[];
}

function qs(params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      sp.set(k, String(v));
    }
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export async function fetchMonthlyMarReport(
  params: { year: number; month: number; resident_id?: string | null; facility_id?: string | null },
  ctx?: ApiClientContext
): Promise<ApiResult<MonthlyMarReportRead>> {
  const data = await requestJson<MonthlyMarReportRead>(
    `/api/v1/reports/monthly-mar${qs(params)}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchExceptionReport(
  params: { start_date?: string; end_date?: string; resident_id?: string | null; facility_id?: string | null },
  ctx?: ApiClientContext
): Promise<ApiResult<ExceptionReportRead>> {
  const data = await requestJson<ExceptionReportRead>(
    `/api/v1/reports/exceptions${qs(params)}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchPrnEffectivenessReport(
  params: { start_date?: string; end_date?: string; resident_id?: string | null; facility_id?: string | null },
  ctx?: ApiClientContext
): Promise<ApiResult<PrnEffectivenessReportRead>> {
  const data = await requestJson<PrnEffectivenessReportRead>(
    `/api/v1/reports/prn-effectiveness${qs(params)}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchControlledSubstanceReport(
  params: { start_date?: string; end_date?: string; resident_id?: string | null; facility_id?: string | null },
  ctx?: ApiClientContext
): Promise<ApiResult<ControlledSubstanceReportRead>> {
  const data = await requestJson<ControlledSubstanceReportRead>(
    `/api/v1/reports/controlled-substances${qs(params)}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchVitalsReport(
  params: {
    start_date?: string;
    end_date?: string;
    resident_id?: string | null;
    vital_definition_id?: string | null;
    facility_id?: string | null;
  },
  ctx?: ApiClientContext
): Promise<ApiResult<VitalsReportRead>> {
  const data = await requestJson<VitalsReportRead>(
    `/api/v1/reports/vitals${qs(params)}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchMissedVariancesReport(
  params: {
    start_date?: string;
    end_date?: string;
    resident_id?: string | null;
    med_cart_id?: string | null;
    station_id?: string | null;
    variance_type?: 'all' | 'hole' | 'missed' | 'timing_variance';
    facility_id?: string | null;
  },
  ctx?: ApiClientContext
): Promise<ApiResult<MissedVariancesReportRead>> {
  const data = await requestJson<MissedVariancesReportRead>(
    `/api/v1/reports/missed-variances${qs(params)}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export function downloadCsvFile(filename: string, headers: string[], rows: Array<Array<unknown>>): void {
  const esc = (v: unknown): string => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
