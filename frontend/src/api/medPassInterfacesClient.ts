import {
  SymphonyApiError,
  type ApiClientContext,
  type ApiResult,
} from './regulatoryClient';
import { isPreviewModeEnabled } from '../utils/previewMode';
import {
  appendFallbackOrderAudit,
  fallbackInventoryState,
} from './inventoryNarcoticsMockStore';
import {
  computePayloadSha256Hex,
  evaluateHoldParameters,
  fallbackInterfaceState,
  type AdministerMedication,
  type AdministerMedicationRead,
  type HoldParameters,
  type InterfaceMessageCreate,
  type InterfaceMessageRead,
  type InterfaceSourceChannel,
} from './medPassInterfacesMockStore';

export type {
  AdministerMedication,
  AdministerMedicationRead,
  HoldParameters,
  InterfaceMessageCreate,
  InterfaceMessageRead,
  InterfaceSourceChannel,
};

export {
  deriveHoldParameters,
  evaluateHoldParameters,
  SAMPLE_HL7_PAYLOADS,
  SAMPLE_NCPDP_PAYLOADS,
  type HoldBreach,
} from './medPassInterfacesMockStore';

/**
 * Optional local clinical context used strictly in standalone preview fallback
 * when the FastAPI backend is unreachable, so fallback enforces identical
 * C-II / active-override SOX SoD, vital-sign hold, and stock-decrement checks.
 */
export interface AdministerFallbackMetadata {
  residentId: string;
  medicationId: string;
  route: string;
  effectiveSchedule: string;
  hasActiveOverride: boolean;
  holdParameters?: HoldParameters;
  /** When true, indicates the nurse explicitly documented a vital-sign hold. */
  explicitHold?: boolean;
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

function parseHl7Fallback(raw: string): Record<string, unknown> {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const segments: string[] = [];
  const summary: Record<string, unknown> = { segments };

  for (const line of lines) {
    const fields = line.split('|');
    const seg = fields[0]?.toUpperCase();
    if (!seg) continue;
    segments.push(seg);
    if (seg === 'MSH') {
      summary.msh = {
        sending_app: fields[2] ?? null,
        sending_facility: fields[3] ?? null,
        message_type: fields[8] ?? null,
        message_control_id: fields[9] ?? null,
        version_id: fields[11] ?? '2.5.1',
      };
    } else if (seg === 'PID') {
      summary.pid = {
        mrn: fields[3] ?? null,
        patient_ref: fields[5] ?? fields[3] ?? null,
      };
    } else if (seg === 'ORC') {
      summary.orc = {
        order_control: fields[1] ?? null,
        placer_order_number: fields[2] ?? null,
        filler_order_number: fields[3] ?? null,
      };
    } else if (seg === 'RXO') {
      summary.rxo = {
        requested_give: fields[5] ?? null,
        medication_name: fields[7] ?? null,
        strength: fields[9] ?? null,
        route: fields[12] ?? null,
      };
    } else if (seg === 'RXE') {
      summary.rxe = {
        dispense_quantity: fields[2] ?? null,
        refills: fields[6] ?? null,
      };
    }
  }
  return summary;
}

function parseNcpdpFallback(raw: string): Record<string, unknown> {
  const extract = (tag: string): string | null => {
    const m = raw.match(new RegExp(`<${tag}>([^<]+)</${tag}>`, 'i'));
    return m ? m[1].trim() : null;
  };

  const xmlType = extract('MessageType');
  if (xmlType) {
    return {
      segments: ['MESSAGE'],
      message_type: xmlType,
      external_message_id: extract('MessageID'),
      patient_ref: extract('PatientRef'),
      medication: {
        name: extract('MedicationName'),
        dose: extract('Dose'),
      },
      staging_queue_routed: true,
    };
  }

  const kv: Record<string, string> = {};
  const segments: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    const idx = trimmed.indexOf('=');
    if (idx > 0) {
      const k = trimmed.slice(0, idx).trim();
      const v = trimmed.slice(idx + 1).trim();
      segments.push(k.toUpperCase());
      kv[k.toLowerCase()] = v;
    }
  }
  return { segments, ...kv, staging_queue_routed: true };
}

// ============================================================================
// Step 5 eMAR Med-Pass Administration Endpoint
// ============================================================================

