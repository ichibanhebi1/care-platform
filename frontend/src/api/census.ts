import { SymphonyApiError, type ApiClientContext, type ApiResult } from './regulatoryClient';
import { isPreviewModeEnabled } from '../utils/previewMode';

// ============================================================================
// Step 8A Multi-Mode Property, Census & Conditional ADT Types
// Mirrors backend/app/schemas/census.py & backend/app/schemas/adt.py
// ============================================================================

export type PropertyType =
  | 'assisted_living'
  | 'memory_care'
  | 'skilled_nursing'
  | 'ccrc'
  | 'independent_living'
  | 'multifamily'
  | 'residential_portfolio';

export type BedTurnStatus =
  | 'ready'
  | 'cleaning'
  | 'maintenance_turn'
  | 'inspection_pending';

export interface PropertyRead {
  id: string;
  org_id: string;
  name: string;
  fac_code?: string | null;
  property_type: string;
  clinical_enabled: boolean;
  enable_controlled_inventory_count?: boolean;
  enable_ekits?: boolean;
  license_number?: string | null;
  cms_certification_number?: string | null;
  address_line1?: string | null;
  address_line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  phone?: string | null;
  email?: string | null;
  timezone: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PropertyCreate {
  name: string;
  property_type: PropertyType | string;
  clinical_enabled: boolean;
  license_number?: string | null;
  cms_certification_number?: string | null;
  address_line1?: string | null;
  address_line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  phone?: string | null;
  email?: string | null;
  timezone?: string;
  is_active?: boolean;
}

export interface AddressSuggestion {
  label: string;
  address_line1: string;
  city: string;
  state: string;
  postal_code: string;
  timezone: string;
}

export interface PropertyArchiveResponse {
  message: string;
  is_active: boolean;
}

export interface WingRead {
  id: string;
  org_id: string;
  facility_id: string;
  name: string;
  care_level?: string | null;
  floor_label?: string | null;
  med_cart_name?: string | null;
  station_label?: string | null;
  is_active: boolean;
  created_at: string;
}

export interface WingCreate {
  facility_id: string;
  name: string;
  care_level?: string | null;
  floor_label?: string | null;
  med_cart_name?: string | null;
  station_label?: string | null;
  is_active?: boolean;
}

export interface TurnChecklistItem {
  item: string;
  done: boolean;
  note?: string | null;
}

export interface BedTurnReadyRead {
  id: string;
  facility_id: string;
  room_number: string;
  bed_label?: string | null;
  status: string;
  turn_status: string;
  turn_checklist: TurnChecklistItem[];
  turn_started_at?: string | null;
  updated_at: string;
}

export interface ResidentPhotoRead {
  resident_id: string;
  has_photo: boolean;
  photo_url?: string | null;
  photo_content_type?: string | null;
  photo_updated_at?: string | null;
}

export interface BedRead {
  id: string;
  org_id: string;
  facility_id: string;
  wing_id?: string | null;
  room_number: string;
  bed_label?: string | null;
  unit_type: string;
  monthly_base_rate_cents: number;
  status: string;
  turn_status: string;
  turn_checklist?: TurnChecklistItem[];
  turn_started_at?: string | null;
  precautions: string[];
  external_pharmacy_id?: string | null;
  account_number?: string | null;
  created_at: string;
  updated_at: string;
}

export interface BedCreate {
  facility_id: string;
  wing_id?: string | null;
  room_number: string;
  bed_label?: string | null;
  unit_type?: string;
  monthly_base_rate_cents?: number;
  status?: string;
  turn_status?: string;
  precautions?: string[];
}

export interface BedTurnStatusUpdate {
  turn_status: BedTurnStatus;
}

export interface WingWithBeds extends WingRead {
  beds: BedRead[];
}

export interface ResponsiblePartyInfo {
  name?: string;
  relation?: string;
  phone?: string;
  email?: string;
  [key: string]: unknown;
}

export interface ResidentCreate {
  mrn: string;
  first_name: string;
  last_name: string;
  preferred_name?: string | null;
  date_of_birth: string | Date;
  gender?: string | null;
  code_status?: string | null;
  care_level_tier?: string | null;
  payer_type?: string | null;
  lease_or_residency_type?: string | null;
  monthly_rate_cents?: number;
  responsible_party?: Record<string, unknown>;
  primary_physician?: string | null;
  pharmacy_name?: string | null;
  allergies?: Record<string, unknown>;
  diagnoses?: Record<string, unknown>;
  diet_consistency?: string | null;
  fall_risk?: boolean;
  isolation_precaution?: boolean;
  status?: string;
  facility_id: string;
  current_bed_id?: string | null;
  external_pharmacy_id?: string | null;
  account_number?: string | null;
  reason?: string | null;
  notes?: string | null;
}

export interface ResidentRead {
  id: string;
  org_id: string;
  facility_id: string;
  mrn: string;
  account_number?: string | null;
  external_pharmacy_id?: string | null;
  first_name: string;
  last_name: string;
  preferred_name?: string | null;
  date_of_birth: string;
  gender?: string | null;
  code_status?: string | null;
  care_level_tier?: string | null;
  payer_type?: string | null;
  lease_or_residency_type?: string | null;
  monthly_rate_cents: number;
  responsible_party: ResponsiblePartyInfo;
  primary_physician?: string | null;
  pharmacy_name?: string | null;
  allergies: Record<string, unknown>;
  diagnoses: Record<string, unknown>;
  diet_consistency?: string | null;
  fall_risk: boolean;
  isolation_precaution: boolean;
  has_photo?: boolean;
  photo_url?: string | null;
  photo_content_type?: string | null;
  status: string;
  current_bed_id?: string | null;
  med_cart_id?: string | null;
  admitted_at?: string | null;
  discharged_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ResidentUpdate {
  first_name?: string | null;
  last_name?: string | null;
  preferred_name?: string | null;
  date_of_birth?: string | null;
  gender?: string | null;
  code_status?: string | null;
  care_level_tier?: string | null;
  payer_type?: string | null;
  lease_or_residency_type?: string | null;
  monthly_rate_cents?: number | null;
  responsible_party?: ResponsiblePartyInfo | null;
  primary_physician?: string | null;
  pharmacy_name?: string | null;
  external_pharmacy_id?: string | null;
  account_number?: string | null;
  allergies?: Record<string, unknown> | null;
  diagnoses?: Record<string, unknown> | null;
  diet_consistency?: string | null;
  fall_risk?: boolean | null;
  isolation_precaution?: boolean | null;
  status?: string | null;
  current_bed_id?: string | null;
}

export interface OccupancyEventRead {
  id: string;
  org_id: string;
  facility_id: string;
  resident_id: string;
  event_category: string;
  hl7_adt_trigger?: string | null;
  from_bed_id?: string | null;
  to_bed_id?: string | null;
  reason?: string | null;
  disposition?: string | null;
  notes?: string | null;
  performed_by?: string | null;
  effective_at?: string | null;
  created_at: string;
}

export interface CensusSummary {
  facility_id: string;
  clinical_enabled: boolean;
  total_units: number;
  occupied_units: number;
  available_units: number;
  maintenance_units: number;
  isolation_units: number;
  occupied_residents: number;
  loa_residents: number;
  fall_risk_count: number;
  isolation_precaution_count: number;
  occupancy_pct: number;
}

export interface AdmitRequest {
  resident_id: string;
  facility_id: string;
  bed_id?: string | null;
  reason?: string | null;
  notes?: string | null;
  performed_by?: string | null;
  effective_at?: string | null;
  mrn?: string | null;
  account_number?: string | null;
}

export interface TransferRequest {
  resident_id: string;
  from_bed_id?: string | null;
  to_bed_id?: string | null;
  reason?: string | null;
  disposition?: string | null;
  notes?: string | null;
  performed_by?: string | null;
  effective_at?: string | null;
  mrn?: string | null;
  account_number?: string | null;
}

export interface DischargeRequest {
  resident_id: string;
  facility_id: string;
  require_make_ready: boolean;
  hospital_or_loa: boolean;
  discontinue_orders?: boolean;
  reason?: string | null;
  notes?: string | null;
  performed_by?: string | null;
  effective_at?: string | null;
  mrn?: string | null;
  account_number?: string | null;
}

export interface AdtEventRead {
  id: string;
  event_category: string;
  hl7_adt_trigger?: string | null;
  from_bed_id?: string | null;
  to_bed_id?: string | null;
  reason?: string | null;
  disposition?: string | null;
  notes?: string | null;
  performed_by?: string | null;
  effective_at: string;
  created_at: string;
}

// ============================================================================
// Standalone Preview Fallback Store (Zero PHI · Matches 010 migration seed)
// Used ONLY when backend API is unreachable in standalone dev preview.
// ============================================================================

const NOW_ISO = '2026-12-14T16:00:00Z';
const WILLOW_ORG = '11111111-1111-1111-1111-111111111111';
const WILLOW_FAC = '22222222-2222-2222-2222-222222222222';
const RIVER_ORG = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const RIVER_FAC = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

const fallbackCensusStore: {
  properties: PropertyRead[];
  wings: WingWithBeds[];
  residents: ResidentRead[];
  events: Record<string, AdtEventRead[]>;
} = {
  properties: [
    {
      id: WILLOW_FAC,
      org_id: WILLOW_ORG,
      name: 'Willowbrook Community',
      property_type: 'assisted_living',
      clinical_enabled: true,
      license_number: 'ID-ALF-2026-441',
      cms_certification_number: '13-5120',
      address_line1: '1200 Willow Sanctuary Way',
      city: 'Boise',
      state: 'ID',
      postal_code: '83702',
      phone: '(208) 555-0100',
      email: 'care@willowbrook.test',
      timezone: 'America/Denver',
      is_active: true,
      created_at: NOW_ISO,
      updated_at: NOW_ISO,
    },
    {
      id: RIVER_FAC,
      org_id: RIVER_ORG,
      name: 'Riverstone Flats',
      property_type: 'multifamily',
      clinical_enabled: false,
      license_number: null,
      cms_certification_number: null,
      address_line1: '456 River View Lane',
      city: 'Boise',
      state: 'ID',
      postal_code: '83706',
      phone: '(208) 555-0201',
      email: 'mgmt@riverstoneflats.example.com',
      timezone: 'America/Denver',
      is_active: true,
      created_at: NOW_ISO,
      updated_at: NOW_ISO,
    },
  ],
  wings: [
    {
      id: 'w-willow-maple',
      org_id: WILLOW_ORG,
      facility_id: WILLOW_FAC,
      name: 'Maple Wing',
      care_level: 'AL',
      floor_label: 'Floor 2',
      med_cart_name: 'Maple Med Cart',
      station_label: 'Maple Nursing Station',
      is_active: true,
      created_at: NOW_ISO,
      beds: [
        {
          id: 'bed-al-201',
          org_id: WILLOW_ORG,
          facility_id: WILLOW_FAC,
          wing_id: 'w-willow-maple',
          room_number: 'AL-201',
          bed_label: 'A',
          unit_type: 'private',
          monthly_base_rate_cents: 645000,
          status: 'occupied',
          turn_status: 'ready',
          precautions: [],
          created_at: NOW_ISO,
          updated_at: NOW_ISO,
        },
        {
          id: 'bed-al-202',
          org_id: WILLOW_ORG,
          facility_id: WILLOW_FAC,
          wing_id: 'w-willow-maple',
          room_number: 'AL-202',
          bed_label: 'A',
          unit_type: 'private',
          monthly_base_rate_cents: 645000,
          status: 'occupied',
          turn_status: 'ready',
          precautions: ['fall_risk'],
          created_at: NOW_ISO,
          updated_at: NOW_ISO,
        },
        {
          id: 'bed-al-203',
          org_id: WILLOW_ORG,
          facility_id: WILLOW_FAC,
          wing_id: 'w-willow-maple',
          room_number: 'AL-203',
          bed_label: 'A',
          unit_type: 'private',
          monthly_base_rate_cents: 645000,
          status: 'available',
          turn_status: 'ready',
          precautions: [],
          created_at: NOW_ISO,
          updated_at: NOW_ISO,
        },
        {
          id: 'bed-al-204',
          org_id: WILLOW_ORG,
          facility_id: WILLOW_FAC,
          wing_id: 'w-willow-maple',
          room_number: 'AL-204',
          bed_label: 'A',
          unit_type: 'suite',
          monthly_base_rate_cents: 710000,
          status: 'available',
          turn_status: 'maintenance_turn',
          precautions: [],
          created_at: NOW_ISO,
          updated_at: NOW_ISO,
        },
      ],
    },
    {
      id: 'w-willow-cedar',
      org_id: WILLOW_ORG,
      facility_id: WILLOW_FAC,
      name: 'Cedar Sanctuary',
      care_level: 'MC',
      floor_label: 'Floor 1',
      med_cart_name: 'Cedar Care Station',
      station_label: 'Cedar Memory Desk',
      is_active: true,
      created_at: NOW_ISO,
      beds: [
        {
          id: 'bed-mc-101',
          org_id: WILLOW_ORG,
          facility_id: WILLOW_FAC,
          wing_id: 'w-willow-cedar',
          room_number: 'MC-101',
          bed_label: 'A',
          unit_type: 'memory_suite',
          monthly_base_rate_cents: 820000,
          status: 'occupied',
          turn_status: 'ready',
          precautions: ['isolation'],
          created_at: NOW_ISO,
          updated_at: NOW_ISO,
        },
        {
          id: 'bed-mc-102',
          org_id: WILLOW_ORG,
          facility_id: WILLOW_FAC,
          wing_id: 'w-willow-cedar',
          room_number: 'MC-102',
          bed_label: 'A',
          unit_type: 'memory_suite',
          monthly_base_rate_cents: 820000,
          status: 'available',
          turn_status: 'ready',
          precautions: [],
          created_at: NOW_ISO,
          updated_at: NOW_ISO,
        },
      ],
    },
    {
      id: '44444444-4444-4444-4444-444444444444',
      org_id: RIVER_ORG,
      facility_id: RIVER_FAC,
      name: 'Building A',
      care_level: null,
      floor_label: 'Floor 1',
      is_active: true,
      created_at: NOW_ISO,
      beds: [
        {
          id: 'unit-rs-101',
          org_id: RIVER_ORG,
          facility_id: RIVER_FAC,
          wing_id: '44444444-4444-4444-4444-444444444444',
          room_number: '101',
          bed_label: null,
          unit_type: '1BR',
          monthly_base_rate_cents: 140000,
          status: 'occupied',
          turn_status: 'ready',
          precautions: [],
          created_at: NOW_ISO,
          updated_at: NOW_ISO,
        },
        {
          id: 'unit-rs-102',
          org_id: RIVER_ORG,
          facility_id: RIVER_FAC,
          wing_id: '44444444-4444-4444-4444-444444444444',
          room_number: '102',
          bed_label: null,
          unit_type: '2BR',
          monthly_base_rate_cents: 180000,
          status: 'occupied',
          turn_status: 'ready',
          precautions: [],
          created_at: NOW_ISO,
          updated_at: NOW_ISO,
        },
        {
          id: 'unit-rs-103',
          org_id: RIVER_ORG,
          facility_id: RIVER_FAC,
          wing_id: '44444444-4444-4444-4444-444444444444',
          room_number: '103',
          bed_label: null,
          unit_type: '1BR',
          monthly_base_rate_cents: 145000,
          status: 'available',
          turn_status: 'ready',
          precautions: [],
          created_at: NOW_ISO,
          updated_at: NOW_ISO,
        },
        {
          id: 'unit-rs-104',
          org_id: RIVER_ORG,
          facility_id: RIVER_FAC,
          wing_id: '44444444-4444-4444-4444-444444444444',
          room_number: '104',
          bed_label: null,
          unit_type: '2BR',
          monthly_base_rate_cents: 185000,
          status: 'available',
          turn_status: 'maintenance_turn',
          precautions: [],
          created_at: NOW_ISO,
          updated_at: NOW_ISO,
        },
      ],
    },
  ],
  residents: [
    {
      id: '33333333-3333-3333-3333-333333333331',
      org_id: WILLOW_ORG,
      facility_id: WILLOW_FAC,
      mrn: 'SYNTH-0001',
      account_number: 'ACCT-100001',
      external_pharmacy_id: 'RX-FW-88401',
      first_name: 'Arthur',
      last_name: 'Mercer',
      preferred_name: 'Art',
      date_of_birth: '1944-03-18',
      gender: 'M',
      code_status: 'Full Code',
      care_level_tier: 'AL-2',
      payer_type: 'Private Pay',
      lease_or_residency_type: 'assisted_living',
      monthly_rate_cents: 645000,
      responsible_party: {
        name: 'Claire Mercer',
        relation: 'Daughter',
        phone: '(208) 555-0141',
      },
      primary_physician: 'Dr. R. Patel, MD',
      pharmacy_name: 'Willowbrook LTC Pharmacy',
      allergies: { Penicillin: 'Anaphylaxis', Sulfa: 'Rash' },
      diagnoses: { Hypertension: 'Controlled', 'Orthostatic Hypotension': 'Active' },
      diet_consistency: 'Regular · Low Sodium',
      fall_risk: true,
      isolation_precaution: false,
      status: 'active',
      current_bed_id: 'bed-al-201',
      admitted_at: '2026-10-02T14:30:00Z',
      discharged_at: null,
      created_at: NOW_ISO,
      updated_at: NOW_ISO,
    },
    {
      id: '33333333-3333-3333-3333-333333333332',
      org_id: WILLOW_ORG,
      facility_id: WILLOW_FAC,
      mrn: 'SYNTH-0002',
      first_name: 'Beatrice',
      last_name: 'Sato',
      preferred_name: 'Bea',
      date_of_birth: '1941-09-12',
      gender: 'F',
      code_status: 'DNR',
      care_level_tier: 'AL-1',
      payer_type: 'Long-Term Care Insurance',
      lease_or_residency_type: 'assisted_living',
      monthly_rate_cents: 645000,
      responsible_party: {
        name: 'Kenji Sato',
        relation: 'Son',
        phone: '(208) 555-0192',
      },
      primary_physician: 'Dr. M. Lin, DO',
      pharmacy_name: 'Willowbrook LTC Pharmacy',
      allergies: {},
      diagnoses: { Osteoarthritis: 'Mild', 'Type 2 Diabetes': 'Diet Controlled' },
      diet_consistency: 'Carb Consistent',
      fall_risk: true,
      isolation_precaution: false,
      status: 'active',
      current_bed_id: 'bed-al-202',
      admitted_at: '2026-08-15T10:00:00Z',
      discharged_at: null,
      created_at: NOW_ISO,
      updated_at: NOW_ISO,
    },
    {
      id: '33333333-3333-3333-3333-333333333333',
      org_id: WILLOW_ORG,
      facility_id: WILLOW_FAC,
      mrn: 'SYNTH-0003',
      first_name: 'Clara',
      last_name: 'Vance',
      preferred_name: null,
      date_of_birth: '1938-11-04',
      gender: 'F',
      code_status: 'DNR / Comfort',
      care_level_tier: 'MC-3',
      payer_type: 'Private Pay',
      lease_or_residency_type: 'memory_care',
      monthly_rate_cents: 820000,
      responsible_party: {
        name: 'David Vance',
        relation: 'Spouse',
        phone: '(208) 555-0174',
      },
      primary_physician: 'Dr. R. Patel, MD',
      pharmacy_name: 'Willowbrook LTC Pharmacy',
      allergies: { Latex: 'Contact Dermatitis' },
      diagnoses: { "Alzheimer's Dementia": 'Moderate', 'Respiratory URI': 'Monitoring' },
      diet_consistency: 'Mechanical Soft',
      fall_risk: false,
      isolation_precaution: true,
      status: 'active',
      current_bed_id: 'bed-mc-101',
      admitted_at: '2026-09-21T16:15:00Z',
      discharged_at: null,
      created_at: NOW_ISO,
      updated_at: NOW_ISO,
    },
    {
      id: '33333333-3333-3333-3333-333333333334',
      org_id: WILLOW_ORG,
      facility_id: WILLOW_FAC,
      mrn: 'SYNTH-0004',
      first_name: 'Kwame',
      last_name: 'Osei',
      preferred_name: null,
      date_of_birth: '1945-01-24',
      gender: 'M',
      code_status: 'Full Code',
      care_level_tier: 'AL-1',
      payer_type: 'Medicare / Private',
      lease_or_residency_type: 'assisted_living',
      monthly_rate_cents: 645000,
      responsible_party: {
        name: 'Ama Osei',
        relation: 'Daughter',
        phone: '(208) 555-0165',
      },
      primary_physician: 'Dr. A. Reed, MD',
      pharmacy_name: 'Willowbrook LTC Pharmacy',
      allergies: {},
      diagnoses: { 'Peripheral Neuropathy': 'Stable' },
      diet_consistency: 'Regular',
      fall_risk: false,
      isolation_precaution: false,
      status: 'pending_admit',
      current_bed_id: null,
      admitted_at: null,
      discharged_at: null,
      created_at: NOW_ISO,
      updated_at: NOW_ISO,
    },
    {
      id: '55555555-5555-5555-5555-555555555551',
      org_id: RIVER_ORG,
      facility_id: RIVER_FAC,
      mrn: 'RS-001',
      first_name: 'Alice',
      last_name: 'Johnson',
      preferred_name: null,
      date_of_birth: '1985-04-10',
      gender: 'F',
      code_status: null,
      care_level_tier: null,
      payer_type: 'Market Rate',
      lease_or_residency_type: '12-Month Lease',
      monthly_rate_cents: 140000,
      responsible_party: {
        name: 'Alice Johnson (Self)',
        relation: 'Primary Leaseholder',
        phone: '(208) 555-0211',
      },
      primary_physician: null,
      pharmacy_name: null,
      allergies: {},
      diagnoses: {},
      diet_consistency: null,
      fall_risk: false,
      isolation_precaution: false,
      status: 'active',
      current_bed_id: 'unit-rs-101',
      admitted_at: '2026-07-01T15:00:00Z',
      discharged_at: null,
      created_at: NOW_ISO,
      updated_at: NOW_ISO,
    },
    {
      id: '55555555-5555-5555-5555-555555555552',
      org_id: RIVER_ORG,
      facility_id: RIVER_FAC,
      mrn: 'RS-002',
      first_name: 'Brian',
      last_name: 'Smith',
      preferred_name: null,
      date_of_birth: '1978-11-30',
      gender: 'M',
      code_status: null,
      care_level_tier: null,
      payer_type: 'Market Rate',
      lease_or_residency_type: '12-Month Lease',
      monthly_rate_cents: 180000,
      responsible_party: {
        name: 'Hannah Smith',
        relation: 'Co-Signer',
        phone: '(208) 555-0218',
      },
      primary_physician: null,
      pharmacy_name: null,
      allergies: {},
      diagnoses: {},
      diet_consistency: null,
      fall_risk: false,
      isolation_precaution: false,
      status: 'active',
      current_bed_id: 'unit-rs-102',
      admitted_at: '2026-09-01T15:00:00Z',
      discharged_at: null,
      created_at: NOW_ISO,
      updated_at: NOW_ISO,
    },
    {
      id: '55555555-5555-5555-5555-555555555553',
      org_id: RIVER_ORG,
      facility_id: RIVER_FAC,
      mrn: 'RS-003',
      first_name: 'Elena',
      last_name: 'Morales',
      preferred_name: null,
      date_of_birth: '1991-06-14',
      gender: 'F',
      code_status: null,
      care_level_tier: null,
      payer_type: 'Market Rate',
      lease_or_residency_type: 'Approved Applicant',
      monthly_rate_cents: 145000,
      responsible_party: {
        name: 'Elena Morales (Self)',
        relation: 'Primary Leaseholder',
        phone: '(208) 555-0249',
      },
      primary_physician: null,
      pharmacy_name: null,
      allergies: {},
      diagnoses: {},
      diet_consistency: null,
      fall_risk: false,
      isolation_precaution: false,
      status: 'pending_move_in',
      current_bed_id: null,
      admitted_at: null,
      discharged_at: null,
      created_at: NOW_ISO,
      updated_at: NOW_ISO,
    },
  ],
  events: {
    '33333333-3333-3333-3333-333333333331': [
      {
        id: 'evt-willow-1',
        event_category: 'move_in',
        hl7_adt_trigger: 'A01',
        from_bed_id: null,
        to_bed_id: 'bed-al-201',
        reason: 'Initial assisted living admission',
        disposition: 'admitted',
        notes: 'Completed initial nursing assessment and medication reconciliation.',
        effective_at: '2026-10-02T14:30:00Z',
        created_at: '2026-10-02T14:30:00Z',
      },
    ],
    '33333333-3333-3333-3333-333333333332': [
      {
        id: 'evt-willow-2',
        event_category: 'move_in',
        hl7_adt_trigger: 'A01',
        from_bed_id: null,
        to_bed_id: 'bed-al-202',
        reason: 'Assisted living admission',
        disposition: 'admitted',
        notes: 'Assigned Maple Wing private suite.',
        effective_at: '2026-08-15T10:00:00Z',
        created_at: '2026-08-15T10:00:00Z',
      },
    ],
    '33333333-3333-3333-3333-333333333333': [
      {
        id: 'evt-willow-3',
        event_category: 'move_in',
        hl7_adt_trigger: 'A01',
        from_bed_id: null,
        to_bed_id: 'bed-mc-101',
        reason: 'Memory care placement',
        disposition: 'admitted',
        notes: 'Care plan established with family.',
        effective_at: '2026-09-21T16:15:00Z',
        created_at: '2026-09-21T16:15:00Z',
      },
    ],
    '55555555-5555-5555-5555-555555555551': [
      {
        id: 'evt-river-1',
        event_category: 'move_in',
        hl7_adt_trigger: null,
        from_bed_id: null,
        to_bed_id: 'unit-rs-101',
        reason: '12-month residential lease inception',
        disposition: 'leased_in',
        notes: 'Keys handed over; unit walkthrough complete.',
        effective_at: '2026-07-01T15:00:00Z',
        created_at: '2026-07-01T15:00:00Z',
      },
    ],
    '55555555-5555-5555-5555-555555555552': [
      {
        id: 'evt-river-2',
        event_category: 'move_in',
        hl7_adt_trigger: null,
        from_bed_id: null,
        to_bed_id: 'unit-rs-102',
        reason: '12-month residential lease inception',
        disposition: 'leased_in',
        notes: 'Deposit received and lease countersigned.',
        effective_at: '2026-09-01T15:00:00Z',
        created_at: '2026-09-01T15:00:00Z',
      },
    ],
  },
};

export function getRecordedOccupantEvents(residentId: string): AdtEventRead[] {
  return [...(fallbackCensusStore.events[residentId] ?? [])].sort(
    (a, b) => new Date(b.effective_at).getTime() - new Date(a.effective_at).getTime()
  );
}

function recordOccupantEvent(residentId: string, evt: AdtEventRead): void {
  const existing = fallbackCensusStore.events[residentId] ?? [];
  if (!existing.some((e) => e.id === evt.id)) {
    fallbackCensusStore.events[residentId] = [evt, ...existing];
  }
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
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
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
// Census Endpoints (/api/v1/census/*)
// ============================================================================

export async function fetchProperties(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<PropertyRead[]>> {
  const live = await requestLiveJson<PropertyRead[]>(
    '/api/v1/census/properties',
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };
  return {
    data: structuredClone(fallbackCensusStore.properties.filter((p) => p.is_active)),
    source: 'fallback',
  };
}

export async function archiveProperty(
  facilityId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<PropertyArchiveResponse>> {
  const live = await requestLiveJson<PropertyArchiveResponse>(
    `/api/v1/census/properties/${encodeURIComponent(facilityId)}`,
    { method: 'DELETE' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const prop = fallbackCensusStore.properties.find((p) => p.id === facilityId);
  if (!prop) throw new SymphonyApiError(404, 'Property not found.');

  const activeCount = fallbackCensusStore.residents.filter(
    (r) => r.facility_id === facilityId && (r.status === 'active' || r.status === 'loa')
  ).length;
  if (activeCount > 0) {
    throw new SymphonyApiError(
      409,
      `Cannot archive ${prop.name} while ${activeCount} active occupant${activeCount === 1 ? '' : 's'} remain. Please discharge or move out all occupants first.`
    );
  }

  prop.is_active = false;
  prop.updated_at = new Date().toISOString();
  return {
    data: { message: `${prop.name} archived`, is_active: false },
    source: 'fallback',
  };
}

const FALLBACK_ADDRESS_DIRECTORY: AddressSuggestion[] = [
  {
    label: '1200 Willow Sanctuary Way, Boise, ID 83702',
    address_line1: '1200 Willow Sanctuary Way',
    city: 'Boise',
    state: 'ID',
    postal_code: '83702',
    timezone: 'America/Denver',
  },
  {
    label: '456 River View Lane, Boise, ID 83706',
    address_line1: '456 River View Lane',
    city: 'Boise',
    state: 'ID',
    postal_code: '83706',
    timezone: 'America/Denver',
  },
  {
    label: '840 Cedar Ridge Parkway, Columbus, OH 43215',
    address_line1: '840 Cedar Ridge Parkway',
    city: 'Columbus',
    state: 'OH',
    postal_code: '43215',
    timezone: 'America/New_York',
  },
  {
    label: '2150 Harborview Terrace, Bellevue, WA 98004',
    address_line1: '2150 Harborview Terrace',
    city: 'Bellevue',
    state: 'WA',
    postal_code: '98004',
    timezone: 'America/Los_Angeles',
  },
  {
    label: '725 Oakwood Commons Blvd, Austin, TX 78701',
    address_line1: '725 Oakwood Commons Blvd',
    city: 'Austin',
    state: 'TX',
    postal_code: '78701',
    timezone: 'America/Chicago',
  },
];

export async function fetchAddressAutocomplete(
  query: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AddressSuggestion[]> {
  const trimmed = query.trim();
  if (trimmed.length < 3) return [];

  const live = await requestLiveJson<AddressSuggestion[]>(
    `/api/v1/census/address-autocomplete?q=${encodeURIComponent(trimmed)}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return live;

  const q = trimmed.toLowerCase();
  return FALLBACK_ADDRESS_DIRECTORY.filter((a) => a.label.toLowerCase().includes(q));
}

export async function createProperty(
  payload: PropertyCreate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<PropertyRead>> {
  const live = await requestLiveJson<PropertyRead>(
    '/api/v1/census/properties',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const now = new Date().toISOString();
  const propId = `prop-${Date.now().toString(36)}`;
  const created: PropertyRead = {
    id: propId,
    org_id: WILLOW_ORG,
    name: payload.name.trim(),
    property_type: payload.property_type,
    clinical_enabled: payload.clinical_enabled,
    license_number: payload.license_number ?? null,
    cms_certification_number: payload.cms_certification_number ?? null,
    address_line1: payload.address_line1 ?? null,
    address_line2: payload.address_line2 ?? null,
    city: payload.city ?? null,
    state: payload.state ?? null,
    postal_code: payload.postal_code ?? null,
    phone: payload.phone ?? null,
    email: payload.email ?? null,
    timezone: payload.timezone ?? 'America/Denver',
    is_active: payload.is_active ?? true,
    created_at: now,
    updated_at: now,
  };
  fallbackCensusStore.properties.push(created);
  const fallbackWingId = `wing-${Date.now().toString(36)}`;
  fallbackCensusStore.wings.push({
    id: fallbackWingId,
    org_id: WILLOW_ORG,
    facility_id: propId,
    name: payload.clinical_enabled ? 'Main Wing' : 'Building 1',
    care_level: payload.clinical_enabled ? 'AL' : null,
    floor_label: 'Floor 1',
    is_active: true,
    created_at: now,
    beds: [
      {
        id: `bed-${Date.now().toString(36)}-101`,
        org_id: WILLOW_ORG,
        facility_id: propId,
        wing_id: fallbackWingId,
        room_number: '101',
        bed_label: payload.clinical_enabled ? 'A' : null,
        unit_type: payload.clinical_enabled ? 'private' : '1BR',
        monthly_base_rate_cents: payload.clinical_enabled ? 620000 : 155000,
        status: 'available',
        turn_status: 'ready',
        precautions: [],
        created_at: now,
        updated_at: now,
      },
    ],
  });
  return { data: structuredClone(created), source: 'fallback' };
}

export async function fetchWings(
  facilityId?: string | null,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<WingWithBeds[]>> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  const live = await requestLiveJson<WingWithBeds[]>(
    `/api/v1/census/wings${qs}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const targetFac = facilityId ?? fallbackCensusStore.properties[0]?.id;
  const rows = fallbackCensusStore.wings.filter((w) => w.facility_id === targetFac);
  return { data: structuredClone(rows), source: 'fallback' };
}

export async function createWing(
  payload: WingCreate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<WingRead>> {
  const live = await requestLiveJson<WingRead>(
    '/api/v1/census/wings',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const now = new Date().toISOString();
  const created: WingWithBeds = {
    id: `wing-${Date.now().toString(36)}`,
    org_id: WILLOW_ORG,
    facility_id: payload.facility_id,
    name: payload.name,
    care_level: payload.care_level ?? null,
    floor_label: payload.floor_label ?? null,
    is_active: payload.is_active ?? true,
    created_at: now,
    beds: [],
  };
  fallbackCensusStore.wings.push(created);
  return { data: structuredClone(created), source: 'fallback' };
}

export async function createBed(
  payload: BedCreate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<BedRead>> {
  const live = await requestLiveJson<BedRead>(
    '/api/v1/census/beds',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const now = new Date().toISOString();
  const created: BedRead = {
    id: `bed-${Date.now().toString(36)}`,
    org_id: WILLOW_ORG,
    facility_id: payload.facility_id,
    wing_id: payload.wing_id ?? null,
    room_number: payload.room_number,
    bed_label: payload.bed_label ?? null,
    unit_type: payload.unit_type ?? 'private',
    monthly_base_rate_cents: payload.monthly_base_rate_cents ?? 0,
    status: payload.status ?? 'available',
    turn_status: payload.turn_status ?? 'ready',
    precautions: payload.precautions ?? [],
    created_at: now,
    updated_at: now,
  };
  const wing = fallbackCensusStore.wings.find((w) => w.id === payload.wing_id);
  if (wing) wing.beds.push(created);
  return { data: structuredClone(created), source: 'fallback' };
}

export async function updateBedTurnStatus(
  bedId: string,
  payload: BedTurnStatusUpdate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<BedRead>> {
  const live = await requestLiveJson<BedRead>(
    `/api/v1/census/beds/${encodeURIComponent(bedId)}/turn-status`,
    { method: 'PATCH', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  for (const w of fallbackCensusStore.wings) {
    const bed = w.beds.find((b) => b.id === bedId);
    if (bed) {
      bed.turn_status = payload.turn_status;
      if (payload.turn_status === 'ready' && bed.status !== 'occupied') {
        bed.status = 'available';
      }
      bed.updated_at = new Date().toISOString();
      return { data: structuredClone(bed), source: 'fallback' };
    }
  }
  throw new SymphonyApiError(404, 'Unit / bed not found.');
}

export async function fetchCensusSummary(
  facilityId?: string | null,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<CensusSummary>> {
  const qs = facilityId ? `?facility_id=${encodeURIComponent(facilityId)}` : '';
  const live = await requestLiveJson<CensusSummary>(
    `/api/v1/census/summary${qs}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const prop =
    fallbackCensusStore.properties.find((p) => p.id === facilityId) ??
    fallbackCensusStore.properties[0];
  const beds = fallbackCensusStore.wings
    .filter((w) => w.facility_id === prop.id)
    .flatMap((w) => w.beds);
  const residents = fallbackCensusStore.residents.filter((r) => r.facility_id === prop.id);

  const total = beds.length;
  const occupied = beds.filter((b) => b.status === 'occupied').length;
  const maintenance = beds.filter(
    (b) => b.status !== 'occupied' && b.turn_status !== 'ready'
  ).length;
  const available = beds.filter(
    (b) => b.status === 'available' && b.turn_status === 'ready'
  ).length;
  const isolation = beds.filter((b) => b.precautions.includes('isolation')).length;

  return {
    data: {
      facility_id: prop.id,
      clinical_enabled: prop.clinical_enabled,
      total_units: total,
      occupied_units: occupied,
      available_units: available,
      maintenance_units: maintenance,
      isolation_units: isolation,
      occupied_residents: residents.filter((r) => r.status === 'active' && r.current_bed_id).length,
      loa_residents: residents.filter((r) => r.status === 'loa').length,
      fall_risk_count: prop.clinical_enabled
        ? residents.filter((r) => r.status === 'active' && r.fall_risk).length
        : 0,
      isolation_precaution_count: prop.clinical_enabled
        ? residents.filter((r) => r.status === 'active' && r.isolation_precaution).length
        : 0,
      occupancy_pct: total > 0 ? Number(((occupied / total) * 100).toFixed(1)) : 0,
    },
    source: 'fallback',
  };
}

export async function fetchCensusResidents(
  params?: {
    facility_id?: string | null;
    wing_id?: string | null;
    status?: string | null;
    search?: string | null;
  },
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<ResidentRead[]>> {
  const sp = new URLSearchParams();
  if (params?.facility_id) sp.set('facility_id', params.facility_id);
  if (params?.wing_id) sp.set('wing_id', params.wing_id);
  if (params?.status) sp.set('status', params.status);
  if (params?.search) sp.set('search', params.search);
  const qs = sp.toString() ? `?${sp.toString()}` : '';

  const live = await requestLiveJson<ResidentRead[]>(
    `/api/v1/census/residents${qs}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const targetFac = params?.facility_id ?? fallbackCensusStore.properties[0]?.id;
  let rows = fallbackCensusStore.residents.filter((r) => r.facility_id === targetFac);
  if (params?.status) rows = rows.filter((r) => r.status === params.status);
  if (params?.search) {
    const q = params.search.toLowerCase();
    rows = rows.filter(
      (r) =>
        r.first_name.toLowerCase().includes(q) ||
        r.last_name.toLowerCase().includes(q) ||
        r.mrn.toLowerCase().includes(q)
    );
  }
  return { data: structuredClone(rows), source: 'fallback' };
}

export async function fetchCensusResident(
  residentId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<ResidentRead>> {
  const live = await requestLiveJson<ResidentRead>(
    `/api/v1/census/residents/${encodeURIComponent(residentId)}`,
    { method: 'GET' },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const found = fallbackCensusStore.residents.find((r) => r.id === residentId);
  if (!found) throw new SymphonyApiError(404, 'Resident / tenant not found.');
  return { data: structuredClone(found), source: 'fallback' };
}

export async function updateCensusResident(
  residentId: string,
  payload: ResidentUpdate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<ResidentRead>> {
  const live = await requestLiveJson<ResidentRead>(
    `/api/v1/census/residents/${encodeURIComponent(residentId)}`,
    { method: 'PATCH', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const found = fallbackCensusStore.residents.find((r) => r.id === residentId);
  if (!found) throw new SymphonyApiError(404, 'Resident / tenant not found.');
  const prop = fallbackCensusStore.properties.find((p) => p.id === found.facility_id);
  const now = new Date().toISOString();

  Object.assign(found, {
    ...(payload.first_name != null ? { first_name: payload.first_name } : {}),
    ...(payload.last_name != null ? { last_name: payload.last_name } : {}),
    ...(payload.preferred_name !== undefined ? { preferred_name: payload.preferred_name } : {}),
    ...(payload.monthly_rate_cents != null ? { monthly_rate_cents: payload.monthly_rate_cents } : {}),
    ...(payload.payer_type !== undefined ? { payer_type: payload.payer_type } : {}),
    ...(payload.lease_or_residency_type !== undefined
      ? { lease_or_residency_type: payload.lease_or_residency_type }
      : {}),
    ...(payload.responsible_party != null ? { responsible_party: payload.responsible_party } : {}),
    ...(payload.code_status !== undefined ? { code_status: payload.code_status } : {}),
    ...(payload.care_level_tier !== undefined ? { care_level_tier: payload.care_level_tier } : {}),
    ...(payload.fall_risk != null ? { fall_risk: payload.fall_risk } : {}),
    ...(payload.isolation_precaution != null
      ? { isolation_precaution: payload.isolation_precaution }
      : {}),
    updated_at: now,
  });

  recordOccupantEvent(residentId, {
    id: `evt-upd-${Date.now().toString(36)}`,
    event_category: 'profile_update',
    hl7_adt_trigger: prop?.clinical_enabled ? 'A08' : null,
    from_bed_id: found.current_bed_id ?? null,
    to_bed_id: found.current_bed_id ?? null,
    reason: 'Profile updated',
    disposition: null,
    notes: 'Updated occupant demographics / rate details',
    effective_at: now,
    created_at: now,
  });

  return { data: structuredClone(found), source: 'fallback' };
}

// ============================================================================
// Quick Admit: Create Resident Endpoint (/api/v1/census/residents)
// ============================================================================

export async function createCensusResident(
  payload: ResidentCreate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<ResidentRead>> {
  const live = await requestLiveJson<ResidentRead>(
    '/api/v1/census/residents',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) {
    // Add to fallback store so the resident picker immediately reflects the new resident
    fallbackCensusStore.residents.push(structuredClone(live));
    return { data: live, source: 'live' };
  }

  // Fallback: synthesize a resident entry (dev / offline mode)
  const now = new Date().toISOString();
  const synthetic: ResidentRead = {
    id: `synth-res-${Date.now().toString(36)}`,
    org_id: payload.facility_id,
    facility_id: payload.facility_id,
    mrn: payload.mrn,
    first_name: payload.first_name,
    last_name: payload.last_name,
    preferred_name: payload.preferred_name ?? null,
    date_of_birth: typeof payload.date_of_birth === 'string' ? payload.date_of_birth : payload.date_of_birth.toISOString(),
    gender: payload.gender ?? null,
    code_status: payload.code_status ?? null,
    care_level_tier: payload.care_level_tier ?? null,
    payer_type: payload.payer_type ?? null,
    lease_or_residency_type: payload.lease_or_residency_type ?? null,
    monthly_rate_cents: payload.monthly_rate_cents ?? 0,
    responsible_party: payload.responsible_party ?? {},
    primary_physician: payload.primary_physician ?? null,
    pharmacy_name: payload.pharmacy_name ?? null,
    allergies: payload.allergies ?? {},
    diagnoses: payload.diagnoses ?? {},
    diet_consistency: payload.diet_consistency ?? null,
    fall_risk: payload.fall_risk ?? false,
    isolation_precaution: payload.isolation_precaution ?? false,
    status: payload.status ?? 'active',
    current_bed_id: payload.current_bed_id ?? null,
    admitted_at: payload.status === 'active' ? now : null,
    discharged_at: null,
    created_at: now,
    updated_at: now,
  };
  fallbackCensusStore.residents.push(synthetic);
  return { data: synthetic, source: 'fallback' };
}

// ============================================================================
// Conditional HL7 ADT / Occupancy Transition Endpoints (/api/v1/adt/*)
// ============================================================================

export async function adtAdmit(
  payload: AdmitRequest,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<AdtEventRead>> {
  const live = await requestLiveJson<AdtEventRead>(
    '/api/v1/adt/admit',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) {
    recordOccupantEvent(payload.resident_id, live);
    return { data: live, source: 'live' };
  }

  const res = fallbackCensusStore.residents.find((r) => r.id === payload.resident_id);
  if (!res) throw new SymphonyApiError(404, 'Resident / tenant not found.');
  const prop = fallbackCensusStore.properties.find((p) => p.id === payload.facility_id);
  const now = new Date().toISOString();

  if (payload.bed_id) {
    for (const w of fallbackCensusStore.wings) {
      const bed = w.beds.find((b) => b.id === payload.bed_id);
      if (bed) {
        bed.status = 'occupied';
        bed.turn_status = 'ready';
        bed.updated_at = now;
      }
    }
  }
  res.current_bed_id = payload.bed_id ?? null;
  res.status = 'active';
  res.admitted_at = now;
  res.discharged_at = null;
  res.updated_at = now;

  const evt: AdtEventRead = {
    id: `evt-adm-${Date.now().toString(36)}`,
    event_category: 'move_in',
    hl7_adt_trigger: prop?.clinical_enabled ? 'A01' : null,
    from_bed_id: null,
    to_bed_id: payload.bed_id ?? null,
    reason: payload.reason ?? (prop?.clinical_enabled ? 'Clinical admission' : 'Residential move-in'),
    disposition: prop?.clinical_enabled ? 'admitted' : 'leased_in',
    notes: payload.notes ?? null,
    effective_at: payload.effective_at ?? now,
    created_at: now,
  };
  recordOccupantEvent(res.id, evt);
  return { data: evt, source: 'fallback' };
}

export async function adtTransfer(
  payload: TransferRequest,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<AdtEventRead>> {
  const live = await requestLiveJson<AdtEventRead>(
    '/api/v1/adt/transfer',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) {
    recordOccupantEvent(payload.resident_id, live);
    return { data: live, source: 'live' };
  }

  const res = fallbackCensusStore.residents.find((r) => r.id === payload.resident_id);
  if (!res) throw new SymphonyApiError(404, 'Resident / tenant not found.');
  const prop = fallbackCensusStore.properties.find((p) => p.id === res.facility_id);
  const now = new Date().toISOString();
  const prevBedId = payload.from_bed_id ?? res.current_bed_id ?? null;

  for (const w of fallbackCensusStore.wings) {
    for (const bed of w.beds) {
      if (prevBedId && bed.id === prevBedId) {
        bed.status = 'available';
        bed.turn_status = 'cleaning';
        bed.updated_at = now;
      }
      if (payload.to_bed_id && bed.id === payload.to_bed_id) {
        bed.status = 'occupied';
        bed.turn_status = 'ready';
        bed.updated_at = now;
      }
    }
  }
  res.current_bed_id = payload.to_bed_id ?? null;
  res.updated_at = now;

  const evt: AdtEventRead = {
    id: `evt-trf-${Date.now().toString(36)}`,
    event_category: 'transfer',
    hl7_adt_trigger: prop?.clinical_enabled ? 'A02' : null,
    from_bed_id: prevBedId,
    to_bed_id: payload.to_bed_id ?? null,
    reason: payload.reason ?? (prop?.clinical_enabled ? 'Bed transfer' : 'Unit transfer'),
    disposition: payload.disposition ?? 'transferred',
    notes: payload.notes ?? null,
    effective_at: payload.effective_at ?? now,
    created_at: now,
  };
  recordOccupantEvent(res.id, evt);
  return { data: evt, source: 'fallback' };
}

export async function adtDischarge(
  payload: DischargeRequest,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<AdtEventRead>> {
  const live = await requestLiveJson<AdtEventRead>(
    '/api/v1/adt/discharge',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
  if (live !== null) {
    recordOccupantEvent(payload.resident_id, live);
    return { data: live, source: 'live' };
  }

  const res = fallbackCensusStore.residents.find((r) => r.id === payload.resident_id);
  if (!res) throw new SymphonyApiError(404, 'Resident / tenant not found.');
  const prop = fallbackCensusStore.properties.find((p) => p.id === payload.facility_id);
  const now = new Date().toISOString();
  const prevBedId = res.current_bed_id ?? null;

  if (prevBedId) {
    for (const w of fallbackCensusStore.wings) {
      const bed = w.beds.find((b) => b.id === prevBedId);
      if (bed) {
        bed.status = 'available';
        bed.turn_status = payload.require_make_ready ? 'maintenance_turn' : 'ready';
        bed.updated_at = now;
      }
    }
  }

  const isClinicalLoa = Boolean(prop?.clinical_enabled && payload.hospital_or_loa);
  res.current_bed_id = null;
  res.status = isClinicalLoa ? 'loa' : 'discharged';
  res.discharged_at = isClinicalLoa ? null : now;
  res.updated_at = now;

  const evt: AdtEventRead = {
    id: `evt-dsc-${Date.now().toString(36)}`,
    event_category: isClinicalLoa ? 'loa_out' : 'move_out',
    hl7_adt_trigger: prop?.clinical_enabled ? (isClinicalLoa ? 'A04' : 'A03') : null,
    from_bed_id: prevBedId,
    to_bed_id: null,
    reason: payload.reason ?? (prop?.clinical_enabled ? 'Clinical discharge' : 'Lease move-out'),
    disposition: isClinicalLoa ? 'hospital_loa' : 'moved_out',
    notes: payload.notes ?? null,
    effective_at: payload.effective_at ?? now,
    created_at: now,
  };
  recordOccupantEvent(res.id, evt);
  return { data: evt, source: 'fallback' };
}

// ============================================================================
// Step 10F: Resident Face-Sheet Photos & Room Turn Checklist / Mark Ready
// ============================================================================

const FALLBACK_PHOTO_DATA_URLS = new Map<string, string>();
const DEFAULT_API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';

export const CLINICAL_DEFAULT_TURN_CHECKLIST: TurnChecklistItem[] = [
  { item: 'Sanitize & Terminal Clean', done: false },
  { item: 'Inspect Call Light & Bed Rail Safety', done: false },
  { item: 'Fresh Linens & Welcome Pack', done: false },
  { item: 'Clinical Walk-Through Sign-Off', done: false },
];

export const RESIDENTIAL_DEFAULT_TURN_CHECKLIST: TurnChecklistItem[] = [
  { item: 'Paint & Carpet Touch-Up', done: false },
  { item: 'Appliance & HVAC Safety Check', done: false },
  { item: 'Rekey Locks & Smart Access Reset', done: false },
  { item: 'Final Move-In Ready Inspection', done: false },
];

export async function uploadResidentPhoto(
  residentId: string,
  file: File,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<ResidentPhotoRead>> {
  const base = ctx?.baseUrl ?? DEFAULT_API_BASE;
  if (ctx?.authToken) {
    const form = new FormData();
    form.append('file', file);
    try {
      const res = await fetch(
        `${base}/api/v1/census/residents/${encodeURIComponent(residentId)}/photo`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${ctx.authToken}` },
          body: form,
        }
      );
      if (!res.ok) {
        let detail = `HTTP ${res.status} ${res.statusText}`;
        try {
          const body = (await res.json()) as { detail?: string };
          if (typeof body.detail === 'string') detail = body.detail;
        } catch {
          // ignore
        }
        throw new SymphonyApiError(res.status, detail);
      }
      const data = (await res.json()) as ResidentPhotoRead;
      return { data, source: 'live' };
    } catch (err) {
      if (err instanceof SymphonyApiError) throw err;
      // Network error: only explicit preview builds may fall through to mock data.
      if (!isPreviewModeEnabled()) {
        throw new SymphonyApiError(
          0,
          err instanceof Error ? err.message : 'Backend API unreachable.',
          'NETWORK'
        );
      }
    }
  }

  if (!isPreviewModeEnabled()) {
    throw new SymphonyApiError(401, 'Authentication required to upload resident photo.');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.readAsDataURL(file);
  });
  FALLBACK_PHOTO_DATA_URLS.set(residentId, dataUrl);
  const found = fallbackCensusStore.residents.find((r) => r.id === residentId);
  if (found) {
    found.has_photo = true;
    found.photo_url = `/api/v1/census/residents/${residentId}/photo`;
    found.photo_content_type = file.type || 'image/jpeg';
  }
  return {
    data: {
      resident_id: residentId,
      has_photo: true,
      photo_url: `/api/v1/census/residents/${residentId}/photo`,
      photo_content_type: file.type || 'image/jpeg',
      photo_updated_at: new Date().toISOString(),
    },
    source: 'fallback',
  };
}

export async function fetchResidentPhotoBlobUrl(
  residentId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<{ url: string; isObjectUrl: boolean } | null> {
  const fallbackLocal = isPreviewModeEnabled()
    ? FALLBACK_PHOTO_DATA_URLS.get(residentId)
    : undefined;
  const base = ctx?.baseUrl ?? DEFAULT_API_BASE;
  if (ctx?.authToken) {
    try {
      const res = await fetch(
        `${base}/api/v1/census/residents/${encodeURIComponent(residentId)}/photo`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${ctx.authToken}` },
        }
      );
      if (res.status === 404) return fallbackLocal ? { url: fallbackLocal, isObjectUrl: false } : null;
      if (!res.ok) return fallbackLocal ? { url: fallbackLocal, isObjectUrl: false } : null;
      const blob = await res.blob();
      if (!blob || blob.size === 0) return null;
      return { url: URL.createObjectURL(blob), isObjectUrl: true };
    } catch {
      return fallbackLocal ? { url: fallbackLocal, isObjectUrl: false } : null;
    }
  }
  return fallbackLocal ? { url: fallbackLocal, isObjectUrl: false } : null;
}

export async function deleteResidentPhoto(
  residentId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<ResidentPhotoRead>> {
  const live = await requestLiveJson<ResidentPhotoRead>(
    `/api/v1/census/residents/${encodeURIComponent(residentId)}/photo`,
    { method: 'DELETE' },
    ctx
  );
  FALLBACK_PHOTO_DATA_URLS.delete(residentId);
  if (live !== null) return { data: live, source: 'live' };

  const found = fallbackCensusStore.residents.find((r) => r.id === residentId);
  if (found) {
    found.has_photo = false;
    found.photo_url = null;
    found.photo_content_type = null;
  }
  return {
    data: {
      resident_id: residentId,
      has_photo: false,
      photo_url: null,
      photo_content_type: null,
      photo_updated_at: null,
    },
    source: 'fallback',
  };
}

export async function updateBedTurnChecklist(
  bedId: string,
  turnChecklist: TurnChecklistItem[],
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<BedTurnReadyRead>> {
  const live = await requestLiveJson<BedTurnReadyRead>(
    `/api/v1/census/beds/${encodeURIComponent(bedId)}/turn-checklist`,
    { method: 'PATCH', body: JSON.stringify({ turn_checklist: turnChecklist }) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const now = new Date().toISOString();
  for (const w of fallbackCensusStore.wings) {
    const bed = w.beds.find((b) => b.id === bedId);
    if (bed) {
      bed.turn_checklist = turnChecklist;
      bed.turn_started_at = bed.turn_started_at ?? now;
      bed.updated_at = now;
      return {
        data: {
          id: bed.id,
          facility_id: bed.facility_id,
          room_number: bed.room_number,
          bed_label: bed.bed_label ?? null,
          status: bed.status,
          turn_status: bed.turn_status,
          turn_checklist: turnChecklist,
          turn_started_at: bed.turn_started_at ?? null,
          updated_at: now,
        },
        source: 'fallback',
      };
    }
  }
  throw new SymphonyApiError(404, 'Unit / bed not found.');
}

export async function markBedReady(
  bedId: string,
  note?: string | null,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ApiResult<BedTurnReadyRead>> {
  const live = await requestLiveJson<BedTurnReadyRead>(
    `/api/v1/census/beds/${encodeURIComponent(bedId)}/mark-ready`,
    { method: 'POST', body: JSON.stringify({ note: note ?? null }) },
    ctx
  );
  if (live !== null) return { data: live, source: 'live' };

  const now = new Date().toISOString();
  for (const w of fallbackCensusStore.wings) {
    const bed = w.beds.find((b) => b.id === bedId);
    if (bed) {
      bed.status = 'available';
      bed.turn_status = 'ready';
      bed.turn_checklist = (bed.turn_checklist ?? []).map((item) => ({ ...item, done: true }));
      bed.updated_at = now;
      return {
        data: {
          id: bed.id,
          facility_id: bed.facility_id,
          room_number: bed.room_number,
          bed_label: bed.bed_label ?? null,
          status: bed.status,
          turn_status: bed.turn_status,
          turn_checklist: bed.turn_checklist ?? [],
          turn_started_at: bed.turn_started_at ?? null,
          updated_at: now,
        },
        source: 'fallback',
      };
    }
  }
  throw new SymphonyApiError(404, 'Unit / bed not found.');
}
