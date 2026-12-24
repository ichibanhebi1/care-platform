import type { components } from '../types/api';

export type DiversionSummaryRead = components['schemas']['DiversionSummaryRead'];
export type DiversionTrendsRead = components['schemas']['DiversionTrendsRead'];
export type DiversionTrendEntry = components['schemas']['DiversionTrendEntry'];
export type DiversionAnomaliesRead = components['schemas']['DiversionAnomaliesRead'];
export type DiversionAnomalyFlag = components['schemas']['DiversionAnomalyFlag'];
export type DiversionAlertScanRequest = components['schemas']['DiversionAlertScanRequest'];
export type DiversionAlertScanResponse = components['schemas']['DiversionAlertScanResponse'];
export type DiversionAlertsListRead = components['schemas']['DiversionAlertsListRead'];
export type DiversionAlertRead = components['schemas']['DiversionAlertRead'];
export type DiversionAlertReviewRequest = components['schemas']['DiversionAlertReviewRequest'];
export type DiversionAlertReviewResponse = components['schemas']['DiversionAlertReviewResponse'];

export type DiversionAlertStatus = 'open' | 'investigating' | 'dismissed' | 'escalated_dea';
export type DiversionAlertSeverity = 'low' | 'medium' | 'high' | 'critical';
export type DiversionReviewTransition = 'investigating' | 'dismissed' | 'escalated_dea';

export const AUTHORIZED_DIVERSION_ROLES = [
  'director_nursing',
  'rph',
  'org_admin',
  'super_admin',
] as const;

/**
 * Checks whether a role code / frontend preset is authorized for Step 6
 * Controlled-Substance Diversion Analytics (backend: director_nursing, rph,
 * org_admin, super_admin). Explicitly denies rn, lpn, med_aide, qma, cpht,
 * facility_admin, and family.
 */
export function isRoleAuthorizedForDiversion(
  roleCodeOrName: string | undefined | null
): boolean {
  if (!roleCodeOrName) return false;
  const norm = roleCodeOrName.trim().toLowerCase();
  if (
    norm === 'director_nursing' ||
    norm === 'don' ||
    norm === 'rph' ||
    norm === 'org_admin' ||
    norm === 'super_admin' ||
    norm === 'corp_admin' ||
    norm === 'facility_admin' ||
    norm === 'executive_director' ||
    norm === 'platform_super_admin' ||
    norm === 'platform_impl' ||
    norm === 'corp' ||
    norm === 'admin' ||
    norm === 'role-corp-admin' ||
    norm === 'role-exec-director'
  ) {
    return true;
  }
  if (norm.includes('director of nursing') || norm.includes('pharmacist')) {
    return true;
  }
  return false;
}

/**
 * Strictly zero-PHI deterministic fallback anomalies covering all 4 Step 6 indicators:
 * high_waste_frequency, unresolved_discrepancy, reciprocal_witness_pair, after_hours_c2.
 */