/**
 * POST /api/v1/emar/administer
 * Executes a medication administration with vital-sign hold guardrails,
 * C-II / active-override SOX SoD dual-witness verification, and optional
 * atomic facility inventory decrement.
 */
export async function administerMedicationApi(
  payload: AdministerMedication,
  ctx?: ApiClientContext,
  fallbackMeta?: AdministerFallbackMetadata
): Promise<ApiResult<AdministerMedicationRead>> {
  const live = await requestLiveJson<AdministerMedicationRead>(
    '/api/v1/emar/administer',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  // Standalone preview fallback mirroring backend/app/api/v1/emar.py rules
  const verifier = ctx?.fallbackWitnessVerifier;
  const actorId = ctx?.actorId ?? 'STAFF-002';
  const facilityId = ctx?.facilityId ?? 'comm-willowbrook';

  if (verifier && !verifier.isClinicalRole) {
    throw new SymphonyApiError(
      403,
      'Only licensed clinical/eMAR staff may record medication administration.'
    );
  }

  if (!payload.medication_order_id) {
    throw new SymphonyApiError(404, 'Medication order not found.');
  }

  if (!payload.dose_given || !payload.dose_given.trim()) {
    throw new SymphonyApiError(422, 'dose_given is required.');
  }

  if (
    payload.pain_scale != null &&
    (payload.pain_scale < 0 || payload.pain_scale > 10)
  ) {
    throw new SymphonyApiError(422, 'pain_scale must be between 0 and 10.');
  }

  const effectiveSchedule = fallbackMeta?.effectiveSchedule ?? 'Legend';
  const hasActiveOverride = Boolean(fallbackMeta?.hasActiveOverride || payload.override_id);
  const requiresDualWitness = effectiveSchedule === 'C-II' || hasActiveOverride;

  let witnessedBy: string | null = null;
  if (requiresDualWitness) {
    if (!payload.witness_id) {
      throw new SymphonyApiError(
        400,
        hasActiveOverride
          ? 'Active controlled override requires independent clinical witness co-sign.'
          : `${effectiveSchedule} medication requires independent clinical witness co-sign.`
      );
    }
    if (payload.witness_id === actorId) {
      throw new SymphonyApiError(
        403,
        'Clinician cannot witness their own administration (Segregation of Duties).'
      );
    }
    if (!payload.witness_pin || payload.witness_pin.trim().length < 4) {
      throw new SymphonyApiError(
        401,
        'Witness shift PIN required for controlled-substance administration.'
      );
    }
    if (verifier) {
      if (!verifier.isValidWitness(payload.witness_id, facilityId)) {
        throw new SymphonyApiError(
          403,
          'Witness must be an active clinical staff member assigned to this facility.'
        );
      }
      if (!verifier.verifyPin(payload.witness_id, payload.witness_pin)) {
        throw new SymphonyApiError(401, 'Invalid witness shift PIN.');
      }
    }
    witnessedBy = payload.witness_id;
  }

  // Evaluate vital-sign hold parameters
  const breaches = evaluateHoldParameters(
    {
      systolic_bp: payload.systolic_bp,
      diastolic_bp: payload.diastolic_bp,
      heart_rate: payload.heart_rate,
      temperature: payload.temperature,
      oxygen_saturation: payload.oxygen_saturation,
      respiratory_rate: payload.respiratory_rate,
    },
    fallbackMeta?.holdParameters ?? {}
  );

  const wasHeld = breaches.length > 0 || Boolean(fallbackMeta?.explicitHold);
  const holdReason =
    breaches.length > 0
      ? breaches.map((b) => b.message).join('; ')
      : fallbackMeta?.explicitHold
        ? payload.notes || 'Vital-sign hold documented per clinical judgment'
        : null;

  // Atomic inventory decrement when administered (not held or refused)
  let inventoryDecremented = false;
  if (payload.inventory_id && !wasHeld && !payload.was_refused) {
    const invItem = fallbackInventoryState.inventory.find(
      (i) => i.id === payload.inventory_id
    );
    if (!invItem) {
      throw new SymphonyApiError(404, 'Inventory item not found in this facility.');
    }
    const currentQty = Number(invItem.quantity_on_hand);
    if (currentQty - 1 < 0) {
      throw new SymphonyApiError(
        400,
        'Insufficient stock: administration would drop quantity below zero.'
      );
    }
    invItem.quantity_on_hand = String(currentQty - 1);
    invItem.updated_at = new Date().toISOString();
    inventoryDecremented = true;
  }

  const nowIso = new Date().toISOString();
  const result: AdministerMedicationRead = {
    administration_id: `adm-${Date.now().toString(36)}`,
    resident_id: fallbackMeta?.residentId ?? 'SYNTH-0001',
    medication_id: fallbackMeta?.medicationId ?? payload.medication_order_id,
    dose_given: payload.dose_given,
    route: fallbackMeta?.route ?? 'PO',
    administered_at: nowIso,
    was_held: wasHeld,
    hold_reason: holdReason,
    was_refused: Boolean(payload.was_refused),
    refusal_reason: payload.was_refused ? (payload.refusal_reason ?? null) : null,
    witnessed_by: witnessedBy,
    systolic_bp: payload.systolic_bp ?? null,
    diastolic_bp: payload.diastolic_bp ?? null,
    heart_rate: payload.heart_rate ?? null,
    temperature: payload.temperature != null ? String(payload.temperature) : null,
    oxygen_saturation: payload.oxygen_saturation ?? null,
    inventory_decremented: inventoryDecremented,
    override_applied: hasActiveOverride,
    audit_logged: true,
  };

  appendFallbackOrderAudit(payload.medication_order_id, {
    event_type: wasHeld
      ? 'MED_HOLD_VITAL_GUARD'
      : payload.was_refused
        ? 'MED_REFUSED'
        : witnessedBy
          ? 'CONTROLLED_MED_ADMIN'
          : 'MED_ADMIN',
    actor_id: actorId,
    actor_role: ctx?.actorRole ?? 'rn',
    source_channel: 'web',
    operation: 'UPDATE',
    before_data: { status: 'due-now' },
    after_data: {
      status: wasHeld ? 'held' : payload.was_refused ? 'held' : 'completed',
      dose_given: payload.dose_given,
      ...(payload.systolic_bp != null ? { systolic_bp: payload.systolic_bp } : {}),
      ...(payload.heart_rate != null ? { heart_rate: payload.heart_rate } : {}),
      ...(holdReason ? { hold_reason: holdReason } : {}),
      ...(inventoryDecremented ? { inventory_decremented: true, inventory_id: payload.inventory_id } : {}),
      ...(hasActiveOverride ? { override_applied: true, override_id: payload.override_id } : {}),
    },
    approver_id: witnessedBy,
    reason_code: wasHeld
      ? 'VITAL_SIGN_HOLD_BREACH'
      : payload.was_refused
        ? 'RESIDENT_REFUSED'
        : null,
  });

  return { data: result, source: 'fallback' };
}

// ============================================================================
// Step 5 Inbound HL7 v2.5.1 & NCPDP SCRIPT Pharmacy Interface Endpoints
// ============================================================================

/**
 * GET /api/v1/interfaces/messages
 * Lists inbound HL7/NCPDP pharmacy messages with optional source_channel filter.
 */
export async function fetchInterfaceMessages(
  params?: { source_channel?: InterfaceSourceChannel | null },
  ctx?: ApiClientContext
): Promise<ApiResult<InterfaceMessageRead[]>> {
  const sp = new URLSearchParams();
  if (params?.source_channel) sp.set('source_channel', params.source_channel);
  const qs = sp.toString() ? `?${sp.toString()}` : '';

  const live = await requestLiveJson<InterfaceMessageRead[]>(
    `/api/v1/interfaces/messages${qs}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  let rows = fallbackInterfaceState.messages;
  if (params?.source_channel) {
    rows = rows.filter((m) => m.source_channel === params.source_channel);
  }
  return { data: rows.map((m) => structuredClone(m)), source: 'fallback' };
}

async function submitInterfaceMessageInternal(
  endpoint: '/api/v1/interfaces/hl7' | '/api/v1/interfaces/ncpdp',
  expectedChannel: InterfaceSourceChannel,
  payload: InterfaceMessageCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<InterfaceMessageRead>> {
  const normalizedPayload: InterfaceMessageCreate = {
    ...payload,
    source_channel: payload.source_channel || expectedChannel,
  };

  const live = await requestLiveJson<InterfaceMessageRead>(
    endpoint,
    { method: 'POST', body: JSON.stringify(normalizedPayload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  if (!normalizedPayload.external_message_id.trim()) {
    throw new SymphonyApiError(422, 'external_message_id is required for idempotency.');
  }
  if (!normalizedPayload.raw_payload.trim()) {
    throw new SymphonyApiError(422, 'raw_payload cannot be empty.');
  }

  const facilityId = ctx?.facilityId ?? 'comm-willowbrook';
  const payloadHash = await computePayloadSha256Hex(normalizedPayload.raw_payload);
  const nowIso = new Date().toISOString();

  // Check idempotency by (facility_id, external_message_id)
  const existing = fallbackInterfaceState.messages.find(
    (m) =>
      m.external_message_id === normalizedPayload.external_message_id &&
      m.processing_status !== 'duplicate_ignored'
  );

  const parsedSummary =
    expectedChannel === 'hl7_interface'
      ? parseHl7Fallback(normalizedPayload.raw_payload)
      : parseNcpdpFallback(normalizedPayload.raw_payload);

  if (existing) {
    const dupRecord: InterfaceMessageRead = {
      id: `ifm-dup-${Date.now().toString(36)}`,
      facility_id: facilityId,
      source_channel: expectedChannel,
      message_type: normalizedPayload.message_type,
      external_message_id: normalizedPayload.external_message_id,
      sending_pharmacy_name:
        normalizedPayload.sending_pharmacy_name ?? existing.sending_pharmacy_name ?? null,
      sending_pharmacy_ncpdp_id:
        normalizedPayload.sending_pharmacy_ncpdp_id ?? existing.sending_pharmacy_ncpdp_id ?? null,
      raw_payload_hash: payloadHash,
      parsed_summary_jsonb: {
        ...parsedSummary,
        deduplication: `Duplicate external_message_id "${normalizedPayload.external_message_id}" matched original message ${existing.id}; replay safely ignored.`,
      },
      processing_status: 'duplicate_ignored',
      error_detail: null,
      created_at: nowIso,
    };
    fallbackInterfaceState.messages.unshift(dupRecord);
    return { data: structuredClone(dupRecord), source: 'fallback' };
  }

  // Validate basic format to demonstrate 'rejected' handling if malformed
  const isMalformedHl7 =
    expectedChannel === 'hl7_interface' && !normalizedPayload.raw_payload.includes('MSH|');
  const created: InterfaceMessageRead = {
    id: `ifm-${expectedChannel === 'hl7_interface' ? 'hl7' : 'ncpdp'}-${Date.now().toString(36)}`,
    facility_id: facilityId,
    source_channel: expectedChannel,
    message_type: normalizedPayload.message_type,
    external_message_id: normalizedPayload.external_message_id,
    sending_pharmacy_name: normalizedPayload.sending_pharmacy_name ?? null,
    sending_pharmacy_ncpdp_id: normalizedPayload.sending_pharmacy_ncpdp_id ?? null,
    raw_payload_hash: payloadHash,
    parsed_summary_jsonb: parsedSummary,
    processing_status: isMalformedHl7 ? 'rejected' : 'processed',
    error_detail: isMalformedHl7
      ? 'Missing required HL7 v2.5.1 MSH header segment.'
      : null,
    created_at: nowIso,
  };
  fallbackInterfaceState.messages.unshift(created);
  return { data: structuredClone(created), source: 'fallback' };
}

/**
 * POST /api/v1/interfaces/hl7
 */
export async function submitHl7Message(
  payload: InterfaceMessageCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<InterfaceMessageRead>> {
  return submitInterfaceMessageInternal('/api/v1/interfaces/hl7', 'hl7_interface', payload, ctx);
}

/**
 * POST /api/v1/interfaces/ncpdp
 */
export async function submitNcpdpMessage(
  payload: InterfaceMessageCreate,
  ctx?: ApiClientContext
): Promise<ApiResult<InterfaceMessageRead>> {
  return submitInterfaceMessageInternal(
    '/api/v1/interfaces/ncpdp',
    'ncpdp_interface',
    payload,
    ctx
  );
}
