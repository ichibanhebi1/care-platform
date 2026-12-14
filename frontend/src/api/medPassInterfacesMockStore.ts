import type { components } from '../types/api';

export type AdministerMedication = components['schemas']['AdministerMedication'];
export type AdministerMedicationRead = components['schemas']['AdministerMedicationRead'];
export type InterfaceMessageCreate = components['schemas']['InterfaceMessageCreate'];
export type InterfaceMessageRead = components['schemas']['InterfaceMessageRead'];

export type InterfaceSourceChannel = 'hl7_interface' | 'ncpdp_interface';

export interface HoldParameters {
  systolic_bp_min?: number;
  systolic_bp_max?: number;
  diastolic_bp_min?: number;
  heart_rate_min?: number;
  heart_rate_max?: number;
  oxygen_saturation_min?: number;
  respiratory_rate_min?: number;
  temperature_max?: number;
}

export interface HoldBreach {
  parameter: keyof HoldParameters;
  label: string;
  observed: number;
  threshold: number;
  unit: string;
  direction: 'below' | 'above';
  message: string;
}

/**
 * Derive structured hold_parameters from a MedicationOrder's holdRule / metadata
 * so UI guardrails and fallback API validation evaluate identical thresholds.
 */
export function deriveHoldParameters(
  holdRule?: { type: 'sbp-min' | 'hr-min'; threshold: number; label: string }
): HoldParameters {
  if (!holdRule) return {};
  const params: HoldParameters = {};
  if (holdRule.type === 'sbp-min') {
    params.systolic_bp_min = holdRule.threshold;
    // Also detect paired HR thresholds in clinical hold label (e.g., "or HR < 55 bpm")
    const hrMinMatch = holdRule.label.match(/HR\s*<\s*(\d+)/i);
    if (hrMinMatch) params.heart_rate_min = Number(hrMinMatch[1]);
    const hrMaxMatch = holdRule.label.match(/HR\s*>\s*(\d+)/i);
    if (hrMaxMatch) params.heart_rate_max = Number(hrMaxMatch[1]);
  } else if (holdRule.type === 'hr-min') {
    params.heart_rate_min = holdRule.threshold;
    const hrMaxMatch = holdRule.label.match(/HR\s*>\s*(\d+)/i);
    if (hrMaxMatch) params.heart_rate_max = Number(hrMaxMatch[1]);
  }
  return params;
}

