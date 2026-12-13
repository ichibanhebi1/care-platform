import type { components } from '../types/api';

export type RulebookRead = components['schemas']['RulebookRead'];
export type RegulatoryUpdateRead = components['schemas']['RegulatoryUpdateRead'];
export type WatchdogRunRequest = components['schemas']['WatchdogRunRequest'];
export type WatchdogRunResponse = components['schemas']['WatchdogRunResponse'];
export type AdoptUpdateRequest = components['schemas']['AdoptUpdateRequest'];
export type ControlledOverrideCreate = components['schemas']['ControlledOverrideCreate'];
export type ControlledOverrideRead = components['schemas']['ControlledOverrideRead'];

export function deepMergeJson(
  base: Record<string, unknown>,
  diff: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(diff)) {
    const existing = result[key];
    if (
      existing &&
      value &&
      typeof existing === 'object' &&
      typeof value === 'object' &&
      !Array.isArray(existing) &&
      !Array.isArray(value)
    ) {
      result[key] = deepMergeJson(
        existing as Record<string, unknown>,
        value as Record<string, unknown>
      );
    } else {
      result[key] = value;
    }
  }
  return result;
}

const NOW_ISO = '2026-12-13T08:00:00Z';

export const SEEDED_RULEBOOKS: RulebookRead[] = [
  // US Federal Baseline
  {
    id: 'rb-us-assessment-2024',
    state_code: 'US',
    rule_category: 'assessment',
    version_tag: 'CMS-483.20-2024',
    effective_date: '2024-07-01',
    source_citation: '42 CFR § 483.20 (Federal OBRA / MDS 3.0)',
    source_url: 'https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-483/subpart-B/section-483.20',
    is_active: true,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    rules_jsonb: {
      assessment_types: {
        comprehensive: {
          frequency_days: 365,
          initial_deadline_days: 14,
          required_elements: [
            'resident_rights',
            'admission_transfer_discharge',
            'nursing_services',
            'pharmacy_services',
            'infection_control',
          ],
        },
        quarterly: {
          frequency_days: 92,
          significant_change_window_days: 14,
          required_elements: [
            'care_plan_review',
            'medication_review',
            'vital_signs_trends',
            'falls_risk',
            'behavioral_health_screening',
          ],
        },
      },
    },
  },
  {
    id: 'rb-us-controlled-2024',
    state_code: 'US',
    rule_category: 'controlled_substance',
    version_tag: 'DEA-21CFR1306-2024',
    effective_date: '2024-01-01',
    source_citation: '21 CFR Part 1306 (Federal DEA CSA)',
    source_url: 'https://www.ecfr.gov/current/title-21/chapter-II/part-1306',
    is_active: true,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    rules_jsonb: {
      schedule_v_additions: [],
      pdmp_name: 'Federal DEA Controlled Substances Act Baseline',
      pdmp_reporting_frequency: 'state_governed',
      electronic_prescribing_mandate: 'C-II_and_above',
      prescription_limits: {
        'C-II': { max_days_supply: 30, no_refills: true, partial_fills_allowed: true },
        'C-III': { max_days_supply: 30, max_refills: 5 },
        'C-IV': { max_days_supply: 30, max_refills: 5 },
        'C-V': { max_days_supply: 30, max_refills: 5 },
      },
    },
  },

  // Idaho (ID) — mirrors backend/app/db/migrations/005_regulatory_watchdogs.sql
  {
    id: 'rb-id-assessment-2024',
    state_code: 'ID',
    rule_category: 'assessment',
    version_tag: 'IDAPA-16.03.22-2024',
    effective_date: '2024-07-01',
    source_citation: 'IDAPA 16.03.22',
    source_url: 'https://adminrules.idaho.gov/rules/current/16/160322.pdf',
    is_active: true,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    rules_jsonb: {
      assessment_types: {
        comprehensive: {
          frequency_days: 365,
          initial_deadline_days: 14,
          required_elements: [
            'resident_rights',
            'admission_transfer_discharge',
            'quality_of_life',
            'nursing_services',
            'dietary_services',
            'physician_services',
            'pharmacy_services',
            'infection_control',
            'emergency_preparedness',
          ],
        },
        quarterly: {
          frequency_days: 92,
          significant_change_window_days: 7,
          required_elements: [
            'care_plan_review',
            'medication_review',
            'vital_signs_trends',
            'weight_changes',
            'skin_integrity',
            'falls_risk',
            'pain_management',
            'behavioral_health_screening',
          ],
        },
      },
      memory_care_additional: {
        behavioral_assessment: true,
        wandering_risk: true,
        elopement_prevention: true,
        antipsychotic_review_frequency_days: 180,
        dementia_specific_training_hours: 8,
      },
      assisted_living_additional: {
        negotiated_service_agreement: true,
        medication_management_assessment: true,
      },
    },
  },
  {
    id: 'rb-id-controlled-2024',
    state_code: 'ID',
    rule_category: 'controlled_substance',
    version_tag: 'ID-BOP-2024',
    effective_date: '2024-01-01',
    source_citation: 'ID Code § 37-2705, IDAPA 27.01.01',
    source_url: 'https://bop.idaho.gov/laws-rules/',
    is_active: true,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    rules_jsonb: {
      schedule_v_additions: ['Gabapentin', 'Pregabalin'],
      pdmp_name: 'Idaho Prescription Monitoring Program',
      pdmp_reporting_frequency: '24_hours',
      pdmp_reporting_exceptions: ['C-V_non_opioid'],
      electronic_prescribing_mandate: 'C-II_and_above',
      prescription_limits: {
        'C-II': { max_days_supply: 30, no_refills: true, partial_fills_allowed: false },
        'C-III': { max_days_supply: 30, max_refills: 5 },
        'C-IV': { max_days_supply: 30, max_refills: 5 },
        'C-V': { max_days_supply: 30, max_refills: 5, gabapentin_reporting: true },
      },
      naloxone_co_prescribing: {
        required_mme_threshold: 50,
        required_for_benzodiazepine_concurrent: true,
      },
    },
  },

  // Ohio (OH)
  {
    id: 'rb-oh-assessment-2024',
    state_code: 'OH',
    rule_category: 'assessment',
    version_tag: 'OAC-3701-17-2024',
    effective_date: '2024-07-01',
    source_citation: 'OAC 3701-17',
    source_url: 'https://codes.ohio.gov/ohio-administrative-code/rule-3701-17',
    is_active: true,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    rules_jsonb: {
      assessment_types: {
        comprehensive: {
          frequency_days: 365,
          initial_deadline_days: 14,
          required_elements: [
            'resident_rights',
            'nursing_services',
            'specialized_rehab',
            'pharmacy_services',
            'infection_control',
            'abuse_prevention',
          ],
        },
        quarterly: {
          frequency_days: 92,
          significant_change_window_days: 7,
          required_elements: [
            'care_plan_review',
            'medication_review',
            'vital_signs_trends',
            'falls_risk',
            'nutritional_status',
          ],
        },
      },
      memory_care_additional: {
        special_care_unit_standards: true,
        antipsychotic_review_frequency_days: 180,
        dementia_training_hours_initial: 8,
        dementia_training_hours_annual: 4,
      },
    },
  },
  {
    id: 'rb-oh-controlled-2024',
    state_code: 'OH',
    rule_category: 'controlled_substance',
    version_tag: 'OAC-4729-2024',
    effective_date: '2024-01-01',
    source_citation: 'ORC 4729, OAC 4729',
    source_url: 'https://www.pharmacy.ohio.gov/LawsRules.aspx',
    is_active: true,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    rules_jsonb: {
      schedule_v_additions: ['Gabapentin', 'Pregabalin'],
      pdmp_name: 'Ohio Automated Rx Reporting System (OARRS)',
      pdmp_reporting_frequency: 'real_time',
      pdmp_query_mandate: 'before_prescribing_C-II_C-III_C-IV',
      electronic_prescribing_mandate: 'all_controlled_substances',
      prescription_limits: {
        'C-II': { max_days_supply: 30, no_refills: true, mme_daily_limit: 50 },
        'C-III': { max_days_supply: 30, max_refills: 5 },
        'C-IV': { max_days_supply: 30, max_refills: 5 },
        'C-V': { max_days_supply: 30, max_refills: 5, gabapentin_reporting: true },
      },
      naloxone_co_prescribing: {
        required_mme_threshold: 50,
        required_for_benzodiazepine_concurrent: true,
        required_for_history_of_overdose: true,
      },
    },
  },

  // Washington (WA)
  {
    id: 'rb-wa-assessment-2024',
    state_code: 'WA',
    rule_category: 'assessment',
    version_tag: 'WAC-388-78A-2024',
    effective_date: '2024-07-01',
    source_citation: 'WAC 388-78A, WAC 388-97',
    source_url: 'https://apps.leg.wa.gov/wac/default.aspx?cite=388-78A',
    is_active: true,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    rules_jsonb: {
      assessment_types: {
        comprehensive: {
          frequency_days: 365,
          initial_deadline_days: 14,
          required_elements: [
            'resident_rights',
            'nursing_services',
            'pharmacy_services',
            'abuse_prevention',
            'cultural_competency',
          ],
        },
        quarterly: {
          frequency_days: 92,
          significant_change_window_days: 10,
          required_elements: [
            'care_plan_review',
            'medication_review',
            'falls_risk',
            'advance_directives_review',
          ],
        },
      },
      memory_care_additional: {
        specialty_care_unit_requirements: true,
        antipsychotic_review_frequency_days: 180,
        dementia_training_hours_initial: 10,
        dementia_training_hours_annual: 5,
      },
    },
  },
  {
    id: 'rb-wa-controlled-2024',
    state_code: 'WA',
    rule_category: 'controlled_substance',
    version_tag: 'WAC-246-919-2024',
    effective_date: '2024-01-01',
    source_citation: 'RCW 69.50, WAC 246-919',
    source_url: 'https://doh.wa.gov/licenses-permits-and-certificates/professions-new-renew-or-update/pharmacy-commission/laws-and-rules',
    is_active: true,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    rules_jsonb: {
      schedule_v_additions: ['Gabapentin', 'Pregabalin'],
      pdmp_name: 'Washington Prescription Monitoring Program (PMP AWARxE)',
      pdmp_reporting_frequency: 'real_time',
      pdmp_query_mandate: 'before_prescribing_all_controlled',
      electronic_prescribing_mandate: 'all_controlled_substances',
      prescription_limits: {
        'C-II': { max_days_supply: 30, no_refills: true, partial_fills_allowed: true, mme_daily_limit: 60 },
        'C-III': { max_days_supply: 30, max_refills: 5 },
        'C-IV': { max_days_supply: 30, max_refills: 5 },
        'C-V': { max_days_supply: 30, max_refills: 5, gabapentin_reporting: true },
      },
      naloxone_co_prescribing: {
        required_mme_threshold: 50,
        required_for_benzodiazepine_concurrent: true,
        required_for_history_of_overdose: true,
      },
    },
  },
];

