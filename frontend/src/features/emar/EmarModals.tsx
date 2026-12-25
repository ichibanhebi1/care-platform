import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { safeRandomUUID } from '../../utils/uuid';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Clock,
  Layers,
  Link2,
  Pill,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
  UserPlus,
  X,
  Zap,
} from 'lucide-react';
import {
  createCensusResident,
  createEmarOrder,
  createRelatedMedication,
  evaluateVitalsHoldRule,
  fetchClinicalOrderTemplates,
  fetchClinicalPassPolicy,
  fetchCustomDropdowns,
  fetchEmarBoard,
  fetchFacilitySettings,
  fetchVitalDefinitions,
  createVitalDefinition,
  updateVitalDefinition,
  vitalLabelForCode,
  formatFriendlyApiError,
  formatNdcBreakdown,
  formatVitalsHoldRule,
  linkAndAcceptInboundOrder,
  recordEmarAdministration,
  rejectInboundOrder,
  resolveOrderNdc,
  softUnlinkRelatedMedication,
  updateEmarOrderSchedule,
  dedupeTimes,
  parseOrder,
  type AdminVitalReadingInput,
  type ClinicalOrderTemplateRead,
  type ClinicalPassPolicyRead,
  type CustomDropdownOptionRead,
  type EmarAdminStatus,
  type EmarOrderType,
  type EmarPartType,
  type InboundPharmacyOrderRead,
  type OrderTimingMode,
  type MarBoardOrder,
  type MedAdministrationRead,
  type MedicationOrderPartCreate,
  type MedicationOrderPartRead,
  type MedicationOrderRead,
  type ParsedOrderPart,
  type ResidentCreate,
  type ResidentRead,
  type SlidingScaleTier,
  type VitalDefinitionRead,
  type VitalsHoldRuleCriterion,
  type VitalsHoldRule,
  type VitalsSnapshot,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { ResidentAvatar } from '../../components/ResidentAvatar';
import { LyricAvatar } from '../../components/LyricAvatar';
import { PairWithLyricBar } from '../../components/PairWithLyricBar';
import { LyricErrorBoundary } from './LyricErrorBoundary';
import { VitalsCapture } from './VitalsCapture';
import type { LyricAmbientState } from '../../types';

const DEFAULT_FALLBACK_ACTOR_UUID = 'a1111111-2222-3333-4444-555555555555';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveValidUuid(candidate?: string | null): string {
  if (candidate && UUID_RE.test(candidate)) return candidate;
  return DEFAULT_FALLBACK_ACTOR_UUID;
}

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : undefined;
}

const VITAL_PARAM_ALIASES: Record<string, string[]> = {
  sbp: ['sbp', 'systolic', 'bp_systolic'],
  dbp: ['dbp', 'diastolic', 'bp_diastolic'],
  hr: ['hr', 'pulse', 'heart_rate'],
  bg: ['bg', 'glucose', 'blood_glucose'],
  spo2: ['spo2', 'o2_sat', 'oxygen_saturation'],
  temp: ['temp', 'temperature'],
  rr: ['rr', 'resp_rate', 'respiratory_rate'],
};

const VITAL_PARAM_LABELS: Record<string, string> = {
  sbp: 'SBP',
  dbp: 'DBP',
  hr: 'HR',
  bg: 'BG',
  spo2: 'SpO2',
  temp: 'Temperature',
  rr: 'Respiratory Rate',
};

function canonicalVitalParam(code: string): string {
  const lower = code.trim().toLowerCase();
  for (const [canonical, aliases] of Object.entries(VITAL_PARAM_ALIASES)) {
    if (lower === canonical || aliases.includes(lower)) return canonical;
  }
  return lower;
}

function vitalParamLabel(code: string): string {
  const canonical = canonicalVitalParam(code);
  return VITAL_PARAM_LABELS[canonical] ?? code.toUpperCase();
}

function hasVitalParamValue(
  snapshot: VitalsSnapshot | null | undefined,
  code: string
): boolean {
  if (!snapshot) return false;
  const canonical = canonicalVitalParam(code);
  const candidates = VITAL_PARAM_ALIASES[canonical] ?? [code.trim().toLowerCase()];
  const lowerEntries = Object.entries(snapshot as Record<string, unknown>).map(
    ([k, v]) => [k.trim().toLowerCase(), v] as const
  );
  for (const candidate of candidates) {
    const entry = lowerEntries.find(([k]) => k === candidate);
    if (!entry) continue;
    const val = entry[1];
    if (val === null || val === undefined) continue;
    if (typeof val === 'string' && !val.trim()) continue;
    if (typeof val === 'number' && !Number.isFinite(val)) continue;
    return true;
  }
  return false;
}

function parseScheduleList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatStrength(strength?: string | null): string {
  if (!strength) return '';
  const s = strength.trim();
  const m = s.match(/^([\d.]+)\s*(.*)$/);
  if (!m) return s;
  // Preserve the prescribed numeric text verbatim: keep explicit precision
  // ("0.50 mg", "10.0 mg") and never strip the leading zero ("0.5 mg").
  let numText = m[1];
  if (numText.startsWith('.')) numText = `0${numText}`;
  const unit = m[2]?.trim();
  return unit ? `${numText} ${unit}` : numText;
}

function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const LYRIC_PROMPT_WRAPPER_RE = /^(?:parse\s+this\s+sig\s+into\s+a\s+structured\s+order\s*:\s*)/i;

const REJECT_REASONS: Array<{ value: string; label: string }> = [
  { value: 'Wrong Resident', label: 'Wrong Resident' },
  { value: 'Duplicate Order', label: 'Duplicate Order' },
  { value: 'Discontinued by MD', label: 'Discontinued by MD' },
  { value: 'Incorrect Dose/Sig', label: 'Incorrect Dose/Sig' },
  { value: 'Other', label: 'Other' },
];

function stripLyricPromptWrapper(text?: string | null): string {
  if (!text) return '';
  return text.replace(LYRIC_PROMPT_WRAPPER_RE, '').trim();
}

function derivePartStatus(
  startDate?: string | null,
  endDate?: string | null
): 'active' | 'upcoming' | 'completed' {
  const today = todayIsoDate();
  if (startDate && startDate > today) return 'upcoming';
  if (endDate && endDate < today) return 'completed';
  return 'active';
}

// ============================================================================
// Plain Clinical Part Label Helpers (Zero Raw HL7 TQ1 Jargon on Nurse Cards)
// ============================================================================

export function formatClinicalPartBadge(
  partType: string,
  seq: number,
  totalParts: number,
  labels: {
    schedulePrefix: string;
    stepOfTemplate: string;
    routineShort: string;
    prnShort: string;
    slidingScaleShort: string;
  }
): string {
  if (partType === 'titration') {
    return labels.stepOfTemplate
      .replace('{n}', String(seq))
      .replace('{total}', String(Math.max(seq, totalParts)));
  }
  const typeWord =
    partType === 'prn'
      ? labels.prnShort
      : partType === 'sliding_scale'
        ? labels.slidingScaleShort
        : labels.routineShort;
  return `${labels.schedulePrefix} ${seq} · ${typeWord}`;
}

export function cleanPartSublabel(rawLabel?: string | null): string | null {
  if (!rawLabel) return null;
  const stripped = rawLabel
    .replace(/^TQ1-\d+\s*[·:-]?\s*/i, '')
    .replace(/^Step\s+\d+\s*[·:-]?\s*/i, '')
    .replace(/^Schedule\s+\d+\s*[·:-]?\s*/i, '')
    .trim();
  if (!stripped) return null;
  const generic = stripped.toLowerCase();
  if (
    generic === 'routine' ||
    generic === 'prn' ||
    generic === 'scheduled' ||
    generic === 'sliding scale' ||
    generic === 'titration'
  ) {
    return null;
  }
  return stripped;
}

// ============================================================================
// Multi-Part Schedule & Titration Draft Helpers + Reusable Builder
// ============================================================================

export interface OrderPartDraft {
  localKey: string;
  part_label: string;
  part_type: EmarPartType;
  dose: string;
  frequency: string;
  scheduled_times_text: string;
  part_instructions: string;
  prn_indication: string;
  prn_max_doses_per_day: string;
  prn_min_interval_minutes: string;
  prn_repeat_hold_rules: string;
  // Non-vital clinical / lab hold rules (free text) — shown as amber banner, separate from Enforce Vitals Hold Rule.
  hold_rules: string[];
  // Max 24h dose for PRN (amount + unit) so Q6H dosing isn't falsely capped.
  max24hDoseAmount: string;
  max24hDoseUnit: string;
  sliding_scale?: Array<{ bg_low: number; bg_high: number | null; dose_units: number }>;
  // Structured schedule fields
  schedule_type: 'preset' | 'custom' | 'weekly' | 'monthly' | 'dates' | 'prn';
  schedule_preset: string;
  schedule_interval_value: string;
  schedule_interval_unit: 'hours' | 'days' | 'weeks' | 'months';
  schedule_days_of_week: boolean[];
  schedule_day_of_month: number[];
  schedule_specific_dates: string[];
  schedule_start_time: string;
  start_date: string;
  end_date: string;
}