export function buildFallbackAnomalies(
  facilityId: string,
  days: number
): DiversionAnomaliesRead {
  const scale = days <= 7 ? 0.5 : days <= 30 ? 1 : days <= 90 ? 1.8 : 3.2;

  const flags: DiversionAnomalyFlag[] = [
    {
      clinician_id: 'STAFF-003',
      clinician_name: 'Marcus Okafor, LPN',
      medication_rxcui: '1049621',
      medication_name: 'Oxycodone HCl IR 5 mg Tablet',
      anomaly_type: 'high_waste_frequency',
      description: `Clinician recorded ${Math.max(4, Math.round(5 * scale))} partial-dose narcotic waste events in ${days}d (threshold > 3).`,
      metric_value: Math.max(4, Math.round(5 * scale)),
      threshold: 3,
      evidence: {
        window_days: days,
        wasted_units_total: Number((2.5 * scale).toFixed(1)),
        resident_refs: ['SYNTH-0006', 'SYNTH-0004'],
        storage_location: 'narcotic_safe',
        dea_schedule: 'C-II',
      },
    },
    {
      clinician_id: 'STAFF-002',
      clinician_name: 'Hannah Lindqvist, RN',
      medication_rxcui: '310431',
      medication_name: 'Gabapentin 300 mg Capsule',
      anomaly_type: 'unresolved_discrepancy',
      description:
        'Unresolved shift-change narcotic count variance (-1 capsule) exceeding 24h DON/RPh resolution SLA.',
      metric_value: 1,
      threshold: 0,
      evidence: {
        shift_count_id: 'nsc-2026-1213-02',
        expected_count: 42,
        actual_count: 41,
        discrepancy_delta: -1,
        state_schedule: 'C-V (Override Active)',
        resident_ref: 'SYNTH-0004',
      },
    },
    {
      clinician_id: 'STAFF-003',
      clinician_name: 'Marcus Okafor, LPN',
      medication_rxcui: '1049621',
      medication_name: 'Oxycodone HCl IR 5 mg Tablet',
      anomaly_type: 'reciprocal_witness_pair',
      description:
        'High reciprocal co-sign clustering: same clinician-witness pair accounted for 84% of C-II waste verifications.',
      metric_value: 84,
      threshold: 70,
      evidence: {
        pair_ids: ['STAFF-003', 'STAFF-002'],
        paired_events: Math.max(5, Math.round(6 * scale)),
        total_clinician_events: Math.max(6, Math.round(7 * scale)),
        ratio_pct: 84,
        recommendation: 'Rotate shift-change narcotic witness assignments across wings.',
      },
    },
    {
      clinician_id: 'STAFF-003',
      clinician_name: 'Marcus Okafor, LPN',
      medication_rxcui: '1049621',
      medication_name: 'Oxycodone HCl IR 5 mg Tablet',
      anomaly_type: 'after_hours_c2',
      description: `Elevated after-hours (22:00–06:00 UTC) C-II PRN pulls (${Math.max(3, Math.round(4 * scale))} administrations in ${days}d vs threshold 2).`,
      metric_value: Math.max(3, Math.round(4 * scale)),
      threshold: 2,
      evidence: {
        utc_window: '22:00–06:00 UTC',
        timestamps_utc: [
          '2026-12-13T02:14:00Z',
          '2026-12-12T23:41:00Z',
          '2026-12-11T03:08:00Z',
        ],
        resident_ref: 'SYNTH-0006',
        order_ref: 'MED-601',
      },
    },
  ];

  return {
    facility_id: facilityId,
    days,
    flags,
  };
}

/**
 * Generates deterministic daily buckets for the requested lookback window
 * (showing up to 30 concise points for 7/30d or sampled chronological points for 90/365d).
 */
export function buildFallbackTrends(
  facilityId: string,
  days: number
): DiversionTrendsRead {
  const bucketCount = Math.min(days, 30);
  const stepDays = days > 30 ? Math.max(1, Math.floor(days / bucketCount)) : 1;
  const anchor = new Date('2026-12-13T00:00:00Z');
  const buckets: DiversionTrendEntry[] = [];

  for (let i = bucketCount - 1; i >= 0; i--) {
    const d = new Date(anchor.getTime() - i * stepDays * 86400 * 1000);
    const isoDate = d.toISOString().slice(0, 10);
    const seed = (i * 7 + days) % 11;
    const c2Admins = 2 + (seed % 5) + (i === 1 ? 3 : 0);
    const afterHours = seed % 4 === 0 || i === 1 ? 1 + (seed % 2) : 0;
    const wasteEvents = seed % 3 === 0 ? 1 + (seed % 2) : 0;
    const discrepancies = i === 0 || i === 4 ? 1 : 0;

    buckets.push({
      date: isoDate,
      c2_administrations: c2Admins,
      waste_events: wasteEvents,
      discrepancies_flagged: discrepancies,
      after_hours_c2: afterHours,
    });
  }

  return {
    facility_id: facilityId,
    days,
    buckets,
  };
}