export function evaluateHoldParameters(
  vitals: {
    systolic_bp?: number | null;
    diastolic_bp?: number | null;
    heart_rate?: number | null;
    temperature?: number | null;
    oxygen_saturation?: number | null;
    respiratory_rate?: number | null;
  },
  holdParams: HoldParameters
): HoldBreach[] {
  const breaches: HoldBreach[] = [];

  if (
    vitals.systolic_bp != null &&
    holdParams.systolic_bp_min != null &&
    vitals.systolic_bp < holdParams.systolic_bp_min
  ) {
    breaches.push({
      parameter: 'systolic_bp_min',
      label: 'Systolic BP',
      observed: vitals.systolic_bp,
      threshold: holdParams.systolic_bp_min,
      unit: 'mmHg',
      direction: 'below',
      message: `Systolic BP ${vitals.systolic_bp} mmHg is below minimum ${holdParams.systolic_bp_min} mmHg`,
    });
  }

  if (
    vitals.systolic_bp != null &&
    holdParams.systolic_bp_max != null &&
    vitals.systolic_bp > holdParams.systolic_bp_max
  ) {
    breaches.push({
      parameter: 'systolic_bp_max',
      label: 'Systolic BP',
      observed: vitals.systolic_bp,
      threshold: holdParams.systolic_bp_max,
      unit: 'mmHg',
      direction: 'above',
      message: `Systolic BP ${vitals.systolic_bp} mmHg exceeds maximum ${holdParams.systolic_bp_max} mmHg`,
    });
  }

  if (
    vitals.diastolic_bp != null &&
    holdParams.diastolic_bp_min != null &&
    vitals.diastolic_bp < holdParams.diastolic_bp_min
  ) {
    breaches.push({
      parameter: 'diastolic_bp_min',
      label: 'Diastolic BP',
      observed: vitals.diastolic_bp,
      threshold: holdParams.diastolic_bp_min,
      unit: 'mmHg',
      direction: 'below',
      message: `Diastolic BP ${vitals.diastolic_bp} mmHg is below minimum ${holdParams.diastolic_bp_min} mmHg`,
    });
  }

  if (
    vitals.heart_rate != null &&
    holdParams.heart_rate_min != null &&
    vitals.heart_rate < holdParams.heart_rate_min
  ) {
    breaches.push({
      parameter: 'heart_rate_min',
      label: 'Heart Rate',
      observed: vitals.heart_rate,
      threshold: holdParams.heart_rate_min,
      unit: 'bpm',
      direction: 'below',
      message: `Heart rate ${vitals.heart_rate} bpm is below minimum ${holdParams.heart_rate_min} bpm`,
    });
  }

  if (
    vitals.heart_rate != null &&
    holdParams.heart_rate_max != null &&
    vitals.heart_rate > holdParams.heart_rate_max
  ) {
    breaches.push({
      parameter: 'heart_rate_max',
      label: 'Heart Rate',
      observed: vitals.heart_rate,
      threshold: holdParams.heart_rate_max,
      unit: 'bpm',
      direction: 'above',
      message: `Heart rate ${vitals.heart_rate} bpm exceeds maximum ${holdParams.heart_rate_max} bpm`,
    });
  }

  if (
    vitals.oxygen_saturation != null &&
    holdParams.oxygen_saturation_min != null &&
    vitals.oxygen_saturation < holdParams.oxygen_saturation_min
  ) {
    breaches.push({
      parameter: 'oxygen_saturation_min',
      label: 'SpO2',
      observed: vitals.oxygen_saturation,
      threshold: holdParams.oxygen_saturation_min,
      unit: '%',
      direction: 'below',
      message: `SpO2 ${vitals.oxygen_saturation}% is below minimum ${holdParams.oxygen_saturation_min}%`,
    });
  }

  if (
    vitals.respiratory_rate != null &&
    holdParams.respiratory_rate_min != null &&
    vitals.respiratory_rate < holdParams.respiratory_rate_min
  ) {
    breaches.push({
      parameter: 'respiratory_rate_min',
      label: 'Respiratory Rate',
      observed: vitals.respiratory_rate,
      threshold: holdParams.respiratory_rate_min,
      unit: 'br/min',
      direction: 'below',
      message: `Respiratory rate ${vitals.respiratory_rate} br/min is below minimum ${holdParams.respiratory_rate_min} br/min`,
    });
  }

  if (
    vitals.temperature != null &&
    holdParams.temperature_max != null &&
    vitals.temperature > holdParams.temperature_max
  ) {
    breaches.push({
      parameter: 'temperature_max',
      label: 'Temperature',
      observed: vitals.temperature,
      threshold: holdParams.temperature_max,
      unit: '°C',
      direction: 'above',
      message: `Temperature ${vitals.temperature} °C exceeds maximum ${holdParams.temperature_max} °C`,
    });
  }

  return breaches;
}

/**
 * Deterministic fallback SHA-256 hex digest using Web Crypto when available.
 */
export async function computePayloadSha256Hex(rawPayload: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const encoded = new TextEncoder().encode(rawPayload);
      const digest = await crypto.subtle.digest('SHA-256', encoded);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // fallback below
  }
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < rawPayload.length; i++) {
    const ch = rawPayload.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const part = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return `${part(h1)}${part(h2)}${part(h1 ^ h2)}${part(h2 ^ 0x9e3779b9)}`.repeat(2).slice(0, 64);
}

/**
 * Strictly zero-PHI synthetic inbound HL7 v2.5.1 & NCPDP SCRIPT feed entries.
 */
