export type UsStateCode = 'ID' | 'OH' | 'WA' | 'KY' | 'TN' | 'CA' | 'NY' | 'TX' | 'FL';

export interface StateRulebook {
  stateCode: UsStateCode;
  stateName: string;
  ruleVersion: string;
  lastVerified: string;
  assessmentRules: {
    initialDeadlineDays: number;
    reassessmentIntervalDays: number;
    significantChangeWindowDays: number;
    citation: string;
    summary: string;
  };
  controlledSubstanceRules: {
    citation: string;
    shiftCountPolicy: string;
    witnessWasteRequired: boolean;
    pdmpSystemName: string;
    stateDeviations: Array<{
      drugName: string;
      federalSchedule: string;
      stateSchedule: string;
      note: string;
    }>;
  };
  pendingWatchdogUpdate?: {
    id: string;
    title: string;
    effectiveDate: string;
    citation: string;
    summary: string;
    newVersion: string;
    addsDeviation?: {
      drugName: string;
      federalSchedule: string;
      stateSchedule: string;
      note: string;
    };
  };
}

export const STATE_RULEBOOKS: Record<UsStateCode, StateRulebook> = {
  ID: {
    stateCode: 'ID',
    stateName: 'Idaho',
    ruleVersion: 'v2026.4-ID',
    lastVerified: '2026-12-01',
    assessmentRules: {
      initialDeadlineDays: 14,
      reassessmentIntervalDays: 180,
      significantChangeWindowDays: 7,
      citation: 'IDAPA 16.03.22.315',
      summary:
        'Comprehensive resident assessment within 14 days of admission, every 6 months, and within 7 days of significant status change.',
    },
    controlledSubstanceRules: {
      citation: 'IDAPA 24.36.01 · Idaho BOP',
      shiftCountPolicy: 'Dual licensed clinician shift-change count for Schedule II–III blister packs',
      witnessWasteRequired: true,
      pdmpSystemName: 'Idaho PMP',
      stateDeviations: [
        {
          drugName: 'Tramadol HCl',
          federalSchedule: 'C-IV',
          stateSchedule: 'C-IV (Strict Count)',
          note: 'Tracked in LTC narcotic shift count log alongside C-II–III per facility policy.',
        },
      ],
    },
    pendingWatchdogUpdate: {
      id: 'WD-ID-2027-01',
      title: 'Idaho BOP LTC Gabapentin Shift-Tracking Advisory',
      effectiveDate: '2027-01-15',
      citation: 'IDAPA 24.36.01 (2027 Draft Amendment)',
      summary:
        'Recommends LTC electronic count verification and Idaho PMP reporting for Gabapentin 300 mg+ orders.',
      newVersion: 'v2027.1-ID',
      addsDeviation: {
        drugName: 'Gabapentin',
        federalSchedule: 'Non-Controlled',
        stateSchedule: 'State Monitored (PDMP + Shift Count)',
        note: 'Adopted via Regulatory Watchdog update for Idaho LTC facilities.',
      },
    },
  },
  OH: {
    stateCode: 'OH',
    stateName: 'Ohio',
    ruleVersion: 'v2026.4-OH',
    lastVerified: '2026-12-03',
    assessmentRules: {
      initialDeadlineDays: 14,
      reassessmentIntervalDays: 90,
      significantChangeWindowDays: 7,
      citation: 'Ohio OAC 3701-16-08',
      summary:
        'Initial health assessment within 14 days, quarterly acuity reviews (90 days), and mandatory re-evaluation after any hospitalization.',
    },
    controlledSubstanceRules: {
      citation: 'Ohio OAC 4729:8-2-01 · OARRS',
      shiftCountPolicy: 'Mandatory shift-change count for C-II–V + OARRS monitored drugs',
      witnessWasteRequired: true,
      pdmpSystemName: 'Ohio OARRS',
      stateDeviations: [
        {
          drugName: 'Gabapentin',
          federalSchedule: 'Non-Controlled',
          stateSchedule: 'OARRS Monitored (Count Recommended)',
          note: 'Ohio requires pharmacy reporting of Gabapentin to OARRS; LTC count tracking enabled.',
        },
        {
          drugName: 'Tramadol HCl',
          federalSchedule: 'C-IV',
          stateSchedule: 'C-IV (OARRS Mandatory)',
          note: 'Strict dual-witness destruction required upon discontinuation.',
        },
      ],
    },
    pendingWatchdogUpdate: {
      id: 'WD-OH-2027-02',
      title: 'Ohio OAC 3701-16 Memory Care Acuity Documentation Update',
      effectiveDate: '2027-02-01',
      citation: 'OAC 3701-16-09.1 (2027 Revision)',
      summary:
        'Adds 30-day behavioral PRN effectiveness review audit requirement for Memory Care wings.',
      newVersion: 'v2027.1-OH',
    },
  },
  WA: {
    stateCode: 'WA',
    stateName: 'Washington',
    ruleVersion: 'v2026.4-WA',
    lastVerified: '2026-12-05',
    assessmentRules: {
      initialDeadlineDays: 14,
      reassessmentIntervalDays: 180,
      significantChangeWindowDays: 10,
      citation: 'WAC 388-78A-2100',
      summary:
        'Pre-admission screen plus full negotiated service agreement within 14 days; full reassessment at least every 180 days or significant change.',
    },
    controlledSubstanceRules: {
      citation: 'RCW 69.50 · WAC 246-945-417',
      shiftCountPolicy: 'Dual licensed nurse count for Schedule II–IV LTC stock & emergency kits',
      witnessWasteRequired: true,
      pdmpSystemName: 'Washington PMP',
      stateDeviations: [
        {
          drugName: 'Gabapentin',
          federalSchedule: 'Non-Controlled',
          stateSchedule: 'Non-Controlled (Watchlist)',
          note: 'Not scheduled in WA; clinicians may manually elevate if diversion risk flagged.',
        },
      ],
    },
    pendingWatchdogUpdate: {
      id: 'WD-WA-2027-01',
      title: 'WA DOH WAC 246-945 Electronic Witness Co-Sign Guidance',
      effectiveDate: '2027-01-20',
      citation: 'WAC 246-945-417(4)',
      summary:
        'Explicitly approves WebAuthn + dual-signed PQC audit proofs for LTC controlled drug destruction logs.',
      newVersion: 'v2027.1-WA',
    },
  },
  KY: {
    stateCode: 'KY',
    stateName: 'Kentucky',
    ruleVersion: 'v2026.4-KY',
    lastVerified: '2026-12-02',
    assessmentRules: {
      initialDeadlineDays: 14,
      reassessmentIntervalDays: 90,
      significantChangeWindowDays: 7,
      citation: '910 KAR 1:240',
      summary: 'Initial functional assessment at admission and quarterly care plan review.',
    },
    controlledSubstanceRules: {
      citation: '902 KAR 55:035 · KASPER',
      shiftCountPolicy: 'Mandatory C-II–V shift count including State Schedule V Gabapentin',
      witnessWasteRequired: true,
      pdmpSystemName: 'Kentucky KASPER',
      stateDeviations: [
        {
          drugName: 'Gabapentin',
          federalSchedule: 'Non-Controlled',
          stateSchedule: 'State Schedule V (C-V)',
          note: 'Kentucky schedules Gabapentin as C-V — requires controlled count badge and witness co-sign.',
        },
      ],
    },
  },
  TN: {
    stateCode: 'TN',
    stateName: 'Tennessee',
    ruleVersion: 'v2026.4-TN',
    lastVerified: '2026-12-02',
    assessmentRules: {
      initialDeadlineDays: 14,
      reassessmentIntervalDays: 90,
      significantChangeWindowDays: 7,
      citation: 'Tenn. Comp. R. & Regs. 0720-26',
      summary: 'Admission clinical evaluation within 14 days and quarterly reassessment.',
    },
    controlledSubstanceRules: {
      citation: 'TCA § 39-17-414 · TN CSMD',
      shiftCountPolicy: 'Mandatory shift count for C-II–V including State Schedule V Gabapentin',
      witnessWasteRequired: true,
      pdmpSystemName: 'Tennessee CSMD',
      stateDeviations: [
        {
          drugName: 'Gabapentin',
          federalSchedule: 'Non-Controlled',
          stateSchedule: 'State Schedule V (C-V)',
          note: 'Tennessee classifies Gabapentin as Schedule V controlled substance.',
        },
      ],
    },
  },
  CA: {
    stateCode: 'CA',
    stateName: 'California',
    ruleVersion: 'v2026.4-CA',
    lastVerified: '2026-12-01',
    assessmentRules: {
      initialDeadlineDays: 10,
      reassessmentIntervalDays: 90,
      significantChangeWindowDays: 5,
      citation: 'Title 22 CCR § 87457',
      summary: 'Pre-placement appraisal + 10-day care review; Title 22 RCFE / SNF reassessment cadence.',
    },
    controlledSubstanceRules: {
      citation: 'CA H&SC § 11055 · CURES',
      shiftCountPolicy: 'Strict C-II–IV shift count and dual-nurse waste witnessing',
      witnessWasteRequired: true,
      pdmpSystemName: 'California CURES',
      stateDeviations: [],
    },
  },
  NY: {
    stateCode: 'NY',
    stateName: 'New York',
    ruleVersion: 'v2026.4-NY',
    lastVerified: '2026-12-01',
    assessmentRules: {
      initialDeadlineDays: 14,
      reassessmentIntervalDays: 180,
      significantChangeWindowDays: 7,
      citation: '18 NYCRR § 487.7',
      summary: 'Initial medical & ISP evaluation within 14 days; semi-annual review.',
    },
    controlledSubstanceRules: {
      citation: 'NY PHL § 3306 · I-STOP',
      shiftCountPolicy: 'Mandatory I-STOP e-prescribing and dual-nurse C-II–V count',
      witnessWasteRequired: true,
      pdmpSystemName: 'NY I-STOP PMP',
      stateDeviations: [
        {
          drugName: 'Tramadol HCl',
          federalSchedule: 'C-IV',
          stateSchedule: 'C-IV (I-STOP Mandatory)',
          note: 'Electronic prescribing required for all controlled orders.',
        },
      ],
    },
  },
  TX: {
    stateCode: 'TX',
    stateName: 'Texas',
    ruleVersion: 'v2026.4-TX',
    lastVerified: '2026-12-01',
    assessmentRules: {
      initialDeadlineDays: 14,
      reassessmentIntervalDays: 180,
      significantChangeWindowDays: 14,
      citation: '26 TAC § 553.259',
      summary: 'Comprehensive assessment & Individualized Service Plan within 14 days.',
    },
    controlledSubstanceRules: {
      citation: 'Texas HSC Ch. 481 · TX PMP',
      shiftCountPolicy: 'Dual licensed staff shift count for Schedule II–IV',
      witnessWasteRequired: true,
      pdmpSystemName: 'Texas PMP Aware',
      stateDeviations: [],
    },
  },
  FL: {
    stateCode: 'FL',
    stateName: 'Florida',
    ruleVersion: 'v2026.4-FL',
    lastVerified: '2026-12-01',
    assessmentRules: {
      initialDeadlineDays: 30,
      reassessmentIntervalDays: 180,
      significantChangeWindowDays: 14,
      citation: 'Fla. Admin. Code 59A-36.006',
      summary: 'AHCA 1823 health assessment within 30 days and semi-annual care plan update.',
    },
    controlledSubstanceRules: {
      citation: 'Fla. Stat. § 893.03 · E-FORCSE',
      shiftCountPolicy: 'Dual shift-change count for Schedule II–IV medications',
      witnessWasteRequired: true,
      pdmpSystemName: 'Florida E-FORCSE',
      stateDeviations: [],
    },
  },
};
