import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, Plus, RefreshCw } from 'lucide-react';
import {
  fetchVitalDefinitions,
  recordVitalReading,
  type AdminVitalReadingInput,
  type VitalDefinitionRead,
  type VitalReadingCreate,
  type VitalsSnapshot,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import type { MarBoardOrder } from '../../api';

interface VitalsCaptureProps {
  order: MarBoardOrder;
  residentId: string;
  onRecorded?: () => void;
  onReadingsChange?: (
    readings: AdminVitalReadingInput[],
    snapshotPatch: Partial<VitalsSnapshot>
  ) => void;
  onRequiredDefsChange?: (defs: Array<{ code: string; name: string }>) => void;
}

/**
 * Vitals Capture — renders a reading input for every vital listed in
 * order.required_vital_ids (resolved against the vital-definitions catalog).
 *
 * Composite BP (is_composite or code 'bp') is captured as Systolic + Diastolic
 * inputs and posted against the catalog's SBP and DBP definition IDs
 * (even if only 'BP' was selected in required_vital_ids). Every reading is
 * persisted via POST /emar/vital-readings against its vital_definition_id so
 * it appears in the resident's Vitals Reports automatically.
 */
export function VitalsCapture({
  order,
  residentId,
  onRecorded,
  onReadingsChange,
  onRequiredDefsChange,
}: VitalsCaptureProps) {
  const { getApiClientContext, pushToast } = useSymphony();
  const [definitions, setDefinitions] = useState<VitalDefinitionRead[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [values, setValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Resolve required vital IDs to catalog definitions, expanding composite BP
  // into its SBP + DBP children so both readings are captured.
  const requiredDefs = useMemo(() => {
    if (!order.required_vital_ids?.length) return [];
    const byId = new Map<string, VitalDefinitionRead>(
      definitions.map((d) => [d.id, d])
    );
    const byCode = new Map<string, VitalDefinitionRead>(
      definitions.map((d) => [d.code.toLowerCase(), d])
    );
    const defs: VitalDefinitionRead[] = [];
    const seen = new Set<string>();
    const add = (d: VitalDefinitionRead | undefined) => {
      if (!d || seen.has(d.id)) return;
      seen.add(d.id);
      defs.push(d);
    };
    for (const id of order.required_vital_ids) {
      const d = byId.get(id);
      if (!d) continue;
      if (d.is_composite || d.code.toLowerCase() === 'bp') {
        // Expand composite BP into SBP + DBP from the catalog.
        add(byCode.get('sbp'));
        add(byCode.get('dbp'));
      } else {
        add(d);
      }
    }
    return defs;
  }, [definitions, order.required_vital_ids]);

  // When both SBP and DBP definitions are present in requiredDefs, render them
  // as one paired BP row under SBP (DBP is skipped to avoid duplication).
  const hasCompositeBP =
    requiredDefs.some((d) => d.code.toLowerCase() === 'sbp') &&
    requiredDefs.some((d) => d.code.toLowerCase() === 'dbp');

  useEffect(() => {
    onRequiredDefsChange?.(
      requiredDefs.map((def) => ({ code: def.code, name: def.name }))
    );
  }, [requiredDefs, onRequiredDefsChange]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const ctx = getApiClientContext();
    fetchVitalDefinitions(ctx)
      .then((res) => {
        if (!cancelled) setDefinitions(res.data ?? []);
      })
      .catch(() => {
        if (!cancelled) setDefinitions([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [getApiClientContext]);

  const handleChange = (defId: string, value: string) => {
    setValues((prev) => ({ ...prev, [defId]: value }));
  };

  // Propagate live vital readings + numeric snapshot patch to parent AdministerMedModal
  // so vitals persist cleanly with vital_definition_id on Administer and feed live hold-rule checks.
  useEffect(() => {
    if (!onReadingsChange) return;
    const readings: AdminVitalReadingInput[] = [];
    const snapshotPatch: Partial<VitalsSnapshot> = {};
    for (const def of requiredDefs) {
      const raw = values[def.id];
      if (raw === undefined || raw.trim() === '') continue;
      const numeric = Number(raw);
      const isNum = Number.isFinite(numeric);
      readings.push({
        vital_definition_id: def.id,
        value_numeric: isNum ? numeric : null,
        value_text: isNum ? null : raw.trim(),
        unit: def.unit || null,
        notes: `Captured during med pass for ${order.medication_name}`,
      });
      if (isNum) {
        const code = def.code.toLowerCase();
        if (code === 'sbp' || code === 'bp_systolic' || code === 'systolic') {
          snapshotPatch.sbp = numeric;
        } else if (code === 'dbp' || code === 'bp_diastolic' || code === 'diastolic') {
          snapshotPatch.dbp = numeric;
        } else if (code === 'hr' || code === 'pulse' || code === 'heart_rate') {
          snapshotPatch.hr = numeric;
        } else if (code === 'bg' || code === 'glucose' || code === 'blood_glucose') {
          snapshotPatch.bg = numeric;
        } else {
          (snapshotPatch as Record<string, number>)[code] = numeric;
        }
      }
    }
    onReadingsChange(readings, snapshotPatch);
  }, [values, requiredDefs, order.medication_name, onReadingsChange]);

  const handleSubmit = useCallback(async () => {
    const ctx = getApiClientContext();
    if (!ctx?.authToken) {
      setError('Not authenticated — cannot record vital readings.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const recorded: Array<Promise<unknown>> = [];
      for (const def of requiredDefs) {
        const raw = values[def.id];
        if (raw === undefined || raw.trim() === '') continue;
        const numeric = Number(raw);
        const payload: VitalReadingCreate = {
          resident_id: residentId,
          vital_definition_id: def.id,
          value_numeric: Number.isFinite(numeric) ? numeric : undefined,
          value_text: Number.isFinite(numeric) ? undefined : raw.trim() || null,
          unit: def.unit || undefined,
          order_id: order.order_id,
          notes: `Captured during med pass for ${order.medication_name}`,
        };
        recorded.push(
          recordVitalReading(payload, ctx).catch((err) => {
            pushToast({
              title: 'Vital reading failed',
              detail: `${def.name}: ${
                err instanceof Error ? err.message : String(err)
              }`,
              tone: 'amber',
            });
          })
        );
      }
      await Promise.all(recorded);
      pushToast({
        title: 'Vitals recorded',
        detail: `${requiredDefs.length} reading(s) saved for ${order.medication_name}`,
        tone: 'matcha',
      });
      onRecorded?.();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to record vital readings.'
      );
    } finally {
      setSubmitting(false);
    }
  }, [order, residentId, requiredDefs, values, getApiClientContext, pushToast, onRecorded]);

  if (loading) {
    return (
      <div className="h-10 flex items-center justify-center text-[var(--text-muted)] text-[10px]">
        <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0 mr-1.5" />
        Loading vital definitions…
      </div>
    );
  }

  if (requiredDefs.length === 0) return null;

  return (
    <div className="rounded-2xl border border-indigo-400/25 bg-indigo-500/[0.04] p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold text-indigo-200 flex items-center gap-1.5">
          <Activity className="h-3.5 w-3.5 text-indigo-400" />
          Required Vitals Capture
        </span>
        {error && <span className="text-[9px] text-rose-400">{error}</span>}
      </div>
      <p className="text-[9px] text-[var(--text-muted)]">
        Capture the vitals required before administering
        <span className="font-medium text-white">{order.medication_name}</span>.
      </p>
      <div className="space-y-2">
        {requiredDefs.map((def: VitalDefinitionRead) => {
          const showSBP = def.code.toLowerCase() === 'sbp';
          const showDBP = def.code.toLowerCase() === 'dbp';
          // When SBP + DBP are both present, render them as one paired row
          // under SBP only (DBP is skipped to avoid duplication).
          if (hasCompositeBP && (showSBP || showDBP)) {
            if (!showSBP) return null;
            const dbp = requiredDefs.find(
              (d: VitalDefinitionRead) => d.code.toLowerCase() === 'dbp'
            );
            return (
              <div
                key={`${def.id}-bp`}
                className="rounded-lg border border-white/10 bg-[var(--bg-input)] p-2.5"
              >
                <label className="block text-[10px] font-medium text-[var(--text-secondary)] mb-1.5 flex items-center gap-1.5">
                  <span className="font-semibold text-white">Blood Pressure (BP)</span>
                  <span className="text-[9px] text-[var(--text-muted)]">
                    {def.unit || ''} / {dbp?.unit || ''}
                  </span>
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <span className="block text-[9px] text-[var(--text-muted)] mb-1">
                      Systolic (SBP)
                    </span>
                    <input
                      type="number"
                      inputMode="numeric"
                      value={values[def.id] ?? ''}
                      onChange={(e) => handleChange(def.id, e.target.value)}
                      placeholder="120"
                      className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-white focus:border-indigo-400 focus:outline-none"
                    />
                  </div>
                  {dbp && (
                    <div>
                      <span className="block text-[9px] text-[var(--text-muted)] mb-1">
                        Diastolic (DBP)
                      </span>
                      <input
                        type="number"
                        inputMode="numeric"
                        value={values[dbp.id] ?? ''}
                        onChange={(e) => handleChange(dbp.id, e.target.value)}
                        placeholder="80"
                        className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-white focus:border-indigo-400 focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              </div>
            );
          }
          return (
            <div
              key={def.id}
              className="rounded-lg border border-white/10 bg-[var(--bg-input)] p-2.5"
            >
              <label className="block text-[10px] font-medium text-[var(--text-secondary)] mb-1.5 flex items-center justify-between gap-1.5">
                <span className="font-semibold text-white">{def.name}</span>
                <span className="text-[9px] text-[var(--text-muted)]">
                  {def.code}{def.unit ? ` · ${def.unit}` : ''}
                </span>
              </label>
              <input
                type={def.input_type === 'numeric' ? 'number' : 'text'}
                inputMode={def.input_type === 'numeric' ? 'numeric' : undefined}
                value={values[def.id] ?? ''}
                onChange={(e) => handleChange(def.id, e.target.value)}
                placeholder={def.input_type === 'numeric' ? '0' : 'Enter value'}
                className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1.5 text-xs tabular-nums text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
          );
        })}
      </div>
      <button
        type="button"
        disabled={submitting}
        onClick={handleSubmit}
        className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/35 bg-indigo-500/15 px-3 py-1.5 text-[10.5px] font-semibold text-indigo-200 hover:bg-indigo-500/25 transition cursor-pointer disabled:opacity-50"
      >
        <Plus className="h-3 w-3" />
        {submitting ? 'Recording…' : 'Record Vitals'}
      </button>
    </div>
  );
}