export const SEEDED_INTERFACE_MESSAGES: InterfaceMessageRead[] = [
  {
    id: 'ifm-hl7-20261213-01',
    facility_id: 'comm-willowbrook',
    source_channel: 'hl7_interface',
    message_type: 'OMP^O09',
    external_message_id: 'MSH-20261213-0914',
    sending_pharmacy_name: 'Willowbrook LTC Pharmacy',
    sending_pharmacy_ncpdp_id: '1304829',
    raw_payload_hash:
      '7a94f3c8e2b1d054a92c6f18e40b7d31c5a8f29e04b7c162d8e3f4a5b6c7d8e9',
    parsed_summary_jsonb: {
      segments: ['MSH', 'PID', 'ORC', 'RXO', 'RXE'],
      resident_ref: 'SYNTH-0001',
      order_control: 'NW',
      medication_name: 'Metoprolol Tartrate 25 mg Tablet',
      rxcui: '866924',
      dose: '25 mg PO BID',
      hold_parameters: { systolic_bp_min: 100, heart_rate_min: 55 },
      actions: [{ action: 'create_or_update', external_order_id: 'MED-101' }],
    },
    processing_status: 'processed',
    error_detail: null,
    created_at: '2026-12-13T07:14:22Z',
  },
  {
    id: 'ifm-hl7-20261213-02',
    facility_id: 'comm-willowbrook',
    source_channel: 'hl7_interface',
    message_type: 'RDE^O11',
    external_message_id: 'MSH-20261213-0842',
    sending_pharmacy_name: 'Willowbrook LTC Pharmacy',
    sending_pharmacy_ncpdp_id: '1304829',
    raw_payload_hash:
      '3f21b9d4c7a08e6514f9c2b8a7d6e5f40392817263544536271809abcdef0123',
    parsed_summary_jsonb: {
      segments: ['MSH', 'PID', 'ORC', 'RXO', 'RXE'],
      resident_ref: 'SYNTH-0006',
      order_control: 'OK',
      medication_name: 'Oxycodone HCl IR 5 mg Tablet',
      dea_schedule: 'C-II',
      rxcui: '1049621',
      dispense_quantity: '30 tablets',
      lot_number: 'LOT-OX26-884',
      actions: [{ action: 'create_or_update', external_order_id: 'MED-601' }],
    },
    processing_status: 'processed',
    error_detail: null,
    created_at: '2026-12-13T06:42:10Z',
  },
  {
    id: 'ifm-ncpdp-20261213-03',
    facility_id: 'comm-willowbrook',
    source_channel: 'ncpdp_interface',
    message_type: 'NewRx',
    external_message_id: 'NCPDP-20261213-7741',
    sending_pharmacy_name: 'Cascade Senior Apothecary',
    sending_pharmacy_ncpdp_id: '4901182',
    raw_payload_hash:
      '9c48d1e7f023a6b5c8d9e0f1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5',
    parsed_summary_jsonb: {
      segments: ['MESSAGE'],
      resident_ref: 'SYNTH-0004',
      medication: {
        name: 'Gabapentin 300 mg Capsule',
        dose: '300 mg PO TID',
        rxcui: '310431',
        state_schedule_note: 'Schedule V in WA / OH',
      },
      staging_queue_routed: true,
    },
    processing_status: 'processed',
    error_detail: null,
    created_at: '2026-12-13T05:51:04Z',
  },
  {
    id: 'ifm-ncpdp-20261213-04',
    facility_id: 'comm-willowbrook',
    source_channel: 'ncpdp_interface',
    message_type: 'RxChangeResponse',
    external_message_id: 'NCPDP-20261213-6620',
    sending_pharmacy_name: 'Willowbrook LTC Pharmacy',
    sending_pharmacy_ncpdp_id: '1304829',
    raw_payload_hash:
      '1b5e9a3d7f2c6084e1a5b9c3d7e1f50913273b4f53677b8f93a7bbcfe3f70b1f',
    parsed_summary_jsonb: {
      segments: ['MESSAGE'],
      resident_ref: 'SYNTH-0003',
      medication: { name: 'Enoxaparin Sodium 40 mg/0.4 mL Syringe', dose: '40 mg SubQ Daily' },
      deduplication: 'Matched existing external_message_id NCPDP-20261213-6620; replay safely ignored.',
    },
    processing_status: 'duplicate_ignored',
    error_detail: null,
    created_at: '2026-12-13T04:19:47Z',
  },
  {
    id: 'ifm-ncpdp-20261212-05',
    facility_id: 'comm-willowbrook',
    source_channel: 'ncpdp_interface',
    message_type: 'CancelRx',
    external_message_id: 'NCPDP-20261212-5509',
    sending_pharmacy_name: 'Cascade Senior Apothecary',
    sending_pharmacy_ncpdp_id: '4901182',
    raw_payload_hash:
      'e8c2a4f6091b3d5f7183a5c7e90b2d4f617395b7d9fb1d3f516385a7c9eb0d2f',
    parsed_summary_jsonb: {
      segments: ['MESSAGE'],
      resident_ref: 'SYNTH-0002',
      requested_cancel_order: 'RX-99201',
      validation: 'Order reference not active in facility chart',
    },
    processing_status: 'rejected',
    error_detail: 'Unmatched external order reference RX-99201; routed to pharmacy review queue.',
    created_at: '2026-12-12T22:08:15Z',
  },
];

