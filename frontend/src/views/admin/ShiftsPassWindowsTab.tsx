import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Clock,
  Copy,
  Loader2,
  Moon,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import {
  copyClinicalPolicyToFacilities,
  copyCorpShiftDefaultsToCommunities,
  deleteFacilityOverrideShifts,
  fetchClinicalPassPolicy,
  formatFriendlyApiError,
  putFacilityOverrideShifts,
  putOrgDefaultShifts,
  resetFacilityPolicyToCorp,
  saveClinicalPassPolicy,
  type ClinicalPassPolicyRead,
  type ControlledWitnessPolicy,
  type PassTimeBucket,
  type ShiftTemplateInput,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../../features/auth/LiveAuthContext';

interface EditableShiftRow {
  key: string;
  name: string;
  code: string;
  start_time: string;
  end_time: string;
}

const DEFAULT_FREQ_KEYS = ['QD', 'BID', 'TID', 'QID', 'QHS'] as const;

function crossesMidnight(startTime: string, endTime: string): boolean {
  const toMin = (s: string) => {
    const [h, m] = s.split(':').map(Number);
    if (Number.isNaN(h) || Number.isNaN(m)) return -1;
    return h * 60 + m;
  };
  const sm = toMin(startTime);
  const em = toMin(endTime);
  if (sm < 0 || em < 0) return false;
  return em <= sm;
}

export const ShiftsPassWindowsTab: React.FC = () => {
  const {
    activeProperty,
    activePropertyId,
    assignedProperties,
    facilityShiftConfig,
    refreshFacilityShiftConfig,
    isActiveOrgCorporation,
    platformOrganizations,
    getApiClientContext,
    pushToast,
  } = useSymphony();
  const { isPlatformStaff, orgId: liveOrgId, enteredOrgName, profile: liveProfile } = useLiveAuth();

  const activeOrgName =
    (liveOrgId ? platformOrganizations.find((o) => o.id === liveOrgId)?.name : null) ||
    enteredOrgName ||
    'Organization';
  const scopeDisplayName = activeProperty?.name ?? activeOrgName;

  const roleLower = (liveProfile?.active_role ?? '').toLowerCase();
  const isCorpAdmin =
    isPlatformStaff ||
    ['corp_admin', 'org_admin', 'super_admin', 'platform_super_admin', 'platform_impl'].includes(
      roleLower
    );

  const resolvedFacilityId =
    activePropertyId && activePropertyId !== 'all' ? activePropertyId : activeProperty?.id ?? null;

  const [activeSubTab, setActiveSubTab] = useState<'shifts' | 'pass_rounds'>('shifts');
  const [editScope, setEditScope] = useState<'org_default' | 'facility_override'>('facility_override');

  // Pass Rounds & Timing Windows state (moved from Clinical Libraries)
  const [passPolicy, setPassPolicy] = useState<ClinicalPassPolicyRead | null>(null);
  const [polBuckets, setPolBuckets] = useState<PassTimeBucket[]>([
    { id: 'am', label: 'AM', start: '06:00', end: '10:59' },
    { id: 'midday', label: 'Midday', start: '11:00', end: '15:59' },
    { id: 'pm', label: 'PM', start: '16:00', end: '20:59' },
    { id: 'hs', label: 'HS', start: '21:00', end: '05:59' },
  ]);
  const [useShiftsAsRounds, setUseShiftsAsRounds] = useState(false);
  const [witnessPolicy, setWitnessPolicy] = useState<ControlledWitnessPolicy>('c2_only');
  const [polStdBefore, setPolStdBefore] = useState('60');
  const [polStdAfter, setPolStdAfter] = useState('60');
  const [polLibBefore, setPolLibBefore] = useState('120');
  const [polLibAfter, setPolLibAfter] = useState('120');
  const [polTcBefore, setPolTcBefore] = useState('30');
  const [polTcAfter, setPolTcAfter] = useState('30');
  const [savingPolicy, setSavingPolicy] = useState(false);

  const loadPassPolicy = async () => {
    try {
      const res = await fetchClinicalPassPolicy(resolvedFacilityId, getApiClientContext());
      const p = res.data;
      setPassPolicy(p);
      setUseShiftsAsRounds(Boolean(p.use_shifts_as_pass_rounds));
      setWitnessPolicy(p.controlled_admin_witness_policy ?? 'c2_only');
      if (p.pass_time_buckets?.length) setPolBuckets(p.pass_time_buckets);
      setPolStdBefore(String(p.timing_windows?.standard?.before_min ?? 60));
      setPolStdAfter(String(p.timing_windows?.standard?.after_min ?? 60));
      setPolLibBefore(String(p.timing_windows?.liberal?.before_min ?? 120));
      setPolLibAfter(String(p.timing_windows?.liberal?.after_min ?? 120));
      setPolTcBefore(String(p.timing_windows?.strict_time_critical?.before_min ?? 30));
      setPolTcAfter(String(p.timing_windows?.strict_time_critical?.after_min ?? 30));
    } catch {
      // ignore initial fetch failure on mock/0-facility org
    }
  };

  useEffect(() => {
    void loadPassPolicy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedFacilityId]);
  const [shifts, setShifts] = useState<EditableShiftRow[]>([]);
  const [earlyGrace, setEarlyGrace] = useState(60);
  const [lateGrace, setLateGrace] = useState(60);
  const [freqTimes, setFreqTimes] = useState<Record<string, string>>({
    QD: '08:00',
    BID: '08:00, 20:00',
    TID: '08:00, 14:00, 20:00',
    QID: '08:00, 12:00, 17:00, 21:00',
    QHS: '21:00',
  });
  const [saving, setSaving] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [copyModalOpen, setCopyModalOpen] = useState(false);
  const [copyTargetIds, setCopyTargetIds] = useState<string[]>([]);
  const [copyOverwrite, setCopyOverwrite] = useState(true);
  const [copyingDefaults, setCopyingDefaults] = useState(false);

  const clinicalCorpFacilities = assignedProperties.filter((p) => p.clinical_enabled);

  const handleCopyDefaultsToCommunities = async () => {
    if (copyTargetIds.length === 0) return;
    setCopyingDefaults(true);
    try {
      const res = await copyCorpShiftDefaultsToCommunities(
        {
          target_facility_ids: copyTargetIds,
          overwrite_custom_overrides: copyOverwrite,
        },
        getApiClientContext()
      );
      pushToast({
        title: 'Corporate Shift Defaults Applied',
        detail: `Updated ${res.data.copied_count} clinical community(ies).`,
        tone: 'matcha',
      });
      setCopyModalOpen(false);
      await refreshFacilityShiftConfig();
    } catch (err) {
      pushToast({
        title: 'Unable to copy shift defaults',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setCopyingDefaults(false);
    }
  };

  useEffect(() => {
    if (!facilityShiftConfig) return;
    setShifts(
      facilityShiftConfig.shifts.map((s, idx) => ({
        key: s.id || `${s.code}-${idx}`,
        name: s.name,
        code: s.code,
        start_time: s.start_time,
        end_time: s.end_time,
      }))
    );
    setEarlyGrace(facilityShiftConfig.early_grace_minutes ?? 60);
    setLateGrace(facilityShiftConfig.late_grace_minutes ?? 60);
    const nextFreq: Record<string, string> = {};
    for (const k of DEFAULT_FREQ_KEYS) {
      const arr = facilityShiftConfig.default_frequency_times?.[k];
      nextFreq[k] = Array.isArray(arr) ? arr.join(', ') : '';
    }
    setFreqTimes(nextFreq);
    if (isActiveOrgCorporation) {
      if (!resolvedFacilityId) {
        setEditScope('org_default');
      } else {
        setEditScope(
          facilityShiftConfig.source === 'facility_override'
            ? 'facility_override'
            : isCorpAdmin
              ? 'org_default'
              : 'facility_override'
        );
      }
    } else {
      setEditScope('facility_override');
    }
  }, [facilityShiftConfig, isActiveOrgCorporation, isCorpAdmin, resolvedFacilityId]);

  const addShiftRow = () => {
    setShifts((prev) => [
      ...prev,
      {
        key: `new-${Date.now()}`,
        name: `Shift ${prev.length + 1}`,
        code: `SHIFT_${prev.length + 1}`,
        start_time: '07:00',
        end_time: '19:00',
      },
    ]);
  };

  const removeShiftRow = (idx: number) => {
    setShifts((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));
  };

  const moveShiftRow = (idx: number, dir: -1 | 1) => {
    setShifts((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const parseFreqPayload = (): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const k of DEFAULT_FREQ_KEYS) {
      const raw = (freqTimes[k] || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => /^\d{2}:\d{2}$/.test(s));
      if (raw.length > 0) out[k] = raw;
    }
    return out;
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (shifts.length === 0) return;
    setSaving(true);
    try {
      const shiftInputs: ShiftTemplateInput[] = shifts.map((s, idx) => ({
        name: s.name.trim() || `Shift ${idx + 1}`,
        code: s.code.trim() || s.name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_'),
        start_time: s.start_time,
        end_time: s.end_time,
        display_order: idx + 1,
      }));
      const payload = {
        shifts: shiftInputs,
        early_grace_minutes: Math.max(0, Math.min(240, Number(earlyGrace) || 0)),
        late_grace_minutes: Math.max(0, Math.min(240, Number(lateGrace) || 0)),
        default_frequency_times: parseFreqPayload(),
      };

      if (isActiveOrgCorporation && editScope === 'org_default') {
        await putOrgDefaultShifts(payload, getApiClientContext());
        pushToast({
          title: 'Corporate default shifts saved',
          detail: `${shiftInputs.length} shifts · ±${payload.early_grace_minutes}/${payload.late_grace_minutes}m grace window`,
          tone: 'matcha',
        });
      } else {
        await putFacilityOverrideShifts(payload, getApiClientContext(), resolvedFacilityId);
        pushToast({
          title: isActiveOrgCorporation
            ? 'Facility shift override saved'
            : 'Community shifts & pass windows saved',
          detail: `${scopeDisplayName} · ${shiftInputs.length} shifts`,
          tone: 'matcha',
        });
      }
      await refreshFacilityShiftConfig();
    } catch (err) {
      pushToast({
        title: 'Unable to save shift configuration',
        detail: formatFriendlyApiError(err, 'Save failed.'),
        tone: 'coral',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRevertToCorporateDefaults = async () => {
    if (!resolvedFacilityId) return;
    setReverting(true);
    try {
      await deleteFacilityOverrideShifts(getApiClientContext(), resolvedFacilityId);
      await refreshFacilityShiftConfig();
      pushToast({
        title: 'Reverted to Corporate Defaults',
        detail: `${scopeDisplayName} now inherits organization shift templates.`,
        tone: 'amber',
      });
    } catch (err) {
      pushToast({
        title: 'Unable to revert facility override',
        detail: formatFriendlyApiError(err),
        tone: 'coral',
      });
    } finally {
      setReverting(false);
    }
  };

  const canEditSelectedScope =
    !isActiveOrgCorporation || editScope === 'facility_override' || isCorpAdmin;

  return (
    <div className="space-y-5">
      {/* Sub-tab switcher: Staff Shifts vs Pass Rounds & Timing Windows */}
      <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1 text-xs gap-1">
        <button
          type="button"
          onClick={() => setActiveSubTab('shifts')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
            activeSubTab === 'shifts'
              ? 'bg-[var(--accent-primary)] text-white'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Clock className="h-3.5 w-3.5" />
          Staff Shifts
        </button>
        <button
          type="button"
          onClick={() => setActiveSubTab('pass_rounds')}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold cursor-pointer ${
            activeSubTab === 'pass_rounds'
              ? 'bg-[var(--accent-primary)] text-white'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          Pass Rounds &amp; Timing Windows
        </button>
      </div>

      {activeSubTab === 'shifts' && (
      <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
              <Clock className="h-4 w-4 text-[var(--accent-primary)]" />
              {isActiveOrgCorporation
                ? `Shifts & Pass Windows · ${scopeDisplayName}`
                : `Community Shifts & Pass Windows · ${scopeDisplayName}`}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {isActiveOrgCorporation
                ? 'Configure organization-wide shift templates or customize pass windows for this facility. Overnight shifts automatically handle midnight rollover.'
                : 'Configure this community’s medication pass shifts, early/late grace windows, and default administration times.'}
            </p>
          </div>

          {isActiveOrgCorporation && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setEditScope('org_default')}
                  className={`rounded-lg px-3 py-1 font-medium cursor-pointer ${
                    editScope === 'org_default'
                      ? 'bg-[var(--accent-primary)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Corporate Defaults {!isCorpAdmin && '(Read-Only)'}
                </button>
                {resolvedFacilityId && (
                  <button
                    type="button"
                    onClick={() => setEditScope('facility_override')}
                    className={`rounded-lg px-3 py-1 font-medium cursor-pointer ${
                      editScope === 'facility_override'
                        ? 'bg-[var(--accent-primary)] text-white'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    Facility Override
                  </button>
                )}
              </div>

              {isCorpAdmin && clinicalCorpFacilities.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setCopyTargetIds(clinicalCorpFacilities.map((f) => f.id));
                    setCopyModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25 cursor-pointer"
                >
                  Copy Defaults to Communities…
                </button>
              )}

              {facilityShiftConfig?.source === 'facility_override' && resolvedFacilityId && (
                <button
                  type="button"
                  disabled={reverting}
                  onClick={() => void handleRevertToCorporateDefaults()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-50 cursor-pointer"
                >
                  {reverting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3.5 w-3.5" />
                  )}
                  Reset to Corporate Defaults
                </button>
              )}
            </div>
          )}
        </div>

        {/* Shift Templates Table */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              Shift Schedule Templates ({shifts.length})
            </span>
            {canEditSelectedScope && (
              <button
                type="button"
                onClick={addShiftRow}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Shift
              </button>
            )}
          </div>

          <div className="space-y-2">
            {shifts.map((row, idx) => {
              const isOvernight = crossesMidnight(row.start_time, row.end_time);
              return (
                <div
                  key={row.key}
                  className="grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 sm:grid-cols-12 items-center"
                >
                  <div className="sm:col-span-3">
                    <label className="mb-0.5 block text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Shift Name
                    </label>
                    <input
                      type="text"
                      disabled={!canEditSelectedScope}
                      value={row.name}
                      onChange={(e) =>
                        setShifts((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, name: e.target.value } : item
                          )
                        )
                      }
                      placeholder="Day / 7a-7p"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] disabled:opacity-60"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-0.5 block text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Code
                    </label>
                    <input
                      type="text"
                      disabled={!canEditSelectedScope}
                      value={row.code}
                      onChange={(e) =>
                        setShifts((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, code: e.target.value.toUpperCase() } : item
                          )
                        )
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] disabled:opacity-60"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-0.5 block text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Start
                    </label>
                    <input
                      type="time"
                      disabled={!canEditSelectedScope}
                      value={row.start_time}
                      onChange={(e) =>
                        setShifts((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, start_time: e.target.value } : item
                          )
                        )
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] disabled:opacity-60"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-0.5 block text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      End
                    </label>
                    <input
                      type="time"
                      disabled={!canEditSelectedScope}
                      value={row.end_time}
                      onChange={(e) =>
                        setShifts((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, end_time: e.target.value } : item
                          )
                        )
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] disabled:opacity-60"
                    />
                  </div>
                  <div className="sm:col-span-3 flex items-center justify-end gap-1.5 pt-3 sm:pt-0">
                    {isOvernight && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                        <Moon className="h-2.5 w-2.5" />
                        Crosses Midnight
                      </span>
                    )}
                    {canEditSelectedScope && (
                      <>
                        <button
                          type="button"
                          onClick={() => moveShiftRow(idx, -1)}
                          disabled={idx === 0}
                          className="rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
                          title="Move up"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveShiftRow(idx, 1)}
                          disabled={idx === shifts.length - 1}
                          className="rounded-lg border border-[var(--border-subtle)] p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
                          title="Move down"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeShiftRow(idx)}
                          disabled={shifts.length <= 1}
                          className="rounded-lg border border-rose-500/30 p-1 text-rose-300 hover:bg-rose-500/15 disabled:opacity-30 cursor-pointer"
                          title="Remove shift"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Pass Grace Windows */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 border-t border-[var(--border-subtle)] pt-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-primary)]">
              Early Pass Grace Window (minutes)
            </label>
            <input
              type="number"
              min={0}
              max={240}
              disabled={!canEditSelectedScope}
              value={earlyGrace}
              onChange={(e) => setEarlyGrace(Number(e.target.value))}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] disabled:opacity-60"
            />
            <p className="mt-1 text-[11px] text-[var(--text-muted)]">
              Doses given earlier than this window before scheduled time flag as early variances.
            </p>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-primary)]">
              Late Pass Grace Window (minutes)
            </label>
            <input
              type="number"
              min={0}
              max={240}
              disabled={!canEditSelectedScope}
              value={lateGrace}
              onChange={(e) => setLateGrace(Number(e.target.value))}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] disabled:opacity-60"
            />
            <p className="mt-1 text-[11px] text-[var(--text-muted)]">
              Used for Med Pass overdue badges and Missed &amp; Timing Variance reports.
            </p>
          </div>
        </div>

        {/* Default Frequency Administration Times */}
        <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
          <div>
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              Default Frequency Administration Times (HH:MM, comma-separated)
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              Auto-populates scheduled slots when accepting pharmacy orders or editing order schedules.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
            {DEFAULT_FREQ_KEYS.map((freqKey) => (
              <div key={freqKey}>
                <label className="mb-1 block font-mono text-[11px] font-semibold text-[var(--text-secondary)]">
                  {freqKey}
                </label>
                <input
                  type="text"
                  disabled={!canEditSelectedScope}
                  value={freqTimes[freqKey] ?? ''}
                  onChange={(e) =>
                    setFreqTimes((prev) => ({ ...prev, [freqKey]: e.target.value }))
                  }
                  placeholder="08:00, 20:00"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] disabled:opacity-60"
                />
              </div>
            ))}
          </div>
        </div>

        {canEditSelectedScope && (
          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={saving}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {isActiveOrgCorporation && editScope === 'org_default'
                ? 'Save Corporate Defaults'
                : isActiveOrgCorporation
                  ? 'Save Facility Override'
                  : 'Save Community Shifts'}
            </button>
          </div>
        )}
      </section>

      {/* Copy Corporate Shift Defaults to Communities Modal */}
      {copyModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
          onClick={() => setCopyModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
          >
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Copy Corporate Shift Defaults to Communities
              </h3>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Select clinical communities under {activeOrgName} to apply Corporate Shift Templates, Grace Windows, and Frequency Times.
              </p>
            </div>

            <div className="flex items-center justify-between text-xs">
              <button
                type="button"
                onClick={() =>
                  setCopyTargetIds(
                    copyTargetIds.length === clinicalCorpFacilities.length
                      ? []
                      : clinicalCorpFacilities.map((f) => f.id)
                  )
                }
                className="font-semibold text-[var(--accent-primary)] hover:underline cursor-pointer"
              >
                {copyTargetIds.length === clinicalCorpFacilities.length
                  ? 'Deselect All'
                  : 'Select All Clinical Communities'}
              </button>
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                {copyTargetIds.length} / {clinicalCorpFacilities.length} selected
              </span>
            </div>

            <div className="max-h-60 overflow-y-auto space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5">
              {clinicalCorpFacilities.map((fac) => {
                const checked = copyTargetIds.includes(fac.id);
                return (
                  <label
                    key={fac.id}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs cursor-pointer ${
                      checked
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold truncate">{fac.name}</div>
                      <div className="font-mono text-[10px] text-[var(--text-muted)]">
                        {fac.fac_code ?? fac.id} · {fac.property_type}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setCopyTargetIds((prev) =>
                          prev.includes(fac.id)
                            ? prev.filter((id) => id !== fac.id)
                            : [...prev, fac.id]
                        )
                      }
                      className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                    />
                  </label>
                );
              })}
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={copyOverwrite}
                onChange={(e) => setCopyOverwrite(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
              />
              Overwrite existing facility-level custom shift overrides
            </label>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCopyModalOpen(false)}
                className="rounded-xl border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={copyingDefaults || copyTargetIds.length === 0}
                onClick={() => void handleCopyDefaultsToCommunities()}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="rounded-xl px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-45 cursor-pointer"
              >
                {copyingDefaults ? 'Applying…' : `Apply to ${copyTargetIds.length} Community(ies)`}
              </button>
            </div>
          </div>
        </div>
      )}
    </form>
      )}

      {activeSubTab === 'pass_rounds' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSavingPolicy(true);
            const scope: 'corporate' | 'facility' = resolvedFacilityId ? 'facility' : 'corporate';
            void saveClinicalPassPolicy(
              {
                scope,
                facility_id: scope === 'facility' ? resolvedFacilityId : null,
                library_source_mode: passPolicy?.library_source_mode ?? 'both',
                use_shifts_as_pass_rounds: useShiftsAsRounds,
                controlled_admin_witness_policy: witnessPolicy,
                pass_time_buckets: polBuckets,
                timing_windows: {
                  standard: {
                    before_min: Math.max(5, Number(polStdBefore) || 60),
                    after_min: Math.max(5, Number(polStdAfter) || 60),
                  },
                  liberal: {
                    before_min: Math.max(5, Number(polLibBefore) || 120),
                    after_min: Math.max(5, Number(polLibAfter) || 120),
                  },
                  strict_time_critical: {
                    before_min: Math.max(5, Number(polTcBefore) || 30),
                    after_min: Math.max(5, Number(polTcAfter) || 30),
                  },
                },
              },
              getApiClientContext()
            )
              .then(() => {
                pushToast({
                  title: 'Pass Rounds & Timing Windows Saved',
                  detail: useShiftsAsRounds
                    ? 'Today pass-round filters now mirror your active Staff Shifts.'
                    : 'Custom pass-round buckets and timing grace windows updated.',
                  tone: 'matcha',
                });
                return loadPassPolicy();
              })
              .catch((err) =>
                pushToast({
                  title: 'Unable to save pass policy',
                  detail: formatFriendlyApiError(err),
                  tone: 'coral',
                })
              )
              .finally(() => setSavingPolicy(false));
          }}
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Pass Rounds &amp; Timing Windows · {scopeDisplayName}
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Customize AM/Midday/PM/HS labels and clock bounds, mirror Staff Shifts as pass rounds, and tune Standard / Liberal / Time-Critical grace minutes.
              </p>
            </div>
            <span
              className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                resolvedFacilityId && passPolicy?.source !== 'facility_override'
                  ? 'border-indigo-400/35 bg-indigo-500/15 text-indigo-200'
                  : 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
              }`}
            >
              {resolvedFacilityId
                ? passPolicy?.source === 'facility_override'
                  ? 'Custom Facility Override'
                  : 'Inheriting Corporate Defaults'
                : 'Corporate Default Policy'}
            </span>
          </div>

          {/* Use Staff Shifts as Pass Rounds toggle */}
          <label className="flex items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 cursor-pointer">
            <input
              type="checkbox"
              checked={useShiftsAsRounds}
              onChange={(e) => setUseShiftsAsRounds(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--accent-primary)]"
            />
            <div>
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                Use Staff Shifts as Pass Rounds
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                When enabled, the Today Med Pass filter bar automatically mirrors this community&apos;s active Staff Shifts (e.g., Day / Evening / Night) instead of separate AM/Midday/PM/HS buckets.
              </div>
            </div>
          </label>

          {!useShiftsAsRounds && (
            <div className="space-y-2">
              <label className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Pass Time Buckets (Labels &amp; Clock Boundaries)
              </label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {polBuckets.map((b, idx) => (
                  <div
                    key={b.id}
                    className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5"
                  >
                    <input
                      type="text"
                      value={b.label}
                      onChange={(e) =>
                        setPolBuckets((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x))
                        )
                      }
                      className="w-28 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 text-xs font-semibold text-[var(--text-primary)]"
                    />
                    <input
                      type="text"
                      value={b.start}
                      onChange={(e) =>
                        setPolBuckets((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, start: e.target.value } : x))
                        )
                      }
                      className="w-20 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                    />
                    <span className="text-xs text-[var(--text-muted)]">→</span>
                    <input
                      type="text"
                      value={b.end}
                      onChange={(e) =>
                        setPolBuckets((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, end: e.target.value } : x))
                        )
                      }
                      className="w-20 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <label className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Controlled Substance 2nd Witness Policy
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  { id: 'none', label: 'Off / None', desc: 'Single nurse sign-off unless partial waste > 0' },
                  { id: 'c2_only', label: 'Schedule II Only (Default)', desc: '2nd witness PIN required for C-II Given' },
                  { id: 'all_controlled', label: 'All Controlled (C-II–C-V)', desc: '2nd witness PIN required for all DEA C-II–C-V' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setWitnessPolicy(opt.id)}
                  className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                    witnessPolicy === opt.id
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]'
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--text-primary)]">{opt.label}</div>
                  <div className="text-[10.5px] text-[var(--text-muted)]">{opt.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Timing Mode Grace Windows (Before / After Minutes)
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 space-y-2">
                <div className="text-xs font-semibold text-[var(--text-primary)]">Standard</div>
                <div className="grid grid-cols-2 gap-2">
                  <input type="number" value={polStdBefore} onChange={(e) => setPolStdBefore(e.target.value)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]" placeholder="Before" />
                  <input type="number" value={polStdAfter} onChange={(e) => setPolStdAfter(e.target.value)} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]" placeholder="After" />
                </div>
              </div>
              <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/[0.06] p-3 space-y-2">
                <div className="text-xs font-semibold text-emerald-200">Liberal (±120m default)</div>
                <div className="grid grid-cols-2 gap-2">
                  <input type="number" value={polLibBefore} onChange={(e) => setPolLibBefore(e.target.value)} className="rounded-lg border border-emerald-400/25 bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]" placeholder="Before" />
                  <input type="number" value={polLibAfter} onChange={(e) => setPolLibAfter(e.target.value)} className="rounded-lg border border-emerald-400/25 bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]" placeholder="After" />
                </div>
              </div>
              <div className="rounded-xl border border-rose-400/30 bg-rose-500/[0.06] p-3 space-y-2">
                <div className="text-xs font-semibold text-rose-200">Time-Critical (±30m default)</div>
                <div className="grid grid-cols-2 gap-2">
                  <input type="number" value={polTcBefore} onChange={(e) => setPolTcBefore(e.target.value)} className="rounded-lg border border-rose-400/25 bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]" placeholder="Before" />
                  <input type="number" value={polTcAfter} onChange={(e) => setPolTcAfter(e.target.value)} className="rounded-lg border border-rose-400/25 bg-[var(--bg-input)] px-2 py-1 font-mono text-xs text-[var(--text-primary)]" placeholder="After" />
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
            <div className="flex flex-wrap items-center gap-2">
              {isCorpAdmin && isActiveOrgCorporation && !resolvedFacilityId && (
                <button
                  type="button"
                  onClick={() =>
                    void copyClinicalPolicyToFacilities(getApiClientContext())
                      .then((r) =>
                        pushToast({
                          title: 'Copied Policy to All Communities',
                          detail: `${r.data.reset_overrides_count} community override(s) reset to Corporate Defaults.`,
                          tone: 'matcha',
                        })
                      )
                      .catch((err) =>
                        pushToast({ title: 'Copy failed', detail: formatFriendlyApiError(err), tone: 'coral' })
                      )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/35 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-500/25 cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy Policy to All Communities
                </button>
              )}
              {resolvedFacilityId && isActiveOrgCorporation && (
                <button
                  type="button"
                  onClick={() =>
                    void resetFacilityPolicyToCorp(resolvedFacilityId, getApiClientContext())
                      .then(() => {
                        pushToast({
                          title: 'Reverted to Corporate Defaults',
                          detail: 'Facility now inherits the Corporate pass rounds & timing windows.',
                          tone: 'amber',
                        });
                        return loadPassPolicy();
                      })
                      .catch((err) =>
                        pushToast({ title: 'Reset failed', detail: formatFriendlyApiError(err), tone: 'coral' })
                      )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Use Corporate Defaults
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={savingPolicy}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {savingPolicy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save Pass Policy
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