function createEmptyPartDraft(index: number, defaults?: Partial<OrderPartDraft>): OrderPartDraft {
  const partNum = index + 1;
  return {
    localKey: `part-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    part_label: defaults?.part_label ?? `Schedule ${partNum} · Routine`,
    part_type: defaults?.part_type ?? 'scheduled',
    dose: defaults?.dose ?? '',
    frequency: defaults?.frequency ?? 'daily',
    scheduled_times_text: defaults?.scheduled_times_text ?? '08:00',
    part_instructions: defaults?.part_instructions ?? '',
    prn_indication: defaults?.prn_indication ?? '',
    prn_max_doses_per_day: defaults?.prn_max_doses_per_day ?? '',
    prn_min_interval_minutes: defaults?.prn_min_interval_minutes ?? '',
    prn_repeat_hold_rules: defaults?.prn_repeat_hold_rules ?? '',
    hold_rules: defaults?.hold_rules ?? [],
    max24hDoseAmount: defaults?.max24hDoseAmount ?? '',
    max24hDoseUnit: defaults?.max24hDoseUnit ?? '',
    schedule_type: defaults?.schedule_type ?? 'preset',
    schedule_preset: defaults?.schedule_preset ?? 'daily',
    schedule_interval_value: defaults?.schedule_interval_value ?? '1',
    schedule_interval_unit: defaults?.schedule_interval_unit ?? 'days',
    schedule_days_of_week: defaults?.schedule_days_of_week ?? [false, false, false, false, false, false, false],
    schedule_day_of_month: defaults?.schedule_day_of_month ?? [],
    schedule_specific_dates: defaults?.schedule_specific_dates ?? [],
    schedule_start_time: defaults?.schedule_start_time ?? '08:00',
    start_date: defaults?.start_date ?? todayIsoDate(),
    end_date: defaults?.end_date ?? '',
  };
}

function emptyCompanionDraft(): {
  medicationName: string;
  strength: string;
  dosage: string;
  route: string;
  frequency: string;
  schedules: string[];
  weeklyWeekdays: string[];
  partInstructions: string;
} {
  return {
    medicationName: '',
    strength: '',
    dosage: '',
    route: 'PO',
    frequency: 'daily',
    schedules: [],
    weeklyWeekdays: [],
    partInstructions: '',
  };
}

function normalizePartType(raw?: string | null): EmarPartType {
  const lower = (raw ?? '').toLowerCase();
  if (lower.includes('prn')) return 'prn';
  if (lower.includes('titrat') || lower.includes('step') || lower.includes('taper')) return 'titration';
  if (lower.includes('sliding')) return 'sliding_scale';
  return 'scheduled';
}

function weekdayShortsToBooleans(shorts: string[] | null | undefined): boolean[] {
  const bools = [false, false, false, false, false, false, false];
  if (!shorts) return bools;
  const map: Record<string, number> = {Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6};
  for (const s of shorts) {
    const d = map[s];
    if (d !== undefined) bools[d] = true;
  }
  return bools;
}

// Map backend-preset times to a preset value (bid -> ['08:00','20:00'], etc.)
function presetForTimes(times: string[]): string | null {
  if (!times.length) return null;
  const sorted = [...times].sort();
  const match = PRESET_OPTIONS.find((pr) => {
    const pt = [...pr.times].sort();
    return pt.length === sorted.length && pt.every((t, i) => t === sorted[i]);
  });
  return match ? match.value : null;
}

function mapLyricPartsToDrafts(parts: ParsedOrderPart[], fallbackDose: string): OrderPartDraft[] {
  return parts.map((p, idx) => {
    const pType = normalizePartType(p.part_type);
    const times = p.scheduled_times ?? p.schedules ?? [];
    const cleaned = cleanPartSublabel(p.part_label);
    const defaultLabel =
      pType === 'prn'
        ? `Schedule ${idx + 1} · PRN`
        : pType === 'titration'
          ? `Step ${idx + 1} of ${parts.length}${cleaned ? ` · ${cleaned}` : ''}`
          : `Schedule ${idx + 1} · Routine`;

    // Derive the structured schedule from the backend part instead of forcing
    // every part into Preset / Daily / 08:00.
    let schedule_type: OrderPartDraft['schedule_type'] = 'preset';
    let schedule_preset = 'daily';
    let schedule_days_of_week = [false, false, false, false, false, false, false];
    let schedule_start_time = '08:00';
    let frequency = (p.frequency ?? (pType === 'prn' ? 'q6h prn' : 'daily')).trim();

    if (pType === 'prn') {
      schedule_type = 'prn';
    } else if (p.weekly_weekdays && p.weekly_weekdays.length > 0) {
      schedule_type = 'weekly';
      schedule_days_of_week = weekdayShortsToBooleans(p.weekly_weekdays);
      schedule_start_time = times[0] || '08:00';
    } else {
      const matched = presetForTimes(times);
      if (matched) {
        schedule_type = 'preset';
        schedule_preset = matched;
        schedule_start_time = times[0] || '08:00';
      } else if (times.length > 0) {
        schedule_type = 'custom';
        schedule_start_time = times[0] || '08:00';
      } else {
        schedule_type = 'preset';
        schedule_preset = 'daily';
      }
    }

    return createEmptyPartDraft(idx, {
      part_label: defaultLabel,
      part_type: pType,
      schedule_type,
      schedule_preset,
      schedule_days_of_week,
      schedule_start_time,
      // Normalize strength display ("500 mg", never "500.0 mg").
      dose: formatStrength((p.dose ?? p.dosage ?? p.strength ?? fallbackDose).trim() || '1 tablet'),
      frequency,
      scheduled_times_text: pType === 'prn' ? '' : times.join(', '),
      // Preserve verbatim safety text ("active infection", "then stop").
      part_instructions: stripLyricPromptWrapper(p.part_instructions ?? ''),
      prn_indication: (p.prn_indication ?? '').trim(),
      prn_max_doses_per_day: (p.prn_max_doses_per_day ?? '').toString(),
      prn_min_interval_minutes: (p.prn_min_interval_minutes ?? '').toString(),
      prn_repeat_hold_rules: (p.prn_repeat_hold_rules ?? '').toString(),
      // Non-vital clinical / lab hold rules (free text) — amber Clinical / Lab Hold banner.
      hold_rules: Array.isArray(p.hold_rules)
        ? p.hold_rules
            .filter((r: any) => r && typeof r === 'object' && r.free_text)
            .map((r: any) => r.free_text)
        : [],
      // Max 24h dose for PRN (amount + unit).
      max24hDoseAmount: (p.max_24h_dose_amount ?? '').toString(),
      max24hDoseUnit: (p.max_24h_dose_unit ?? '').toString(),
      // Honor real start/end dates (taper steps compute these in the backend);
      // do not force today / blank on every part.
      start_date: p.start_date ?? '',
      end_date: p.end_date ?? '',
    });
  });
}

function generateScheduledTimes(d: OrderPartDraft): string[] {
  const startTime = d.schedule_start_time || '08:00';
  const [startH, startM] = startTime.split(':').map(Number);

  const addHours = (date: Date, h: number) => {
    const d2 = new Date(date);
    d2.setHours(d2.getHours() + h);
    return d2;
  };
  const formatTime = (date: Date) => {
    return date.toTimeString().slice(0, 5);
  };

  switch (d.schedule_type) {
    case 'prn':
      return [];
    case 'preset': {
      switch (d.schedule_preset) {
        case 'daily': return ['08:00'];
        case 'bid': return ['08:00', '20:00'];
        case 'tid': return ['08:00', '14:00', '20:00'];
        case 'qid': return ['06:00', '12:00', '18:00', '24:00'];
        case 'qhs': return ['21:00'];
        case 'qod': return ['08:00'];
        case 'weekly': return ['08:00'];
        case 'monthly': return ['08:00'];
        case 'yearly': return ['08:00'];
        default: return [startTime];
      }
    }
    case 'custom': {
      const val = parseInt(d.schedule_interval_value, 10) || 1;
      const unit = d.schedule_interval_unit;
      const times: string[] = [];
      let current = new Date();
      current.setHours(startH, startM, 0, 0);
      for (let i = 0; i < 4; i++) {
        times.push(formatTime(current));
        if (unit === 'hours') current = addHours(current, val);
        else if (unit === 'days') current = addHours(current, val * 24);
        else if (unit === 'weeks') current = addHours(current, val * 24 * 7);
        else if (unit === 'months') current = addHours(current, val * 24 * 30);
      }
      return times;
    }
    case 'weekly': {
      const selected = daysOfWeekFromDraft(d);
      const times: string[] = [];
      let current = new Date();
      current.setHours(startH, startM, 0, 0);
      let count = 0;
      let checkDate = new Date(current);
      while (count < 4) {
        const dayIdx = checkDate.getDay();
        if (selected[dayIdx]) {
          times.push(formatTime(checkDate));
          count++;
        }
        checkDate = addHours(checkDate, 24);
      }
      return times;
    }
    case 'monthly': {
      const days = d.schedule_day_of_month.filter((dd) => dd >= 1 && dd <= 31);
      const times: string[] = [];
      let count = 0;
      let month = 0;
      while (count < 4 && month < 12) {
        for (const dd of days) {
          try {
            const d2 = new Date();
            d2.setMonth(d2.getMonth() + month);
            d2.setDate(dd);
            d2.setHours(startH, startM, 0, 0);
            if (d2.getDate() === dd) {
              times.push(formatTime(d2));
              count++;
              if (count >= 4) break;
            }
          } catch {
            // Invalid date (e.g., Feb 30) — skip
          }
        }
        month++;
      }
      return times;
    }
    case 'dates': {
      const times: string[] = [];
      for (const ds of d.schedule_specific_dates) {
        try {
          const d2 = new Date(ds + 'T' + startTime);
          times.push(formatTime(d2));
        } catch {
          // skip invalid
        }
      }
      return times.length > 0 ? times : [startTime];
    }
    default:
      return [startTime];
  }
}

function daysOfWeekFromDraft(d: OrderPartDraft): boolean[] {
  // Map to the global daysOfWeek state if available, otherwise use draft's
  return d.schedule_days_of_week;
}

function draftsToApiParts(
  drafts: OrderPartDraft[],
  fallbackDose: string,
  fallbackInstructions: string
): MedicationOrderPartCreate[] {
  return drafts.map((d, idx) => {
    const seq = idx + 1;
    const startDate = d.start_date.trim() || null;
    const endDate = d.end_date.trim() || null;
    const dose = d.dose.trim() || fallbackDose || '1 dose';
    const freq = d.frequency.trim() || (d.part_type === 'prn' ? 'q6h prn' : 'daily');
    const maxDoses = d.prn_max_doses_per_day.trim();
    const minInterval = d.prn_min_interval_minutes.trim();
    const repeatHold = d.prn_repeat_hold_rules.trim();
    // Convert structured schedule to scheduled_times array
    const scheduledTimes = d.part_type === 'prn'
      ? []
      : generateScheduledTimes(d);
    return {
      part_number: seq,
      tq1_sequence: seq,
      part_label: d.part_label.trim() || `Schedule ${seq}`,
      part_type: d.part_type,
      dose,
      frequency: freq,
      scheduled_times: scheduledTimes,
      part_instructions:
        d.part_instructions.trim() || fallbackInstructions || `${dose} · ${freq}`,
      prn_indication: d.part_type === 'prn' ? d.prn_indication.trim() || null : null,
      prn_max_doses_per_day: d.part_type === 'prn' && maxDoses ? parseInt(maxDoses, 10) || undefined : undefined,
      prn_min_interval_minutes: d.part_type === 'prn' && minInterval ? parseInt(minInterval, 10) || undefined : undefined,
      prn_repeat_hold_rules: d.part_type === 'prn' && repeatHold ? (() => { try { return JSON.parse(repeatHold); } catch { return { free_text: repeatHold }; } })() : undefined,
      // Non-vital clinical / lab hold rules — persisted so the Med Pass
      // Clinical / Lab Hold badge renders per part.
      hold_rules: d.hold_rules && d.hold_rules.length > 0
        ? d.hold_rules.map((r: string) => ({ free_text: r }))
        : undefined,
      // Max 24h PRN dose (amount + unit) so Q6H dosing isn't falsely capped.
      max_24h_dose_amount: d.part_type === 'prn' && d.max24hDoseAmount.trim() ? parseFloat(d.max24hDoseAmount) || undefined : undefined,
      max_24h_dose_unit: d.part_type === 'prn' && d.max24hDoseUnit.trim() ? d.max24hDoseUnit.trim() : undefined,
      start_date: startDate,
      end_date: endDate,
      status: derivePartStatus(startDate, endDate),
    };
  });
}

// ============================================================================
// Schedule Picker Component — replaces free-text frequency with structured model
// ============================================================================

interface SchedulePickerProps {
  part: OrderPartDraft;
  onChange: (next: OrderPartDraft) => void;
}

const PRESET_OPTIONS: Array<{value: string; label: string; times: string[]; summary: string}> = [
  {value: 'daily', label: 'Daily', times: ['08:00'], summary: 'Every day at 08:00'},
  {value: 'bid', label: 'BID (Twice Daily)', times: ['08:00', '20:00'], summary: 'Twice daily at 08:00 & 20:00'},
  {value: 'tid', label: 'TID (Three Times Daily)', times: ['08:00', '14:00', '20:00'], summary: 'Three times daily at 08:00, 14:00 & 20:00'},
  {value: 'qid', label: 'QID (Four Times Daily)', times: ['06:00', '12:00', '18:00', '24:00'], summary: 'Four times daily at 06:00, 12:00, 18:00 & 24:00'},
  {value: 'qhs', label: 'QHS (At Bedtime)', times: ['21:00'], summary: 'At bedtime (21:00)'},
  {value: 'qod', label: 'QOD (Every Other Day)', times: ['08:00'], summary: 'Every other day at 08:00'},
  {value: 'yearly', label: 'Yearly', times: ['08:00'], summary: 'Once yearly at 08:00'},
];

const DAYS_OF_WEEK: Array<{key: number; label: string; short: string}> = [
  {key: 0, label: 'Sunday', short: 'SU'},
  {key: 1, label: 'Monday', short: 'MO'},
  {key: 2, label: 'Tuesday', short: 'TU'},
  {key: 3, label: 'Wednesday', short: 'WE'},
  {key: 4, label: 'Thursday', short: 'TH'},
  {key: 5, label: 'Friday', short: 'FR'},
  {key: 6, label: 'Saturday', short: 'SA'},
];

// ============================================================================
// Single source of truth for scheduling.
// Every schedule view (Frequency label, Times array, Schedule Summary)
// derives from this one function so they can never disagree.
// ============================================================================
function computeScheduleSummary(d: OrderPartDraft): {
  label: string;
  times: string[];
  summary: string;
} {
  // PRN has no scheduled times.
  if (d.schedule_type === 'prn') {
    return {label: 'As needed (PRN)', times: [], summary: 'As needed (PRN)'};
  }
  // Times always come from the structured schedule generator.
  const times = generateScheduledTimes(d);

  if (d.schedule_type === 'preset') {
    const preset = PRESET_OPTIONS.find((p) => p.value === d.schedule_preset);
    if (preset) {
      return {label: preset.label, times: [...preset.times], summary: preset.summary};
    }
    return {
      label: d.schedule_preset || 'Daily',
      times,
      summary: `Every day at ${d.schedule_start_time || '08:00'}`,
    };
  }
  if (d.schedule_type === 'custom') {
    const unit = d.schedule_interval_unit || 'day(s)';
    const val = d.schedule_interval_value || '1';
    return {
      label: `Every ${val} ${unit}`,
      times,
      summary: `Every ${val} ${unit} at ${d.schedule_start_time || '08:00'}`,
    };
  }
  if (d.schedule_type === 'weekly') {
    const days = (d.schedule_days_of_week || [])
      .map((v, i) => (v ? DAYS_OF_WEEK[i].short : null))
      .filter(Boolean);
    const dayList = days.join(', ') || '—';
    return {
      label: `Weekly on ${dayList}`,
      times,
      summary: `Weekly on ${dayList} at ${d.schedule_start_time || '08:00'}`,
    };
  }
  if (d.schedule_type === 'monthly') {
    const dayList = (d.schedule_day_of_month || []).join(', ') || '—';
    return {
      label: `Monthly on day(s) ${dayList}`,
      times,
      summary: `Monthly on day(s) ${dayList} at ${d.schedule_start_time || '08:00'}`,
    };
  }
  if (d.schedule_type === 'dates') {
    const dateList = (d.schedule_specific_dates || []).join(', ') || '—';
    return {
      label: `Specific date(s): ${dateList}`,
      times,
      summary: `Specific date(s): ${dateList} at ${d.schedule_start_time || '08:00'}`,
    };
  }
  return {
    label: d.frequency || 'Daily',
    times,
    summary: d.frequency ? `Every day at ${d.schedule_start_time || '08:00'}` : 'Every day at 08:00',
  };
}

function SchedulePicker({ part, onChange }: SchedulePickerProps) {
  const [localMode, setLocalMode] = useState<SchedulePickerProps['part']['schedule_type']>(part.schedule_type);
  const [localPreset, setLocalPreset] = useState(part.schedule_preset);
  const [localIntervalValue, setLocalIntervalValue] = useState(part.schedule_interval_value);
  const [localIntervalUnit, setLocalIntervalUnit] = useState(part.schedule_interval_unit);
  const [localDaysOfWeek, setLocalDaysOfWeek] = useState<boolean[]>(part.schedule_days_of_week);
  const [localDayOfMonth, setLocalDayOfMonth] = useState<number[]>(part.schedule_day_of_month);
  const [localSpecificDates, setLocalSpecificDates] = useState<string[]>(part.schedule_specific_dates);
  const [localStartTime, setLocalStartTime] = useState(part.schedule_start_time);
  const [calendarOpen, setCalendarOpen] = useState(false);

  const patch = (updates: Partial<OrderPartDraft>) => {
    onChange({...part, ...updates});
  };

  // Single source of truth for Frequency label, Times, and Schedule Summary.
  const schedSummary = computeScheduleSummary(part);

  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <label className="text-[11px] font-semibold text-[var(--text-secondary)]">Schedule Type</label>
        <span className="text-[10px] text-[var(--text-muted)]">Structured scheduling</span>
      </div>

      <div className="grid grid-cols-3 gap-1">
        {[
          {value: 'preset' as const, label: 'Preset'},
          {value: 'custom' as const, label: 'Custom'},
          {value: 'weekly' as const, label: 'Weekly'},
          {value: 'monthly' as const, label: 'Monthly'},
          {value: 'dates' as const, label: 'Dates'},
          {value: 'prn' as const, label: 'PRN'},
        ].map((m) => (
          <button
            key={m.value}
            type="button"
            onClick={() => {
              const nextPartType =
                m.value === 'prn' ? ('prn' as EmarPartType) : ('scheduled' as EmarPartType);
              setLocalMode(m.value);
              patch({
                schedule_type: m.value,
                part_type: nextPartType,
                scheduled_times_text:
                  m.value === 'prn' ? '' : part.scheduled_times_text || '08:00',
              });
            }}
            className={`px-2 py-1.5 text-xs rounded-lg border transition ${
              localMode === m.value
                ? 'bg-indigo-500/20 border-indigo-400 text-indigo-100'
                : 'bg-[var(--bg-subtle)]/50 border-[var(--border-subtle)] text-[var(--text-muted)]'
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {localMode === 'preset' && (
        <div className="space-y-2">
          <label className="text-[11px] font-semibold text-[var(--text-secondary)] mb-1">Preset</label>
          <div className="grid grid-cols-2 gap-1">
            {PRESET_OPTIONS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => { setLocalPreset(p.value); patch({schedule_preset: p.value, schedule_type: 'preset'}); }}
                className={`px-2 py-1.5 text-xs rounded-lg border transition ${
                  localPreset === p.value
                    ? 'bg-indigo-500/20 border-indigo-400 text-indigo-100'
                    : 'bg-[var(--bg-subtle)]/50 border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {localMode === 'custom' && (
        <div className="space-y-2">
          <label className="text-[11px] font-semibold text-[var(--text-secondary)] mb-1">Custom Interval</label>
          <div className="flex items-center gap-2">
            <input
              type="number" min="1" value={localIntervalValue}
              onChange={(e) => { setLocalIntervalValue(e.target.value); patch({schedule_interval_value: e.target.value}); }}
              className="w-16 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
            <select
              value={localIntervalUnit}
              onChange={(e) => { setLocalIntervalUnit(e.target.value as any); patch({schedule_interval_unit: e.target.value as any}); }}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            >
              <option value="hours">hour(s)</option>
              <option value="days">day(s)</option>
              <option value="weeks">week(s)</option>
              <option value="months">month(s)</option>
            </select>
            <span className="text-[10px] text-[var(--text-muted)]">at {localStartTime}</span>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-[10px] text-[var(--text-muted)]">Start time</label>
            <input
              type="time" value={localStartTime}
              onChange={(e) => { setLocalStartTime(e.target.value); patch({schedule_start_time: e.target.value}); }}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
        </div>
      )}

      {localMode === 'weekly' && (
        <div className="space-y-2">
          <label className="text-[11px] font-semibold text-[var(--text-secondary)] mb-1">Days of Week</label>
          <div className="grid grid-cols-7 gap-1">
            {DAYS_OF_WEEK.map((d) => (
              <button
                key={d.key}
                type="button"
                onClick={() => {
                  const next = [...localDaysOfWeek];
                  next[d.key] = !next[d.key];
                  setLocalDaysOfWeek(next); patch({schedule_days_of_week: next});
                }}
                className={`h-8 rounded-lg border transition flex flex-col items-center ${
                  localDaysOfWeek[d.key]
                    ? 'bg-indigo-500/20 border-indigo-400 text-indigo-100'
                    : 'bg-[var(--bg-subtle)]/50 border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
              >
                <span className="text-xs font-semibold">{d.short}</span>
                <span className="text-[9px] opacity-60">{d.label.slice(0, 2)}</span>
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <label className="text-[10px] text-[var(--text-muted)]">Time</label>
            <input
              type="time" value={localStartTime}
              onChange={(e) => { setLocalStartTime(e.target.value); patch({schedule_start_time: e.target.value}); }}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
        </div>
      )}

      {localMode === 'monthly' && (
        <div className="space-y-2">
          <label className="text-[11px] font-semibold text-[var(--text-secondary)] mb-1">Days of Month</label>
          <div className="grid grid-cols-7 gap-1">
            {[...Array(31)].map((_, i) => {
              const dd = i + 1;
              return (
                <button
                  key={dd}
                  type="button"
                  onClick={() => {
                    const next = localDayOfMonth.includes(dd)
                      ? localDayOfMonth.filter((x) => x !== dd)
                      : [...localDayOfMonth, dd];
                    setLocalDayOfMonth(next); patch({schedule_day_of_month: next});
                  }}
                  className={`h-7 w-7 rounded-lg border transition flex items-center justify-center ${
                    localDayOfMonth.includes(dd)
                      ? 'bg-indigo-500/20 border-indigo-400 text-indigo-100'
                      : 'bg-[var(--bg-subtle)]/50 border-[var(--border-subtle)] text-[var(--text-muted)]'
                  }`}
                >
                  {dd}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2">
            <label className="text-[10px] text-[var(--text-muted)]">Time</label>
            <input
              type="time" value={localStartTime}
              onChange={(e) => { setLocalStartTime(e.target.value); patch({schedule_start_time: e.target.value}); }}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
        </div>
      )}

      {localMode === 'dates' && (
        <div className="space-y-2">
          <label className="text-[11px] font-semibold text-[var(--text-secondary)] mb-1">Specific Dates</label>
          <div className="flex items-center gap-2">
            <input
              type="date" value={localSpecificDates[0] || ''}
              onChange={(e) => {
                if (e.target.value) {
                  const next = [...localSpecificDates, e.target.value];
                  setLocalSpecificDates(next); patch({schedule_specific_dates: next});
                }
              }}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setCalendarOpen(!calendarOpen)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            >
              {calendarOpen ? 'Close Calendar' : 'Open Calendar'}
            </button>
          </div>
          {localSpecificDates.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {localSpecificDates.map((ds, i) => (
                <div key={i} className="rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-[10px] text-white flex items-center gap-1">
                  {ds}
                  <button
                    type="button"
                    onClick={() => {
                      const next = [...localSpecificDates];
                      next.splice(i, 1);
                      setLocalSpecificDates(next); patch({schedule_specific_dates: next});
                    }}
                    className="text-[var(--text-muted)] hover:text-white"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2">
            <label className="text-[10px] text-[var(--text-muted)]">Time</label>
            <input
              type="time" value={localStartTime}
              onChange={(e) => { setLocalStartTime(e.target.value); patch({schedule_start_time: e.target.value}); }}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
        </div>
      )}

      {localMode === 'prn' && (
        <div className="space-y-2">
          <label className="text-[11px] font-semibold text-[var(--text-secondary)] mb-1">PRN (As Needed)</label>
          <p className="text-xs text-[var(--text-muted)]">
            No scheduled times. Use PRN fields above for max doses, interval, and hold rules.
          </p>
        </div>
      )}

      <div className="rounded-lg border border-indigo-400/25 bg-indigo-500/[0.04] p-3">
        <label className="text-[10px] font-semibold text-indigo-200 mb-1">Schedule Summary</label>
        <p className="text-sm font-medium text-white">{schedSummary.summary}</p>
      </div>
    </div>
  );
}

// ============================================================================
// Tidy Taper / Titration stepper (order drawer + med pass card)
// Active step: full contrast, part_instructions as actionable give instruction.
// Completed steps: compact greyed-out single-line rows with checkmark/Done label.
// Upcoming steps: softly dimmed/collapsible under the same Rx.
// ============================================================================
interface TaperStepperProps {
  part: {
    start_date: string | null | undefined;
    end_date: string | null | undefined;
    part_instructions: string;
    dose: string;
  };
  partIndex: number;
  totalParts: number;
}

export function TaperStepper({ part, partIndex, totalParts }: TaperStepperProps) {
  const { start_date, end_date, part_instructions, dose } = part;
  const today = new Date().toISOString().slice(0, 10);
  const isCompleted = end_date && end_date < today;
  const isActive = !isCompleted && start_date && start_date <= today;

  const stepLabel =
    partIndex === 0
      ? 'Step 1'
      : `Step ${partIndex + 1}`;
  const progress = `${partIndex + 1} of ${totalParts}`;

  const rowClass = isActive
    ? 'border-amber-500/60 bg-amber-500/[0.10]'
    : isCompleted
      ? 'border-white/10 bg-white/[0.02]'
      : 'border-white/5 bg-white/[0.01] opacity-60';

  return (
    <div className={`rounded-lg border p-3 space-y-2 ${rowClass}`}>
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="text-[10px] font-semibold text-white">
          {stepLabel} · {progress}
        </span>
        {isActive ? (
          <span className="text-[9px] font-medium text-amber-400">Active step · give now</span>
        ) : isCompleted ? (
          <span className="text-[9px] font-medium text-[var(--text-muted)]">Done</span>
        ) : (
          <span className="text-[9px] font-medium text-[var(--text-muted)]">Upcoming</span>
        )}
      </div>
      <div className={`text-xs leading-relaxed ${isActive ? 'text-white' : 'text-[var(--text-secondary)]'}`}>
        {isActive ? (
          <>
            <span className="font-semibold text-[var(--text-accent-amber, '#f59e0b')]">Give:</span>{' '}
            {part_instructions || dose}
          </>
        ) : (
          <>
            {part_instructions || dose}
            {isCompleted && (
              <span className="ml-1 text-[10px] text-emerald-400">✓ Done</span>
            )}
          </>
        )}
      </div>
      <div className="flex items-center gap-2 text-[9px] text-[var(--text-muted)] mt-0.5">
        <span>{formatShortDate(start_date)}</span>
        <span>→</span>
        <span>{end_date ? formatShortDate(end_date) : 'ongoing'}</span>
      </div>
    </div>
  );
}

// ============================================================================
// Multi-Part TQ1 Builder
// ============================================================================
interface MultiPartTq1BuilderProps {
  parts: OrderPartDraft[];
  onChange: (next: OrderPartDraft[]) => void;
}

const MultiPartTq1Builder: React.FC<MultiPartTq1BuilderProps> = ({ parts, onChange }) => {
  const { t } = useSymphony();
  const eh = t.emarHub;

  const updatePart = (localKey: string, patch: Partial<OrderPartDraft>) => {
    onChange(parts.map((p) => (p.localKey === localKey ? { ...p, ...patch } : p)));
  };

  const addPart = () => {
    const prev = parts[parts.length - 1];
    onChange([
      ...parts,
      createEmptyPartDraft(parts.length, {
        dose: prev?.dose ?? '',
        frequency: prev?.frequency ?? 'daily',
        scheduled_times_text: prev?.scheduled_times_text ?? '08:00',
        start_date: prev?.end_date || todayIsoDate(),
      }),
    ]);
  };

  const removePart = (localKey: string) => {
    if (parts.length <= 1) return;
    onChange(parts.filter((p) => p.localKey !== localKey));
  };

  return (
    <div className="rounded-2xl border border-indigo-400/25 bg-indigo-500/[0.04] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <span className="text-xs font-semibold text-indigo-200 flex items-center gap-1.5">
            <Layers className="h-3.5 w-3.5 text-indigo-400" />
            {eh.tq1BuilderTitle} ({parts.length})
          </span>
          <p className="text-[11px] text-[var(--text-secondary)]">{eh.tq1BuilderSubtitle}</p>
        </div>
        <button
          type="button"
          onClick={addPart}
          className="inline-flex items-center gap-1 rounded-xl border border-indigo-400/40 bg-indigo-500/20 px-3 py-1.5 text-[11px] font-semibold text-indigo-100 hover:bg-indigo-500/30 transition cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          {eh.addTq1PartBtn}
        </button>
      </div>

      <div className="space-y-3">
        {parts.map((part, idx) => {
          const clinicalBadge = formatClinicalPartBadge(part.part_type, idx + 1, parts.length, {
            schedulePrefix: eh.schedulePrefix,
            stepOfTemplate: eh.stepOfTemplate,
            routineShort: eh.partTypeRoutineShort,
            prnShort: eh.typePrn,
            slidingScaleShort: eh.typeSlidingScale,
          });
          return (
            <div
              key={part.localKey}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 p-3.5 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="rounded-md border border-indigo-400/35 bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-200">
                  {clinicalBadge}
                </span>
                {parts.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removePart(part.localKey)}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-0.5 text-[10.5px] text-[var(--text-muted)] hover:border-rose-500/40 hover:text-rose-300 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                    {eh.removePartBtn}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div>
                  <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                    {eh.fieldPartLabel}
                  </label>
                  <input
                    type="text"
                    readOnly
                    value={part.part_label}
                    placeholder={clinicalBadge}
                    className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                  <span className="text-[9px] text-[var(--text-muted)] mt-0.5">
                    System-derived from part type
                  </span>
                </div>

                <div>
                  <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                    {eh.fieldPartType}
                  </label>
                  <select
                    value={part.part_type}
                    onChange={(e) => {
                      const nextType = e.target.value as EmarPartType;
                      updatePart(part.localKey, {
                        part_type: nextType,
                        scheduled_times_text:
                          nextType === 'prn' ? '' : part.scheduled_times_text || '08:00',
                      });
                    }}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  >
                    <option value="scheduled">{eh.partTypeRoutine}</option>
                    <option value="prn">{eh.typePrn}</option>
                    <option value="titration">{eh.partTypeTitration}</option>
                    <option value="sliding_scale">{eh.typeSlidingScale}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                    {eh.fieldPartDose}
                  </label>
                  <input
                    type="text"
                    required
                    value={part.dose}
                    onChange={(e) => updatePart(part.localKey, { dose: e.target.value })}
                    placeholder="30 mg (3 tablets)"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                <div>
                  <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                    {eh.fieldFrequency}
                  </label>
                  <div className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]">
                  {computeScheduleSummary(part).label}
                </div>
                </div>

                <div>
                  <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                    {part.part_type === 'prn' ? eh.fieldPrnIndication : eh.fieldPartTimes}
                  </label>
                  {part.part_type === 'prn' ? (
                    <input
                      type="text"
                      value={part.prn_indication}
                      onChange={(e) =>
                        updatePart(part.localKey, { prn_indication: e.target.value })}
                      placeholder={eh.prnIndicationPlaceholder}
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  ) : (
                    <input
                      type="text"
                      value={part.scheduled_times_text ?? ''}
                      onChange={(e) =>
                        updatePart(part.localKey, { scheduled_times_text: e.target.value })}
                      placeholder="e.g. 08:00, 20:00"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs font-mono text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                    {eh.fieldPartStartDate}
                  </label>
                  <input
                    type="text"
                    value={part.start_date ?? ''}
                    onChange={(e) => updatePart(part.localKey, { start_date: e.target.value })}
                    placeholder="MM/DD/YYYY"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                  <span className="text-[9px] text-[var(--text-muted)] mt-0.5 block">
                    MM/DD/YYYY
                  </span>
                </div>

                <div>
                  <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                    {eh.fieldPartEndDate}
                  </label>
                  <input
                    type="text"
                    value={part.end_date ?? ''}
                    onChange={(e) => updatePart(part.localKey, { end_date: e.target.value })}
                    placeholder="MM/DD/YYYY"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                  <span className="text-[9px] text-[var(--text-muted)] mt-0.5 block">
                    MM/DD/YYYY
                  </span>
                </div>
              </div>

              {/* Schedule Picker — full-width row underneath Frequency / dates */}
              <div className="col-span-full">
                <SchedulePicker part={part} onChange={(next) => updatePart(part.localKey, next)} />
              </div>

              {/* PRN-specific fields — full-width row when PRN */}
              {part.part_type === 'prn' && (
                <div className="col-span-full grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div>
                    <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                      Max Doses / Day
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={part.prn_max_doses_per_day}
                      onChange={(e) =>
                        updatePart(part.localKey, { prn_max_doses_per_day: e.target.value })}
                      placeholder="4"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                      Min Interval (min)
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={part.prn_min_interval_minutes}
                      onChange={(e) =>
                        updatePart(part.localKey, { prn_min_interval_minutes: e.target.value })}
                      placeholder="120"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                      Repeat / Hold Rules
                    </label>
                    <input
                      type="text"
                      value={part.prn_repeat_hold_rules}
                      onChange={(e) =>
                        updatePart(part.localKey, { prn_repeat_hold_rules: e.target.value })}
                      placeholder="e.g. hold if BP &lt; 100/60"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-[10.5px] text-[var(--text-secondary)] mb-1">
                  {eh.fieldPartInstructions}
                </label>
                <input
                  type="text"
                  required
                  value={part.part_instructions}
                  onChange={(e) => updatePart(part.localKey, { part_instructions: e.target.value })}
                  placeholder={eh.partInstructionsPlaceholder}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>

              {/* Clinical / Lab Hold banner — non-vital holds (e.g. WBC < 3.5, active infection),
                  separate from Enforce Vitals Hold Rule. Amber, per part. */}
              {part.hold_rules.length > 0 && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/[0.12] p-2.5 space-y-1.5">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                    <div className="text-[10px]">
                      <div className="font-semibold text-amber-200 mb-0.5">
                        Clinical / Lab Hold
                      </div>
                      <div className="text-amber-100/90 leading-snug whitespace-pre-wrap">
                        {part.hold_rules.map((r, i) => (
                          <React.Fragment key={i}>
                            {i > 0 && <span className="block">• </span>}
                            {r}
                          </React.Fragment>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Tidy Taper / Titration stepper — active step full contrast,
                  completed greyed-out with checkmark, upcoming dimmed. */}
              {part.part_type === 'titration' && (
                <TaperStepper
                  part={part}
                  partIndex={parts.filter((p) => p.part_type === 'titration').findIndex((p) => p.localKey === part.localKey)}
                  totalParts={parts.filter((p) => p.part_type === 'titration').length}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ============================================================================
// Reusable Hoverable / Focusable NDC & DEA Micro-Tooltip Badges
// ============================================================================

export interface MedNdcDeaMicroBadgesProps {
  medicationName: string;
  ndc?: string | null;
  route: string;
  orderSource?: string | null;
  isControlled: boolean;
  deaSchedule?: string | null;
}

function formatOrderSourceLabel(
  source: string | null | undefined,
  labels: { pharmacyHl7: string; manualEntry: string }
): string {
  if (!source) return labels.manualEntry;
  const lower = source.toLowerCase();
  if (lower.includes('hl7') || lower.includes('pharmacy') || lower.includes('ncpdp')) {
    return labels.pharmacyHl7;
  }
  if (lower.includes('manual')) return labels.manualEntry;
  return source;
}

export const MedNdcDeaMicroBadges: React.FC<MedNdcDeaMicroBadgesProps> = ({
  medicationName,
  ndc,
  route,
  orderSource,
  isControlled,
  deaSchedule,
}) => {
  const { t } = useSymphony();
  const eh = t.emarHub;

  const resolvedNdc = resolveOrderNdc(ndc, medicationName);
  const ndcInfo = formatNdcBreakdown(resolvedNdc);
  const sourceLabel = formatOrderSourceLabel(orderSource, {
    pharmacyHl7: eh.sourcePharmacyHl7,
    manualEntry: eh.sourceManualEntry,
  });

  return (
    <>
      {ndcInfo && (
        <span
          tabIndex={0}
          className="group/tip relative inline-flex items-center rounded-md border border-white/10 bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)] hover:border-indigo-400/40 hover:text-indigo-200 focus:border-indigo-400/50 focus:outline-none transition cursor-help"
        >
          NDC {ndcInfo.formatted}
          <span
            role="tooltip"
            className="pointer-events-none invisible opacity-0 group-hover/tip:visible group-hover/tip:opacity-100 group-focus-within/tip:visible group-focus-within/tip:opacity-100 transition-opacity duration-150 absolute left-0 top-full z-40 mt-1.5 w-60 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 text-left shadow-2xl"
          >
            <span className="block text-[10px] font-semibold uppercase tracking-wider text-indigo-300 mb-1.5">
              {eh.ndcTooltipTitle}
            </span>
            <span className="grid grid-cols-3 gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-center font-mono text-[10px]">
              <span>
                <span className="block text-[9px] text-[var(--text-muted)]">{eh.ndcLabeler}</span>
                <span className="text-white">{ndcInfo.labeler}</span>
              </span>
              <span>
                <span className="block text-[9px] text-[var(--text-muted)]">{eh.ndcProduct}</span>
                <span className="text-white">{ndcInfo.product}</span>
              </span>
              <span>
                <span className="block text-[9px] text-[var(--text-muted)]">{eh.ndcPackage}</span>
                <span className="text-white">{ndcInfo.packageCode}</span>
              </span>
            </span>
            <span className="mt-2 flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
              <span>{eh.fieldRoute}</span>
              <span className="font-mono text-white">{route}</span>
            </span>
            <span className="mt-1 flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
              <span>{eh.orderSourceLabel}</span>
              <span className="text-white">{sourceLabel}</span>
            </span>
          </span>
        </span>
      )}

      {isControlled && (
        <span
          tabIndex={0}
          className="group/tip relative inline-flex items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-200 hover:border-rose-400/60 focus:border-rose-400/70 focus:outline-none transition cursor-help"
        >
          <ShieldAlert className="h-3 w-3" />
          DEA {deaSchedule ?? 'C-II'}
          <span
            role="tooltip"
            className="pointer-events-none invisible opacity-0 group-hover/tip:visible group-hover/tip:opacity-100 group-focus-within/tip:visible group-focus-within/tip:opacity-100 transition-opacity duration-150 absolute left-0 top-full z-40 mt-1.5 w-60 rounded-xl border border-[var(--accent-danger)]/35 bg-[var(--bg-card)] p-3 text-left font-sans font-normal shadow-2xl"
          >
            <span className="block text-[10px] font-semibold uppercase tracking-wider text-rose-300 mb-1">
              {eh.deaTooltipTitle} · {deaSchedule ?? 'C-II'}
            </span>
            <span className="block text-[10.5px] leading-snug text-rose-100/85 mb-2">
              {eh.deaTooltipWitnessNote}
            </span>
            {ndcInfo && (
              <span className="flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
                <span>NDC</span>
                <span className="font-mono text-white">{ndcInfo.formatted}</span>
              </span>
            )}
            <span className="mt-1 flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
              <span>{eh.fieldRoute}</span>
              <span className="font-mono text-white">{route}</span>
            </span>
            <span className="mt-1 flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
              <span>{eh.orderSourceLabel}</span>
              <span className="text-white">{sourceLabel}</span>
            </span>
          </span>
        </span>
      )}
    </>
  );
};

// ============================================================================
// 1. Portaled 5-Rights Administration Modal (Scoped to Parent Order + Schedule)
// ============================================================================

export interface AdministerMedModalProps {
  order: MarBoardOrder;
  part?: MedicationOrderPartRead | null;
  totalParts?: number;
  residentName: string;
  actorId?: string | null;
  actorName: string;
  onClose: () => void;
  onRecorded: (admin: MedAdministrationRead) => void;
}

export class ModalErrorBoundary extends React.Component<
  { children: React.ReactNode; onClose?: () => void; title?: string },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode; onClose?: () => void; title?: string }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('[ModalErrorBoundary]', error);
  }

  render() {
    if (this.state.error) {
      return createPortal(
        <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-rose-500/40 bg-[var(--bg-card)] p-5 text-xs text-slate-200 shadow-2xl space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-rose-200">
              <AlertTriangle className="h-4 w-4 text-rose-400" />
              {this.props.title ?? 'Unable to open medication modal'}
            </div>
            <p className="text-slate-300 leading-relaxed">
              Something went wrong while rendering this panel:{' '}
              <span className="font-mono text-rose-300">{this.state.error.message}</span>
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  this.setState({ error: null });
                  this.props.onClose?.();
                }}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer"
              >
                Close &amp; Recover
              </button>
            </div>
          </div>
        </div>,
        document.body
      );
    }
    return this.props.children;
  }
}

export const AdministerMedModal: React.FC<AdministerMedModalProps> = ({
  order,
  part,
  totalParts = 1,
  residentName,
  actorId,
  actorName,
  onClose,
  onRecorded,
}) => {
  const { getApiClientContext, staffAccounts, roles, t, pushToast } = useSymphony();
  const eh = t.emarHub;

  const effectiveType = part?.part_type ?? order.order_type;
  const isPrnPass = effectiveType === 'prn';
  const isSlidingPass = effectiveType === 'sliding_scale' || order.order_type === 'sliding_scale';

  const [status, setStatus] = useState<EmarAdminStatus>('given');
  const [doseGiven, setDoseGiven] = useState<string>(
    isSlidingPass ? '' : (part?.dose ?? order.dosage)
  );
  const [sbp, setSbp] = useState<string>('');
  const [dbp, setDbp] = useState<string>('');
  const [hr, setHr] = useState<string>('');
  const [bg, setBg] = useState<string>('');
  const [capturedVitalReadings, setCapturedVitalReadings] = useState<AdminVitalReadingInput[]>([]);
  const [capturedSnapshotPatch, setCapturedSnapshotPatch] = useState<Partial<VitalsSnapshot>>({});
  const [holdOverrideReason, setHoldOverrideReason] = useState<string>('');
  const [witnessUserId, setWitnessUserId] = useState<string>('');
  const [witnessName, setWitnessName] = useState<string>('');
  const [witnessPin, setWitnessPin] = useState<string>('');
  const [wasteQuantity, setWasteQuantity] = useState<string>('');
  const [wasteReason, setWasteReason] = useState<string>('');
  const [missedDisposalOpen, setMissedDisposalOpen] = useState<boolean>(false);
  const [prnReason, setPrnReason] = useState<string>('');
  const [prnBaselineScore, setPrnBaselineScore] = useState<string>('');
  const [prnFollowupMinutes, setPrnFollowupMinutes] = useState<number>(60);
  const [notes, setNotes] = useState<string>('');
  const [customDropdowns, setCustomDropdowns] = useState<CustomDropdownOptionRead[]>([]);
  const [requireWitnessControlledAdmin, setRequireWitnessControlledAdmin] = useState<boolean>(false);
  const [requiredVitalDefs, setRequiredVitalDefs] = useState<
    Array<{ code: string; name: string }>
  >([]);

  useEffect(() => {
    let cancelled = false;
    fetchCustomDropdowns({}, getApiClientContext())
      .then((res) => {
        if (!cancelled) setCustomDropdowns(res.data ?? []);
      })
      .catch(() => {});
    fetchFacilitySettings(getApiClientContext())
      .then((res) => {
        if (!cancelled) {
          setRequireWitnessControlledAdmin(Boolean(res.data?.require_witness_controlled_admin));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [getApiClientContext]);

  const handleRequiredVitalDefsChange = useCallback(
    (defs: Array<{ code: string; name: string }>) => {
      setRequiredVitalDefs(defs);
    },
    []
  );

  const eligibleWitnesses = useMemo(() => {
    const roleMap = new Map((roles ?? []).map((r) => [r.id, r]));
    const actorNorm = (actorName ?? '').toLowerCase();
    return (staffAccounts ?? []).filter((s) => {
      if (!s) return false;
      if (actorId && s.id === actorId) return false;
      if (actorNorm && (s.name ?? '').toLowerCase() === actorNorm) return false;
      const role = roleMap.get(s.roleId);
      const code = (role?.shortCode ?? '').toLowerCase();
      if (code === 'qma' || code === 'med_aide' || code === 'cna') return false;
      return role?.permissions?.canCosignControlled ?? true;
    });
  }, [staffAccounts, roles, actorId, actorName]);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [idempotencyKey] = useState<string>(() => safeRandomUUID());
  const prevHoldViolatedRef = React.useRef<boolean>(false);
  const autoFilledHoldNoteRef = React.useRef<string | null>(null);

  const handleCapturedVitalsChange = useCallback(
    (readings: AdminVitalReadingInput[], patch: Partial<VitalsSnapshot>) => {
      setCapturedVitalReadings(readings);
      setCapturedSnapshotPatch(patch);
    },
    []
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (e.key === '1') {
        e.preventDefault();
        setStatus('given');
      } else if (e.key === '2') {
        e.preventDefault();
        setStatus('held');
      } else if (e.key === '3') {
        e.preventDefault();
        setStatus('refused');
      } else if (e.key === '4') {
        e.preventDefault();
        setStatus('missed');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const vitalsSnapshot = useMemo<VitalsSnapshot | null>(() => {
    const snap: VitalsSnapshot = { ...capturedSnapshotPatch };
    const nSbp = parseOptionalNumber(sbp);
    const nDbp = parseOptionalNumber(dbp);
    const nHr = parseOptionalNumber(hr);
    const nBg = parseOptionalNumber(bg);
    if (nSbp !== undefined) snap.sbp = nSbp;
    if (nDbp !== undefined) snap.dbp = nDbp;
    if (nHr !== undefined) snap.hr = nHr;
    if (nBg !== undefined) snap.bg = nBg;
    return Object.keys(snap).length > 0 ? snap : null;
  }, [sbp, dbp, hr, bg, capturedSnapshotPatch]);

  const vitalsHoldViolated = useMemo(
    () => evaluateVitalsHoldRule(order.vitals_hold_rule, vitalsSnapshot),
    [order.vitals_hold_rule, vitalsSnapshot]
  );

  const requiredVitalParameters = useMemo(() => {
    const params: Array<{ code: string; label: string }> = [];
    const addParam = (code: string, label?: string) => {
      const raw = String(code || '').trim();
      if (!raw) return;
      const canonical = canonicalVitalParam(raw);
      if (params.some((p) => p.code === canonical)) return;
      params.push({ code: canonical, label: label || vitalParamLabel(raw) });
    };
    for (const def of requiredVitalDefs) {
      addParam(def.code, def.name);
    }
    const rule = order.vitals_hold_rule as
      | (VitalsHoldRule & { metric?: string })
      | null
      | undefined;
    if (rule) {
      const rawRules = Array.isArray(rule.rules) && rule.rules.length > 0
        ? rule.rules
        : [rule as unknown as VitalsHoldRuleCriterion];
      for (const criterion of rawRules) {
        const metric = criterion && 'metric' in criterion ? criterion.metric : '';
        if (metric) addParam(String(metric), vitalParamLabel(String(metric)));
      }
    }
    return params;
  }, [requiredVitalDefs, order.vitals_hold_rule]);

  const missingRequiredParameters = useMemo(
    () =>
      status === 'given'
        ? requiredVitalParameters.filter((param) => !hasVitalParamValue(vitalsSnapshot, param.code))
        : [],
    [requiredVitalParameters, status, vitalsSnapshot]
  );

  const wasteDisposalActive =
    Boolean(wasteQuantity.trim()) || (status === 'missed' && missedDisposalOpen);
  const witnessRequired =
    order.is_controlled &&
    ((status === 'given' && requireWitnessControlledAdmin) || wasteDisposalActive);
  const givenBlockedByMissingVitals = status === 'given' && missingRequiredParameters.length > 0;
  const givenBlockedByHold =
    status === 'given' && vitalsHoldViolated && !holdOverrideReason.trim();

  // When a entered vital trips the order's hold rule, automatically recommend/default
  // to Hold and pre-fill the triggered hold reason (without clobbering manual nurse notes).
  useEffect(() => {
    const wasViolated = prevHoldViolatedRef.current;
    prevHoldViolatedRef.current = vitalsHoldViolated;
    if (vitalsHoldViolated && !wasViolated) {
      setStatus('held');
      const ruleText = formatVitalsHoldRule(order.vitals_hold_rule);
      const firstCriterion =
        order.vitals_hold_rule?.rules?.[0] ??
        (order.vitals_hold_rule as unknown as { metric?: string } | null);
      const metricKey = firstCriterion?.metric?.toLowerCase();
      const recordedVal =
        metricKey && vitalsSnapshot
          ? (vitalsSnapshot as Record<string, number | undefined>)[metricKey]
          : undefined;
      const autoReason =
        recordedVal !== undefined
          ? `Held per vitals hold rule: ${ruleText} (recorded ${recordedVal})`
          : `Held per vitals hold rule: ${ruleText}`;
      setNotes((prev) => {
        if (!prev.trim() || prev === autoFilledHoldNoteRef.current) {
          autoFilledHoldNoteRef.current = autoReason;
          return autoReason;
        }
        return prev;
      });
    }
  }, [vitalsHoldViolated, order.vitals_hold_rule, vitalsSnapshot]);

  const matchedTier = useMemo<SlidingScaleTier | null>(() => {
    if (!isSlidingPass || !order.sliding_scale?.length) return null;
    const bgVal = parseOptionalNumber(bg);
    if (bgVal === undefined) return null;
    return (
      order.sliding_scale.find((tier) => bgVal >= tier.bg_low && bgVal <= tier.bg_high) ?? null
    );
  }, [isSlidingPass, order.sliding_scale, bg]);

  useEffect(() => {
    if (matchedTier) {
      setDoseGiven(`${matchedTier.dose_units} units`);
    }
  }, [matchedTier]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (status === 'given' && missingRequiredParameters.length > 0) {
      setErrorMsg(
        `Required pre-pass vitals missing: ${missingRequiredParameters
          .map((p) => p.label)
          .join(', ')}. Enter the required vitals or select Hold, Refused, or Missed.`
      );
      return;
    }

    if (vitalsHoldViolated && status === 'given' && !holdOverrideReason.trim()) {
      setErrorMsg(eh.vitalsHoldRequiredError);
      return;
    }

    if (witnessRequired) {
      if (!witnessName.trim() && !witnessUserId) {
        setErrorMsg(eh.witnessRequiredError);
        return;
      }
      if (witnessUserId && actorId && witnessUserId === actorId) {
        setErrorMsg('Segregation of Duties: you cannot witness your own controlled-substance administration.');
        return;
      }
      if (!witnessPin.trim()) {
        setErrorMsg('Witness shift PIN / credential is required for controlled-substance co-sign.');
        return;
      }
    }

    if (isPrnPass && status === 'given' && !prnReason.trim()) {
      setErrorMsg(eh.prnReasonRequiredError);
      return;
    }

    const parsedBaselineScore = parseOptionalNumber(prnBaselineScore);
    const selectedWitness = eligibleWitnesses.find((w) => w.id === witnessUserId);
    const resolvedWitnessId =
      witnessRequired && witnessUserId && /^[0-9a-f-]{36}$/i.test(witnessUserId)
        ? witnessUserId
        : null;

    setSubmitting(true);
    try {
      const res = await recordEmarAdministration(
        {
          order_id: order.order_id,
          order_part_id: part?.id ?? null,
          idempotency_key: idempotencyKey,
          status,
          dose_given: doseGiven.trim() || part?.dose || order.dosage,
          vitals_snapshot: vitalsSnapshot,
          vital_readings: capturedVitalReadings.length > 0 ? capturedVitalReadings : null,
          hold_override_reason: holdOverrideReason.trim() || null,
          witness_user_id: resolvedWitnessId,
          witness_name: (selectedWitness?.name ?? witnessName).trim() || null,
          witness_pin: witnessPin.trim() || null,
          waste_quantity: wasteQuantity.trim() || null,
          waste_reason: wasteReason.trim() || null,
          prn_reason: prnReason.trim() || null,
          prn_baseline_score:
            parsedBaselineScore !== undefined ? Math.max(0, Math.min(10, Math.round(parsedBaselineScore))) : null,
          prn_followup_minutes: isPrnPass ? prnFollowupMinutes : 60,
          notes: notes.trim() || null,
          administered_by: resolveValidUuid(actorId),
          administered_by_name: actorName,
          client_recorded_at: new Date().toISOString(),
          offline_recorded: false,
        },
        getApiClientContext()
      );
      onRecorded(res.data);
    } catch (err) {
      const friendly = formatFriendlyApiError(err);
      setErrorMsg(friendly);
      pushToast({ title: 'Administration Not Recorded', detail: friendly, tone: 'coral' });
    } finally {
      setSubmitting(false);
    }
  };

  if (typeof document === 'undefined') return null;

  const partClinicalBadge = part
    ? formatClinicalPartBadge(part.part_type, part.tq1_sequence || part.part_number, totalParts, {
        schedulePrefix: eh.schedulePrefix,
        stepOfTemplate: eh.stepOfTemplate,
        routineShort: eh.partTypeRoutineShort,
        prnShort: eh.typePrn,
        slidingScaleShort: eh.typeSlidingScale,
      })
    : null;
  const partCleanSub = cleanPartSublabel(part?.part_label);

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="fixed inset-0" aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        className="relative z-10 w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-[var(--text-primary)] shadow-2xl space-y-5"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
          <div className="flex items-start gap-3">
          <ResidentAvatar
            residentId={order.resident_id}
            name={residentName}
            hasPhoto={Boolean(order.resident_has_photo)}
            size="lg"
          />
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                style={{
                  backgroundColor: 'var(--accent-primary-soft)',
                  color: 'var(--accent-primary)',
                }}
                className="rounded-md border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-semibold"
              >
                {order.resident_mrn ?? 'RESIDENT'}
              </span>
              <span className="text-xs font-medium text-[var(--text-primary)]">{residentName}</span>
              {order.rx_number && (
                <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                  {order.rx_number}
                </span>
              )}
              <MedNdcDeaMicroBadges
                medicationName={order.medication_name}
                ndc={order.ndc}
                route={order.route}
                orderSource={order.order_source}
                isControlled={order.is_controlled}
                deaSchedule={order.dea_schedule}
              />
            </div>
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              {order.medication_name} {order.strength}
            </h3>
            <p className="text-xs text-[var(--text-secondary)]">
              {part ? part.dose : order.dosage} · {order.route} ·{' '}
              {part ? part.frequency : order.frequency}
              {(part?.scheduled_times?.length ?? order.schedules.length) > 0
                ? ` · ${(part?.scheduled_times?.length ? part.scheduled_times : order.schedules).join(', ')}`
                : ''}
            </p>
          </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Plain Clinical Schedule / Step Instructions Banner */}
        {part && (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  style={{
                    backgroundColor: 'var(--accent-primary-soft)',
                    color: 'var(--accent-primary)',
                  }}
                  className="rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] font-semibold"
                >
                  {partClinicalBadge}
                </span>
                {partCleanSub && (
                  <span className="text-xs font-medium text-[var(--text-primary)]">{partCleanSub}</span>
                )}
              </div>
              {(part.start_date || part.end_date) && (
                <span className="inline-flex items-center gap-1 text-[10.5px] tabular-nums text-[var(--text-muted)]">
                  <Calendar className="h-3 w-3" />
                  {formatShortDate(part.start_date)} →{' '}
                  {part.end_date ? formatShortDate(part.end_date) : eh.ongoingDateLabel}
                </span>
              )}
            </div>
            <p className="text-xs leading-relaxed text-[var(--text-primary)]">{part.part_instructions}</p>
          </div>
        )}

        {errorMsg && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {status === 'given' && missingRequiredParameters.length > 0 && (
            <div className="rounded-xl border border-[var(--accent-danger)] bg-[var(--accent-danger-soft)] px-3.5 py-2.5 text-xs text-[var(--accent-danger)] flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-semibold">
                  Required pre-pass vitals missing:{' '}
                  {missingRequiredParameters.map((p) => p.label).join(', ')}
                </div>
                <div className="text-[11px] opacity-90">
                  Enter the required pre-pass vitals above, or select Hold, Refused, or Missed to
                  record this pass without administering.
                </div>
              </div>
            </div>
          )}
          {/* Action Status Selector (Hotkeys 1-4) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[11px] font-medium text-[var(--text-secondary)]">
                {eh.adminStatusLabel}
              </label>
              <span className="font-mono text-[10px] text-[var(--text-muted)]">
                {eh.hotkeysHint}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {(
                [
                  {
                    id: 'given',
                    keycap: '1',
                    label: eh.statusGiven,
                    activeBg: 'var(--accent-success-soft)',
                    activeColor: 'var(--accent-success)',
                    activeBorder: 'var(--accent-success)',
                  },
                  {
                    id: 'held',
                    keycap: '2',
                    label: eh.statusHold,
                    activeBg: 'var(--accent-warm-soft)',
                    activeColor: 'var(--accent-warm)',
                    activeBorder: 'var(--accent-warm)',
                  },
                  {
                    id: 'refused',
                    keycap: '3',
                    label: eh.statusRefused,
                    activeBg: 'var(--accent-danger-soft)',
                    activeColor: 'var(--accent-danger)',
                    activeBorder: 'var(--accent-danger)',
                  },
                  {
                    id: 'missed',
                    keycap: '4',
                    label: eh.statusMissed,
                    activeBg: 'var(--bg-subtle)',
                    activeColor: 'var(--text-primary)',
                    activeBorder: 'var(--border-strong)',
                  },
                ] as const
              ).map((opt) => {
                const isSelected = status === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setStatus(opt.id)}
                    style={
                      isSelected
                        ? {
                            backgroundColor: opt.activeBg,
                            color: opt.activeColor,
                            borderColor: opt.activeBorder,
                          }
                        : undefined
                    }
                    className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition cursor-pointer ${
                      isSelected
                        ? ''
                        : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] px-1 py-0.5 font-mono text-[9.5px] leading-none text-[var(--text-muted)]">
                      {opt.keycap}
                    </kbd>
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Vitals Hold Rule Banner */}
          {order.vitals_hold_rule && (
            <div
              className={`rounded-xl border p-3.5 text-xs space-y-1.5 ${
                vitalsHoldViolated
                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-100'
                  : 'border-amber-500/25 bg-amber-500/[0.07] text-amber-100'
              }`}
            >
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span className="flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {eh.vitalsHoldGuardTitle}: {formatVitalsHoldRule(order.vitals_hold_rule)}
                </span>
                {vitalsHoldViolated && status === 'held' && (
                  <span className="rounded-md border border-amber-400/40 bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-100">
                    Hold Recommended
                  </span>
                )}
                {vitalsHoldViolated && status === 'given' && (
                  <button
                    type="button"
                    onClick={() => setStatus('held')}
                    className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30 cursor-pointer"
                  >
                    {eh.switchToHoldBtn}
                  </button>
                )}
              </div>
              {vitalsHoldViolated && (
                <p className="text-[11px] text-rose-200/90">{eh.vitalsHoldBreachHint}</p>
              )}
            </div>
          )}

          {/* Vitals Snapshot Inputs */}
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1.5 flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-indigo-400" />
              {eh.vitalsSnapshotLabel}
            </label>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div>
                <span className="block text-[10px] text-[var(--text-muted)] mb-1">SBP (mmHg)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={sbp}
                  onChange={(e) => setSbp(e.target.value)}
                  placeholder="120"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
              <div>
                <span className="block text-[10px] text-[var(--text-muted)] mb-1">DBP (mmHg)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={dbp}
                  onChange={(e) => setDbp(e.target.value)}
                  placeholder="76"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
              <div>
                <span className="block text-[10px] text-[var(--text-muted)] mb-1">HR (bpm)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={hr}
                  onChange={(e) => setHr(e.target.value)}
                  placeholder="72"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
              <div>
                <span className="block text-[10px] text-[var(--text-muted)] mb-1">BG (mg/dL)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={bg}
                  onChange={(e) => setBg(e.target.value)}
                  placeholder="165"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
              </div>
              </div>

              {/* Vitals Capture — required vitals for this order, persisted to vital_readings */}
              {(order.required_vital_ids?.length ?? 0) > 0 && (
                      <VitalsCapture
                          order={order}
                          residentId={order.resident_id}
                          onReadingsChange={handleCapturedVitalsChange}
                          onRequiredDefsChange={handleRequiredVitalDefsChange}
                      />
              )}

              {/* Sliding Scale Helper */}
          {isSlidingPass && order.sliding_scale && order.sliding_scale.length > 0 && (
            <div className="rounded-xl border border-indigo-400/25 bg-indigo-500/[0.06] p-3.5 space-y-2">
              <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-200">
                <span>{eh.slidingScaleHelperTitle}</span>
                {matchedTier && (
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] text-emerald-200 tabular-nums">
                    {eh.slidingScaleAutoFilled}: {matchedTier.dose_units} units
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {order.sliding_scale.map((tier, idx) => {
                  const isActive =
                    matchedTier &&
                    matchedTier.bg_low === tier.bg_low &&
                    matchedTier.bg_high === tier.bg_high;
                  return (
                    <button
                      key={`${tier.bg_low}-${tier.bg_high}-${idx}`}
                      type="button"
                      onClick={() => setDoseGiven(`${tier.dose_units} units`)}
                      className={`rounded-lg border px-2.5 py-1.5 text-left text-[11px] tabular-nums transition cursor-pointer ${
                        isActive
                          ? 'border-[var(--accent-success)] bg-[var(--accent-success-soft)] text-[var(--accent-success)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="font-mono">
                        BG {tier.bg_low}–{tier.bg_high}
                      </div>
                      <div className="font-semibold text-[var(--text-primary)]">{tier.dose_units} units</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Hold Override Reason */}
          {vitalsHoldViolated && status === 'given' && (
            <div>
              <label className="block text-[11px] font-semibold text-[var(--accent-danger)] mb-1">
                {eh.holdOverrideReasonLabel} *
              </label>
              <input
                type="text"
                required
                value={holdOverrideReason}
                onChange={(e) => setHoldOverrideReason(e.target.value)}
                placeholder={eh.holdOverrideReasonPlaceholder}
                className="w-full rounded-xl border border-[var(--accent-danger)]/50 bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-danger)] focus:outline-none"
              />
            </div>
          )}

          {/* Dose Given */}
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
              {eh.doseGivenLabel}
            </label>
            <input
              type="text"
              value={doseGiven}
              onChange={(e) => setDoseGiven(e.target.value)}
              placeholder={part?.dose ?? order.dosage}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          {/* Controlled Missed-Dose Disposal Toggle */}
          {order.is_controlled && status === 'missed' && (
            <label className="flex items-center gap-2 rounded-xl border border-amber-400/30 bg-amber-500/[0.08] px-3 py-2 text-xs text-amber-100 cursor-pointer">
              <input
                type="checkbox"
                checked={missedDisposalOpen}
                onChange={(e) => {
                  setMissedDisposalOpen(e.target.checked);
                  if (!e.target.checked) {
                    setWasteQuantity('');
                    setWasteReason('');
                  }
                }}
                className="h-3.5 w-3.5 accent-amber-400"
              />
              <span>Document Dropped / Contaminated Disposal (Optional)</span>
            </label>
          )}

          {/* Controlled Substance Witness & Partial-Dose Waste (SoD + PIN).
              Waste fields are available for controlled Given/Missed; the Witness selector
              renders whenever a witness is required (waste or facility requires witness). */}
          {order.is_controlled &&
            (status === 'given' || (status === 'missed' && missedDisposalOpen)) && (
            <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] p-3.5 space-y-2.5">
              {witnessRequired && (
                <>
              <div className="flex items-center justify-between gap-2">
                <label className="block text-[11px] font-semibold text-rose-200">
                  {eh.witnessNameLabel} * (Distinct Licensed Co-Sign)
                </label>
                <span className="rounded border border-rose-400/30 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-rose-200">
                  SoD · PIN Required
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {eligibleWitnesses.length > 0 ? (
                  <select
                    value={witnessUserId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setWitnessUserId(val);
                      const matched = eligibleWitnesses.find((w) => w.id === val);
                      if (matched) setWitnessName(matched.name);
                    }}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  >
                    <option value="">Select licensed witness…</option>
                    {eligibleWitnesses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.credential})
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    required
                    value={witnessName}
                    onChange={(e) => setWitnessName(e.target.value)}
                    placeholder={eh.witnessNamePlaceholder}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                )}
                <input
                  type="password"
                  required
                  value={witnessPin}
                  onChange={(e) => setWitnessPin(e.target.value)}
                  placeholder="Witness Shift PIN / Password *"
                  autoComplete="off"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
                </>
              )}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 pt-1">
                <input
                  type="text"
                  value={wasteQuantity}
                  onChange={(e) => setWasteQuantity(e.target.value)}
                  placeholder="Partial waste qty (optional, e.g. 0.5 tab)"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-danger)] focus:outline-none"
                />
                <input
                  type="text"
                  value={wasteReason}
                  onChange={(e) => setWasteReason(e.target.value)}
                  placeholder={status === 'missed' ? 'Disposal reason (required) *' : 'Waste reason (optional)'}
                  required={status === 'missed' && missedDisposalOpen}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-danger)] focus:outline-none"
                />
              </div>
              {status === 'missed' && missedDisposalOpen && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {['Dropped on floor', 'Contaminated', 'Spilled / Broken', 'Other'].map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => setWasteReason(chip)}
                      className="rounded-full border border-rose-400/30 bg-rose-500/10 px-2 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/20 cursor-pointer"
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* PRN Reason, Baseline Score & Follow-Up Timer */}
          {isPrnPass && (
            <div className="space-y-2">
              <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                {eh.prnReasonLabel} {status === 'given' ? '*' : ''}
              </label>
              {customDropdowns.some((d) => d.list_type === 'prn_indication') && (
                <div className="flex flex-wrap gap-1">
                  {customDropdowns
                    .filter((d) => d.list_type === 'prn_indication')
                    .map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setPrnReason(opt.label)}
                        className="rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] text-indigo-200 hover:bg-indigo-500/20 cursor-pointer"
                      >
                        {opt.label}
                      </button>
                    ))}
                </div>
              )}
              <input
                type="text"
                required={status === 'given'}
                value={prnReason}
                onChange={(e) => setPrnReason(e.target.value)}
                placeholder={part?.prn_indication || eh.prnReasonPlaceholder}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
              {status === 'given' && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <span className="block text-[10px] text-[var(--text-muted)] mb-1">
                      Baseline Pain / Symptom (0–10)
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={prnBaselineScore}
                      onChange={(e) => setPrnBaselineScore(e.target.value)}
                      placeholder="e.g. 7"
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <span className="block text-[10px] text-[var(--text-muted)] mb-1">
                      Effectiveness Check Due In
                    </span>
                    <select
                      value={prnFollowupMinutes}
                      onChange={(e) => setPrnFollowupMinutes(Number(e.target.value))}
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    >
                      <option value={30}>30 minutes</option>
                      <option value={60}>60 minutes (default)</option>
                      <option value={90}>90 minutes</option>
                      <option value={120}>120 minutes</option>
                    </select>
                  </div>
                </div>
              )}
              {status === 'given' && (
                <p className="text-[10.5px] text-amber-300/85">{eh.prnFollowupScheduledHint}</p>
              )}
            </div>
          )}

          {/* Notes + Custom Hold / Refusal / Late Reason Dropdown Chips */}
          <div className="space-y-1.5">
            <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
              {eh.notesLabel}
            </label>
            {(() => {
              const targetListType =
                status === 'held'
                  ? 'hold_reason'
                  : status === 'refused'
                    ? 'refusal_reason'
                    : 'late_reason';
              const opts = (customDropdowns ?? []).filter((d) => d && d.list_type === targetListType);
              if (opts.length === 0) return null;
              return (
                <div className="flex flex-wrap gap-1">
                  {opts.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        setNotes((prev) => (prev.trim() ? `${prev.trim()} · ${opt.label}` : opt.label))
                      }
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-primary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      + {opt.label}
                    </button>
                  ))}
                </div>
              );
            })()}
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={eh.notesPlaceholder}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none resize-none"
            />
          </div>

          {/* Collapsed Technical / HL7 Details */}
          <details className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
            <summary className="cursor-pointer select-none font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
              {eh.technicalDetailsToggle}
            </summary>
            <div className="mt-2 space-y-1 font-mono text-[10.5px]">
              <div>Order ID: {order.order_id}</div>
              {part && (
                <div>
                  TQ1-{part.tq1_sequence} · Part ID: {part.id}
                </div>
              )}
              <div>Idempotency Key: {idempotencyKey}</div>
            </div>
          </details>

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              {eh.cancelBtn}
            </button>
            <button
              type="submit"
              disabled={submitting || givenBlockedByMissingVitals || givenBlockedByHold}
              title={
                givenBlockedByMissingVitals
                  ? 'Enter required pre-pass vitals or select Hold / Refused / Missed'
                  : givenBlockedByHold
                    ? 'Vitals hold rule triggered — select Hold or enter an override reason'
                    : undefined
              }
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {submitting ? eh.recordingBtn : eh.confirmSignPassBtn}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};

// ============================================================================
// 2. Portaled Link & Review / Review & Approve Slide-Over Drawer
// ============================================================================

export type RelationshipLabel = 'Companion' | 'Co-therapy' | 'Combined Dose' | 'Other';

const RELATIONSHIP_OPTIONS: Array<{value: RelationshipLabel; label: string; hint?: string}> = [
  {value: 'Companion', label: 'Companion / Co-therapy', hint: 'Two medications given together as a pair'},
  {value: 'Co-therapy', label: 'Co-therapy', hint: 'Different drugs for the same condition'},
  {value: 'Combined Dose', label: 'Combined Dose', hint: 'Doses that combine to a single total (e.g. = 5 mg total)'},
  {value: 'Other', label: 'Other', hint: 'Free-text relationship note'},
];

interface RelatedMedicationPickerProps {
  residentId: string;
  facilityId: string;
  excludeOrderId: string | null;
  selectedOrderId: string | null;
  relationshipLabel: RelationshipLabel;
  relationshipNote: string;
  onSelect: (orderId: string | null) => void;
  onLabelChange: (value: RelationshipLabel) => void;
  onNoteChange: (value: string) => void;
}

function RelatedMedicationPicker({
  residentId,
  facilityId,
  excludeOrderId,
  selectedOrderId,
  relationshipLabel,
  relationshipNote,
  onSelect,
  onLabelChange,
  onNoteChange,
}: RelatedMedicationPickerProps) {
  const { getApiClientContext } = useSymphony();
  const [orders, setOrders] = useState<MarBoardOrder[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!residentId || !facilityId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchEmarBoard({facility_id: facilityId, resident_id: residentId, shift_window: 'all'}, getApiClientContext())
      .then((res) => {
        if (cancelled) return;
        setLoading(false);
        if (res.source === 'live') {
          setOrders((res.data.orders ?? []).filter((o) => o.order_id !== excludeOrderId));
        } else {
          setOrders((res.data.orders ?? []).filter((o) => o.order_id !== excludeOrderId));
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setLoading(false);
        setError(formatFriendlyApiError(err));
      });
    return () => { cancelled = true; };
  }, [residentId, facilityId, excludeOrderId, getApiClientContext, formatFriendlyApiError]);

  const resolveMedName = (o: MarBoardOrder) => o.medication_name || 'Unknown medication';

  return (
    <div className="rounded-2xl border border-white/10 bg-[var(--bg-input)]/60 p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <label className="text-[10px] font-semibold text-[var(--text-secondary)] uppercase tracking-wider">
          Related Medications
        </label>
        {error && (
          <span className="text-[9px] text-rose-400">{error}</span>
        )}
      </div>
      {loading && (
        <div className="h-8 flex items-center justify-center text-[var(--text-muted)] text-[10px]">Loading resident orders…</div>
      )}
      {!loading && orders.length === 0 && (
        <div className="rounded-xl border border-white/5 bg-white/[0.02] px-3 py-2 text-[10px] text-[var(--text-muted)]">
          No other active orders found for this resident to link.
        </div>
      )}
      {!loading && orders.map((o) => {
        const checked = selectedOrderId === o.order_id;
        const adm = o.parts?.[0]?.last_administration;
        const lastGiven = adm ? ` · last ${adm.status}` : '';
        return (
          <div
            key={o.order_id}
            className={`rounded-xl border p-2.5 ${checked ? 'border-indigo-400/50 bg-indigo-500/10' : 'border-white/5 bg-white/[0.02] hover:border-white/10 cursor-pointer'} `} onClick={() => onSelect(checked ? null : o.order_id)}>
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="flex items-center gap-2">
                <input
                  type="radio"
                  checked={checked}
                  onChange={() => onSelect(checked ? null : o.order_id)}
                  className="rounded border-white/20 text-indigo-400 bg-[var(--bg-input)]"
                />
                <span className="text-xs font-medium text-white truncate">{resolveMedName(o)}</span>
                <span className="text-[9px] font-mono text-[var(--text-muted)] truncate">· {o.rx_number ?? '—'}</span>
              </div>
              <span className="text-[9px] text-[var(--text-secondary)]">{o.frequency}{lastGiven}</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2">
                <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Relationship</label>
                <select
                  value={relationshipLabel}
                  onChange={(e) => onLabelChange((e.target.value as RelationshipLabel))}
                  disabled={!checked}
                  className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-[10px] text-white cursor-pointer disabled:opacity-50"
                >
                  {RELATIONSHIP_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-1 flex items-end">
                <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1 ml-1">Note</label>
                <input
                  type="text"
                  value={relationshipNote}
                  onChange={(e) => onNoteChange(e.target.value)}
                  disabled={!checked}
                  placeholder="e.g. = 5 mg total"
                  className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-[10px] text-white disabled:opacity-50"
                />
              </div>
            </div>
            {checked && (
              <div className="mt-1.5 flex items-center gap-1.5 text-[9px] text-indigo-300">
                <Link2 className="h-3 w-3" /> Will link as <span className="font-semibold">{relationshipLabel}</span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ============================================================================
// Vital Requirements Editor — Require Vitals (checkbox + catalog multi-select)
// and Enforce Vitals Hold Rule (multi-rule OR/AND from the same catalog)
// ============================================================================
interface VitalRequirementsEditorProps {
  vitalDefinitions: VitalDefinitionRead[];
  onManageCustomVitals: () => void;
  // Require Vitals — vitals that must be checked before PRN administration
  requireVitalsEnabled: boolean;
  setRequireVitalsEnabled: (v: boolean) => void;
  requireVitalIds: string[];
  setRequireVitalIds: (ids: string[]) => void;
  parsedRequireVitals: Array<{metric: string; indication: string}> | null;
  // Enforce Vitals Hold Rule — multi-rule thresholds over the catalog
  enableHoldRule: boolean;
  setEnableHoldRule: (v: boolean) => void;
  holdMatch: 'any' | 'all';
  setHoldMatch: (v: 'any' | 'all') => void;
  holdRules: VitalsHoldRuleCriterion[];
  setHoldRules: (rules: VitalsHoldRuleCriterion[]) => void;
}

function VitalRequirementsEditor({
  vitalDefinitions,
  onManageCustomVitals,
  requireVitalsEnabled,
  setRequireVitalsEnabled,
  requireVitalIds,
  setRequireVitalIds,
  parsedRequireVitals,
  enableHoldRule,
  setEnableHoldRule,
  holdMatch,
  setHoldMatch,
  holdRules,
  setHoldRules,
}: VitalRequirementsEditorProps) {
  const numericDefs = vitalDefinitions.filter((d) => d.input_type === 'numeric' && d.is_active);
  const requireSelected = requireVitalsEnabled ? requireVitalIds : [];

  const toggleRequireVital = (id: string) => {
    setRequireVitalIds(requireSelected.includes(id)
      ? requireSelected.filter((x) => x !== id)
      : [...requireSelected, id]);
  };

  const addHoldRow = () => {
    const def = numericDefs[0];
    setHoldRules([...holdRules, { metric: def ? def.code : 'SBP', operator: '<', threshold: 100 }]);
  };

  const removeHoldRow = (idx: number) => {
    setHoldRules(holdRules.filter((_, i) => i !== idx));
  };

  const vitalOption = (d: VitalDefinitionRead) => (
    <option key={d.id} value={d.code}>
      {d.name} ({d.code}{d.unit ? ` · ${d.unit}` : ''})
    </option>
  );

  return (
    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] p-3 space-y-3">
      {/* Require Vitals */}
      <div className="border-t border-white/[0.06] pt-2 space-y-2">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={requireVitalsEnabled}
            onChange={(e) => setRequireVitalsEnabled(e.target.checked)}
            className="rounded border-white/10 bg-[var(--bg-input)] text-blue-600 focus:ring-blue-500 focus:ring-1"
          />
          <label className="text-xs font-semibold text-white cursor-pointer">Require Vitals</label>
          <span className="text-[9px] text-[var(--text-muted)]">
            checked before PRN administration
          </span>
        </div>
        {requireVitalsEnabled && (
          <div className="space-y-2">
            {parsedRequireVitals && parsedRequireVitals.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                <span className="text-[9px] text-blue-300">Lyric suggests:</span>
                {parsedRequireVitals.map((rv, i) => {
                  const def = numericDefs.find((d) => d.code.toLowerCase() === rv.metric.toLowerCase() || d.name.toLowerCase() === rv.metric.toLowerCase());
                  const already = requireSelected.includes(def ? def.id : `suggest-${i}`);
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => def ? toggleRequireVital(def.id) : null}
                      disabled={!def}
                      className={`rounded-lg border px-2 py-1 text-[10px] ${already ? 'border-blue-500 bg-blue-500/10 text-blue-200' : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:border-white/10 cursor-pointer'} ${!def ? 'opacity-50' : ''}`}
                    >
                      {rv.metric} — {rv.indication}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {numericDefs.map((d) => {
                const checked = requireSelected.includes(d.id);
                return (
                  <label key={d.id} className="flex items-start gap-2 cursor-pointer text-[10px]">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleRequireVital(d.id)}
                      className="rounded border-white/20 bg-[var(--bg-input)] text-blue-600 focus:ring-blue-500 focus:ring-1 mt-0.5"
                    />
                    <div>
                      <div className="text-white font-medium">{d.name}</div>
                      <div className="text-[9px] text-[var(--text-muted)]">{d.code}{d.unit ? ` · ${d.unit}` : ''}</div>
                    </div>
                  </label>
                );
              })}
              {numericDefs.length === 0 && (
                <div className="col-span-full text-[9px] text-[var(--text-muted)]">No numeric vital definitions available.</div>
              )}
            </div>
            {requireSelected.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-1">
                <span className="text-[9px] font-semibold text-blue-300">Selected:</span>
                {requireSelected.map((id) => {
                  const d = numericDefs.find((x) => x.id === id);
                  return (
                    <span key={id} className="rounded-lg border border-blue-500/30 bg-blue-500/10 px-2 py-0.5 text-[9px] text-blue-200 flex items-center gap-1">
                      {d?.name || id} <span className="text-blue-300/70">({d?.code || id})</span>
                      <button
                        type="button"
                        onClick={() => toggleRequireVital(id)}
                        className="ml-1 text-[9px] hover:text-blue-400"
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
            <button
              type="button"
              onClick={onManageCustomVitals}
              className="text-[9px] text-indigo-300 underline underline-offset-2 hover:text-indigo-200 cursor-pointer mt-1 block"
            >
              + Manage custom vitals
            </button>
          </div>
        )}
      </div>

      {/* Enforce Vitals Hold Rule */}
      <div className="border-t border-white/[0.06] pt-2 space-y-2">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={enableHoldRule}
            onChange={(e) => setEnableHoldRule(e.target.checked)}
            className="rounded border-white/10 bg-[var(--bg-input)] text-amber-600 focus:ring-amber-500 focus:ring-1"
          />
          <label className="text-xs font-semibold text-white cursor-pointer">Enforce Vitals Hold Rule</label>
          <span className="text-[9px] text-[var(--text-muted)]">hold when any threshold is breached</span>
        </div>
        {enableHoldRule && (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="text-[9px] text-[var(--text-muted)]">Match logic:</span>
              <select
                value={holdMatch}
                onChange={(e) => setHoldMatch(e.target.value as 'any' | 'all')}
                className="rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-[10px] text-white cursor-pointer"
              >
                <option value="any">ANY (hold if any rule breached)</option>
                <option value="all">ALL (hold only if every rule breached)</option>
              </select>
            </div>
            {holdRules.map((rule, idx) => {
              const def = vitalDefinitions.find(
                (d) => d.code.toLowerCase() === rule.metric.toLowerCase()
              );
              return (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-5 gap-2 items-end">
                  <select
                    value={def ? def.code : rule.metric}
                    onChange={(e) => {
                      const next = [...holdRules];
                      next[idx] = { ...next[idx], metric: e.target.value };
                      setHoldRules(next);
                    }}
                    className="rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-[10px] text-white cursor-pointer"
                  >
                    {numericDefs.map(vitalOption)}
                  </select>
                  <select
                    value={rule.operator}
                    onChange={(e) => {
                      const next = [...holdRules];
                      next[idx] = { ...next[idx], operator: e.target.value as '<' | '>' | '<=' | '>=' };
                      setHoldRules(next);
                    }}
                    className="rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-[10px] font-mono text-white cursor-pointer"
                  >
                    <option value="<">&lt;</option>
                    <option value="<=">&lt;=</option>
                    <option value=">">&gt;</option>
                    <option value=">=">&gt;=</option>
                  </select>
                  <input
                    type="number"
                    value={String(rule.threshold ?? '')}
                    onChange={(e) => {
                      const next = [...holdRules];
                      next[idx] = { ...next[idx], threshold: Number(e.target.value) };
                      setHoldRules(next);
                    }}
                    className="rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-[10px] tabular-nums text-white"
                    placeholder="0"
                  />
                  <button
                    type="button"
                    onClick={() => removeHoldRow(idx)}
                    disabled={holdRules.length === 1}
                    className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-200 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                  >
                    ×
                  </button>
                </div>
              );
            })}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={addHoldRow}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-white/[0.05] cursor-pointer"
              >
                <span className="text-[10px]">+</span> Add rule
              </button>
              {holdRules.length > 0 && (
                <span className="text-[9px] text-[var(--text-muted)]">
                  Hold if {holdRules.map((r) => `${vitalLabelForCode(r.metric)} ${r.operator} ${r.threshold}`).join(` ${holdMatch === 'all' ? 'AND' : 'OR'} `)}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={onManageCustomVitals}
              className="text-[9px] text-indigo-300 underline underline-offset-2 hover:text-indigo-200 cursor-pointer"
            >
              Manage custom vitals
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// Custom Vitals Modal — create custom vital definitions + soft-disable
// ============================================================================
interface CustomVitalsModalProps {
  open: boolean;
  onClose: () => void;
  definitions: VitalDefinitionRead[];
  onChange: (next: VitalDefinitionRead[]) => void;
}

function CustomVitalsModal({
  open,
  onClose,
  definitions,
  onChange,
}: CustomVitalsModalProps) {
  const { getApiClientContext, pushToast } = useSymphony();
  const [code, setCode] = useState<string>('');
  const [name, setName] = useState<string>('');
  const [unit, setUnit] = useState<string>('');
  const [inputType, setInputType] = useState<'numeric' | 'boolean' | 'text' | 'select'>('numeric');
  const [rangeLow, setRangeLow] = useState<string>('');
  const [rangeHigh, setRangeHigh] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const ctx = getApiClientContext();

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim() || !name.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await createVitalDefinition(
        {
          code: code.trim(),
          name: name.trim(),
          unit: unit.trim(),
          input_type: inputType,
          normal_range_low: rangeLow ? parseFloat(rangeLow) : undefined,
          normal_range_high: rangeHigh ? parseFloat(rangeHigh) : undefined,
          is_active: true,
        },
        ctx
      );
      if (res.data) {
        onChange([...definitions, res.data]);
        setCode(''); setName(''); setUnit(''); setRangeLow(''); setRangeHigh('');
        pushToast({ title: 'Custom vital created', detail: res.data.name, tone: 'indigo' });
      }
    } catch (err) {
      setError(formatFriendlyApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const toggleActive = async (d: VitalDefinitionRead) => {
    setSubmitting(true);
    try {
      const res = await updateVitalDefinition(d.id, { is_active: !d.is_active }, ctx);
      if (res.data) {
        onChange(definitions.map((x) => (x.id === d.id ? res.data : x)));
      }
    } catch (err) {
      setError(formatFriendlyApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <div className="fixed inset-0" aria-hidden="true" />
      <div className="relative z-10 w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 text-[var(--text-primary)] shadow-2xl">
        <div className="flex items-start justify-between gap-4 mb-3">
          <h3 className="text-sm font-semibold text-white">Custom Vitals</h3>
          <button type="button" onClick={onClose} className="rounded-lg border border-white/10 p-1.5 text-[var(--text-secondary)] hover:text-white"><X className="h-4 w-4" /></button>
        </div>
        <p className="text-[10px] text-[var(--text-muted)] mb-4">
          Create custom vital signs (e.g. 'Oxygen Flow', 'Respiratory Effort'). Custom readings appear in resident Vitals Reports automatically.
        </p>
        {error && <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 mb-3">{error}</div>}
        <form onSubmit={handleCreate} className="space-y-2.5 mb-4 border-b border-white/[0.06] pb-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Code *</label>
              <input type="text" value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. O2FLOW" className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[10px] text-[var(--text-primary)] font-mono focus:border-[var(--accent-primary)] focus:outline-none" required />
            </div>
            <div>
              <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Name *</label>
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Oxygen Flow" className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-[10px] text-white focus:border-indigo-400 focus:outline-none" required />
            </div>
            <div>
              <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Unit</label>
              <input type="text" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="e.g. L/min" className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-[10px] text-white focus:border-indigo-400 focus:outline-none" />
            </div>
            <div>
              <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Input type</label>
              <select value={inputType} onChange={(e) => setInputType(e.target.value as any)} className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-[10px] text-white focus:border-indigo-400 focus:outline-none">
                <option value="numeric">Numeric</option>
                <option value="boolean">Boolean</option>
                <option value="text">Text</option>
                <option value="select">Select</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Normal range low</label>
              <input type="number" value={rangeLow} onChange={(e) => setRangeLow(e.target.value)} placeholder="optional" className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-[10px] text-white tabular-nums focus:border-indigo-400 focus:outline-none" />
            </div>
            <div>
              <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Normal range high</label>
              <input type="number" value={rangeHigh} onChange={(e) => setRangeHigh(e.target.value)} placeholder="optional" className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-[10px] text-white tabular-nums focus:border-indigo-400 focus:outline-none" />
            </div>
          </div>
          <button type="submit" disabled={submitting} className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-[10px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 cursor-pointer">
            <Plus className="h-3 w-3" /> Create custom vital
          </button>
        </form>
        <div className="space-y-1">
          <span className="text-[10px] font-semibold text-[var(--text-secondary)] mb-1">Catalog ({definitions.length})</span>
          {definitions.map((d) => (
            <div key={d.id} className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border border-white/5 bg-white/[0.02] hover:border-white/10">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-medium text-[10px] text-white truncate">{d.name}</span>
                <span className="text-[9px] font-mono text-[var(--text-muted)] truncate">{d.code}{d.unit ? ` · ${d.unit}` : ''}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[9px]">{d.is_active ? 'active' : 'disabled'}</span>
                <button
                  type="button"
                  onClick={() => toggleActive(d)}
                  disabled={submitting}
                  className={`rounded-lg px-2 py-1 text-[9px] ${d.is_active ? 'border-white/10 text-[var(--text-secondary)] hover:text-white' : 'border-rose-500/30 bg-rose-500/10 text-rose-200'}`}
                >
                  {d.is_active ? 'Disable' : 'Enable'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body
  );
}

export interface LinkAndAcceptDrawerProps {
  inbound: InboundPharmacyOrderRead;
  residents: ResidentRead[];
  residentRoomLookup: Map<string, string>;
  facilityId: string;
  actorId?: string | null;
  defaultResidentId?: string;
  onClose: () => void;
  onAdmitResident: () => void;
  onAccepted: (order: MedicationOrderRead) => void;
  onRejected?: () => void;
}

export const LinkAndAcceptDrawer: React.FC<LinkAndAcceptDrawerProps> = ({
  inbound,
  residents,
  residentRoomLookup,
  actorId,
  defaultResidentId,
  onClose,
  onAdmitResident,
  onAccepted,
  onRejected,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const eh = t.emarHub;

  const isUnmatched = inbound.status === 'unmatched' || !inbound.resident_id;
  const isMatched = !isUnmatched;
  const [residentId, setResidentId] = useState<string>((defaultResidentId || inbound.resident_id) ?? '');
  const matchedResident = residents.find((r) => r.id === residentId);
  const matchedResidentRoom = matchedResident ? residentRoomLookup.get(matchedResident.id) : undefined;
  const [residentSearch, setResidentSearch] = useState('');
  const [residentComboboxOpen, setResidentComboboxOpen] = useState(false);
  const [showResidentCombobox, setShowResidentCombobox] = useState(false);
  const residentComboRef = useRef<HTMLDivElement>(null);
  const comboCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const filteredResidents = () => {
    const q = residentSearch.toLowerCase().trim();
    if (!q) return residents;
    return residents.filter(
      (r) =>
        r.first_name.toLowerCase().includes(q) ||
        r.last_name.toLowerCase().includes(q) ||
        r.mrn.toLowerCase().includes(q) ||
        (r.preferred_name && r.preferred_name.toLowerCase().includes(q))
    );
  };
  const [rxNumber, setRxNumber] = useState<string>(inbound.rx_number ?? '');
  const [medicationName, setMedicationName] = useState<string>(inbound.medication_name);
  const [strength, setStrength] = useState<string>(inbound.strength);
  const [dosage, setDosage] = useState<string>(inbound.dosage);
  const [route, setRoute] = useState<string>(inbound.route);
  const [frequency, setFrequency] = useState<string>(inbound.frequency);
  const [schedulesText, setSchedulesText] = useState<string>(
    (inbound.structured_schedules ?? []).join(', ')
  );
  const [slidingScale, setSlidingScale] = useState<SlidingScaleTier[] | null>(
    inbound.sliding_scale ?? null
  );
  const [slidingScaleRanges, setSlidingScaleRangesState] = useState<Array<{
    min_bg?: number;
    max_bg?: number;
    dose_units?: number;
    action?: string;
  }>>(
    inbound.sliding_scale?.length
      ? inbound.sliding_scale.map((t) => ({
          min_bg: t.bg_low,
          max_bg: t.bg_high,
          dose_units: t.dose_units,
          action: '',
        }))
      : []
  );
  const [prescriberName, setPrescriberName] = useState<string>('');
  const [instructions, setInstructions] = useState<string>(inbound.raw_sig);
  const [orderParts, setOrderParts] = useState<OrderPartDraft[]>(() => [
    createEmptyPartDraft(0, {
      part_label: 'Schedule 1 · Routine',
      part_type: inbound.sliding_scale?.length ? 'sliding_scale' : 'scheduled',
      dose: inbound.dosage,
      frequency: inbound.frequency,
      scheduled_times_text: (inbound.structured_schedules ?? []).join(', ') || '08:00',
      part_instructions: inbound.raw_sig,
      start_date: todayIsoDate(),
    }),
  ]);
  const [parsingLyric, setParsingLyric] = useState<boolean>(false);
  const [lyricParseMode, setLyricParseMode] = useState<'ai' | 'fallback' | null>(null);
  // Parsed hold rules (array) + multi-medication flag surfaced by Lyric parsing.
  const [isMultiMedication, setIsMultiMedication] = useState<boolean>(false);
  // Related Medications — link this order to another of the resident's orders
  // (Companion / Co-therapy / Combined Dose). Soft-unlink on uncheck.
  const [relatedMedicationOpen, setRelatedMedicationOpen] = useState<boolean>(false);
  const [selectedRelatedOrderId, setSelectedRelatedOrderId] = useState<string | null>(null);
  const [mRelationshipLabel, setMRelationshipLabel] = useState<RelationshipLabel>('Companion');
  const [mRelationshipNote, setMRelationshipNote] = useState<string>('');
  const [mRelatedLinkId, setMRelatedLinkId] = useState<string | null>(null);
  // Split into Companion Order — staged when Lyric detects multiple drugs so
  // the primary Rx + companion Rx are saved together and auto-linked.
  const [companionStaged, setCompanionStaged] = useState<{
    medicationName: string;
    strength: string;
    dosage: string;
    route: string;
    frequency: string;
    schedules: string[];
    weeklyWeekdays: string[];
    partInstructions: string;
  } | null>(null);
  const [companionConfirm, setCompanionConfirm] = useState<boolean>(false);
  // localKey of the orderPart that was split out as the companion, so it is
  // excluded from the primary order's apiParts on submit.
  const [companionPartLocalKey, setCompanionPartLocalKey] = useState<string | null>(null);
  // Parsed PRN vitals suggestions (Require Vitals) — distinct from hold thresholds.
  const [parsedRequireVitals, setParsedRequireVitals] = useState<
    Array<{metric: string; indication: string}> | null
  >(null);
  // Lyric review attestation: user must verify before submitting a Lyric-drafted order.
  const [lyricReviewed, setLyricReviewed] = useState<boolean>(false);
  const [lyricAssisted, setLyricAssisted] = useState<boolean>(false);
  // Whether the parsed order requires clinician signoff (highlighted in attestation).
  const [requiresClinicianSignoff, setRequiresClinicianSignoff] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isStat, setIsStat] = useState<boolean>(false);
  // Reject Order dialog state
  const [rejectOpen, setRejectOpen] = useState<boolean>(false);
  const [rejectReason, setRejectReason] = useState<string>('');
  const [rejectNote, setRejectNote] = useState<string>('');
  const [rejecting, setRejecting] = useState<boolean>(false);

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectReason) return;
    setRejecting(true);
    try {
      await rejectInboundOrder(inbound.id, rejectReason, getApiClientContext());
      pushToast({
        title: 'Order Rejected',
        detail: `Inbound order moved to Rejected (${rejectReason}).`,
        tone: 'matcha',
      });
      setRejectOpen(false);
      setRejectReason('');
      setRejectNote('');
      onClose();
      onRejected?.();
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err, 'Unable to reject order.'));
    } finally {
      setRejecting(false);
    }
  };

  // RxNorm + openFDA autocomplete state
  const [rxnormResults, setRxnormResults] = useState<Array<{rxcui: string; name: string; tty: string}>>([]);
  const [rxnormSearching, setRxnormSearching] = useState<boolean>(false);
  const [openFDAData, setOpenFDAData] = useState<{
    strength?: string[];
    dosage_form?: string[];
    route?: string[];
    dea_schedule?: string[];
    generic_name?: string[];
    brand_name?: string[];
    ndc?: string;
  } | null>(null);
  const rxnormSearchRef = useRef<number>(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (residentComboboxOpen) {
          setResidentComboboxOpen(false);
          return;
        }
        onClose();
      }
    };
    const onClickOutside = (e: MouseEvent) => {
      if (
        residentComboboxOpen &&
        residentComboRef.current &&
        !residentComboRef.current.contains(e.target as Node)
      ) {
        setResidentComboboxOpen(false);
      }
    };
    if (comboCloseTimer.current) window.clearTimeout(comboCloseTimer.current);
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClickOutside);
      if (comboCloseTimer.current) window.clearTimeout(comboCloseTimer.current);
    };
  }, [onClose, residentComboboxOpen]);

  // Sliding Scale Ranges handlers — LinkAndAcceptDrawer
  const setSlidingScaleRange = (
    idx: number,
    field: 'min_bg' | 'max_bg' | 'dose_units' | 'action',
    value: string
  ) => {
    setSlidingScaleRangesState((prev) => {
      const next = [...prev];
      next[idx] = { ...next[idx], [field]: value === '' ? undefined : value };
      return next;
    });
  };

  const addSlidingScaleRange = () => {
    setSlidingScaleRangesState((prev) => [...prev, {}]);
  };

  const removeSlidingScaleRange = (idx: number) => {
    setSlidingScaleRangesState((prev) => prev.filter((_, i) => i !== idx));
  };

  const [lyricAvatarState, setLyricAvatarState] = useState<LyricAmbientState>('calm');
  // Vital Definitions catalog (Require Vitals + Enforce Vitals Hold Rule)
  const [vitalDefinitions, setVitalDefinitions] = useState<VitalDefinitionRead[]>([]);
  const [customVitalsOpen, setCustomVitalsOpen] = useState<boolean>(false);
  // Require Vitals
  const [requireVitalsEnabled, setRequireVitalsEnabled] = useState<boolean>(false);
  const [requireVitalIds, setRequireVitalIds] = useState<string[]>([]);
  // Enforce Vitals Hold Rule
  const [vitalsHoldRuleEnabled, setVitalsHoldRuleEnabled] = useState<boolean>(false);
  const [vitalsHoldMatch, setVitalsHoldMatch] = useState<'any' | 'all'>('any');
  const [vitalsHoldRules, setVitalsHoldRules] = useState<VitalsHoldRule['rules']>([]);

  useEffect(() => {
    let cancelled = false;
    fetchVitalDefinitions(getApiClientContext())
      .then((res) => { if (!cancelled) setVitalDefinitions(res.data ?? []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [getApiClientContext]);

  const handlePopulateWithLyric = async () => {
    setParsingLyric(true);
    setErrorMsg(null);
    setLyricAvatarState('thinking');
    // Reset parsed-derived state so values from a previous order never leak
    // onto the next order.
    setIsMultiMedication(false);
    setParsedRequireVitals(null);
    setLyricReviewed(false);
    setLyricAssisted(false);
    setRequiresClinicianSignoff(false);
    setVitalsHoldRuleEnabled(false);
    setVitalsHoldRules([]);
    setRequireVitalsEnabled(false);
    setRequireVitalIds([]);
    setVitalsHoldMatch('any');
    setCompanionStaged(null);
    setCompanionConfirm(false);
    setCompanionPartLocalKey(null);
    try {
      const instruction = `${medicationName} ${strength} ${inbound.raw_sig}`.trim();

      // Build live screen context for LLM-aware parsing
      const screenContext = JSON.stringify({
        view: 'LinkAndAcceptDrawer',
        module: 'emar',
        facility_id: inbound.facility_id,
        resident_id: residentId,
        open_modal: 'New Manual Medication Order',
        form: {
          medication_name: medicationName,
          strength,
          dosage,
          route,
          frequency,
          schedules: schedulesText,
          instructions,
          rx_number: rxNumber,
          prescriber_name: prescriberName,
          resident_id: residentId,
        },
        inbound_order: {
          medication_name: inbound.medication_name,
          strength: inbound.strength,
          dosage: inbound.dosage,
          route: inbound.route,
          raw_sig: inbound.raw_sig,
          status: inbound.status,
        },
        order_parts_count: orderParts.length,
        sliding_scale_ranges_count: slidingScaleRanges.length,
      });

      const res = await parseOrder(
        { instruction, use_llm: true, screen_context: screenContext },
        getApiClientContext()
      );
      const parsed = res.data;

      // Always surface provider and fallback reason
      const isGemini = parsed.provider_used === 'google' || parsed.provider_used === 'gemini';
      const isLocalFallback = parsed.provider_used === 'local' || parsed.provider_used === 'local_fallback';
      setLyricParseMode(isLocalFallback ? 'fallback' : 'ai');
      pushToast({
        title: isGemini
          ? 'Lyric · Gemini'
          : isLocalFallback
            ? `Lyric · Regex Fallback${parsed.fallback_reason ? ` (${parsed.fallback_reason})` : ''}`
            : `Lyric · ${parsed.provider_used}`,
        detail: isLocalFallback
          ? parsed.fallback_reason ?? 'Regex fallback used'
          : 'LLM parsed successfully',
        tone: isLocalFallback ? 'amber' : (isGemini ? 'indigo' : 'matcha'),
      });

      const isSlidingScale = parsed.sliding_scale_ranges && parsed.sliding_scale_ranges.length > 0;
      const isBelowThreshold = parsed.hitl_confidence_threshold != null && parsed.hitl_confidence_threshold < 0.85;
      const finalState = (parsed.provider_used === 'local' || isBelowThreshold) ? 'alert' : 'calm';

      // Sequential animated field fill-in (~90ms stagger)
      const applyField = (fn: () => void) => {
        setLyricAvatarState('working');
        fn();
        return new Promise(resolve => setTimeout(resolve, 90));
      };

      if (parsed.medication) {
        await applyField(() => setMedicationName(parsed.medication!));
      }
      if (parsed.strength) {
        await applyField(() => setStrength(formatStrength(parsed.strength!)));
      }
      if (parsed.route) {
        await applyField(() => setRoute(parsed.route!));
      }
      // Never copy strength into dose for sliding-scale orders
      if (!isSlidingScale && parsed.dosage) {
        await applyField(() => setDosage(parsed.dosage!));
      }
      if (parsed.frequency) {
        await applyField(() => setFrequency(parsed.frequency!));
      }
      if (parsed.schedules && parsed.schedules.length > 0) {
        await applyField(() => setSchedulesText(parsed.schedules.join(', ')));
      }
      if (parsed.instructions) {
        await applyField(() => setInstructions(stripLyricPromptWrapper(parsed.instructions)));
      }

      // Sliding scale: flip part_type and add range rows one by one
      if (isSlidingScale && parsed.sliding_scale_ranges) {
        const ranges = parsed.sliding_scale_ranges;
        await applyField(() => {
          setSlidingScaleRangesState(
            ranges.map((r) => ({
              min_bg: r.min_bg,
              max_bg: r.max_bg,
              dose_units: r.dose_units,
              action: r.action,
            }))
          );
        });
        // Flip all parts to sliding_scale
        setOrderParts(orderParts.map(p => ({
          ...p,
          part_type: 'sliding_scale' as const,
          part_label: 'Schedule 1 · Sliding Scale',
        })));
        setSlidingScale(parsed.sliding_scale ?? null);
      } else if (parsed.sliding_scale && parsed.sliding_scale.length > 0) {
        setSlidingScale(parsed.sliding_scale);
      }

      if (parsed.parts && parsed.parts.length > 0) {
        const mappedParts = mapLyricPartsToDrafts(parsed.parts, parsed.dosage ?? dosage);
        setOrderParts(mappedParts);
        // Ensure sliding_scale parts are marked correctly
        if (isSlidingScale) {
          setOrderParts(orderParts.map(p => ({
            ...p,
            part_type: 'sliding_scale' as const,
            part_label: 'Schedule 1 · Sliding Scale',
          })));
        }
        // Surface multi-medication detection
        if (parsed.multi_medication) {
          setIsMultiMedication(true);
          // Auto-pre-fill the companion stage from the second distinct drug's
          // part(s), preserving medication, strength, dosage, route, frequency,
          // weekly_weekdays, schedules and part_instructions (never hardcode
          // daily / 08:00).
          const primaryMed = (parsed.medication || '').trim();
          const companionPart = parsed.parts.find(
            (p) => (p.medication || '').trim() && (p.medication || '').trim() !== primaryMed
          );
          if (companionPart) {
            setCompanionStaged({
              medicationName: companionPart.medication ?? '',
              strength: companionPart.strength ?? '',
              dosage: companionPart.dosage ?? '',
              route: companionPart.route ?? 'PO',
              frequency: companionPart.frequency ?? 'daily',
              schedules: companionPart.schedules ?? [],
              weeklyWeekdays: companionPart.weekly_weekdays ?? [],
              partInstructions: companionPart.part_instructions ?? '',
            });
            const compIdx = parsed.parts.findIndex(
              (p) => (p.medication || '').trim() === (companionPart.medication || '').trim()
            );
            if (compIdx >= 0 && mappedParts[compIdx]) {
              setCompanionPartLocalKey(mappedParts[compIdx].localKey);
            }
          }
          pushToast({
            title: 'Lyric · multiple medications detected',
            detail: 'Each drug was mapped as its own part — split into a companion order before submitting.',
            tone: 'amber',
          });
        }
        // Pre-check Enforce Vitals Hold Rule from parsed hold-rule array
        const rules = parsed.vitals_hold_rules;
        if (rules && rules.length > 0) {
          const first = rules[0];
          if (first.metric) {
            setVitalsHoldRules(rules);
            setVitalsHoldMatch((parsed.hold_match === 'all' ? 'all' : 'any') as 'any' | 'all');
            setVitalsHoldRuleEnabled(true);
          }
        }
        // Pre-check Require Vitals
        const requireVitals = parsed.require_vitals;
        if (requireVitals && requireVitals.length > 0) {
          setParsedRequireVitals(requireVitals);
          // Auto-preselect catalog definitions matching Lyric's suggestions (e.g. Temp, Pain)
          const preset = requireVitals
            .map((rv) =>
              vitalDefinitions.find(
                (d) => d.code.toLowerCase() === rv.metric.toLowerCase() || d.name.toLowerCase() === rv.metric.toLowerCase()
              )?.id
            )
            .filter((id): id is string => Boolean(id));
          if (preset.length > 0) {
            setRequireVitalsEnabled(true);
            setRequireVitalIds(preset);
          }
        }
        // Flag the order as Lyric-assisted
        if (parsed.provider_used !== undefined && parsed.provider_used !== null) {
          setLyricAssisted(true);
        }
        if (parsed.requires_clinician_signoff) {
          setRequiresClinicianSignoff(true);
        }
      }

      setLyricAvatarState(finalState);

      if (parsed.fallback_reason) {
        pushToast({
          title: eh.lyricFallbackToast ?? 'Lyric used regex fallback',
          detail: parsed.fallback_reason,
          tone: 'amber',
        });
      } else {
        pushToast({
          title: eh.lyricPopulatedToast,
          detail:
            parsed.parts && parsed.parts.length > 1
              ? eh.lyricPartsPopulatedDetail.replace('{n}', String(parsed.parts.length))
              : eh.lyricPopulatedDetail,
          tone: 'indigo',
        });
      }
    } catch (err) {
      setLyricAvatarState('alert');
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setParsingLyric(false);
      if (lyricAvatarState !== 'alert') {
        setLyricAvatarState('calm');
      }
    }
  };

  // ---------------------------------------------------------------------------
  // RxNorm + openFDA autocomplete for medication name
  // ---------------------------------------------------------------------------

  const handleMedicationNameChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const val = e.target.value;
      setMedicationName(val);
      setOpenFDAData(null);
      setRxnormResults([]);

      const searchId = ++rxnormSearchRef.current;
      if (!val.trim()) return;

      setRxnormSearching(true);
      setTimeout(async () => {
        if (rxnormSearchRef.current !== searchId) return;
        try {
          const ctx = getApiClientContext();
          const res = await fetch(
            `${ctx.baseUrl}/api/v1/medication-library/rxnorm/search?q=${encodeURIComponent(val)}&limit=8`,
            {
              headers: {
                Authorization: `Bearer ${ctx.authToken}`,
                'Content-Type': 'application/json',
              },
            }
          );
          if (res.ok) {
            const data = await res.json();
            if (rxnormSearchRef.current === searchId) {
              setRxnormResults(
                (data.results || []).map((r: any) => ({
                  rxcui: r.rxcui,
                  name: r.name || r.synonym || '',
                  tty: r.tty,
                }))
              );
            }
          }
        } catch {
          // Silent — autocomplete is best-effort
        } finally {
          if (rxnormSearchRef.current === searchId) setRxnormSearching(false);
        }
      }, 250);
    },
    [getApiClientContext]
  );

  const handleSelectRxNormDrug = useCallback(
    async (_rxcui: string, name: string) => {
      setMedicationName(name);
      setRxnormResults([]);
      setRxnormSearching(true);
      try {
        const ctx = getApiClientContext();
        // Fetch openFDA data for this drug name
        const fdaRes = await fetch(
          `${ctx.baseUrl}/api/v1/medication-library/openfda/search?q=${encodeURIComponent(name)}&limit=5`,
          {
            headers: {
              Authorization: `Bearer ${ctx.authToken}`,
              'Content-Type': 'application/json',
            },
          }
        );
        if (fdaRes.ok) {
          const fdaData = await fdaRes.json();
          const results = fdaData.results || [];
          if (results.length > 0) {
            const first = results[0];
            setOpenFDAData({
              strength: first.strength || [],
              dosage_form: first.dosage_form || [],
              route: first.route || [],
              dea_schedule: first.dea_schedule || [],
              generic_name: first.generic_name || [],
              brand_name: first.brand_name || [],
              ndc: first.ndc_normalized || first.ndc || null,
            });
            // Auto-populate first available values
            if (first.strength?.[0]) setStrength(first.strength[0]);
            if (first.dosage_form?.[0]) setDosage(first.dosage_form[0]);
            if (first.route?.[0]) setRoute(first.route[0]);
          }
        }
      } catch {
        // Silent — best-effort
      } finally {
        setRxnormSearching(false);
      }
    },
    [getApiClientContext]
  );

  const [mismatchAcknowledged, setMismatchAcknowledged] = useState(false);

  const selectedResidentObj = useMemo(
    () => residents.find((r) => r.id === residentId) ?? matchedResident ?? null,
    [residents, residentId, matchedResident]
  );

  const patientNameMismatch = useMemo(() => {
    if (!selectedResidentObj) return false;
    const raw = (inbound.patient_name_raw || '').trim().toLowerCase();
    if (!raw) return Boolean(inbound.match_conflict);
    const tokens = new Set(raw.match(/[a-z]+/g) ?? []);
    const last = (selectedResidentObj.last_name || '').trim().toLowerCase();
    const first = (selectedResidentObj.first_name || '').trim().toLowerCase();
    const pref = (selectedResidentObj.preferred_name || '').trim().toLowerCase();
    const lastMatches = Boolean(last && tokens.has(last));
    const firstOrPrefMatches = Boolean((first && tokens.has(first)) || (pref && tokens.has(pref)));
    return Boolean(inbound.match_conflict) || !(lastMatches || firstOrPrefMatches);
  }, [inbound.patient_name_raw, inbound.match_conflict, selectedResidentObj]);

  useEffect(() => {
    setMismatchAcknowledged(false);
  }, [residentId, inbound.id]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!residentId) {
      setErrorMsg(eh.selectResidentRequiredError);
      return;
    }

    if (patientNameMismatch && !mismatchAcknowledged) {
      setErrorMsg(
        'Patient Name Mismatch detected — confirm the right resident by checking the acknowledgment box or click Change to select the correct resident.'
      );
      return;
    }

    // Split into Companion Order: when Lyric detects multiple drugs, require
    // an explicit companion staging before submitting instead of a hard block.
    if (isMultiMedication && !companionConfirm) {
      setErrorMsg(
        'Multiple medications detected — stage the companion drug in the Split into Companion Order panel below, then confirm before creating both orders.'
      );
      return;
    }

    // Lyric review attestation: require explicit verification before submitting
    // a Lyric-drafted order.
    if (lyricAssisted && !lyricReviewed) {
      setErrorMsg(
        'Please verify the order against the source Rx by checking the attestation box above before creating the active order.'
      );
      return;
    }

    let vitalsHoldRule: VitalsHoldRule | null = null;
    if (vitalsHoldRuleEnabled && vitalsHoldRules.length > 0) {
      vitalsHoldRule = { match: vitalsHoldMatch, rules: vitalsHoldRules };
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const apiParts = draftsToApiParts(
        orderParts.filter((p) => p.localKey !== companionPartLocalKey),
        dosage,
        instructions || inbound.raw_sig
      );
      const primaryPart = apiParts[0];
      const res = await linkAndAcceptInboundOrder(
        inbound.id,
        {
          resident_id: residentId,
          linked_by: resolveValidUuid(actorId),
          rx_number: rxNumber.trim() || null,
          medication_name: medicationName.trim() || inbound.medication_name,
          strength: strength.trim() || inbound.strength,
          dosage: dosage.trim() || primaryPart?.dose || inbound.dosage,
          route: route.trim() || inbound.route,
          frequency: frequency.trim() || primaryPart?.frequency || inbound.frequency,
          schedules: primaryPart?.scheduled_times?.length
            ? primaryPart.scheduled_times
            : parseScheduleList(schedulesText),
          sliding_scale: slidingScale,
          is_controlled: inbound.is_controlled,
          is_stat: isStat,
          dea_schedule: inbound.dea_schedule ?? null,
          instructions: instructions.trim() || inbound.raw_sig,
          prescriber_name: prescriberName.trim() || null,
          vitals_hold_rule: vitalsHoldRule,
          lyric_assisted: lyricAssisted,
          required_vital_ids: requireVitalsEnabled ? requireVitalIds : [],
          parts: apiParts,
        },
        getApiClientContext()
      );
      onAccepted(res.data);
      // Split into Companion Order: create the companion Rx, then auto-link.
      if (companionStaged && companionConfirm) {
        try {
          const compRes = await createEmarOrder(
            {
              resident_id: residentId,
              order_source: 'manual_entry',
              medication_name: companionStaged.medicationName.trim(),
              strength: companionStaged.strength.trim(),
              dosage: companionStaged.dosage.trim(),
              route: companionStaged.route.trim() || 'PO',
              frequency: companionStaged.frequency.trim() || 'daily',
              order_type: 'scheduled',
              schedules: companionStaged.schedules.length > 0 ? companionStaged.schedules : ['08:00'],
              parts: [
                {
                  part_number: 1,
                  tq1_sequence: 1,
                  part_label: 'Schedule 1 · Routine',
                  part_type: 'scheduled',
                  dose: companionStaged.dosage.trim(),
                  frequency: companionStaged.frequency.trim() || 'daily',
                  scheduled_times: companionStaged.schedules.length > 0 ? companionStaged.schedules : ['08:00'],
                  part_instructions: companionStaged.partInstructions.trim() || 'Companion order — see related medication note.',
                  start_date: todayIsoDate(),
                  end_date: null,
                  status: 'active',
                },
              ],
              lyric_assisted: lyricAssisted,
            },
            getApiClientContext()
          );
          if (compRes.data) {
            const linkRes = await createRelatedMedication(
              {
                resident_id: residentId,
                primary_order_id: res.data.id,
                related_order_id: compRes.data.id,
                relationship_label: mRelationshipLabel,
                relationship_note: mRelationshipNote.trim() || null,
              },
              getApiClientContext()
            );
            setMRelatedLinkId(linkRes.data?.id ?? null);
            pushToast({
              title: 'Companion order created',
              detail: `${companionStaged.medicationName} linked as ${mRelationshipLabel}`,
              tone: 'indigo',
            });
          }
        } catch (err) {
          setErrorMsg(formatFriendlyApiError(err));
        }
      } else if (selectedRelatedOrderId) {
        createRelatedMedication(
          {
            resident_id: residentId,
            primary_order_id: res.data.id,
            related_order_id: selectedRelatedOrderId,
            relationship_label: mRelationshipLabel,
            relationship_note: mRelationshipNote.trim() || null,
          },
          getApiClientContext()
        )
          .then((linkRes) => {
            setMRelatedLinkId(linkRes.data?.id ?? null);
            pushToast({
              title: 'Related order linked',
              detail: `${mRelationshipLabel} link created`,
              tone: 'indigo',
            });
          })
          .catch((err) => {
            setErrorMsg(formatFriendlyApiError(err));
          });
      }
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const formatResidentOptionLabel = (r: ResidentRead): string => {
    const preferred =
      r.preferred_name &&
      r.preferred_name.trim() &&
      r.preferred_name.trim().toLowerCase() !== r.first_name.trim().toLowerCase()
        ? `"${r.preferred_name.trim()}"`
        : '';
    const room = residentRoomLookup.get(r.id);
    return `${preferred}${preferred ? ' ' : ''}${r.first_name} ${r.last_name} · ${r.mrn}${room ? ` · ${room}` : ''}`;
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <>
    <LyricErrorBoundary
      fallback={
        <div className="fixed inset-0 z-[100] flex justify-end bg-black/60 backdrop-blur-sm">
          <div className="fixed inset-0" aria-hidden="true" />
          <aside
            role="dialog"
            aria-modal="true"
            className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl"
          >
            <div className="flex flex-col items-center justify-center p-6 rounded-xl border border-rose-500/30 bg-rose-500/10">
              <div className="text-rose-400 text-xs font-semibold mb-1">
                Review drawer encountered an error
              </div>
              <div className="text-[10px] text-rose-200/90 text-center max-w-xs">
                Unable to render order review form. Please try closing and reopening the drawer.
              </div>
              <button
                type="button"
                onClick={onClose}
                className="mt-4 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:text-white cursor-pointer"
              >
                Close
              </button>
            </div>
          </aside>
        </div>
      }
    >
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
        <div className="fixed inset-0" aria-hidden="true" />
        <div
          role="dialog"
          aria-modal="true"
          className="relative z-10 w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl"
        >
          <form
            onSubmit={(e) => void handleSubmit(e)}
            id="review-approve-form"
            className="flex flex-col min-h-0 flex-1 overflow-hidden w-full"
          >
            <div className="flex items-start justify-between gap-4 border-b border-white/10 px-6 py-5 shrink-0">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-200">
                {inbound.pharmacy_source}
              </span>
              <span className="text-xs text-[var(--text-secondary)]">
                {inbound.patient_name_raw}
              </span>
            </div>
            <h3 className="text-base font-semibold text-white">
              {isUnmatched ? eh.linkReviewDrawerTitle : eh.reviewApproveDrawerTitle}
            </h3>
            <p className="text-xs text-[var(--text-secondary)]">
              {inbound.medication_name} {inbound.strength} · {inbound.dosage} · {inbound.route}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-[var(--text-secondary)] hover:text-white cursor-pointer"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {errorMsg && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}

          {/* Resident Selection + Quick Admit Resident Link */}
          <div className="rounded-2xl border border-indigo-400/25 bg-indigo-500/[0.06] p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-indigo-200 flex items-center gap-1.5">
                <Link2 className="h-3.5 w-3.5" />
                {eh.selectResidentLabel}
              </label>
              {(isUnmatched || !matchedResident || showResidentCombobox) && (
                <button
                  type="button"
                  onClick={onAdmitResident}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/20 hover:border-emerald-400/60 transition cursor-pointer"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <div className="flex flex-col leading-none text-left">
                    <span>Admit (A01)</span>
                    <span className="text-[9px] opacity-80">{eh.newAdmissionSubtitle}</span>
                  </div>
                </button>
              )}
            </div>
            {/* Searchable Resident Combobox */}
            {isMatched && matchedResident && !showResidentCombobox ? (
              <div className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2">
                <ResidentAvatar
                  residentId={matchedResident!.id}
                  name={`${matchedResident.first_name} ${matchedResident.last_name}`}
                  hasPhoto={Boolean(matchedResident.has_photo)}
                  size="md"
                />
                <div className="min-w-0 text-xs">
                  <div className="font-semibold text-[var(--text-primary)] truncate">
                    {formatResidentOptionLabel(matchedResident!)}
                  </div>
                  <div className="text-[10.5px] text-[var(--text-muted)]">
                    MRN: {matchedResident.mrn}{
                      matchedResidentRoom ? ` · Room ${matchedResidentRoom}` : ''
                    }
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowResidentCombobox(true);
                    setResidentComboboxOpen(true);
                  }}
                  className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[10.5px] text-[var(--text-secondary)] hover:text-white cursor-pointer"
                >
                  Change
                </button>
              </div>
            ) : (
              <>
                <div className="relative w-full" ref={residentComboRef}>
                  <input
                    required
                    value={residentSearch}
                    onChange={(e) => {
                      setResidentSearch(e.target.value);
                      setResidentComboboxOpen(true);
                    }}
                    onFocus={() => setResidentComboboxOpen(true)}
                    onClick={() => setResidentComboboxOpen(true)}
                    onBlur={() => {
                      comboCloseTimer.current = window.setTimeout(() => {
                        setResidentComboboxOpen(false);
                      }, 120);
                    }}
                    placeholder={eh.chooseResidentOption}
                    className="w-full rounded-xl border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
                  />
                  {residentComboboxOpen && (
                    <div
                      className="absolute z-[60] w-full mt-1 rounded-xl border border-white/20 bg-[var(--bg-input)] shadow-2xl max-h-48 overflow-y-auto"
                    >
                      {filteredResidents().map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (comboCloseTimer.current) window.clearTimeout(comboCloseTimer.current);
                            setResidentId(r.id);
                            setResidentSearch(formatResidentOptionLabel(r));
                            setResidentComboboxOpen(false);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          className="w-full text-left px-3 py-2 text-xs text-white hover:bg-white/[0.05] border-b border-white/5 last:border-b-0"
                        >
                          {formatResidentOptionLabel(r)}
                        </button>
                      ))}
                      {filteredResidents().length === 0 && (
                        <div className="px-3 py-2 text-xs text-[var(--text-muted)]">
                          No matching residents
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {(() => {
                  const current = residents.find((r) => r.id === residentId);
                  if (!current) return null;
                  return (
                    <div className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2">
                      <ResidentAvatar
                        residentId={current.id}
                        name={`${current.first_name} ${current.last_name}`}
                        hasPhoto={Boolean(current.has_photo)}
                        size="md"
                      />
                      <div className="min-w-0 text-xs">
                        <div className="font-semibold text-[var(--text-primary)] truncate">
                          {formatResidentOptionLabel(current)}
                        </div>
                        <div className="text-[10.5px] text-indigo-200/80">
                          {t.medPass.rightResidentCheck}
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </>
            )}
            <p className="text-[11px] leading-relaxed text-indigo-200/80">
              {isMatched && matchedResident && !showResidentCombobox
                ? `Linked to ${inbound.pharmacy_source} — future orders attach automatically.`
                : eh.pid3PermanentLinkNote.replace('{source}', inbound.pharmacy_source)}
            </p>

            {patientNameMismatch && selectedResidentObj && (
              <div className="rounded-xl border border-rose-500/50 bg-rose-500/15 p-3.5 space-y-2 text-xs text-rose-100">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-semibold text-rose-200">
                      Patient Name Mismatch — Two-Identifier Safety Check
                    </div>
                    <p className="text-[11px] text-rose-100/90">
                      Inbound pharmacy order is for{' '}
                      <strong className="text-white">&ldquo;{inbound.patient_name_raw}&rdquo;</strong>,
                      which does not match selected resident{' '}
                      <strong className="text-white">
                        {selectedResidentObj.first_name} {selectedResidentObj.last_name}
                        {selectedResidentObj.preferred_name
                          ? ` ("${selectedResidentObj.preferred_name}")`
                          : ''}
                      </strong>
                      . Verify identity before approving onto MAR.
                    </p>
                    {inbound.match_conflict && (
                      <p className="text-[10.5px] font-mono text-rose-200/90">
                        {inbound.match_conflict}
                      </p>
                    )}
                  </div>
                </div>
                <label className="flex items-center gap-2 pt-1 text-[11px] font-semibold text-rose-100 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mismatchAcknowledged}
                    onChange={(e) => setMismatchAcknowledged(e.target.checked)}
                    className="h-4 w-4 accent-rose-500"
                  />
                  <span>
                    I have verified two patient identifiers and confirm this order belongs to{' '}
                    {selectedResidentObj.first_name} {selectedResidentObj.last_name}.
                  </span>
                </label>
              </div>
            )}
          </div>

          {/* Pharmacy Directions + Populate with Lyric */}
          <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 space-y-2.5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <LyricAvatar
                  state={lyricAvatarState}
                  size={40}
                />
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  {eh.rawSigLabel}
                </span>
              </div>
              <button
                type="button"
                disabled={parsingLyric}
                onClick={() => void handlePopulateWithLyric()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 transition cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {parsingLyric ? eh.lyricParsingBtn : eh.populateWithLyricBtn}
              </button>
            </div>
            <p className="text-xs text-white leading-relaxed">{inbound.raw_sig}</p>
            {inbound.ndc && (
              <div className="text-[10.5px] font-mono text-[var(--text-muted)]">
                NDC: {inbound.ndc}
              </div>
            )}
            {lyricParseMode && (
              <div className="flex items-center gap-1.5 px-3 py-1.5">
                {lyricParseMode === 'ai' ? (
                  <span className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/35 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-200">
                    <Sparkles className="h-3 w-3" /> AI Parsed
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                    <Zap className="h-3 w-3" /> Basic Fallback
                  </span>
                )}
                <span className="text-[9px] text-[var(--text-muted)]">
                  {lyricParseMode === 'ai' ? 'LLM provider extracted structured fields' : 'Regex fallback used — configure LYRIC_PROVIDER for AI parsing'}
                </span>
              </div>
            )}
          </div>

          {/* Parent Prescription Fields */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldMedName}
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  value={medicationName}
                  onChange={handleMedicationNameChange}
                  placeholder="e.g. Lisinopril, Tramadol"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
                {rxnormSearching && (
                  <div className="absolute right-3 top-3 h-4 w-4 animate-spin rounded-full border-2 border-indigo-400/50 border-t-transparent" />
                )}
                {rxnormResults.length > 0 && (
                  <div className="absolute z-20 w-full mt-1 rounded-xl border border-white/10 bg-[var(--bg-input)] shadow-xl max-h-48 overflow-y-auto">
                    {rxnormResults.map((r) => (
                      <div
                        key={r.rxcui}
                        onClick={() => void handleSelectRxNormDrug(r.rxcui, r.name)}
                        className="px-3 py-2 text-xs text-white hover:bg-indigo-500/20 cursor-pointer border-b border-white/5 last:border-b-0"
                      >
                        <div className="font-semibold">{r.name}</div>
                        <div className="text-[9px] text-[var(--text-muted)]">RxNorm {r.rxcui} · {r.tty}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {openFDAData && (
                <div className="mt-2 rounded-xl border border-indigo-400/25 bg-indigo-500/[0.04] px-3 py-2 space-y-1.5">
                  <div className="flex items-center gap-2 text-[10px] text-indigo-200/80">
                    <span className="font-semibold">openFDA:</span>
                    <span>
                      {(openFDAData.generic_name?.[0] || openFDAData.brand_name?.[0]) ||
                        'Drug found'}
                    </span>
                    {openFDAData.dea_schedule?.[0] && (
                      <span className="ml-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[9px] text-rose-200">
                        DEA {openFDAData.dea_schedule[0]}
                      </span>
                    )}
                  </div>
                  <div className="text-[9px] text-[var(--text-muted)]">
                    NDC: {openFDAData.ndc || '—'}
                  </div>
                </div>
              )}
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldStrength}
              </label>
              {openFDAData?.strength?.length ? (
                <select
                  value={strength}
                  onChange={(e) => setStrength(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                >
                  {openFDAData.strength.map((s, i) => (
                    <option key={i} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  required
                  value={strength}
                  onChange={(e) => setStrength(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              )}
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldRoute}
              </label>
              {openFDAData?.route?.length ? (
                <select
                  value={route}
                  onChange={(e) => setRoute(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                >
                  {openFDAData.route.map((r, i) => (
                    <option key={i} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  required
                  value={route}
                  onChange={(e) => setRoute(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              )}
            </div>


            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldRxNumber}
              </label>
              <input
                type="text"
                value={rxNumber}
                onChange={(e) => setRxNumber(e.target.value)}
                placeholder="RX-440812"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldPrescriber}
              </label>
              <input
                type="text"
                value={prescriberName}
                onChange={(e) => setPrescriberName(e.target.value)}
                placeholder="Dr. Robert Chen, MD"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
              {eh.fieldInstructions}
            </label>
            <textarea
              rows={2}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none resize-none"
            />
          </div>

{/* Unlimited Multi-Part Schedule / Titration Builder */}
          <MultiPartTq1Builder parts={orderParts} onChange={setOrderParts} />

          {/* Sliding Scale Ranges Table — shown when any part is sliding_scale */}
          {orderParts.some((p) => p.part_type === 'sliding_scale') && (
            <div className="col-span-full">
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                Sliding Scale Ranges
              </label>
              <div className="rounded-xl border border-white/10 bg-[var(--bg-input)] overflow-hidden">
                <table className="w-full text-[10px]">
                  <thead>
                    <tr className="border-b border-white/10 bg-[var(--bg-input)]/50">
                      <th className="px-3 py-2 text-left font-semibold text-[var(--text-secondary)]">
                        Min BG
                      </th>
                      <th className="px-3 py-2 text-left font-semibold text-[var(--text-secondary)]">
                        Max BG
                      </th>
                      <th className="px-3 py-2 text-left font-semibold text-[var(--text-secondary)]">
                        Dose (units)
                      </th>
                      <th className="px-3 py-2 text-left font-semibold text-[var(--text-secondary)]">
                        Action / Notes
                      </th>
                      <th className="px-3 py-2 text-left font-semibold text-[var(--text-secondary)]">
                        &nbsp;
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {slidingScaleRanges.map((range, idx) => (
                      <tr key={idx} className="border-b border-white/[0.05]">
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min="0"
                            value={range.min_bg ?? ''}
                            onChange={(e) =>
                              setSlidingScaleRange(idx, 'min_bg', e.target.value)}
                            placeholder="e.g. 151"
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min="0"
                            value={range.max_bg ?? ''}
                            onChange={(e) =>
                              setSlidingScaleRange(idx, 'max_bg', e.target.value)}
                            placeholder="e.g. 200"
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            min="0"
                            value={range.dose_units ?? ''}
                            onChange={(e) =>
                              setSlidingScaleRange(idx, 'dose_units', e.target.value)}
                            placeholder="e.g. 2"
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="text"
                            value={range.action ?? ''}
                            onChange={(e) =>
                              setSlidingScaleRange(idx, 'action', e.target.value)}
                            placeholder="e.g. call MD"
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                          />
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => removeSlidingScaleRange(idx)}
                            className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-xs text-rose-200 hover:bg-rose-500/20 cursor-pointer"
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    ))}
                    {slidingScaleRanges.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-3 py-4 text-center text-[var(--text-muted)] text-[10px]">
                          No ranges defined. Add a range below.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={addSlidingScaleRange}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[var(--bg-input)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/[0.05] cursor-pointer"
                >
                  <span className="text-[10px]">+</span> Add Range
                </button>
                <p className="ml-auto text-[9px] text-[var(--text-muted)]">
                  e.g., BG 151-200 → 2 units, BG 201-250 → 4 units
                </p>
              </div>
            </div>
          )}


          

          {/* Collapsed Technical / HL7 Details */}
          <details className="rounded-xl border border-white/[0.07] bg-white/[0.015] px-3.5 py-2.5 text-[11px] text-[var(--text-muted)]">
            <summary className="flex items-center gap-1.5 cursor-pointer select-none font-medium text-[var(--text-secondary)] hover:text-white">
              <ChevronDown className="h-3.5 w-3.5" />
              {eh.technicalDetailsToggle}
            </summary>
            <div className="mt-2 space-y-1 font-mono text-[10.5px] break-all">
              <div>Pharmacy Source: {inbound.pharmacy_source}</div>
              <div>HL7 Message Type: {inbound.hl7_message_type}</div>
              <div>PID-3 (External Patient ID): {inbound.external_patient_id}</div>
              <div>External Order ID: {inbound.external_order_id}</div>
              {inbound.raw_hl7_payload && (
                <div className="pt-1 text-[10px] opacity-80">{inbound.raw_hl7_payload}</div>
              )}
            </div>
          </details>

          {/* Lyric review attestation — inline banner + required checkbox when
              the order was drafted by Lyric. Reset on re-parse. */}
          {lyricAssisted && (
            <div className="rounded-lg border border-indigo-400/35 bg-indigo-500/[0.08] p-3 space-y-2">
              <div className="flex items-start gap-2">
                <Sparkles className="h-4 w-4 shrink-0 text-indigo-400 mt-0.5" />
                <div className="text-[10px]">
                  <div className="font-semibold text-indigo-200 mb-0.5">
                    Drafted by Lyric — verify against source Rx
                  </div>
                  <div className="text-indigo-100/90 leading-snug">
                    Confirm the medication, dose, schedule, hold parameters, and
                    instructions match the source prescription before creating the
                    active order.
                    {requiresClinicianSignoff && (
                      <>
                        <br />
                        <span className="text-[9px] text-rose-400 font-medium mt-0.5 block">
                          Clinician signoff required for this order.
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>
              <label className="flex items-start gap-2 cursor-pointer text-[10px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={lyricReviewed}
                  onChange={(e) => setLyricReviewed(e.target.checked)}
                  className="rounded border-white/20 bg-[var(--bg-input)] mt-0.5"
                />
                <span>
                  I have verified the medication, dose, schedule, hold parameters,
                  and instructions against the source Rx.
                </span>
              </label>
              {!lyricReviewed && (
                <div className="text-[9px] text-rose-400 mt-1">
                  Verification required before submitting a Lyric-drafted order.
                </div>
              )}
            </div>
          )}


            {/* Related Medications — link this order to another of the resident's Rx orders */}
            <div className="flex items-center gap-2 px-3 py-2">
              <input
                type="checkbox"
                checked={relatedMedicationOpen}
                onChange={(e) => {
                  setRelatedMedicationOpen(e.target.checked);
                  if (!e.target.checked && mRelatedLinkId) {
                    softUnlinkRelatedMedication(mRelatedLinkId, getApiClientContext())
                      .then(() => setMRelatedLinkId(null))
                      .catch(() => {});
                  }
                }}
                className="rounded border-white/10 bg-[var(--bg-input)] text-indigo-600 focus:ring-indigo-500 focus:ring-1"
              />
              <label className="text-[11px] font-semibold text-white cursor-pointer select-none">
                Link related medication
              </label>
              <span className="text-[9px] text-[var(--text-muted)]">
                Companion / co-therapy / combined dose
              </span>
            </div>
            {relatedMedicationOpen && residentId && (
              <RelatedMedicationPicker
                residentId={residentId}
                facilityId={inbound.facility_id}
                excludeOrderId={null}
                selectedOrderId={selectedRelatedOrderId}
                relationshipLabel={mRelationshipLabel}
                relationshipNote={mRelationshipNote}
                onSelect={setSelectedRelatedOrderId}
                onLabelChange={setMRelationshipLabel}
                onNoteChange={setMRelationshipNote}
              />
            )}

            {/* Split into Companion Order — multiple medications detected by Lyric */}
            {isMultiMedication && (
              <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-2">
                <div className="flex items-start gap-2">
                  <div className="text-[10px]">
                    <div className="font-semibold text-amber-200 mb-0.5">Split into Companion Order</div>
                    <div className="text-amber-100/90 leading-snug text-[10px]">
                      Lyric detected multiple medications. Primary:
                      <span className="font-semibold">{medicationName} {strength}</span>. Stage the companion drug below; both orders are created together and automatically linked as Related.
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                  <div className="col-span-2">
                    <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Companion medication name</label>
                    <input
                      type="text"
                      value={companionStaged?.medicationName ?? ''}
                      onChange={(e) =>
                        setCompanionStaged({
                          ...(companionStaged ?? emptyCompanionDraft()),
                          medicationName: e.target.value,
                        })}
                      placeholder="e.g. Oxycodone IR"
                      className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Strength</label>
                    <input
                      type="text"
                      value={companionStaged?.strength ?? ''}
                      onChange={(e) =>
                        setCompanionStaged({
                          ...(companionStaged ?? emptyCompanionDraft()),
                          strength: e.target.value,
                        })}
                      placeholder="e.g. 5 mg"
                      className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Dosage</label>
                    <input
                      type="text"
                      value={companionStaged?.dosage ?? ''}
                      onChange={(e) =>
                        setCompanionStaged({
                          ...(companionStaged ?? emptyCompanionDraft()),
                          dosage: e.target.value,
                        })}
                      placeholder="e.g. 1 tablet"
                      className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Route</label>
                    <input
                      type="text"
                      value={companionStaged?.route ?? 'PO'}
                      onChange={(e) =>
                        setCompanionStaged({
                          ...(companionStaged ?? emptyCompanionDraft()),
                          route: e.target.value,
                        })}
                      className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-white focus:border-indigo-400 focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Frequency</label>
                  <input
                    type="text"
                    value={companionStaged?.frequency ?? 'daily'}
                    onChange={(e) =>
                      setCompanionStaged({
                        ...(companionStaged ?? emptyCompanionDraft()),
                        frequency: e.target.value,
                      })}
                    className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs font-medium text-white cursor-pointer mt-1">
                  <input
                    type="checkbox"
                    checked={companionConfirm}
                    onChange={(e) => {
                      setCompanionConfirm(e.target.checked);
                      if (e.target.checked) {
                        setCompanionStaged(companionStaged ?? emptyCompanionDraft());
                      } else {
                        setCompanionStaged(null);
                      }
                    }}
                    className="rounded border-white/10 bg-[var(--bg-input)] text-indigo-600 focus:ring-indigo-500 focus:ring-1"
                  />
                  Create companion order and link as <span className="font-semibold">{mRelationshipLabel}</span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Relationship</label>
                    <select
                      value={mRelationshipLabel}
                      onChange={(e) => setMRelationshipLabel(e.target.value as RelationshipLabel)}
                      className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-[10px] text-white cursor-pointer"
                    >
                      {RELATIONSHIP_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">Note</label>
                    <input
                      type="text"
                      value={mRelationshipNote}
                      onChange={(e) => setMRelationshipNote(e.target.value)}
                      placeholder="e.g. = 5 mg total"
                      className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-[10px] text-white"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Vital Requirements — Require Vitals + Enforce Vitals Hold Rule (catalog-driven) */}
            <VitalRequirementsEditor
              vitalDefinitions={vitalDefinitions}
              onManageCustomVitals={() => setCustomVitalsOpen(true)}
              requireVitalsEnabled={requireVitalsEnabled}
              setRequireVitalsEnabled={setRequireVitalsEnabled}
              requireVitalIds={requireVitalIds}
              setRequireVitalIds={setRequireVitalIds}
              parsedRequireVitals={parsedRequireVitals}
              enableHoldRule={vitalsHoldRuleEnabled}
              setEnableHoldRule={setVitalsHoldRuleEnabled}
              holdMatch={vitalsHoldMatch}
              setHoldMatch={setVitalsHoldMatch}
              holdRules={vitalsHoldRules}
              setHoldRules={setVitalsHoldRules}
            />

            {/* STAT Order Toggle */}
            <div className="flex items-center gap-2 px-3 py-2">
              <input
                type="checkbox"
                checked={isStat}
                onChange={(e) => setIsStat(e.target.checked)}
                className="rounded border-white/10 bg-[var(--bg-input)] text-indigo-600 focus:ring-indigo-500 focus:ring-1"
              />
              <label className="text-[11px] font-semibold text-white cursor-pointer select-none">
                STAT — urgent dose
              </label>
              <span className="text-[9px] text-[var(--text-muted)]">
                Stands out on MAR grid and admin record
              </span>
            </div>
          </div>
          <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-6 py-4 shrink-0 flex items-center justify-end gap-2">
            {(inbound.status === 'unmatched' || inbound.status === 'pending_review') && (
              <button
                type="button"
                onClick={() => setRejectOpen(true)}
                disabled={submitting}
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-xs font-medium text-rose-200 hover:bg-rose-500/20 hover:text-rose-100 transition cursor-pointer disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" />
                Reject Order
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              {eh.cancelBtn}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {submitting
                ? eh.acceptingBtn
                : isUnmatched
                  ? eh.linkAndPromoteBtn
                  : eh.approveToMarBtn}
            </button>
          </div>
        </form>
      </div>
    </div>
    </LyricErrorBoundary>
    {rejectOpen && (
      <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
        <div className="fixed inset-0" aria-hidden="true" onClick={() => setRejectOpen(false)} />
        <div
          role="dialog"
          aria-modal="true"
          className="relative z-10 w-full max-w-md flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl"
        >
          <div className="flex items-start justify-between gap-4 border-b border-white/10 px-6 py-5 shrink-0">
            <div className="space-y-1">
              <div className="font-semibold text-[var(--text-primary)]">Reject Order</div>
              <p className="text-xs text-[var(--text-secondary)]">
                Select a reason and confirm to move this inbound order out of Receive Meds.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRejectOpen(false)}
              className="rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <form onSubmit={handleRejectSubmit} className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-[var(--text-secondary)] uppercase">
                Rejection Reason <span className="text-[var(--accent-danger)]">*</span>
              </label>
              <div className="grid grid-cols-1 gap-1.5">
                {REJECT_REASONS.map((r) => (
                  <button
                    key={r.value}
                    type="button"
                    role="radio"
                    aria-checked={rejectReason === r.value}
                    onClick={() => setRejectReason(r.value)}
                    className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left transition cursor-pointer ${
                      rejectReason === r.value
                        ? 'border-rose-500 bg-rose-500/10 text-rose-200'
                        : 'border-white/10 bg-white/[0.02] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <input type="radio" checked={rejectReason === r.value} readOnly className="shrink-0 text-rose-600" />
                    <span>{r.label}</span>
                  </button>
                ))}
              </div>
            </div>
            {rejectReason === 'Other' && (
              <div>
                <label className="block text-xs font-semibold text-[var(--text-secondary)] mb-1">
                  Optional Note
                </label>
                <textarea
                  rows={2}
                  value={rejectNote}
                  onChange={(e) => setRejectNote(e.target.value)}
                  placeholder="Additional context…"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRejectOpen(false)}
                className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!rejectReason || rejecting}
                className="rounded-xl border border-rose-500 bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 transition cursor-pointer disabled:opacity-50"
              >
                {rejecting ? 'Rejecting…' : 'Reject Order'}
              </button>
            </div>
          </form>
        </div>
      </div>
    )}
    {customVitalsOpen && (
      <CustomVitalsModal
        open={customVitalsOpen}
        onClose={() => setCustomVitalsOpen(false)}
        definitions={vitalDefinitions}
        onChange={setVitalDefinitions}
      />
    )}
    </>,
    document.body
  );
};

// ============================================================================
// 2-B. Quick Admit Modal — inline resident creation inside the Link Resident flow
// ============================================================================

export interface QuickAdmitModalProps {
  facilityId: string;
  onClose: () => void;
  onResidentCreated: (resident: ResidentRead) => void;
}

export const QuickAdmitModal: React.FC<QuickAdmitModalProps> = ({
  facilityId,
  onClose,
  onResidentCreated,
}) => {
  const { getApiClientContext, pushToast, t } = useSymphony();
  const eh = t.emarHub;

  // Auto-generate a unique MRN so users aren't blocked; editable if pharmacy sent one.
  const generatedMrn = `MRN-2026-${Math.floor(1000 + Math.random() * 9000)}`;
  const [mrn, setMrn] = useState(generatedMrn);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [gender, setGender] = useState('');
  const [preferredName, setPreferredName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!mrn.trim() || !firstName.trim() || !lastName.trim() || !dateOfBirth) {
      setErrorMsg(eh.quickAdmitRequiredError ?? 'MRN, first name, last name, and date of birth are required.');
      return;
    }
    setSubmitting(true);
    try {
      // Convert MM/DD/YYYY -> YYYY-MM-DD for the backend date field.
      const dobParts = dateOfBirth.split('/');
      const dobIso =
        dobParts.length === 3
          ? `${dobParts[2]}-${dobParts[0].padStart(2, '0')}-${dobParts[1].padStart(2, '0')}`
          : dateOfBirth;

      const payload: ResidentCreate = {
        mrn: mrn.trim(),
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        preferred_name: preferredName.trim() || null,
        date_of_birth: dobIso,
        gender: gender.trim() || undefined,
        facility_id: facilityId,
        status: 'active',
      };
      const res = await createCensusResident(payload, getApiClientContext());
      if (res.data) {
        onResidentCreated(res.data);
        pushToast({
          title: eh.quickAdmitSuccessTitle ?? 'Resident Admitted',
          detail: `${res.data.first_name} ${res.data.last_name} (${res.data.mrn})`,
          tone: 'matcha',
        });
        onClose();
      }
    } catch (err) {
      // Surface the actual backend detail message, not a generic fallback.
      console.error('[Quick Admit] resident creation failed:', err);
      setErrorMsg(formatFriendlyApiError(err, 'Unable to admit resident. Please check the details and try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[100] flex justify-center items-center bg-black/60 backdrop-blur-sm">
      <div className="fixed inset-0" aria-hidden="true" />
      <aside
        role="dialog"
        aria-modal="true"
        className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/10 px-6 py-5">
          <div className="space-y-1">
            <UserPlus className="h-5 w-5 text-emerald-400 shrink-0" />
            <h3 className="text-base font-semibold text-white">{eh.quickAdmitTitle ?? 'Quick Admit — New Resident'}</h3>
            <p className="text-xs text-[var(--text-secondary)]">{eh.quickAdmitDesc ?? 'Create a resident record inline and return to order linking.'}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-[var(--text-secondary)] hover:text-white cursor-pointer"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
          {errorMsg && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldMrn ?? 'MRN'}
              </label>
              <input
                type="text"
                required
                value={mrn}
                onChange={(e) => setMrn(e.target.value)}
                placeholder="e.g. SYNTH-0101"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldFirstName ?? 'First Name'}
              </label>
              <input
                type="text"
                required
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
            <div sm:col-span-2>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldLastName ?? 'Last Name'}
              </label>
              <input
                type="text"
                required
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldDateOfBirth ?? 'Date of Birth'}
              </label>
              <input
                type="text"
                required
                maxLength={10}
                value={dateOfBirth}
                onChange={(e) => {
                  let v = e.target.value.replace(/\D/g, '');
                  if (v.length > 2) v = v.substring(0, 2) + '/' + v.substring(2);
                  if (v.length > 5) v = v.substring(0, 5) + '/' + v.substring(5);
                  setDateOfBirth(v);
                }}
                placeholder="MM/DD/YYYY"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 text-xs tabular-nums text-white focus:border-indigo-400 focus:outline-none"
              />
              <span className="text-[9px] text-[var(--text-muted)] mt-0.5 block">MM/DD/YYYY</span>
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldGender ?? 'Gender'}
              </label>
              <select
                value={gender}
                onChange={(e) => setGender(e.target.value)}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="">{eh.genderSelectPlaceholder ?? 'Select gender'}</option>
                <option value="M">{eh.genderMale ?? 'Male'}</option>
                <option value="F">{eh.genderFemale ?? 'Female'}</option>
                <option value="O">{eh.genderOther ?? 'Other'}</option>
                <option value="U">{eh.genderUnknown ?? 'Unknown'}</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                {eh.fieldPreferredName ?? 'Preferred Name (optional)'}
              </label>
              <input
                type="text"
                value={preferredName}
                onChange={(e) => setPreferredName(e.target.value)}
                placeholder="e.g. Mom"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-white cursor-pointer"
            >
              {eh.cancelBtn ?? 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition cursor-pointer disabled:opacity-50"
            >
              <UserPlus className="h-3.5 w-3.5" />
              {submitting ? eh.admittingBtn ?? 'Admitting…' : eh.admitAndLinkBtn ?? 'Admit & Link'}
            </button>
          </div>
        </form>
      </aside>
    </div>,
    document.body
  );
};

// ============================================================================

export interface ManualOrderModalProps {
  residents: ResidentRead[];
  residentRoomLookup: Map<string, string>;
  facilityId: string;
  onClose: () => void;
  onCreated: (order: MedicationOrderRead) => void;
}

export const ManualOrderModal: React.FC<ManualOrderModalProps> = ({
  residents,
  residentRoomLookup,
  facilityId,
  onClose,
  onCreated,
}) => {
  const { activeProperty, getApiClientContext, pushToast, t } = useSymphony();
  const eh = t.emarHub;
  const isMissouriFacility = (activeProperty?.state ?? '').trim().toUpperCase() === 'MO';

  const [orderTemplates, setOrderTemplates] = useState<ClinicalOrderTemplateRead[]>([]);
  const [passPolicy, setPassPolicy] = useState<ClinicalPassPolicyRead | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [timingMode, setTimingMode] = useState<OrderTimingMode>('standard');
  const [liberalBeforeMin, setLiberalBeforeMin] = useState<number | null>(null);
  const [liberalAfterMin, setLiberalAfterMin] = useState<number | null>(null);
  const [prnMaxFrequency, setPrnMaxFrequency] = useState<string>('');
  const [prnReasonForAdmin, setPrnReasonForAdmin] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    fetchClinicalOrderTemplates({ facility_id: facilityId }, getApiClientContext())
      .then((res) => {
        if (!cancelled) setOrderTemplates(res.data ?? []);
      })
      .catch(() => {});
    fetchClinicalPassPolicy(facilityId, getApiClientContext())
      .then((res) => {
        if (!cancelled) setPassPolicy(res.data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [facilityId, getApiClientContext]);

  const [residentId, setResidentId] = useState<string>((residents?.[0]?.id) ?? '');
  const [modalResidentSearch, setModalResidentSearch] = useState('');

  const filteredResidentsManual = () => {
    const q = modalResidentSearch.toLowerCase().trim();
    if (!q) return residents;
    return residents.filter(
      (r) =>
        r.first_name.toLowerCase().includes(q) ||
        r.last_name.toLowerCase().includes(q) ||
        r.mrn.toLowerCase().includes(q) ||
        (r.preferred_name && r.preferred_name.toLowerCase().includes(q))
    );
  };
  const [manualResidentComboboxOpen, setManualResidentComboboxOpen] = useState(false);
  // Split into Companion Order — staged when Lyric detects multiple drugs so
  // the primary Rx + companion Rx are saved together and auto-linked.
  const [companionStaged, setCompanionStaged] = useState<{
    medicationName: string;
    strength: string;
    dosage: string;
    route: string;
    frequency: string;
    schedules: string[];
    weeklyWeekdays: string[];
    partInstructions: string;
  } | null>(null);
  const [companionConfirm, setCompanionConfirm] = useState<boolean>(false);
  // localKey of the orderPart that was split out as the companion, so it is
  // excluded from the primary order's apiParts on submit.
  const [companionPartLocalKey, setCompanionPartLocalKey] = useState<string | null>(null);
  const manualResidentComboRef = useRef<HTMLDivElement>(null);
  const manualComboCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [lyricSigInput, setLyricSigInput] = useState<string>('');
  const [parsingLyric, setParsingLyric] = useState<boolean>(false);
  const [lyricAvatarState, setLyricAvatarState] = useState<LyricAmbientState>('calm');
  // Vital Definitions catalog (Require Vitals + Enforce Vitals Hold Rule)
  const [mvitalDefinitions, setVitalDefinitions] = useState<VitalDefinitionRead[]>([]);
  const [mcustomVitalsOpen, setCustomVitalsOpen] = useState<boolean>(false);
  // Require Vitals
  const [mrequireVitalsEnabled, setRequireVitalsEnabled] = useState<boolean>(false);
  const [mrequireVitalIds, setRequireVitalIds] = useState<string[]>([]);
  // Enforce Vitals Hold Rule
  const [mvitalsHoldRuleEnabled, setVitalsHoldRuleEnabled] = useState<boolean>(false);
  const [mvitalsHoldMatch, setVitalsHoldMatch] = useState<'any' | 'all'>('any');
  const [mvitalsHoldRules, setVitalsHoldRules] = useState<VitalsHoldRule['rules']>([]);

  useEffect(() => {
    let cancelled = false;
    fetchVitalDefinitions(getApiClientContext())
      .then((res) => { if (!cancelled) setVitalDefinitions(res.data ?? []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [getApiClientContext]);

  const [orderType, setOrderType] = useState<EmarOrderType>('scheduled');
  const [rxNumber, setRxNumber] = useState<string>('');
  const [medicationName, setMedicationName] = useState<string>('');
  const [ndc, setNdc] = useState<string>('');
  const [strength, setStrength] = useState<string>('');
  const [dosage, setDosage] = useState<string>('1 tablet');
  const [route, setRoute] = useState<string>('PO');
  const [frequency, setFrequency] = useState<string>('daily');
  const [prescriberName, setPrescriberName] = useState<string>('');
  const [instructions, setInstructions] = useState<string>('');

  const [orderParts, setOrderParts] = useState<OrderPartDraft[]>(() => [
    createEmptyPartDraft(0, {
      part_label: 'Schedule 1 · Routine',
      part_type: 'scheduled',
      dose: '1 tablet',
      frequency: 'daily',
      scheduled_times_text: '08:00',
      part_instructions: '',
      start_date: todayIsoDate(),
    }),
  ]);

  // Parsed hold rules (array) + multi-medication flag surfaced by Lyric parsing.
  const [isMultiMedication, setIsMultiMedication] = useState<boolean>(false);
  // Related Medications — link this order to another of the resident's orders
  // (Companion / Co-therapy / Combined Dose). Soft-unlink on uncheck.
  const [relatedMedicationOpen, setRelatedMedicationOpen] = useState<boolean>(false);
  const [selectedRelatedOrderId, setSelectedRelatedOrderId] = useState<string | null>(null);
  const [mRelationshipLabel, setMRelationshipLabel] = useState<RelationshipLabel>('Companion');
  const [mRelationshipNote, setMRelationshipNote] = useState<string>('');
  const [mRelatedLinkId, setMRelatedLinkId] = useState<string | null>(null);
  // Parsed PRN vitals suggestions (Require Vitals) — distinct from hold thresholds.
  const [parsedRequireVitals, setParsedRequireVitals] = useState<
    Array<{metric: string; indication: string}> | null
  >(null);
  // Lyric review attestation: user must verify before submitting a Lyric-drafted order.
  const [lyricReviewed, setLyricReviewed] = useState<boolean>(false);
  const [lyricAssisted, setLyricAssisted] = useState<boolean>(false);
  // Whether the parsed order requires clinician signoff (highlighted in attestation).
  const [requiresClinicianSignoff, setRequiresClinicianSignoff] = useState<boolean>(false);

  const [isControlled, setIsControlled] = useState<boolean>(false);
  const [deaSchedule, setDeaSchedule] = useState<string>('C-II');

  const [slidingTiers, setSlidingTiers] = useState<SlidingScaleTier[]>([
    { bg_low: 150, bg_high: 200, dose_units: 2 },
    { bg_low: 201, bg_high: 250, dose_units: 4 },
    { bg_low: 251, bg_high: 300, dose_units: 6 },
  ]);

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (manualResidentComboboxOpen) {
          setManualResidentComboboxOpen(false);
          return;
        }
        onClose();
      }
    };
    const onClickOutside = (e: MouseEvent) => {
      if (
        manualResidentComboboxOpen &&
        manualResidentComboRef.current &&
        !manualResidentComboRef.current.contains(e.target as Node)
      ) {
        setManualResidentComboboxOpen(false);
      }
    };
    if (manualComboCloseTimer.current) window.clearTimeout(manualComboCloseTimer.current);
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClickOutside);
      if (manualComboCloseTimer.current) window.clearTimeout(manualComboCloseTimer.current);
    };
  }, [onClose, manualResidentComboboxOpen]);

  const handlePopulateWithLyric = async () => {
    const raw = lyricSigInput.trim() || instructions.trim();
    if (!raw) {
      setErrorMsg(eh.lyricPromptEmptyError);
      return;
    }
    // Reset parsed-derived state so values from a previous order never leak
    // onto the next order.
    setIsMultiMedication(false);
    setParsedRequireVitals(null);
    setLyricReviewed(false);
    setLyricAssisted(false);
    setRequiresClinicianSignoff(false);
    setVitalsHoldRuleEnabled(false);
    setVitalsHoldRules([]);
    setRequireVitalsEnabled(false);
    setRequireVitalIds([]);
    setVitalsHoldMatch('any');
    setCompanionStaged(null);
    setCompanionConfirm(false);
    setCompanionPartLocalKey(null);
    setParsingLyric(true);
    setErrorMsg(null);
    setLyricAvatarState('thinking');
    try {
      // Build live screen context for LLM-aware parsing
      const screenContext = JSON.stringify({
        view: 'ManualOrderDrawer',
        module: 'emar',
        facility_id: facilityId,
        resident_id: residentId,
        open_modal: 'New Manual Medication Order',
      });

      const res = await parseOrder(
        { instruction: raw, use_llm: true, screen_context: screenContext },
        getApiClientContext()
      );
      const parsed = res.data;

      // Determine if any real medication/part fields were actually populated.
      const hasRealFields = Boolean(
        parsed.medication ||
          parsed.strength ||
          parsed.dosage ||
          parsed.route ||
          parsed.frequency ||
          (parsed.parts && parsed.parts.length > 0)
      );

      if (!hasRealFields) {
        // No medication/part fields were populated — surface an error, not a success toast.
        setLyricAvatarState('alert');
        setErrorMsg(
          parsed.fallback_reason ||
            'Lyric could not parse a medication from that instruction. Please enter the details manually.'
        );
        setParsingLyric(false);
        setLyricAvatarState('calm');
        return;
      }

      pushToast({
        title: `Lyric · ${parsed.provider_used}`,
        detail: parsed.fallback_reason ?? 'LLM parsed successfully',
        tone: parsed.provider_used === 'local' ? 'amber' : 'indigo',
      });

      const isSlidingScale = parsed.sliding_scale_ranges && parsed.sliding_scale_ranges.length > 0;
      const isBelowThreshold = parsed.hitl_confidence_threshold != null && parsed.hitl_confidence_threshold < 0.85;
      const finalState = (parsed.provider_used === 'local' || isBelowThreshold) ? 'alert' : 'calm';

      const applyField = (fn: () => void) => {
        setLyricAvatarState('working');
        fn();
        return new Promise(resolve => setTimeout(resolve, 90));
      };

      if (parsed.medication) {
        await applyField(() => setMedicationName(parsed.medication!));
      }
      if (parsed.strength) {
        await applyField(() => setStrength(formatStrength(parsed.strength!)));
      }
      if (parsed.route) {
        await applyField(() => setRoute(parsed.route!));
      }
      if (!isSlidingScale && parsed.dosage) {
        await applyField(() => setDosage(parsed.dosage!));
      }
      if (parsed.frequency) {
        await applyField(() => setFrequency(parsed.frequency!));
      }
      if (parsed.instructions) {
        await applyField(() => setInstructions(stripLyricPromptWrapper(parsed.instructions)));
      }

      if (isSlidingScale && parsed.sliding_scale_ranges) {
        const ranges = parsed.sliding_scale_ranges;
        await applyField(() => {
          setSlidingTiers(
            ranges.map((r) => ({
              bg_low: r.min_bg ?? 0,
              bg_high: r.max_bg ?? 0,
              dose_units: r.dose_units ?? 0,
            }))
          );
          setOrderType('sliding_scale');
        });
      }

      if (parsed.parts && parsed.parts.length > 0) {
        const mappedParts = mapLyricPartsToDrafts(parsed.parts, parsed.dosage ?? dosage);
        setOrderParts(mappedParts);
        // Surface multi-medication detection (e.g. Methotrexate + Folic acid)
        // so the companion can be split into its own order in Pass 2.
        if (parsed.multi_medication) {
          setIsMultiMedication(true);
          // Auto-pre-fill the companion stage from the second distinct drug's
          // part(s), preserving medication, strength, dosage, route, frequency,
          // weekly_weekdays, schedules and part_instructions (never hardcode
          // daily / 08:00).
          const primaryMed = (parsed.medication || '').trim();
          const companionPart = parsed.parts.find(
            (p) => (p.medication || '').trim() && (p.medication || '').trim() !== primaryMed
          );
          if (companionPart) {
            setCompanionStaged({
              medicationName: companionPart.medication ?? '',
              strength: companionPart.strength ?? '',
              dosage: companionPart.dosage ?? '',
              route: companionPart.route ?? 'PO',
              frequency: companionPart.frequency ?? 'daily',
              schedules: companionPart.schedules ?? [],
              weeklyWeekdays: companionPart.weekly_weekdays ?? [],
              partInstructions: companionPart.part_instructions ?? '',
            });
            // Track the matching draft localKey so it is excluded from the
            // primary order's apiParts on submit.
            const compIdx = parsed.parts.findIndex(
              (p) => (p.medication || '').trim() === (companionPart.medication || '').trim()
            );
            if (compIdx >= 0 && mappedParts[compIdx]) {
              setCompanionPartLocalKey(mappedParts[compIdx].localKey);
            }
          }
          pushToast({
            title: 'Lyric · multiple medications detected',
            detail: 'Each drug was mapped as its own part — split into a companion order before submitting.',
            tone: 'amber',
          });
        }
        // Pre-check Enforce Vitals Hold Rule from parsed hold-rule array
        // (e.g. Lisinopril: SBP < 100 OR HR < 60).
        const rules = parsed.vitals_hold_rules;
        if (rules && rules.length > 0) {
          const first = rules[0];
          if (first.metric) {
            setVitalsHoldRules(rules);
            setVitalsHoldMatch((parsed.hold_match === 'all' ? 'all' : 'any') as 'any' | 'all');
            setVitalsHoldRuleEnabled(true);
          }
        }
        // Pre-check Require Vitals from parsed PRN vitals suggestions
        // (e.g. Acetaminophen: fever > 100.4°F -> Temp, mild pain -> Pain).
        const requireVitals = parsed.require_vitals;
        if (requireVitals && requireVitals.length > 0) {
          setParsedRequireVitals(requireVitals);
          const preset = requireVitals
            .map((rv) =>
              mvitalDefinitions.find(
                (d) => d.code.toLowerCase() === rv.metric.toLowerCase() || d.name.toLowerCase() === rv.metric.toLowerCase()
              )?.id
            )
            .filter((id): id is string => Boolean(id));
          if (preset.length > 0) {
            setRequireVitalsEnabled(true);
            setRequireVitalIds(preset);
          }
        }
        // Flag the order as Lyric-assisted so the attestation checkbox is required.
        // Set for any Lyric parse (including local/fallback) — fallback needs
        // clinician verification too.
        if (parsed.provider_used !== undefined && parsed.provider_used !== null) {
          setLyricAssisted(true);
        }
        if (parsed.requires_clinician_signoff) {
          setRequiresClinicianSignoff(true);
        }
        const firstType = mappedParts[0].part_type;
        if (firstType === 'prn') setOrderType('prn');
        else if (firstType === 'sliding_scale') setOrderType('sliding_scale');
        else setOrderType('scheduled');
      } else if (parsed.sliding_scale && parsed.sliding_scale.length > 0) {
        setOrderType('sliding_scale');
        setSlidingTiers(parsed.sliding_scale);
      } else if (raw.toLowerCase().includes('prn') || raw.toLowerCase().includes('as needed')) {
        setOrderType('prn');
      }

      if (!instructions.trim() && parsed.instructions) {
        setInstructions(stripLyricPromptWrapper(parsed.instructions));
      } else if (!instructions.trim()) {
        setInstructions(raw);
      }

      setLyricAvatarState(finalState);

      if (parsed.fallback_reason) {
        pushToast({
          title: eh.lyricFallbackToast ?? 'Lyric used regex fallback',
          detail: parsed.fallback_reason,
          tone: 'amber',
        });
      } else {
        pushToast({
          title: eh.lyricPopulatedToast,
          detail:
            parsed.parts && parsed.parts.length > 1
              ? eh.lyricPartsPopulatedDetail.replace('{n}', String(parsed.parts.length))
              : eh.lyricPopulatedDetail,
          tone: 'indigo',
        });
      }
    } catch (err) {
      setLyricAvatarState('alert');
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setParsingLyric(false);
      if (lyricAvatarState !== 'alert') {
        setLyricAvatarState('calm');
      }
    }
  };

  const hasSlidingPart =
    orderType === 'sliding_scale' || orderParts.some((p) => p.part_type === 'sliding_scale');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const firstPartDose = orderParts[0]?.dose.trim() || dosage.trim();
    if (!residentId || !medicationName.trim() || !strength.trim() || !firstPartDose) {
      setErrorMsg(eh.manualOrderRequiredError);
      return;
    }

    // Split into Companion Order: when Lyric detects multiple drugs, require
    // an explicit companion staging before submitting instead of a hard block.
    if (isMultiMedication && !companionConfirm) {
      setErrorMsg(
        'Multiple medications detected — stage the companion drug in the Split into Companion Order panel below, then confirm before creating both orders.'
      );
      return;
    }

    // Lyric review attestation: require explicit verification before submitting
    // a Lyric-drafted order.
    if (lyricAssisted && !lyricReviewed) {
      setErrorMsg(
        'Please verify the order against the source Rx by checking the attestation box above before creating the active order.'
      );
      return;
    }

    let vitalsHoldRule: VitalsHoldRule | null = null;
    if (mvitalsHoldRuleEnabled && mvitalsHoldRules.length > 0) {
      vitalsHoldRule = { match: mvitalsHoldMatch, rules: mvitalsHoldRules };
    }

    const apiParts = draftsToApiParts(
      orderParts.filter((p) => p.localKey !== companionPartLocalKey),
      firstPartDose,
      instructions.trim()
    );
    const primaryPart = apiParts[0];

    const startDates = apiParts.map((p) => p.start_date).filter(Boolean) as string[];
    const endDates = apiParts.map((p) => p.end_date).filter(Boolean) as string[];
    const earliestStart = startDates.length > 0 ? [...startDates].sort()[0] : todayIsoDate();
    const latestEnd =
      endDates.length > 0 && endDates.length === apiParts.length
        ? [...endDates].sort()[endDates.length - 1]
        : null;

    // Validate finite tapers have end dates so they cannot run indefinitely.
    const missingEnd = orderParts.some(
      (p) => p.part_type === 'titration' && (!p.end_date || p.end_date.trim() === '')
    );
    if (missingEnd) {
      setErrorMsg(
        'Finite taper is missing an end date — each step must end before the next begins.'
      );
      setSubmitting(false);
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await createEmarOrder(
        {
          resident_id: residentId,
          order_source: 'manual_entry',
          rx_number: rxNumber.trim() || null,
          medication_name: medicationName.trim(),
          ndc: ndc.trim() || null,
          strength: strength.trim(),
          dosage: primaryPart?.dose || firstPartDose,
          route: route.trim() || 'PO',
          frequency: primaryPart?.frequency || frequency.trim() || 'daily',
          order_type: hasSlidingPart
            ? 'sliding_scale'
            : apiParts.length === 1 && primaryPart?.part_type === 'prn'
              ? 'prn'
              : orderType,
          schedules: primaryPart?.scheduled_times ?? [],
          sliding_scale: hasSlidingPart ? slidingTiers : null,
          vitals_hold_rule: vitalsHoldRule,
          is_controlled: isControlled,
          dea_schedule: isControlled ? deaSchedule : null,
          instructions: instructions.trim() || primaryPart?.part_instructions || null,
          prescriber_name: prescriberName.trim() || null,
          start_date: earliestStart,
          end_date: latestEnd,
          parts: apiParts,
          lyric_assisted: lyricAssisted,
          required_vital_ids: mrequireVitalsEnabled ? mrequireVitalIds : [],
          timing_mode: timingMode,
          liberal_window_before_min: timingMode === 'standard' ? null : liberalBeforeMin,
          liberal_window_after_min: timingMode === 'standard' ? null : liberalAfterMin,
          prn_max_frequency: prnMaxFrequency.trim() || null,
          prn_reason_for_admin: prnReasonForAdmin.trim() || null,
          template_id: selectedTemplateId || null,
        },
        getApiClientContext()
      );
      onCreated(res.data);
      // Split into Companion Order: create the companion Rx, then auto-link.
      if (companionStaged && companionConfirm) {
        try {
          const compRes = await createEmarOrder(
            {
              resident_id: residentId,
              order_source: 'manual_entry',
              medication_name: companionStaged.medicationName.trim(),
              strength: companionStaged.strength.trim(),
              dosage: companionStaged.dosage.trim(),
              route: companionStaged.route.trim() || 'PO',
              frequency: companionStaged.frequency.trim() || 'daily',
              order_type: 'scheduled',
              schedules: companionStaged.schedules.length > 0 ? companionStaged.schedules : ['08:00'],
              parts: [
                {
                  part_number: 1,
                  tq1_sequence: 1,
                  part_label: 'Schedule 1 · Routine',
                  part_type: 'scheduled',
                  dose: companionStaged.dosage.trim(),
                  frequency: companionStaged.frequency.trim() || 'daily',
                  scheduled_times: companionStaged.schedules.length > 0 ? companionStaged.schedules : ['08:00'],
                  part_instructions: companionStaged.partInstructions.trim() || 'Companion order — see related medication note.',
                  start_date: todayIsoDate(),
                  end_date: null,
                  status: 'active',
                },
              ],
              lyric_assisted: lyricAssisted,
            },
            getApiClientContext()
          );
          if (compRes.data) {
            const linkRes = await createRelatedMedication(
              {
                resident_id: residentId,
                primary_order_id: res.data.id,
                related_order_id: compRes.data.id,
                relationship_label: mRelationshipLabel,
                relationship_note: mRelationshipNote.trim() || null,
              },
              getApiClientContext()
            );
            setMRelatedLinkId(linkRes.data?.id ?? null);
            pushToast({
              title: 'Companion order created',
              detail: `${companionStaged.medicationName} linked as ${mRelationshipLabel}`,
              tone: 'indigo',
            });
          }
        } catch (err) {
          setErrorMsg(formatFriendlyApiError(err));
        }
      } else if (selectedRelatedOrderId) {
        createRelatedMedication(
          {
            resident_id: residentId,
            primary_order_id: res.data.id,
            related_order_id: selectedRelatedOrderId,
            relationship_label: mRelationshipLabel,
            relationship_note: mRelationshipNote.trim() || null,
          },
          getApiClientContext()
        )
          .then((linkRes) => setMRelatedLinkId(linkRes.data?.id ?? null))
          .catch(() => {});
      }
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <>
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="fixed inset-0" aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        className="relative z-10 w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-[var(--text-primary)] shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
          <div>
            <h3 className="text-base font-semibold text-white flex items-center gap-2">
              <Pill className="h-4 w-4 text-indigo-400" />
              {eh.manualModalTitle}
            </h3>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {eh.manualModalSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-[var(--text-secondary)] hover:text-white cursor-pointer"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {errorMsg && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        {/* Apply Clinical Order Template + Timing Mode + Missouri CSR PRN Controls */}
        <div className="rounded-2xl border border-indigo-400/25 bg-indigo-500/[0.06] p-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-indigo-200">
                Apply Order Template (Corporate / Facility Library)
              </label>
              <select
                value={selectedTemplateId}
                onChange={(e) => {
                  const tid = e.target.value;
                  setSelectedTemplateId(tid);
                  const tpl = orderTemplates.find((x) => x.id === tid);
                  if (!tpl) return;
                  setMedicationName(tpl.medication_name);
                  if (tpl.strength) setStrength(tpl.strength);
                  if (tpl.dose) setDosage(tpl.dose);
                  if (tpl.route) setRoute(tpl.route);
                  if (tpl.frequency) setFrequency(tpl.frequency);
                  if (tpl.category === 'prn') setOrderType('prn');
                  else if (tpl.category === 'sliding_scale') setOrderType('sliding_scale');
                  else setOrderType('scheduled');
                  setTimingMode(tpl.timing_mode);
                  setLiberalBeforeMin(tpl.liberal_window_before_min ?? null);
                  setLiberalAfterMin(tpl.liberal_window_after_min ?? null);
                  if (tpl.default_prn_indication) setPrnReasonForAdmin(tpl.default_prn_indication);
                  if (tpl.default_prn_max_frequency) setPrnMaxFrequency(tpl.default_prn_max_frequency);
                  if (tpl.instructions) setInstructions(tpl.instructions);
                  pushToast({
                    title: 'Order Template Applied',
                    detail: `${tpl.template_name} pre-filled into order form.`,
                    tone: 'indigo',
                  });
                }}
                className="w-full rounded-xl border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
              >
                <option value="">Select a clinical order template…</option>
                {orderTemplates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    [{tpl.scope === 'corporate' ? 'CORP' : 'FAC'}] {tpl.template_name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-semibold text-indigo-200">
                Pass-Window Timing Mode
              </label>
              <select
                value={timingMode}
                onChange={(e) => {
                  const next = e.target.value as OrderTimingMode;
                  setTimingMode(next);
                  const tw = passPolicy?.timing_windows;
                  if (next === 'liberal') {
                    setLiberalBeforeMin(tw?.liberal?.before_min ?? 120);
                    setLiberalAfterMin(tw?.liberal?.after_min ?? 120);
                  } else if (next === 'strict_time_critical') {
                    setLiberalBeforeMin(tw?.strict_time_critical?.before_min ?? 30);
                    setLiberalAfterMin(tw?.strict_time_critical?.after_min ?? 30);
                  } else {
                    setLiberalBeforeMin(null);
                    setLiberalAfterMin(null);
                  }
                }}
                className="w-full rounded-xl border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
              >
                <option value="standard">
                  Standard (±{passPolicy?.timing_windows?.standard?.after_min ?? 60}m Facility Grace)
                </option>
                <option value="liberal">
                  Liberal (±{passPolicy?.timing_windows?.liberal?.after_min ?? 120}m Routine / Supplement)
                </option>
                <option value="strict_time_critical">
                  Time-Critical (±{passPolicy?.timing_windows?.strict_time_critical?.after_min ?? 30}m Strict)
                </option>
              </select>
            </div>
          </div>

          {(orderType === 'prn' || orderParts.some((p) => p.part_type === 'prn')) && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 border-t border-white/10 pt-3">
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-[11px] font-medium text-slate-200">
                    PRN Max Frequency {isMissouriFacility ? '*' : ''}
                  </label>
                  {isMissouriFacility && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-px font-mono text-[9.5px] font-semibold text-amber-200">
                      MO CSR Required
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  required={isMissouriFacility}
                  value={prnMaxFrequency}
                  onChange={(e) => setPrnMaxFrequency(e.target.value)}
                  placeholder="e.g., q6h max 3000 mg/24h"
                  className="w-full rounded-xl border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-[11px] font-medium text-slate-200">
                    PRN Reason for Administration {isMissouriFacility ? '*' : ''}
                  </label>
                  {isMissouriFacility && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-px font-mono text-[9.5px] font-semibold text-amber-200">
                      MO CSR Required
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  required={isMissouriFacility}
                  value={prnReasonForAdmin}
                  onChange={(e) => setPrnReasonForAdmin(e.target.value)}
                  placeholder="e.g., Mild pain (1–5/10) or fever >= 100.4°F"
                  className="w-full rounded-xl border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white"
                />
              </div>
            </div>
          )}
        </div>

        {/* Shared-Canvas AI Pairing (Migration 046 Pillar 8) */}
        <PairWithLyricBar
          entityType="manual_order"
          residentId={residentId}
          canvasState={{
            medication_name: medicationName,
            strength,
            dosage,
            route,
            frequency,
            rx_number: rxNumber,
            ndc,
            prescriber_name: prescriberName,
            order_type: orderType,
            instructions,
            prn_max_frequency: prnMaxFrequency,
            prn_reason_for_admin: prnReasonForAdmin,
          }}
          fieldLabels={{
            medication_name: 'Medication',
            strength: 'Strength',
            dosage: 'Dose',
            route: 'Route',
            frequency: 'Frequency',
            rx_number: 'Rx Number',
            ndc: 'NDC',
            prescriber_name: 'Prescriber',
            order_type: 'Order Type',
            instructions: 'Instructions / Sig',
            prn_max_frequency: 'PRN Max Frequency',
            prn_reason_for_admin: 'PRN Indication',
          }}
          onApplyField={(field, val) => {
            const s = val == null ? '' : String(val);
            if (field === 'medication_name') setMedicationName(s);
            else if (field === 'strength') setStrength(s);
            else if (field === 'dosage') setDosage(s);
            else if (field === 'route') setRoute(s);
            else if (field === 'frequency') setFrequency(s);
            else if (field === 'rx_number') setRxNumber(s);
            else if (field === 'ndc') setNdc(s);
            else if (field === 'prescriber_name') setPrescriberName(s);
            else if (field === 'instructions') setInstructions(s);
            else if (field === 'prn_max_frequency') setPrnMaxFrequency(s);
            else if (field === 'prn_reason_for_admin') setPrnReasonForAdmin(s);
          }}
        />

        {/* Lyric Free-Text Order Extraction Bar */}
        <div className="rounded-2xl border border-amber-400/25 bg-amber-500/[0.06] p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5" />
              {eh.lyricFreeTextTitle}
            </span>
            <button
              type="button"
              disabled={parsingLyric}
              onClick={() => void handlePopulateWithLyric()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30 transition cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {parsingLyric ? eh.lyricParsingBtn : eh.populateWithLyricBtn}
            </button>
          </div>
          <input
            type="text"
            value={lyricSigInput}
            onChange={(e) => setLyricSigInput(e.target.value)}
            placeholder={eh.lyricFreeTextPlaceholder}
            className="w-full rounded-xl border border-white/15 bg-[var(--bg-input)] px-3 py-2 text-xs text-white placeholder:text-[var(--text-muted)] focus:border-amber-400 focus:outline-none"
          />
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {/* Searchable Resident Combobox */}
            <div className="relative w-full" ref={manualResidentComboRef}>
              <input
                required
                value={modalResidentSearch}
                onChange={(e) => {
                  setModalResidentSearch(e.target.value);
                  setManualResidentComboboxOpen(true);
                }}
                onFocus={() => setManualResidentComboboxOpen(true)}
                onClick={() => setManualResidentComboboxOpen(true)}
                onBlur={() => {
                  manualComboCloseTimer.current = window.setTimeout(() => {
                    setManualResidentComboboxOpen(false);
                  }, 120);
                }}
                placeholder={eh.chooseResidentOption}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
              {manualResidentComboboxOpen && (
                <div className="absolute z-10 w-full mt-1 rounded-xl border border-white/20 bg-[var(--bg-input)] shadow-xl max-h-48 overflow-y-auto">
                  {filteredResidentsManual().map((r) => {
                    const label =
                      r.preferred_name &&
                      r.preferred_name.trim() &&
                      r.preferred_name.trim().toLowerCase() !== r.first_name.trim().toLowerCase()
                        ? `"${r.preferred_name.trim()}" ${r.first_name} ${r.last_name} · ${r.mrn}${residentRoomLookup.get(r.id) ? ` · ${residentRoomLookup.get(r.id)}` : ''}`
                        : `${r.first_name} ${r.last_name} · ${r.mrn}${residentRoomLookup.get(r.id) ? ` · ${residentRoomLookup.get(r.id)}` : ''}`;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (manualComboCloseTimer.current) window.clearTimeout(manualComboCloseTimer.current);
                          setResidentId(r.id);
                          setModalResidentSearch(label);
                          setManualResidentComboboxOpen(false);
                        }}
                        onClick={(e) => e.stopPropagation()}
                        className="w-full text-left px-3 py-2 text-xs text-white hover:bg-white/[0.05] border-b border-white/5 last:border-b-0"
                      >
                        {label}
                      </button>
                    );
                  })}
                  {filteredResidentsManual().length === 0 && (
                    <div className="px-3 py-2 text-xs text-[var(--text-muted)]">
                      No matching residents
                    </div>
                  )}
                </div>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldRxNumber}
              </label>
              <input
                type="text"
                value={rxNumber}
                onChange={(e) => setRxNumber(e.target.value)}
                placeholder="RX-440920"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldMedName} *
              </label>
              <input
                type="text"
                required
                value={medicationName}
                onChange={(e) => setMedicationName(e.target.value)}
                placeholder="Prednisone / Tramadol HCl"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldStrength} *
              </label>
              <input
                type="text"
                required
                value={strength}
                onChange={(e) => setStrength(e.target.value)}
                placeholder="10 mg"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldRoute} *
              </label>
              <input
                type="text"
                required
                value={route}
                onChange={(e) => setRoute(e.target.value)}
                placeholder="PO / SUBQ"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldNdc}
              </label>
              <input
                type="text"
                maxLength={14}
                value={ndc}
                onChange={(e) => setNdc(e.target.value)}
                placeholder="00054-0018-25"
                className="w-full rounded-xl border border-white/10 bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldOrderType}
              </label>
              <select
                value={orderType}
                onChange={(e) => setOrderType(e.target.value as EmarOrderType)}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="scheduled">{eh.typeScheduled}</option>
                <option value="prn">{eh.typePrn}</option>
                <option value="sliding_scale">{eh.typeSlidingScale}</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                {eh.fieldPrescriber}
              </label>
              <input
                type="text"
                value={prescriberName}
                onChange={(e) => setPrescriberName(e.target.value)}
                placeholder="Dr. Robert Chen, MD"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
          </div>

          {/* Unlimited Multi-Part Schedule / Titration Builder */}
          <MultiPartTq1Builder parts={orderParts} onChange={setOrderParts} />

          {/* Sliding Scale Tiers Builder */}
          {hasSlidingPart && (
            <div className="rounded-xl border border-indigo-400/25 bg-indigo-500/[0.05] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-indigo-200">
                  {eh.slidingScaleTiersLabel}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setSlidingTiers((prev) => [
                      ...prev,
                      {
                        bg_low: (prev[prev.length - 1]?.bg_high ?? 150) + 1,
                        bg_high: (prev[prev.length - 1]?.bg_high ?? 150) + 50,
                        dose_units: (prev[prev.length - 1]?.dose_units ?? 2) + 2,
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/35 bg-indigo-500/15 px-2 py-0.5 text-[10.5px] font-medium text-indigo-200 hover:bg-indigo-500/25 cursor-pointer"
                >
                  <Plus className="h-3 w-3" />
                  {eh.addTierBtn}
                </button>
              </div>
              <div className="space-y-2">
                {slidingTiers.map((tier, idx) => (
                  <div key={idx} className="grid grid-cols-10 items-center gap-2">
                    <input
                      type="number"
                      value={tier.bg_low}
                      onChange={(e) =>
                        setSlidingTiers((prev) =>
                          prev.map((tRow, i) =>
                            i === idx ? { ...tRow, bg_low: Number(e.target.value) } : tRow
                          )
                        )
                      }
                      aria-label="BG Low"
                      className="col-span-3 rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-xs tabular-nums text-white"
                    />
                    <input
                      type="number"
                      value={tier.bg_high}
                      onChange={(e) =>
                        setSlidingTiers((prev) =>
                          prev.map((tRow, i) =>
                            i === idx ? { ...tRow, bg_high: Number(e.target.value) } : tRow
                          )
                        )
                      }
                      aria-label="BG High"
                      className="col-span-3 rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-xs tabular-nums text-white"
                    />
                    <input
                      type="number"
                      value={tier.dose_units}
                      onChange={(e) =>
                        setSlidingTiers((prev) =>
                          prev.map((tRow, i) =>
                            i === idx ? { ...tRow, dose_units: Number(e.target.value) } : tRow
                          )
                        )
                      }
                      aria-label="Units"
                      className="col-span-3 rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-xs tabular-nums text-white"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setSlidingTiers((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="col-span-1 flex justify-center text-[var(--text-muted)] hover:text-rose-300 cursor-pointer"
                      aria-label="Remove tier"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Split into Companion Order — multiple medications detected by Lyric */}
          {isMultiMedication && (
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-2">
              <div className="flex items-start gap-2">
                <div className="text-[10px]">
                  <div className="font-semibold text-amber-200 mb-0.5">
                    Split into Companion Order
                  </div>
                  <div className="text-amber-100/90 leading-snug text-[10px]">
                    Lyric detected multiple medications. Primary:
                    <span className="font-semibold">{medicationName} {strength}</span>. Stage the companion drug below; both orders are created together and automatically linked as Related.
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                <div className="col-span-2">
                  <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">
                    Companion medication name
                  </label>
                  <input
                    type="text"
                    value={companionStaged?.medicationName ?? ''}
                    onChange={(e) =>
                      setCompanionStaged({
                        ...(companionStaged ?? emptyCompanionDraft()),
                        medicationName: e.target.value,
                      })
                    }
                    placeholder="e.g. Oxycodone IR"
                    className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">
                    Strength
                  </label>
                  <input
                    type="text"
                    value={companionStaged?.strength ?? ''}
                    onChange={(e) =>
                      setCompanionStaged({
                        ...(companionStaged ?? emptyCompanionDraft()),
                        strength: e.target.value,
                      })
                    }
                    placeholder="e.g. 5 mg"
                    className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">
                    Dosage
                  </label>
                  <input
                    type="text"
                    value={companionStaged?.dosage ?? ''}
                    onChange={(e) =>
                      setCompanionStaged({
                        ...(companionStaged ?? emptyCompanionDraft()),
                        dosage: e.target.value,
                      })
                    }
                    placeholder="e.g. 1 tablet"
                    className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">
                    Route
                  </label>
                  <input
                    type="text"
                    value={companionStaged?.route ?? 'PO'}
                    onChange={(e) =>
                      setCompanionStaged({
                        ...(companionStaged ?? emptyCompanionDraft()),
                        route: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-white focus:border-indigo-400 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">
                  Frequency
                </label>
                <input
                  type="text"
                  value={companionStaged?.frequency ?? 'daily'}
                  onChange={(e) =>
                    setCompanionStaged({
                      ...(companionStaged ?? emptyCompanionDraft()),
                      frequency: e.target.value,
                    })
                  }
                  className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
                />
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-white cursor-pointer mt-1">
                <input
                  type="checkbox"
                  checked={companionConfirm}
                  onChange={(e) => {
                    setCompanionConfirm(e.target.checked);
                    if (e.target.checked) {
                      setCompanionStaged(companionStaged ?? emptyCompanionDraft());
                    } else {
                      setCompanionStaged(null);
                    }
                  }}
                  className="rounded border-white/10 bg-[var(--bg-input)] text-indigo-600 focus:ring-indigo-500 focus:ring-1"
                />
                Create companion order and link as <span className="font-semibold">{mRelationshipLabel}</span>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">
                    Relationship
                  </label>
                  <select
                    value={mRelationshipLabel}
                    onChange={(e) => setMRelationshipLabel(e.target.value as RelationshipLabel)}
                    className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-[10px] text-white cursor-pointer"
                  >
                    {RELATIONSHIP_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[9px] font-medium text-[var(--text-secondary)] mb-1">
                    Note
                  </label>
                  <input
                    type="text"
                    value={mRelationshipNote}
                    onChange={(e) => setMRelationshipNote(e.target.value)}
                    placeholder="e.g. = 5 mg total"
                    className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2 py-1 text-[10px] text-white"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Vitals Hold Guardrail & Controlled Substance Toggles */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3.5 space-y-2.5">
              <p className="text-[10px] text-[var(--text-muted)]">
                Enforce Vitals Hold Rule is configured in the Require Vitals section above (multi-rule OR/AND over the vital-definitions catalog).
              </p>
            </div>

            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3.5 space-y-2.5">
              <label className="flex items-center gap-2 text-xs font-medium text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={isControlled}
                  onChange={(e) => setIsControlled(e.target.checked)}
                  className="rounded border-white/20 bg-[var(--bg-input)]"
                />
                {eh.controlledSubstanceToggle}
              </label>
              {isControlled && (
                <select
                  value={deaSchedule}
                  onChange={(e) => setDeaSchedule(e.target.value)}
                  className="w-full rounded-lg border border-rose-500/30 bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-rose-200"
                >
                  <option value="C-II">DEA Schedule II (C-II)</option>
                  <option value="C-III">DEA Schedule III (C-III)</option>
                  <option value="C-IV">DEA Schedule IV (C-IV)</option>
                  <option value="C-V">DEA Schedule V (C-V)</option>
                </select>
              )}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
              {eh.fieldInstructions}
            </label>
            <textarea
              rows={2}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder={eh.fieldInstructionsPlaceholder}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none resize-none"
            />
          </div>

          {/* Lyric review attestation — inline banner + required checkbox when
              the order was drafted by Lyric. Reset on re-parse. */}
          {lyricAssisted && (
            <div className="rounded-lg border border-indigo-400/35 bg-indigo-500/[0.08] p-3 space-y-2">
              <div className="flex items-start gap-2">
                <Sparkles className="h-4 w-4 shrink-0 text-indigo-400 mt-0.5" />
                <div className="text-[10px]">
                  <div className="font-semibold text-indigo-200 mb-0.5">
                    Drafted by Lyric — verify against source Rx
                  </div>
                  <div className="text-indigo-100/90 leading-snug">
                    Confirm the medication, dose, schedule, hold parameters, and
                    instructions match the source prescription before creating the
                    active order.
                    {requiresClinicianSignoff && (
                      <>
                        <br />
                        <span className="text-[9px] text-rose-400 font-medium mt-0.5 block">
                          Clinician signoff required for this order.
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>
              <label className="flex items-start gap-2 cursor-pointer text-[10px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={lyricReviewed}
                  onChange={(e) => setLyricReviewed(e.target.checked)}
                  className="rounded border-white/20 bg-[var(--bg-input)] mt-0.5"
                />
                <span>
                  I have verified the medication, dose, schedule, hold parameters,
                  and instructions against the source Rx.
                </span>
              </label>
              {!lyricReviewed && (
                <div className="text-[9px] text-rose-400 mt-1">
                  Verification required before submitting a Lyric-drafted order.
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 border-t border-white/10 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-white cursor-pointer"
            >
              {eh.cancelBtn}
            </button>
            {/* Related Medications — link this order to another of the resident's Rx orders */}
            <div className="flex items-center gap-2 px-3 py-2">
              <input
                type="checkbox"
                checked={relatedMedicationOpen}
                onChange={(e) => {
                  setRelatedMedicationOpen(e.target.checked);
                  if (!e.target.checked && mRelatedLinkId) {
                    softUnlinkRelatedMedication(mRelatedLinkId, getApiClientContext())
                      .then(() => setMRelatedLinkId(null))
                      .catch(() => {});
                  }
                }}
                className="rounded border-white/10 bg-[var(--bg-input)] text-indigo-600 focus:ring-indigo-500 focus:ring-1"
              />
              <label className="text-[11px] font-semibold text-white cursor-pointer select-none">
                Link related medication
              </label>
              <span className="text-[9px] text-[var(--text-muted)]">
                Companion / co-therapy / combined dose
              </span>
            </div>
            {relatedMedicationOpen && residentId && (
              <RelatedMedicationPicker
                residentId={residentId}
                facilityId={facilityId}
                excludeOrderId={null}
                selectedOrderId={selectedRelatedOrderId}
                relationshipLabel={mRelationshipLabel}
                relationshipNote={mRelationshipNote}
                onSelect={setSelectedRelatedOrderId}
                onLabelChange={setMRelationshipLabel}
                onNoteChange={setMRelationshipNote}
              />
            )}

            {/* Unified Safety & Vitals Guardrails */}
            <div className="w-full space-y-2 rounded-xl border border-white/10 bg-[var(--bg-input)]/70 p-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-200/90">
                Safety &amp; Vitals Guardrails
              </div>
              <VitalRequirementsEditor
                vitalDefinitions={mvitalDefinitions}
                onManageCustomVitals={() => setCustomVitalsOpen(true)}
                requireVitalsEnabled={mrequireVitalsEnabled}
                setRequireVitalsEnabled={setRequireVitalsEnabled}
                requireVitalIds={mrequireVitalIds}
                setRequireVitalIds={setRequireVitalIds}
                parsedRequireVitals={parsedRequireVitals}
                enableHoldRule={mvitalsHoldRuleEnabled}
                setEnableHoldRule={setVitalsHoldRuleEnabled}
                holdMatch={mvitalsHoldMatch}
                setHoldMatch={setVitalsHoldMatch}
                holdRules={mvitalsHoldRules}
                setHoldRules={setVitalsHoldRules}
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 transition cursor-pointer disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {submitting ? eh.savingOrderBtn : eh.saveOrderBtn}
            </button>
          </div>
        </form>
      </div>
      {mcustomVitalsOpen && (
        <CustomVitalsModal
          open={mcustomVitalsOpen}
          onClose={() => setCustomVitalsOpen(false)}
          definitions={mvitalDefinitions}
          onChange={setVitalDefinitions}
        />
      )}
    </div>
    </>,
    document.body
  );
};

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

const WEEKDAYS: Array<{key: string; label: string}> = [
  {key: 'Sun', label: 'Sun'},
  {key: 'Mon', label: 'Mon'},
  {key: 'Tue', label: 'Tue'},
  {key: 'Wed', label: 'Wed'},
  {key: 'Thu', label: 'Thu'},
  {key: 'Fri', label: 'Fri'},
  {key: 'Sat', label: 'Sat'},
];

export interface OrderScheduleModalProps {
  order: MarBoardOrder;
  residentName: string;
  onClose: () => void;
  onSaved: (updated: MedicationOrderRead) => void;
}

export const OrderScheduleModal: React.FC<OrderScheduleModalProps> = ({
  order,
  residentName,
  onClose,
  onSaved,
}) => {
  const { getApiClientContext, t, pushToast } = useSymphony();
  const eh = t.emarHub;
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [timeInput, setTimeInput] = useState<string>('');
  const [timeErr, setTimeErr] = useState<string | null>(null);

  // ---- Prescriber-intent guardrails ----
  // Routine daily / BID / TID / QID orders lock their daily time-slot count
  // and their repeat-on days; only unanchored weekly orders allow free
  // day-of-week selection.
  const ORDER_FREQUENCY_SLOTS: Record<string, number> = {
    daily: 1,
    qd: 1,
    bid: 2,
    'twice daily': 2,
    tid: 3,
    'three times daily': 3,
    qid: 4,
    'four times daily': 4,
  };
  const orderFrequency = (order.frequency || '').trim().toLowerCase();
  const orderWeekdays = dedupeTimes(
    (order.weekly_weekdays ?? order.parts?.[0]?.weekly_weekdays ?? []).filter(
      (d) => WEEKDAYS.some((w) => w.key === d)
    )
  );
  const isWeeklyOrder = orderFrequency.includes('weekly') || orderWeekdays.length > 0;
  const requiredSlots = isWeeklyOrder
    ? null
    : ORDER_FREQUENCY_SLOTS[orderFrequency] ??
      (orderFrequency.includes('daily') ? 1 : null);
  const isAnchoredRoutine = requiredSlots !== null;

  // Hydrate saved times from the order level first, then part 1, so reopening
  // an order (e.g. twice-daily Tramadol) never blanks its saved slots.
  const orderLevelTimes = dedupeTimes(order.schedules ?? []);
  const partLevelTimes = dedupeTimes(order.parts?.[0]?.scheduled_times ?? []);
  const rawInitialTimes = orderLevelTimes.length > 0 ? orderLevelTimes : partLevelTimes;
  const initialTimes =
    rawInitialTimes.length > 0 ? rawInitialTimes : isAnchoredRoutine ? [] : [];
  // Anchored routines repeat every day; their repeat-on days are locked.
  const initialWeekdays = isAnchoredRoutine ? WEEKDAYS.map((d) => d.key) : orderWeekdays;

  const normalizeDate = (d?: string | null): string =>
    d ? new String(d).slice(0, 10) : '';

  const [times, setTimes] = useState<string[]>(initialTimes);
  const [weekdays, setWeekdays] = useState<string[]>(initialWeekdays);
  const [startDate, setStartDate] = useState<string>(
    normalizeDate(order.start_date ?? order.parts?.[0]?.start_date ?? null)
  );
  const [endDate, setEndDate] = useState<string>(
    normalizeDate(order.end_date ?? order.parts?.[0]?.end_date ?? null)
  );
  const [minIntervalMinutes, setMinIntervalMinutes] = useState<string>(
    order.min_interval_minutes != null
      ? String(order.min_interval_minutes)
      : order.parts?.[0]?.min_interval_minutes != null
        ? String(order.parts[0].min_interval_minutes)
        : ''
  );
  const [maxDosesPer24h, setMaxDosesPer24h] = useState<string>(
    order.max_doses_per_24h != null
      ? String(order.max_doses_per_24h)
      : order.parts?.[0]?.max_doses_per_24h != null
        ? String(order.parts[0].max_doses_per_24h)
        : ''
  );
  const [reason, setReason] = useState<string>('');

  const addTime = () => {
    setErrorMsg(null);
    const t0 = timeInput.trim();
    if (!t0) return;
    if (!TIME_RE.test(t0)) {
      setTimeErr(eh.scheduleInvalidTime);
      return;
    }
    if (isAnchoredRoutine && times.length >= (requiredSlots ?? 0)) {
      const slotCount = requiredSlots ?? 0;
      setTimeErr(
        `${order.frequency} locks ${slotCount} time slot${
          slotCount > 1 ? 's' : ''
        } — you cannot add more.`
      );
      return;
    }
    const [h, m] = t0.split(':').map(Number);
    const normalized = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    if (times.includes(normalized)) {
      setTimeErr('This time is already on the schedule.');
      return;
    }
    setTimeErr(null);
    setTimeInput('');
    setTimes([...times, normalized].sort());
  };

  const removeTime = (t: string) => {
    if (isAnchoredRoutine && times.length <= (requiredSlots ?? 0)) {
      const slotCount = requiredSlots ?? 0;
      setTimeErr(
        `${order.frequency} requires at least ${slotCount} time slot${
          slotCount > 1 ? 's' : ''
        } — you cannot remove this one.`
      );
      return;
    }
    setTimes(times.filter((x) => x !== t));
  };

  const toggleWeekday = (key: string) => {
    if (isAnchoredRoutine) return; // locked for daily / BID / TID / QID
    setWeekdays((prev) =>
      prev.includes(key) ? prev.filter((d) => d !== key) : [...prev, key]
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!reason.trim()) {
      setErrorMsg(eh.scheduleReasonRequired);
      return;
    }
    if (isAnchoredRoutine && times.length !== (requiredSlots ?? 0)) {
      const slotCount = requiredSlots ?? 0;
      setErrorMsg(
        `${order.frequency} requires exactly ${slotCount} time slot${
          slotCount > 1 ? 's' : ''
        } — current schedule has ${times.length}.`
      );
      return;
    }
    const ctx = getApiClientContext();
    if (!ctx?.authToken) return;
    setSaving(true);
    try {
      const parsedMinInt = minIntervalMinutes.trim() ? Number(minIntervalMinutes.trim()) : null;
      const parsedMax24h = maxDosesPer24h.trim() ? Number(maxDosesPer24h.trim()) : null;
      const res = await updateEmarOrderSchedule(order.order_id,
        {
          scheduled_times: times,
          weekly_weekdays: weekdays.length > 0 ? weekdays : undefined,
          start_date: startDate || null,
          end_date: endDate || null,
          min_interval_minutes:
            parsedMinInt && Number.isFinite(parsedMinInt) && parsedMinInt > 0 ? parsedMinInt : null,
          max_doses_per_24h:
            parsedMax24h && Number.isFinite(parsedMax24h) && parsedMax24h > 0 ? parsedMax24h : null,
          reason: reason.trim(),
        },
        ctx
      );
      if (res.source === 'live') {
        pushToast({
          title: eh.orderScheduleSavedToast,
          detail: `${order.medication_name} ${order.strength}`,
          tone: 'matcha',
        });
        onSaved(res.data);
        onClose();
      }
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err));
    } finally {
      setSaving(false);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="fixed inset-0" aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        className="relative z-10 w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-[var(--text-primary)] shadow-2xl space-y-5"
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
          <div className="space-y-1">
            <h3 className="text-base font-semibold text-white">{eh.orderScheduleDrawerTitle}</h3>
            <p className="text-xs text-[var(--text-secondary)]">
              {residentName}{' '}
              <span className="font-mono text-[var(--text-muted)]">({order.resident_mrn ?? '—'})</span>
              {order.rx_number && (
                <span className="ml-2 rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                  {order.rx_number}
                </span>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 bg-white/[0.03] p-1.5 text-[var(--text-secondary)] hover:text-white cursor-pointer"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4">
          {/* Sig / Administration Instructions — prescriber directions shown prominently while editing times */}
          {(() => {
            const sig = order.parts?.[0]?.part_instructions ?? '';
            if (!sig && !order.frequency) return null;
            return (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5 space-y-1.5">
                <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                  Sig / Administration Instructions
                </label>
                <p className="text-sm leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
                  {sig || `(No structured instructions on file · ${order.frequency})`}
                </p>
                <p className="text-[10px] text-[var(--text-muted)]">
                  Prescriber directions — schedule times below must match the prescribed frequency.
                </p>
              </div>
            );
          })()}
          <div>
            <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-2">
              {order.medication_name} {order.strength} · {order.route} · {order.frequency}
            </label>
            <p className="text-xs text-[var(--text-muted)]">
              {eh.scheduleTimesLabel} — HH:MM slots; changes write to the audit ledger
            </p>
            <div className="flex flex-wrap gap-2 mt-2">
              {times.map((t) => (
                <span key={t} className="flex items-center gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-mono text-[var(--text-primary)]">
                  {t}
                  <button
                    type="button"
                    onClick={() => removeTime(t)}
                    className="rounded-lg p-0.5 text-[var(--text-muted)] hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                    aria-label={`Remove ${t}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={timeInput}
                  onChange={(e) => {
                    setTimeInput(e.target.value);
                    if (timeErr) setTimeErr(null);
                  }}
                  placeholder={eh.scheduleTimePlaceholder}
                  maxLength={5}
                  className="rounded-lg border border-white/10 bg-[var(--bg-input)] pl-2.5 pr-8 py-1.5 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none w-20"
                />
                <button
                  type="button"
                  onClick={addTime}
                  disabled={!timeInput.trim() || Boolean(timeErr)}
                  className="rounded-lg border border-white/10 bg-indigo-500/15 px-2.5 py-1.5 text-xs font-semibold text-indigo-200 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-indigo-500/25 transition cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus className="h-3 w-3" />
                  {eh.scheduleAddTimeBtn}
                </button>
              </div>
              {timeErr && <span className="text-[10px] text-rose-400 mt-1 flex">{timeErr}</span>}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-2">
              {eh.scheduleRepeatsLabel}
            </label>
            <div className="grid grid-cols-7 gap-1">
              {WEEKDAYS.map((d) => {
                const selected = weekdays.includes(d.key);
                return (
                  <button
                    key={d.key}
                    type="button"
                    onClick={() => toggleWeekday(d.key)}
                    disabled={isAnchoredRoutine}
                    aria-pressed={selected}
                    className={`h-8 rounded-lg border transition flex flex-col items-center justify-center text-xs font-semibold ${
                      selected
                        ? 'bg-indigo-500/20 border-indigo-400 text-indigo-100'
                        : 'bg-[var(--bg-subtle)]/50 border-[var(--border-subtle)] text-[var(--text-muted)]'
                    } ${isAnchoredRoutine ? 'opacity-60 cursor-not-allowed' : ''}`}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
            <p className="text-[10px] text-[var(--text-muted)] mt-1">
              {isAnchoredRoutine
                ? `Locked — every day for ${order.frequency}`
                : weekdays.length === 0
                ? 'Any day'
                : `Weekly on ${weekdays.join(', ')}`}
            </p>
            {isAnchoredRoutine && (
              <p className="text-[10px] text-[var(--text-secondary)] mt-0.5">
                Repeat-on days are locked for {order.frequency}. Only unanchored weekly orders allow free day-of-week selection.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                {eh.scheduleStartDateLabel}
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                {eh.scheduleEndDateLabel}
              </label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                Min Interval (mins) — Cooldown
              </label>
              <input
                type="number"
                min={1}
                placeholder="e.g., 240 for q4h"
                value={minIntervalMinutes}
                onChange={(e) => setMinIntervalMinutes(e.target.value)}
                className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                Max Doses / 24h (Optional)
              </label>
              <input
                type="number"
                min={1}
                placeholder="e.g., 4"
                value={maxDosesPer24h}
                onChange={(e) => setMaxDosesPer24h(e.target.value)}
                className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
              {eh.scheduleReasonLabel} <span className="text-rose-400">*</span>
            </label>
            <textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={eh.scheduleReasonPlaceholder}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
            {reason.trim() && (
              <p className="mt-1 text-[10px] text-indigo-300/80">
                Written to core_audit ledger with this reason.
              </p>
            )}
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-white/10 pt-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-white cursor-pointer"
          >
            {eh.cancelBtn}
          </button>
          <button
            type="button"
            disabled={saving || !reason.trim()}
            onClick={(e) => { e.preventDefault(); void handleSave(e as unknown as React.FormEvent); }}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 transition cursor-pointer disabled:opacity-50"
          >
            <Clock className="h-3.5 w-3.5" />
            {saving ? eh.savingOrderBtn : 'Save Schedule'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