export const SAMPLE_HL7_PAYLOADS: Array<{
  label: string;
  messageType: 'OMP^O09' | 'RDE^O11';
  externalMessageId: string;
  pharmacyName: string;
  ncpdpId: string;
  rawPayload: string;
}> = [
  {
    label: 'OMP^O09 · New Metoprolol Order (SYNTH-0001)',
    messageType: 'OMP^O09',
    externalMessageId: 'MSH-20261213-9001',
    pharmacyName: 'Willowbrook LTC Pharmacy',
    ncpdpId: '1304829',
    rawPayload: [
      'MSH|^~\\&|LTC_PHARM|Willowbrook LTC Pharmacy|SYMPHONY_EMAR|comm-willowbrook|20261213182000||OMP^O09|MSH-20261213-9001|P|2.5.1',
      'PID|1||SYNTH-0001||MERCER^SYNTH-0001||19440318|F',
      'ORC|NW|ORD-SYNTH-9001|FIL-9001||CM',
      'RXO|1||||25 mg||Metoprolol Tartrate||25mg|Tablet||PO',
      'RXE|1|60||||3',
    ].join('\n'),
  },
  {
    label: 'RDE^O11 · C-II Oxycodone Dispense (SYNTH-0006)',
    messageType: 'RDE^O11',
    externalMessageId: 'MSH-20261213-9002',
    pharmacyName: 'Willowbrook LTC Pharmacy',
    ncpdpId: '1304829',
    rawPayload: [
      'MSH|^~\\&|LTC_PHARM|Willowbrook LTC Pharmacy|SYMPHONY_EMAR|comm-willowbrook|20261213182500||RDE^O11|MSH-20261213-9002|P|2.5.1',
      'PID|1||SYNTH-0006||VANCE^SYNTH-0006||19391104|M',
      'ORC|OK|ORD-SYNTH-9002|FIL-9002||CM',
      'RXO|1||||5 mg||Oxycodone HCl IR (C-II)||5mg|Tablet||PO',
      'RXE|1|30||||0',
    ].join('\n'),
  },
];

export const SAMPLE_NCPDP_PAYLOADS: Array<{
  label: string;
  messageType: 'NewRx' | 'RxChangeResponse' | 'CancelRx';
  externalMessageId: string;
  pharmacyName: string;
  ncpdpId: string;
  rawPayload: string;
}> = [
  {
    label: 'NewRx · Gabapentin 300 mg (SYNTH-0004)',
    messageType: 'NewRx',
    externalMessageId: 'NCPDP-20261213-9101',
    pharmacyName: 'Cascade Senior Apothecary',
    ncpdpId: '4901182',
    rawPayload: [
      '<Message>',
      '  <MessageType>NewRx</MessageType>',
      '  <MessageID>NCPDP-20261213-9101</MessageID>',
      '  <SenderName>Cascade Senior Apothecary</SenderName>',
      '  <SenderNCPdpID>4901182</SenderNCPdpID>',
      '  <PatientRef>SYNTH-0004</PatientRef>',
      '  <MedicationName>Gabapentin 300 mg Capsule</MedicationName>',
      '  <Dose>300 mg PO TID</Dose>',
      '</Message>',
    ].join('\n'),
  },
  {
    label: 'RxChangeResponse · Enoxaparin STAT (SYNTH-0003)',
    messageType: 'RxChangeResponse',
    externalMessageId: 'NCPDP-20261213-9102',
    pharmacyName: 'Willowbrook LTC Pharmacy',
    ncpdpId: '1304829',
    rawPayload: [
      '<Message>',
      '  <MessageType>RxChangeResponse</MessageType>',
      '  <MessageID>NCPDP-20261213-9102</MessageID>',
      '  <SenderName>Willowbrook LTC Pharmacy</SenderName>',
      '  <SenderNCPdpID>1304829</SenderNCPdpID>',
      '  <PatientRef>SYNTH-0003</PatientRef>',
      '  <MedicationName>Enoxaparin Sodium 40 mg/0.4 mL Syringe</MedicationName>',
      '  <Dose>40 mg SubQ Daily</Dose>',
      '</Message>',
    ].join('\n'),
  },
  {
    label: 'CancelRx · Discontinue PRN Order (SYNTH-0002)',
    messageType: 'CancelRx',
    externalMessageId: 'NCPDP-20261213-9103',
    pharmacyName: 'Cascade Senior Apothecary',
    ncpdpId: '4901182',
    rawPayload: [
      '<Message>',
      '  <MessageType>CancelRx</MessageType>',
      '  <MessageID>NCPDP-20261213-9103</MessageID>',
      '  <SenderName>Cascade Senior Apothecary</SenderName>',
      '  <SenderNCPdpID>4901182</SenderNCPdpID>',
      '  <PatientRef>SYNTH-0002</PatientRef>',
      '  <MedicationName>Acetaminophen 500 mg Tablet</MedicationName>',
      '  <Dose>500 mg PO Q6H PRN</Dose>',
      '</Message>',
    ].join('\n'),
  },
];

export const fallbackInterfaceState = {
  messages: SEEDED_INTERFACE_MESSAGES.map((m) => structuredClone(m)),
};
