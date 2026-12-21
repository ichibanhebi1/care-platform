import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Clock,
  Loader2,
  Moon,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import {
  copyCorpShiftDefaultsToCommunities,
  deleteFacilityOverrideShifts,
  formatFriendlyApiError,
  putFacilityOverrideShifts,
  putOrgDefaultShifts,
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

  const [editScope, setEditScope] = useState<'org_default' | 'facility_override'>('facility_override');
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
  );
};
