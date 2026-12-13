import type { UsStateCode } from './stateRulebooks';

export type PharmacyTransportId = 'hl7' | 'framework-ecm' | 'docutrack' | 'hipaa-efax';

export interface PharmacyTransportMeta {
  id: PharmacyTransportId;
  label: string;
  protocolBadge: string;
  description: string;
}

export const PHARMACY_TRANSPORTS: Record<PharmacyTransportId, PharmacyTransportMeta> = {
  hl7: {
    id: 'hl7',
    label: 'HL7 OMP^O09 / RDE^O11',
    protocolBadge: 'HL7 v2.5.1 · TLS 1.3',
    description: 'Real-time bidirectional pharmacy order & dispense acknowledgment over MLLP/TLS.',
  },
  'framework-ecm': {
    id: 'framework-ecm',
    label: 'FrameworkECM',
    protocolBadge: 'SoftWriters REST Bridge',
    description: 'Direct refill & cycle-fill queue dispatch into FrameworkLTC / FrameworkECM.',
  },
  docutrack: {
    id: 'docutrack',
    label: 'DocuTrack',
    protocolBadge: 'Integra Document API',
    description: 'Structured clinical refill packet routed directly to DocuTrack pharmacy work queues.',
  },
  'hipaa-efax': {
    id: 'hipaa-efax',
    label: 'HIPAA eFax',
    protocolBadge: 'Encrypted Fax + PQC Audit',
    description: 'Signed PDF refill transmission with automated delivery receipt to core_audit.ledger.',
  },
};

export interface FloorStationNode {
  id: string;
  building: string;
  wing: string;
  floor: string;
  nursingStation: string;
  careLevelTag: 'IL' | 'AL' | 'MC' | 'SNF';
}

export interface CommunityModuleLicenses {
  ehrEmar: boolean;
  propertyMaintenance: boolean;
  billingAcuity: boolean;
  pharmacyInventory: boolean;
}

export interface CommunityConfig {
  id: string;
  name: string;
  city: string;
  stateCode: UsStateCode;
  residentCount: number;
  careMixSummary: string;
  buildings: string[];
  floorStations: FloorStationNode[];
  modules: CommunityModuleLicenses;
  pharmacyRouting: {
    transport: PharmacyTransportId;
    partnerName: string;
    endpointOrFax: string;
  };
  adoptedRuleVersion?: string;
}

export interface CorporatePortfolio {
  id: string;
  name: string;
  sharedTemplates: {
    customCareLevels: string[];
    formularySafetyPolicy: string;
    lastSyncedAt: string;
  };
}

export const INITIAL_CORPORATE_PORTFOLIO: CorporatePortfolio = {
  id: 'corp-welltower',
  name: 'Welltower Senior Living Portfolio',
  sharedTemplates: {
    customCareLevels: ['IL Wellness', 'AL Core', 'AL Enhanced', 'MC Sanctuary', 'SNF Post-Acute'],
    formularySafetyPolicy: 'Dual-Witness C-II Count + Systolic BP <100 Hold Guard',
    lastSyncedAt: '2026-12-12 06:00',
  },
};

export const INITIAL_COMMUNITIES: CommunityConfig[] = [
  {
    id: 'comm-willowbrook',
    name: 'Willowbrook Community',
    city: 'Boise',
    stateCode: 'ID',
    residentCount: 42,
    careMixSummary: 'IL 12 · AL 16 · MC 8 · SNF 6',
    buildings: ['Main Sanctuary Pavilion'],
    floorStations: [
      {
        id: 'FS-WB-1',
        building: 'Main Sanctuary Pavilion',
        wing: 'Birch Courtyard',
        floor: 'Floor 1 · Birch IL',
        nursingStation: 'Station 1A · Wellness Desk',
        careLevelTag: 'IL',
      },
      {
        id: 'FS-WB-2',
        building: 'Main Sanctuary Pavilion',
        wing: 'Maple Wing',
        floor: 'Floor 2 · Maple AL',
        nursingStation: 'Station 2A · Maple Med Cart',
        careLevelTag: 'AL',
      },
      {
        id: 'FS-WB-3',
        building: 'Main Sanctuary Pavilion',
        wing: 'Cedar Sanctuary',
        floor: 'Floor 3 · Cedar MC',
        nursingStation: 'Station 3A · Cedar Care Station',
        careLevelTag: 'MC',
      },
      {
        id: 'FS-WB-4',
        building: 'Main Sanctuary Pavilion',
        wing: 'Oak Clinical Pavilion',
        floor: 'Floor 4 · Oak SNF',
        nursingStation: 'Station 4A · Oak Clinical Cart',
        careLevelTag: 'SNF',
      },
    ],
    modules: {
      ehrEmar: true,
      propertyMaintenance: true,
      billingAcuity: true,
      pharmacyInventory: true,
    },
    pharmacyRouting: {
      transport: 'hl7',
      partnerName: 'Willowbrook LTC Pharmacy',
      endpointOrFax: 'mllp+tls://rx-gw.willowbrook-ltc.synth:2575',
    },
  },
  {
    id: 'comm-cedar-ridge',
    name: 'Cedar Ridge Assisted Living',
    city: 'Columbus',
    stateCode: 'OH',
    residentCount: 58,
    careMixSummary: 'AL 38 · MC 20',
    buildings: ['North Commons', 'South Garden'],
    floorStations: [
      {
        id: 'FS-CR-1',
        building: 'North Commons',
        wing: 'Aspen Wing',
        floor: 'Floor 1 · Aspen AL',
        nursingStation: 'Station 1A · Aspen Cart',
        careLevelTag: 'AL',
      },
      {
        id: 'FS-CR-2',
        building: 'South Garden',
        wing: 'Laurel Memory Wing',
        floor: 'Floor 2 · Laurel MC',
        nursingStation: 'Station 2A · Laurel Station',
        careLevelTag: 'MC',
      },
    ],
    modules: {
      ehrEmar: true,
      propertyMaintenance: true,
      billingAcuity: true,
      pharmacyInventory: true,
    },
    pharmacyRouting: {
      transport: 'framework-ecm',
      partnerName: 'Buckeye Senior Care Pharmacy',
      endpointOrFax: 'https://ecm.buckeye-rx.synth/api/v2/refills',
    },
  },
  {
    id: 'comm-harborview',
    name: 'Harborview Memory Care',
    city: 'Bellevue',
    stateCode: 'WA',
    residentCount: 36,
    careMixSummary: 'MC 24 · SNF 12',
    buildings: ['Waterfront Pavilion'],
    floorStations: [
      {
        id: 'FS-HV-1',
        building: 'Waterfront Pavilion',
        wing: 'Bayside MC',
        floor: 'Floor 1 · Bayside MC',
        nursingStation: 'Station 1A · Bayside Cart',
        careLevelTag: 'MC',
      },
      {
        id: 'FS-HV-2',
        building: 'Waterfront Pavilion',
        wing: 'Beacon SNF',
        floor: 'Floor 2 · Beacon SNF',
        nursingStation: 'Station 2A · Beacon Station',
        careLevelTag: 'SNF',
      },
    ],
    modules: {
      ehrEmar: true,
      propertyMaintenance: false,
      billingAcuity: false,
      pharmacyInventory: true,
    },
    pharmacyRouting: {
      transport: 'docutrack',
      partnerName: 'Puget Sound LTC Pharmacy',
      endpointOrFax: 'https://docutrack.puget-rx.synth/queues/ltc',
    },
  },
];
