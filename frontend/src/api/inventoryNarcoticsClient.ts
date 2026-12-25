import {
  SymphonyApiError,
  type ApiClientContext,
  type ApiResult,
} from './regulatoryClient';
import { isPreviewModeEnabled } from '../utils/previewMode';
import {
  fallbackInventoryState,
  type CycleFillBatchCreate,
  type CycleFillBatchRead,
  type CycleFillReconcile,
  type DiscrepancySummary,
  type FacilityInventoryCreate,
  type FacilityInventoryRead,
  type InventoryAdjustment,
  type InventoryReorderAlert,
  type NarcoticShiftCountCreate,
  type NarcoticShiftCountRead,
  type NarcoticShiftCountResolve,
  type NarcoticWasteEventCreate,
  type NarcoticWasteEventRead,
  type OrderAuditEntryRead,
} from './inventoryNarcoticsMockStore';

export type {
  CycleFillBatchCreate,
  CycleFillBatchRead,
  CycleFillReconcile,
  DiscrepancySummary,
  FacilityInventoryCreate,
  FacilityInventoryRead,
  InventoryAdjustment,
  InventoryReorderAlert,
  NarcoticShiftCountCreate,
  NarcoticShiftCountRead,
  NarcoticShiftCountResolve,
  NarcoticWasteEventCreate,
  NarcoticWasteEventRead,
  OrderAuditEntryRead,
};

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

// ============================================================================
// Inventory Endpoints
// ============================================================================

