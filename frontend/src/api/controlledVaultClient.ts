// frontend/src/api/controlledVaultClient.ts
// Track 1: Controlled Substances & C-II Narcotics Vault (/api/v1/controlled-vault)

import { SymphonyApiError, type ApiClientContext, type ApiResult } from './regulatoryClient';

const API_BASE =
  (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ?.VITE_API_BASE_URL) ||
  '';

async function requestVaultJson<T>(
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
      if (body?.detail) detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
    } catch {
      // ignore json parse failure
    }
    throw new SymphonyApiError(resp.status, detail);
  }
  return (await resp.json()) as T;
}

export type DeaSchedule = 'II' | 'III' | 'IV' | 'V';

export interface ControlledCardRead {
  id: string;
  org_id: string;
  facility_id: string;
  cart_id?: string | null;
  cart_name?: string | null;
  ekit_id?: string | null;
  ekit_name?: string | null;
  ekit_seal_number?: string | null;
  resident_id?: string | null;
  resident_name?: string | null;
  order_id?: string | null;
  medication_name: string;
  strength?: string | null;
  dosage_form?: string | null;
  dea_schedule: DeaSchedule;
  rx_number?: string | null;
  lot_number?: string | null;
  expires_on?: string | null;
  initial_quantity: number;
  current_balance: number;
  unit: string;
  is_emergency_kit: boolean;
  status: 'active' | 'depleted' | 'discontinued' | 'returned' | 'destroyed';
  received_at: string;
  received_by: string;
  witnessed_by: string;
  latest_ledger_at?: string | null;
}

export interface ReceiveControlledCardPayload {
  facility_id?: string | null;
  cart_id?: string | null;
  assignment_target?: 'resident' | 'ekit';
  ekit_id?: string | null;
  resident_id?: string | null;
  order_id?: string | null;
  medication_name: string;
  strength?: string | null;
  dosage_form?: string | null;
  dea_schedule: DeaSchedule;
  rx_number?: string | null;
  lot_number?: string | null;
  expires_on?: string | null;
  initial_quantity: number;
  unit?: string;
  is_emergency_kit?: boolean;
  witness_user_id?: string | null;
  witness_email?: string | null;
  witness_pin: string;
  notes?: string | null;
}