export const SEEDED_REGULATORY_UPDATES: RegulatoryUpdateRead[] = [
  {
    id: 'upd-id-bop-2027-01',
    state_code: 'ID',
    watchdog_type: 'controlled_substance',
    summary:
      'Idaho BOP 2027 LTC Advisory: Require 24-hour PDMP submission and shift-change blister count for C-V Gabapentin ≥ 300 mg.',
    diff_jsonb: {
      pdmp_reporting_frequency: 'real_time',
      prescription_limits: {
        'C-V': {
          gabapentin_reporting: true,
          ltc_shift_count_required: true,
        },
      },
    },
    source_citation: 'IDAPA 27.01.01 (2027 Draft Rule)',
    source_url: 'https://bop.idaho.gov/laws-rules/',
    status: 'pending_review',
    reviewed_by: null,
    reviewed_at: null,
    review_notes: null,
    created_at: '2026-12-13T06:15:00Z',
    updated_at: '2026-12-13T06:15:00Z',
  },
  {
    id: 'upd-oh-oac-2027-02',
    state_code: 'OH',
    watchdog_type: 'state_assessment',
    summary:
      'Ohio OAC 3701-17 Memory Care Update: Shorten antipsychotic gradual-dose-reduction review window from 180 to 90 days.',
    diff_jsonb: {
      memory_care_additional: {
        antipsychotic_review_frequency_days: 90,
        prn_behavioral_30d_audit: true,
      },
    },
    source_citation: 'OAC 3701-17-14 (2027 Revision)',
    source_url: 'https://codes.ohio.gov/ohio-administrative-code/rule-3701-17',
    status: 'pending_review',
    reviewed_by: null,
    reviewed_at: null,
    review_notes: null,
    created_at: '2026-12-13T06:18:00Z',
    updated_at: '2026-12-13T06:18:00Z',
  },
  {
    id: 'upd-wa-wac-2027-03',
    state_code: 'WA',
    watchdog_type: 'controlled_substance',
    summary:
      'WA Pharmacy Commission WAC 246-919 Update: Approve WebAuthn + dual-signed PQC electronic witness logs for LTC controlled destruction.',
    diff_jsonb: {
      electronic_witness_destruction_approved: true,
      pqc_dual_signature_supported: true,
    },
    source_citation: 'WAC 246-945-417(4)',
    source_url: 'https://apps.leg.wa.gov/wac/default.aspx?cite=246-945-417',
    status: 'pending_review',
    reviewed_by: null,
    reviewed_at: null,
    review_notes: null,
    created_at: '2026-12-13T06:22:00Z',
    updated_at: '2026-12-13T06:22:00Z',
  },
];