export async function fetchInventory(
  params?: { storage_location?: string; controlled_schedule?: string },
  ctx?: ApiClientContext
): Promise<ApiResult<FacilityInventoryRead[]>> {
  const sp = new URLSearchParams();
  if (params?.storage_location) sp.set('storage_location', params.storage_location);
  if (params?.controlled_schedule) sp.set('controlled_schedule', params.controlled_schedule);
  const qs = sp.toString() ? `?${sp.toString()}` : '';

  const live = await requestLiveJson<FacilityInventoryRead[]>(
    `/api/v1/inventory${qs}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  let items = fallbackInventoryState.inventory.filter((i) => i.is_active);
  if (params?.storage_location) {
    items = items.filter((i) => i.storage_location === params.storage_location);
  }
  if (params?.controlled_schedule) {
    items = items.filter((i) => i.controlled_schedule === params.controlled_schedule);
  }
  return { data: items.map((i) => structuredClone(i)), source: 'fallback' };
}

export async function createInventoryItem(
  payload: FacilityInventoryCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<FacilityInventoryRead>> {
  const live = await requestLiveJson<FacilityInventoryRead>(
    '/api/v1/inventory',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const qty = Number(payload.quantity_on_hand);
  if (Number.isNaN(qty) || qty < 0) {
    throw new SymphonyApiError(400, 'Initial quantity_on_hand cannot be negative.');
  }

  const nowIso = new Date().toISOString();
  const created: FacilityInventoryRead = {
    id: `inv-${Date.now().toString(36)}`,
    facility_id: payload.facility_id,
    resident_id: payload.resident_id ?? null,
    rxcui: payload.rxcui,
    ndc: payload.ndc ?? null,
    medication_name: payload.medication_name,
    controlled_schedule: payload.controlled_schedule ?? 'Legend',
    lot_number: payload.lot_number ?? null,
    expiration_date: payload.expiration_date ?? null,
    quantity_on_hand: String(payload.quantity_on_hand),
    unit_of_measure: payload.unit_of_measure || 'tablet',
    reorder_threshold: String(payload.reorder_threshold),
    storage_location: payload.storage_location || 'med_cart_a',
    is_active: payload.is_active ?? true,
    created_at: nowIso,
    updated_at: nowIso,
  };
  fallbackInventoryState.inventory.unshift(created);
  return { data: structuredClone(created), source: 'fallback' };
}

export async function adjustInventoryItem(
  itemId: string,
  payload: InventoryAdjustment,
  ctx?: ApiClientContext
): Promise<ApiResult<FacilityInventoryRead>> {
  const live = await requestLiveJson<FacilityInventoryRead>(
    `/api/v1/inventory/${encodeURIComponent(itemId)}/adjust`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const item = fallbackInventoryState.inventory.find((i) => i.id === itemId);
  if (!item) {
    throw new SymphonyApiError(404, `Inventory item ${itemId} not found.`);
  }
  const current = Number(item.quantity_on_hand);
  const delta = Number(payload.quantity_delta);
  if (Number.isNaN(delta) || delta === 0) {
    throw new SymphonyApiError(400, 'Adjustment quantity_delta must be a non-zero number.');
  }
  const nextQty = current + delta;
  if (nextQty < 0) {
    throw new SymphonyApiError(
      400,
      `Adjustment would result in negative inventory (${current} + ${delta} = ${nextQty}).`
    );
  }
  item.quantity_on_hand = String(nextQty);
  item.updated_at = new Date().toISOString();
  return { data: structuredClone(item), source: 'fallback' };
}

export async function fetchReorderAlerts(
  ctx?: ApiClientContext
): Promise<ApiResult<InventoryReorderAlert[]>> {
  const live = await requestLiveJson<InventoryReorderAlert[]>(
    '/api/v1/inventory/reorder-alerts',
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const alerts: InventoryReorderAlert[] = fallbackInventoryState.inventory
    .filter((i) => i.is_active && Number(i.quantity_on_hand) <= Number(i.reorder_threshold))
    .map((i) => ({
      id: i.id,
      facility_id: i.facility_id,
      rxcui: i.rxcui,
      medication_name: i.medication_name,
      quantity_on_hand: i.quantity_on_hand,
      reorder_threshold: i.reorder_threshold,
      storage_location: i.storage_location,
    }));
  return { data: alerts, source: 'fallback' };
}

// ============================================================================
// Cycle-Fill Batch Endpoints
// ============================================================================

export async function fetchCycleFillBatches(
  ctx?: ApiClientContext
): Promise<ApiResult<CycleFillBatchRead[]>> {
  const live = await requestLiveJson<CycleFillBatchRead[]>(
    '/api/v1/inventory/cycle-fill-batches',
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  return {
    data: fallbackInventoryState.batches.map((b) => structuredClone(b)),
    source: 'fallback',
  };
}

export async function createCycleFillBatch(
  payload: CycleFillBatchCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<CycleFillBatchRead>> {
  const live = await requestLiveJson<CycleFillBatchRead>(
    '/api/v1/inventory/cycle-fill-batches',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const nowIso = new Date().toISOString();
  const created: CycleFillBatchRead = {
    id: `cf-batch-${Date.now().toString(36)}`,
    facility_id: payload.facility_id,
    external_batch_id: payload.external_batch_id,
    pharmacy_name: payload.pharmacy_name,
    pharmacy_ncpdp_id: payload.pharmacy_ncpdp_id,
    source_channel: payload.source_channel || 'manual',
    cycle_start_date: payload.cycle_start_date,
    cycle_end_date: payload.cycle_end_date,
    expected_quantity: String(payload.expected_quantity),
    received_quantity: String(payload.received_quantity),
    discrepancy_notes: payload.discrepancy_notes ?? null,
    status: 'staged',
    reconciled_by: null,
    reconciled_at: null,
    created_at: nowIso,
    updated_at: nowIso,
  };
  fallbackInventoryState.batches.unshift(created);
  return { data: structuredClone(created), source: 'fallback' };
}

export async function reconcileCycleFillBatch(
  batchId: string,
  payload: CycleFillReconcile,
  ctx?: ApiClientContext
): Promise<ApiResult<CycleFillBatchRead>> {
  const live = await requestLiveJson<CycleFillBatchRead>(
    `/api/v1/inventory/cycle-fill-batches/${encodeURIComponent(batchId)}/reconcile`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const verifier = ctx?.fallbackWitnessVerifier;
  if (verifier && !verifier.isAdminRole && !verifier.isClinicalRole) {
    throw new SymphonyApiError(
      403,
      'Admin or licensed clinical role required to reconcile pharmacy cycle-fill batches.'
    );
  }

  const batch = fallbackInventoryState.batches.find((b) => b.id === batchId);
  if (!batch) {
    throw new SymphonyApiError(404, `Cycle-fill batch ${batchId} not found.`);
  }
  const received = Number(payload.received_quantity);
  if (Number.isNaN(received) || received < 0) {
    throw new SymphonyApiError(400, 'Received quantity must be zero or greater.');
  }

  const expected = Number(batch.expected_quantity);
  const nowIso = new Date().toISOString();
  batch.received_quantity = String(received);
  batch.discrepancy_notes = payload.discrepancy_notes ?? null;
  batch.status = received === expected ? 'reconciled' : 'discrepancy_hold';
  batch.reconciled_by = ctx?.actorId ?? 'ADMIN';
  batch.reconciled_at = nowIso;
  batch.updated_at = nowIso;
  return { data: structuredClone(batch), source: 'fallback' };
}

// ============================================================================
// Narcotics Shift Counts & Wastage Endpoints (SOX SoD)
// ============================================================================

export async function fetchNarcoticShiftCounts(
  ctx?: ApiClientContext
): Promise<ApiResult<NarcoticShiftCountRead[]>> {
  const live = await requestLiveJson<NarcoticShiftCountRead[]>(
    '/api/v1/narcotics/shift-counts',
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  return {
    data: fallbackInventoryState.shiftCounts.map((c) => structuredClone(c)),
    source: 'fallback',
  };
}

export async function createNarcoticShiftCount(
  payload: NarcoticShiftCountCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<NarcoticShiftCountRead>> {
  const live = await requestLiveJson<NarcoticShiftCountRead>(
    '/api/v1/narcotics/shift-counts',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const verifier = ctx?.fallbackWitnessVerifier;
  const facilityId = ctx?.facilityId ?? payload.facility_id;
  if (verifier && !verifier.isClinicalRole) {
    throw new SymphonyApiError(
      403,
      'Licensed clinical role required to record shift narcotic counts.'
    );
  }
  if (payload.incoming_witness_id === payload.outgoing_clinician_id) {
    throw new SymphonyApiError(
      403,
      'Self-witnessing rejected: outgoing_clinician_id cannot equal incoming_witness_id (SOX SoD).'
    );
  }
  if (verifier && !verifier.isValidWitness(payload.incoming_witness_id, facilityId)) {
    throw new SymphonyApiError(
      403,
      'Witness must be an active clinical staff member assigned to this facility.'
    );
  }
  if (!payload.witness_pin || (verifier && !verifier.verifyPin(payload.incoming_witness_id, payload.witness_pin))) {
    throw new SymphonyApiError(
      401,
      'Invalid witness shift PIN. Enter the witness’s 6-digit PIN (or 123456 in synthetic preview).'
    );
  }

  const expected = Number(payload.expected_count);
  const actual = Number(payload.actual_count);
  const waste = Number(payload.waste_amount);
  const delta = actual + waste - expected;

  const created: NarcoticShiftCountRead = {
    id: `nsc-${Date.now().toString(36)}`,
    facility_id: payload.facility_id,
    inventory_id: payload.inventory_id,
    rxcui: payload.rxcui,
    medication_name: payload.medication_name,
    controlled_schedule: payload.controlled_schedule,
    shift_label: payload.shift_label,
    outgoing_clinician_id: payload.outgoing_clinician_id,
    incoming_witness_id: payload.incoming_witness_id,
    witness_pin: '******',
    expected_count: String(expected),
    actual_count: String(actual),
    waste_amount: String(waste),
    clinical_reason: payload.clinical_reason ?? null,
    discrepancy_delta: String(delta),
    discrepancy_status: delta === 0 ? 'matched' : 'unresolved',
    created_at: new Date().toISOString(),
  };
  fallbackInventoryState.shiftCounts.unshift(created);
  return { data: structuredClone(created), source: 'fallback' };
}

export async function resolveNarcoticDiscrepancy(
  countId: string,
  payload: NarcoticShiftCountResolve,
  ctx?: ApiClientContext
): Promise<ApiResult<NarcoticShiftCountRead>> {
  const live = await requestLiveJson<NarcoticShiftCountRead>(
    `/api/v1/narcotics/shift-counts/${encodeURIComponent(countId)}/resolve`,
    { method: 'PATCH', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const verifier = ctx?.fallbackWitnessVerifier;
  const roleCode = (ctx?.actorRole ?? '').toUpperCase();
  const canResolve =
    Boolean(verifier?.isAdminRole) ||
    ['RN', 'DON', 'RPH', 'ADMIN', 'CORP'].includes(roleCode);
  if (!canResolve) {
    throw new SymphonyApiError(
      403,
      'Only DON / RN Supervisor / RPh / org_admin / super_admin may resolve narcotic count discrepancies.'
    );
  }

  const target = fallbackInventoryState.shiftCounts.find((c) => c.id === countId);
  if (!target) {
    throw new SymphonyApiError(404, `Narcotic shift count ${countId} not found.`);
  }
  target.discrepancy_status = payload.discrepancy_status || 'resolved';
  if (payload.resolution_notes) {
    target.clinical_reason = `${target.clinical_reason ? `${target.clinical_reason} | ` : ''}Resolved (${ctx?.actorId ?? 'DON'}): ${payload.resolution_notes}`;
  }
  return { data: structuredClone(target), source: 'fallback' };
}

export async function fetchDiscrepancySummary(
  ctx?: ApiClientContext
): Promise<ApiResult<DiscrepancySummary>> {
  const live = await requestLiveJson<DiscrepancySummary>(
    '/api/v1/narcotics/discrepancy-summary',
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const unresolved = fallbackInventoryState.shiftCounts.filter(
    (c) => c.discrepancy_status === 'unresolved'
  );
  const totalDelta = unresolved.reduce((acc, c) => acc + Number(c.discrepancy_delta), 0);
  return {
    data: {
      facility_id: ctx?.facilityId ?? 'comm-willowbrook',
      unresolved_count: unresolved.length,
      total_delta: String(totalDelta),
    },
    source: 'fallback',
  };
}

export async function fetchNarcoticWasteEvents(
  ctx?: ApiClientContext
): Promise<ApiResult<NarcoticWasteEventRead[]>> {
  const live = await requestLiveJson<NarcoticWasteEventRead[]>(
    '/api/v1/narcotics/waste-events',
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  return {
    data: fallbackInventoryState.wasteEvents.map((w) => structuredClone(w)),
    source: 'fallback',
  };
}

export async function createNarcoticWasteEvent(
  payload: NarcoticWasteEventCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<NarcoticWasteEventRead>> {
  const live = await requestLiveJson<NarcoticWasteEventRead>(
    '/api/v1/narcotics/waste-events',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const verifier = ctx?.fallbackWitnessVerifier;
  const facilityId = ctx?.facilityId ?? payload.facility_id;
  if (verifier && !verifier.isClinicalRole) {
    throw new SymphonyApiError(
      403,
      'Licensed clinical role required to document controlled substance wastage.'
    );
  }
  if (payload.incoming_witness_id === payload.outgoing_clinician_id) {
    throw new SymphonyApiError(
      403,
      'Self-witnessing rejected: outgoing_clinician_id cannot equal incoming_witness_id (SOX SoD).'
    );
  }
  if (verifier && !verifier.isValidWitness(payload.incoming_witness_id, facilityId)) {
    throw new SymphonyApiError(
      403,
      'Witness must be an active clinical staff member assigned to this facility.'
    );
  }
  if (!payload.witness_pin || (verifier && !verifier.verifyPin(payload.incoming_witness_id, payload.witness_pin))) {
    throw new SymphonyApiError(
      401,
      'Invalid witness shift PIN. Enter the witness’s 6-digit PIN (or 123456 in synthetic preview).'
    );
  }

  const amount = Number(payload.waste_amount);
  if (Number.isNaN(amount) || amount <= 0) {
    throw new SymphonyApiError(400, 'Wastage amount must be greater than zero.');
  }

  const created: NarcoticWasteEventRead = {
    id: `nwe-${Date.now().toString(36)}`,
    facility_id: payload.facility_id,
    inventory_id: payload.inventory_id,
    rxcui: payload.rxcui,
    medication_name: payload.medication_name,
    controlled_schedule: payload.controlled_schedule,
    shift_label: payload.shift_label,
    outgoing_clinician_id: payload.outgoing_clinician_id,
    incoming_witness_id: payload.incoming_witness_id,
    witness_pin: '******',
    waste_amount: String(amount),
    clinical_reason: payload.clinical_reason,
    created_at: new Date().toISOString(),
  };
  fallbackInventoryState.wasteEvents.unshift(created);
  return { data: structuredClone(created), source: 'fallback' };
}

// ============================================================================
// Unified Medication Order Change History (Surveyor-Ready Audit Timeline)
// ============================================================================

export async function fetchOrderHistory(
  orderId: string,
  ctx?: ApiClientContext
): Promise<ApiResult<OrderAuditEntryRead[]>> {
  const live = await requestLiveJson<OrderAuditEntryRead[]>(
    `/api/v1/emar/orders/${encodeURIComponent(orderId)}/history`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const entries = fallbackInventoryState.orderHistory[orderId] ?? [
    {
      id: 4099,
      event_id: `evt-${orderId.toLowerCase()}-seed`,
      event_type: 'MEDICATION_ORDER_CREATED',
      actor_id: 'SYSTEM-HL7',
      actor_role: 'PHARMACY_GW',
      session_id: null,
      org_id: 'corp-welltower',
      facility_id: ctx?.facilityId ?? 'comm-willowbrook',
      source_channel: 'hl7_interface',
      table_name: 'core_emar.medication_orders',
      record_id: orderId,
      operation: 'INSERT',
      before_data: null,
      after_data: { order_id: orderId, status: 'active', verified: true },
      reason_code: 'HL7_OMP_O09_ADMISSION_SYNC',
      approver_id: 'STAFF-002',
      created_at: '2026-12-01T08:00:00Z',
    },
  ];
  return { data: entries.map((e) => structuredClone(e)), source: 'fallback' };
}