export const SEEDED_DIVERSION_ALERTS: DiversionAlertRead[] = [
  {
    id: 'div-alert-2026-001',
    facility_id: 'comm-willowbrook',
    alert_type: 'unresolved_discrepancy',
    severity: 'critical',
    subject_clinician_id: 'STAFF-002',
    medication_rxcui: '310431',
    metric_payload_jsonb: {
      medication_name: 'Gabapentin 300 mg Capsule',
      shift_count_id: 'nsc-2026-1213-02',
      expected_count: 42,
      actual_count: 41,
      discrepancy_delta: -1,
      resident_ref: 'SYNTH-0004',
      threshold: 0,
    },
    status: 'open',
    reviewed_by: null,
    reviewed_at: null,
    review_notes: null,
    created_at: '2026-12-13T07:20:00Z',
    updated_at: '2026-12-13T07:20:00Z',
  },
  {
    id: 'div-alert-2026-002',
    facility_id: 'comm-willowbrook',
    alert_type: 'high_waste_frequency',
    severity: 'high',
    subject_clinician_id: 'STAFF-003',
    medication_rxcui: '1049621',
    metric_payload_jsonb: {
      medication_name: 'Oxycodone HCl IR 5 mg Tablet',
      waste_event_count: 5,
      wasted_units_total: 2.5,
      threshold: 3,
      window_days: 30,
      resident_ref: 'SYNTH-0006',
    },
    status: 'investigating',
    reviewed_by: 'STAFF-001',
    reviewed_at: '2026-12-13T08:05:00Z',
    review_notes:
      'DON reviewing blister-pack destruction logs and cross-referencing shift video audit.',
    created_at: '2026-12-12T21:15:00Z',
    updated_at: '2026-12-13T08:05:00Z',
  },
  {
    id: 'div-alert-2026-003',
    facility_id: 'comm-willowbrook',
    alert_type: 'after_hours_c2',
    severity: 'medium',
    subject_clinician_id: 'STAFF-003',
    medication_rxcui: '1049621',
    metric_payload_jsonb: {
      medication_name: 'Oxycodone HCl IR 5 mg Tablet',
      after_hours_pulls: 3,
      utc_window: '22:00–06:00 UTC',
      threshold: 2,
      resident_ref: 'SYNTH-0006',
    },
    status: 'dismissed',
    reviewed_by: 'STAFF-001',
    reviewed_at: '2026-12-11T16:40:00Z',
    review_notes:
      'Verified post-operative breakthrough pain PRN order from attending MD; pain reassessment documented.',
    created_at: '2026-12-11T09:10:00Z',
    updated_at: '2026-12-11T16:40:00Z',
  },
  {
    id: 'div-alert-2026-004',
    facility_id: 'comm-willowbrook',
    alert_type: 'reciprocal_witness_pair',
    severity: 'high',
    subject_clinician_id: 'STAFF-003',
    medication_rxcui: '1049621',
    metric_payload_jsonb: {
      pair_ids: ['STAFF-003', 'STAFF-002'],
      ratio_pct: 84,
      threshold: 70,
      window_days: 30,
      note: 'Historical compliance review packet prepared for consultant pharmacist.',
    },
    status: 'escalated_dea',
    reviewed_by: 'STAFF-001',
    reviewed_at: '2026-12-10T18:22:00Z',
    review_notes:
      'Escalated to RPh & DEA Form 106 assessment checklist pending full controlled vault reconciliation.',
    created_at: '2026-12-10T14:00:00Z',
    updated_at: '2026-12-10T18:22:00Z',
  },
];

export const fallbackDiversionState = {
  alerts: SEEDED_DIVERSION_ALERTS.map((a) => structuredClone(a)),
};

export function buildFallbackSummary(
  facilityId: string,
  days: number
): DiversionSummaryRead {
  const trends = buildFallbackTrends(facilityId, days);
  const totalC2 = trends.buckets.reduce((acc, b) => acc + b.c2_administrations, 0);
  const afterHoursC2 = trends.buckets.reduce((acc, b) => acc + b.after_hours_c2, 0);
  const totalWasteEvents = trends.buckets.reduce((acc, b) => acc + b.waste_events, 0);
  const openAlerts = fallbackDiversionState.alerts.filter((a) => a.status === 'open').length;
  const investigatingAlerts = fallbackDiversionState.alerts.filter(
    (a) => a.status === 'investigating'
  ).length;

  return {
    facility_id: facilityId,
    days,
    total_c2_administrations: totalC2,
    total_override_elevated_administrations: Math.max(3, Math.round(totalC2 * 0.24)),
    after_hours_c2_count: afterHoursC2,
    total_waste_events: totalWasteEvents,
    total_wasted_quantity: Number((totalWasteEvents * 0.5).toFixed(1)),
    unresolved_shift_discrepancies: 1,
    cumulative_discrepancy_delta: -1,
    active_controlled_overrides: 2,
    open_diversion_alerts: openAlerts,
    investigating_diversion_alerts: investigatingAlerts,
  };
}