export interface FacilityEkitRead {
  id: string;
  org_id: string;
  facility_id: string;
  station_id?: string | null;
  station_name?: string | null;
  cart_id?: string | null;
  cart_name?: string | null;
  name: string;
  kit_type: 'controlled' | 'non_controlled' | 'mixed';
  pharmacy_name?: string | null;
  current_seal_number?: string | null;
  last_seal_changed_at?: string | null;
  last_seal_changed_by?: string | null;
  active_card_count: number;
  is_active: boolean;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FacilityEkitCreate {
  facility_id?: string | null;
  station_id?: string | null;
  cart_id?: string | null;
  name: string;
  kit_type?: 'controlled' | 'non_controlled' | 'mixed';
  pharmacy_name?: string | null;
  current_seal_number?: string | null;
}

export interface FacilityEkitUpdate {
  station_id?: string | null;
  clear_station?: boolean;
  cart_id?: string | null;
  name?: string;
  kit_type?: 'controlled' | 'non_controlled' | 'mixed';
  pharmacy_name?: string | null;
  current_seal_number?: string | null;
  is_active?: boolean;
}

export interface ReplaceEkitSealPayload {
  new_seal_number: string;
  reason?: string | null;
  witness_user_id?: string | null;
  witness_email?: string | null;
  witness_pin?: string | null;
}

export interface PullEkitDosePayload {
  card_id: string;
  resident_id: string;
  quantity: number;
  new_seal_number: string;
  witness_user_id?: string | null;
  witness_email?: string | null;
  witness_pin?: string | null;
  mar_administration_id?: string | null;
  notes?: string | null;
}

export interface PullEkitDoseResponse {
  ekit_id: string;
  card_id: string;
  resident_id: string;
  quantity_pulled: number;
  previous_balance: number;
  new_balance: number;
  card_status: string;
  old_seal_number?: string | null;
  new_seal_number: string;
  needs_restock: boolean;
  witness_user_id?: string | null;
  pulled_at: string;
}

export interface EkitLogEntryRead {
  id: string;
  ekit_id: string;
  event_type: 'ekit_dose_pulled' | 'ekit_seal_replaced' | string;
  actor_id?: string | null;
  actor_name?: string | null;
  witness_user_id?: string | null;
  witness_name?: string | null;
  card_id?: string | null;
  medication_name?: string | null;
  resident_id?: string | null;
  resident_name?: string | null;
  quantity_pulled?: number | null;
  new_balance?: number | null;
  old_seal_number?: string | null;
  new_seal_number?: string | null;
  needs_restock: boolean;
  notes?: string | null;
  created_at: string;
}

export interface ShiftReadinessRead {
  enabled: boolean;
  enable_ekits: boolean;
  checked_out_cart_id?: string | null;
  checked_out_cart_name?: string | null;
  active_controlled_card_count: number;
  shift_label?: string | null;
  shift_ends_at?: string | null;
  minutes_until_shift_end?: number | null;
  remaining_scheduled_meds_on_cart: number;
  shift_count_completed_this_shift: boolean;
  should_prompt_shift_count: boolean;
  prompt_reason?: 'shift_ending_soon' | 'med_pass_complete' | 'shift_overdue' | null;
}

export interface WasteControlledCardPayload {
  quantity_wasted: number;
  reason: string;
  witness_user_id?: string | null;
  witness_email?: string | null;
  witness_pin: string;
}

export interface ShiftCountLinePayload {
  card_id: string;
  counted_qty: number;
  note?: string | null;
}

export interface ShiftCountSubmitPayload {
  facility_id?: string | null;
  cart_id: string;
  shift_label: string;
  counts: ShiftCountLinePayload[];
  witness_user_id?: string | null;
  witness_email?: string | null;
  witness_pin: string;
}

export interface ShiftCountResponse {
  shift_count_id: string;
  cart_id: string;
  shift_label: string;
  total_cards_counted: number;
  discrepancy_count: number;
  status: 'balanced' | 'discrepancy_flagged';
  opened_discrepancy_ids: string[];
  completed_at: string;
}

export interface ControlledDiscrepancyRead {
  id: string;
  org_id: string;
  facility_id: string;
  cart_id: string;
  cart_name?: string | null;
  card_id: string;
  medication_name?: string | null;
  dea_schedule?: string | null;
  rx_number?: string | null;
  shift_count_id?: string | null;
  expected_qty: number;
  counted_qty: number;
  variance: number;
  status: 'open' | 'under_investigation' | 'resolved';
  reported_by: string;
  reported_by_name?: string | null;
  witness_user_id?: string | null;
  resolution_note?: string | null;
  resolved_by?: string | null;
  resolved_at?: string | null;
  created_at: string;
}

export interface ResolveDiscrepancyPayload {
  resolution_note: string;
  adjust_balance?: boolean;
  adjusted_balance?: number | null;
  witness_user_id?: string | null;
  witness_email?: string | null;
  witness_pin?: string | null;
}

export interface ControlledLedgerEntryRead {
  id: string;
  card_id: string;
  cart_id: string;
  event_type:
    | 'received'
    | 'administered'
    | 'shift_count'
    | 'waste_destroyed'
    | 'returned_pharmacy'
    | 'discrepancy_flagged'
    | 'discrepancy_resolved';
  previous_balance: number;
  delta: number;
  new_balance: number;
  primary_user_id: string;
  primary_user_name?: string | null;
  witness_user_id?: string | null;
  witness_user_name?: string | null;
  shift_count_id?: string | null;
  mar_administration_id?: string | null;
  notes?: string | null;
  created_at: string;
}

export async function fetchControlledCards(
  params: {
    facility_id?: string | null;
    cart_id?: string | null;
    status?: string | null;
    dea_schedule?: string | null;
    resident_id?: string | null;
  },
  ctx?: ApiClientContext
): Promise<ApiResult<ControlledCardRead[]>> {
  const qs = new URLSearchParams();
  if (params.facility_id) qs.set('facility_id', params.facility_id);
  if (params.cart_id) qs.set('cart_id', params.cart_id);
  if (params.status) qs.set('status', params.status);
  if (params.dea_schedule) qs.set('dea_schedule', params.dea_schedule);
  if (params.resident_id) qs.set('resident_id', params.resident_id);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  const data = await requestVaultJson<ControlledCardRead[]>(
    `/api/v1/controlled-vault/cards${query}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function receiveControlledCard(
  payload: ReceiveControlledCardPayload,
  ctx?: ApiClientContext
): Promise<ApiResult<ControlledCardRead>> {
  const data = await requestVaultJson<ControlledCardRead>(
    '/api/v1/controlled-vault/cards/receive',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function recordControlledWaste(
  cardId: string,
  payload: WasteControlledCardPayload,
  ctx?: ApiClientContext
): Promise<ApiResult<ControlledCardRead>> {
  const data = await requestVaultJson<ControlledCardRead>(
    `/api/v1/controlled-vault/cards/${encodeURIComponent(cardId)}/waste`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function submitControlledShiftCount(
  payload: ShiftCountSubmitPayload,
  ctx?: ApiClientContext
): Promise<ApiResult<ShiftCountResponse>> {
  const data = await requestVaultJson<ShiftCountResponse>(
    '/api/v1/controlled-vault/shift-counts',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchControlledDiscrepancies(
  params: {
    facility_id?: string | null;
    cart_id?: string | null;
    status?: string | null;
  },
  ctx?: ApiClientContext
): Promise<ApiResult<ControlledDiscrepancyRead[]>> {
  const qs = new URLSearchParams();
  if (params.facility_id) qs.set('facility_id', params.facility_id);
  if (params.cart_id) qs.set('cart_id', params.cart_id);
  if (params.status) qs.set('status', params.status);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  const data = await requestVaultJson<ControlledDiscrepancyRead[]>(
    `/api/v1/controlled-vault/discrepancies${query}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function resolveControlledDiscrepancy(
  discrepancyId: string,
  payload: ResolveDiscrepancyPayload,
  ctx?: ApiClientContext
): Promise<ApiResult<ControlledDiscrepancyRead>> {
  const data = await requestVaultJson<ControlledDiscrepancyRead>(
    `/api/v1/controlled-vault/discrepancies/${encodeURIComponent(discrepancyId)}/resolve`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchControlledCardLedger(
  cardId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<ControlledLedgerEntryRead[]>> {
  const data = await requestVaultJson<ControlledLedgerEntryRead[]>(
    `/api/v1/controlled-vault/cards/${encodeURIComponent(cardId)}/ledger`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchFacilityEkits(
  params: { facility_id?: string | null; include_inactive?: boolean },
  ctx?: ApiClientContext
): Promise<ApiResult<FacilityEkitRead[]>> {
  const qs = new URLSearchParams();
  if (params.facility_id) qs.set('facility_id', params.facility_id);
  if (params.include_inactive) qs.set('include_inactive', 'true');
  const query = qs.toString() ? `?${qs.toString()}` : '';
  const data = await requestVaultJson<FacilityEkitRead[]>(
    `/api/v1/controlled-vault/ekits${query}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function createFacilityEkit(
  payload: FacilityEkitCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<FacilityEkitRead>> {
  const data = await requestVaultJson<FacilityEkitRead>(
    '/api/v1/controlled-vault/ekits',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function updateFacilityEkit(
  ekitId: string,
  payload: FacilityEkitUpdate,
  ctx?: ApiClientContext
): Promise<ApiResult<FacilityEkitRead>> {
  const data = await requestVaultJson<FacilityEkitRead>(
    `/api/v1/controlled-vault/ekits/${encodeURIComponent(ekitId)}`,
    { method: 'PATCH', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function replaceEkitSeal(
  ekitId: string,
  payload: ReplaceEkitSealPayload,
  ctx?: ApiClientContext
): Promise<ApiResult<FacilityEkitRead>> {
  const data = await requestVaultJson<FacilityEkitRead>(
    `/api/v1/controlled-vault/ekits/${encodeURIComponent(ekitId)}/replace-seal`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchShiftReadiness(
  facilityId?: string | null,
  ctx?: ApiClientContext
): Promise<ApiResult<ShiftReadinessRead>> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  const data = await requestVaultJson<ShiftReadinessRead>(
    `/api/v1/controlled-vault/shift-readiness${qs}`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}

export async function pullEkitDose(
  ekitId: string,
  payload: PullEkitDosePayload,
  ctx?: ApiClientContext
): Promise<ApiResult<PullEkitDoseResponse>> {
  const data = await requestVaultJson<PullEkitDoseResponse>(
    `/api/v1/controlled-vault/ekits/${encodeURIComponent(ekitId)}/pull-dose`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  return { data, source: 'live' };
}

export async function fetchEkitLog(
  ekitId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<EkitLogEntryRead[]>> {
  const data = await requestVaultJson<EkitLogEntryRead[]>(
    `/api/v1/controlled-vault/ekits/${encodeURIComponent(ekitId)}/log`,
    { method: 'GET' },
    ctx
  );
  return { data, source: 'live' };
}