// Mutable standalone fallback store (used only when backend API is unreachable in preview mode)
export const fallbackRegulatoryState = {
  rulebooks: SEEDED_RULEBOOKS.map((r) => structuredClone(r)),
  updates: SEEDED_REGULATORY_UPDATES.map((u) => structuredClone(u)),
  activeOverrides: [] as ControlledOverrideRead[],
};

export function createWatchdogCandidate(stateCode: string): RegulatoryUpdateRead {
  const upper = stateCode.toUpperCase();
  return {
    id: `upd-${upper.toLowerCase()}-wd-${Date.now().toString(36)}`,
    state_code: upper,
    watchdog_type: 'state_assessment',
    summary: `${upper} Regulatory Watchdog Scan: Quarterly fall-risk and psychotropic review documentation alignment.`,
    diff_jsonb: {
      assessment_types: {
        quarterly: {
          fall_risk_reassessment_mandatory: true,
          watchdog_verified_cycle: '2027-Q1',
        },
      },
    },
    source_citation: `${upper} Dept. of Health · 2027 Bulletin`,
    source_url: 'https://www.ecfr.gov/current/title-42/chapter-IV/subchapter-G/part-483',
    status: 'pending_review',
    reviewed_by: null,
    reviewed_at: null,
    review_notes: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}
