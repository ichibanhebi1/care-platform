import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  HeartPulse,
  KeyRound,
  Lock,
  PauseOctagon,
  Pill,
  Scale,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  administerMedicationApi,
  deriveHoldParameters,
  evaluateHoldParameters,
  fetchInventory,
  SymphonyApiError,
  type AdministerMedication,
  type FacilityInventoryRead,
} from '../api';
import { useSymphony } from '../context/SymphonyContext';
import { localizeMedName } from '../i18n';
import type { MedicationOrder, Resident, StaffAccount } from '../types';

interface MedPassAdministerModalProps {
  med: MedicationOrder | null;
  resident: Resident;
  eligibleWitnesses: StaffAccount[];
  onClose: () => void;
}

function fToC(tempF: number): string {
  return (((tempF - 32) * 5) / 9).toFixed(1);
}

export const MedPassAdministerModal: React.FC<MedPassAdministerModalProps> = ({
  med,
  resident,
  eligibleWitnesses,
  onClose,
}) => {
  const {
    activeCommunity,
    activeStateRulebook,
    getApiClientContext,
    administerMedication,
    holdMedication,
    recordVitals,
    locale,
  } = useSymphony();

  const [doseGiven, setDoseGiven] = useState('');
  const [site, setSite] = useState('');
  const [systolicBp, setSystolicBp] = useState('');
  const [diastolicBp, setDiastolicBp] = useState('');
  const [heartRate, setHeartRate] = useState('');
  const [temperatureC, setTemperatureC] = useState('');
  const [oxygenSat, setOxygenSat] = useState('');
  const [respiratoryRate, setRespiratoryRate] = useState('');
  const [painScale, setPainScale] = useState('2');
  const [notes, setNotes] = useState('');
  const [wasRefused, setWasRefused] = useState(false);
  const [refusalReason, setRefusalReason] = useState('');

  // Dual-witness (C-II or Active Controlled Override)
  const [witnessId, setWitnessId] = useState('');
  const [witnessPin, setWitnessPin] = useState('');

  // Facility Inventory Lot Deduction
  const [inventoryItems, setInventoryItems] = useState<FacilityInventoryRead[]>([]);
  const [selectedInventoryId, setSelectedInventoryId] = useState<string>('');

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [apiError, setApiError] = useState<{ status: number; detail: string } | null>(null);

  useEffect(() => {
    if (!med) return;
    setDoseGiven(med.dosage);
    setSite(med.route === 'SubQ' ? 'Abdomen — Right Lower Quadrant' : '');
    setSystolicBp(String(resident.vitals.systolic));
    setDiastolicBp(String(resident.vitals.diastolic));
    setHeartRate(String(resident.vitals.heartRate));
    setTemperatureC(fToC(resident.vitals.tempF));
    setOxygenSat(String(resident.vitals.spo2));
    setRespiratoryRate(String(resident.vitals.respiratoryRate));
    setPainScale(med.isPrn ? '5' : '2');
    setNotes('');
    setWasRefused(false);
    setRefusalReason('');
    setWitnessId(eligibleWitnesses[0]?.id ?? '');
    setWitnessPin('');
    setApiError(null);

    let cancelled = false;
    void fetchInventory(undefined, getApiClientContext()).then((res) => {
      if (cancelled) return;
      setInventoryItems(res.data);
      // Pre-select matching rxcui or medication name lot if available
      const matched =
        res.data.find((item) => med.rxcui && item.rxcui === med.rxcui) ??
        res.data.find((item) =>
          item.medication_name.toLowerCase().includes(med.name.split(' ')[0].toLowerCase())
        );
      setSelectedInventoryId(matched?.id ?? '');
    });

    return () => {
      cancelled = true;
    };
  }, [med, resident, eligibleWitnesses, getApiClientContext]);

  const effectiveSchedule = useMemo(() => {
    if (!med) return 'Legend';
    if (med.controlledOverride) return med.controlledOverride.classification;
    if (med.controlledSchedule) return med.controlledSchedule;
    if (med.isControlled) return 'C-II';
    return 'Legend';
  }, [med]);

  const hasActiveOverride = Boolean(med?.controlledOverride);
  const requiresDualWitness = effectiveSchedule === 'C-II' || hasActiveOverride;

  const holdParams = useMemo(() => deriveHoldParameters(med?.holdRule), [med?.holdRule]);

  const parsedVitals = useMemo(() => {
    const num = (v: string): number | null => {
      if (!v.trim()) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    return {
      systolic_bp: num(systolicBp),
      diastolic_bp: num(diastolicBp),
      heart_rate: num(heartRate),
      temperature: num(temperatureC),
      oxygen_saturation: num(oxygenSat),
      respiratory_rate: num(respiratoryRate),
      pain_scale: num(painScale),
    };
  }, [systolicBp, diastolicBp, heartRate, temperatureC, oxygenSat, respiratoryRate, painScale]);

  const holdBreaches = useMemo(
    () => evaluateHoldParameters(parsedVitals, holdParams),
    [parsedVitals, holdParams]
  );

  const selectedInventoryItem = useMemo(
    () => inventoryItems.find((i) => i.id === selectedInventoryId) ?? null,
    [inventoryItems, selectedInventoryId]
  );

  const selectedStockZero =
    selectedInventoryItem !== null && Number(selectedInventoryItem.quantity_on_hand) <= 0;

  if (!med) return null;

  const localizedName = localizeMedName(med.name, locale);
  const selectedWitness = eligibleWitnesses.find((w) => w.id === witnessId);

  const handleSubmit = async (e: React.FormEvent, explicitHold = false) => {
    e.preventDefault();
    setApiError(null);
    setSubmitting(true);

    const payload: AdministerMedication = {
      medication_order_id: med.id,
      dose_given: doseGiven.trim() || med.dosage,
      site: site.trim() ? site.trim() : null,
      systolic_bp: parsedVitals.systolic_bp,
      diastolic_bp: parsedVitals.diastolic_bp,
      heart_rate: parsedVitals.heart_rate,
      temperature: parsedVitals.temperature,
      oxygen_saturation: parsedVitals.oxygen_saturation,
      respiratory_rate: parsedVitals.respiratory_rate,
      pain_scale: parsedVitals.pain_scale,
      notes: notes.trim() ? notes.trim() : null,
      was_refused: wasRefused,
      refusal_reason: wasRefused && refusalReason.trim() ? refusalReason.trim() : null,
      witness_id: requiresDualWitness ? (witnessId || null) : null,
      witness_pin: requiresDualWitness ? (witnessPin || null) : null,
      inventory_id:
        !explicitHold && !wasRefused && holdBreaches.length === 0 && selectedInventoryId
          ? selectedInventoryId
          : null,
      override_id: med.controlledOverride?.id ?? null,
    };

    try {
      const res = await administerMedicationApi(payload, getApiClientContext(), {
        residentId: resident.id,
        medicationId: med.id,
        route: med.route,
        effectiveSchedule,
        hasActiveOverride,
        holdParameters: holdParams,
        explicitHold,
      });

      // Sync pre-pass vitals back to the resident chart
      if (
        parsedVitals.systolic_bp !== null &&
        parsedVitals.diastolic_bp !== null &&
        parsedVitals.heart_rate !== null
      ) {
        recordVitals(resident.id, {
          systolic: parsedVitals.systolic_bp,
          diastolic: parsedVitals.diastolic_bp,
          heartRate: parsedVitals.heart_rate,
          spo2: parsedVitals.oxygen_saturation ?? resident.vitals.spo2,
          respiratoryRate: parsedVitals.respiratory_rate ?? resident.vitals.respiratoryRate,
        });
      }

      if (res.data.was_held) {
        holdMedication(
          resident.id,
          med.id,
          res.data.hold_reason ||
            holdBreaches.map((b) => b.message).join('; ') ||
            'Vital-sign hold documented (was_held: true)',
          { skipFallbackAudit: true }
        );
      } else {
        const lotLabel = selectedInventoryItem
          ? `${selectedInventoryItem.lot_number ?? selectedInventoryItem.id} (${selectedInventoryItem.storage_location})`
          : undefined;
        administerMedication(resident.id, med.id, {
          witnessStaffName: selectedWitness?.name,
          note:
            notes.trim() ||
            (res.data.was_refused
              ? `Resident refused: ${res.data.refusal_reason ?? 'Refusal documented'}`
              : res.data.inventory_decremented
                ? `Administered via /api/v1/emar/administer · Stock decremented (-1)${
                    lotLabel ? ` from ${lotLabel}` : ''
                  }.`
                : undefined),
          inventoryDecremented: res.data.inventory_decremented,
          inventoryLotLabel: lotLabel,
          overrideApplied: res.data.override_applied,
          wasRefused: res.data.was_refused,
          skipFallbackAudit: true,
        });
      }

      onClose();
    } catch (err) {
      if (err instanceof SymphonyApiError) {
        setApiError({ status: err.status, detail: err.detail });
      } else {
        setApiError({
          status: 500,
          detail: err instanceof Error ? err.message : 'Unable to submit medication pass.',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
      <form
        onSubmit={(e) => void handleSubmit(e, holdBreaches.length > 0)}
        className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-2xl"
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                style={{
                  backgroundColor: requiresDualWitness
                    ? 'var(--accent-primary-soft)'
                    : 'var(--accent-success-soft)',
                  color: requiresDualWitness
                    ? 'var(--accent-primary)'
                    : 'var(--accent-success)',
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] font-semibold"
              >
                {requiresDualWitness ? <Lock className="h-3 w-3" /> : <Pill className="h-3 w-3" />}
                Med-Pass Execution · POST /api/v1/emar/administer
              </span>
              <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                {resident.id} · {med.id}
              </span>
              {effectiveSchedule !== 'Legend' && (
                <span
                  style={{
                    backgroundColor: 'var(--accent-warm-soft)',
                    color: 'var(--accent-warm)',
                  }}
                  className="rounded-md border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-semibold"
                >
                  Effective: {effectiveSchedule} ({activeStateRulebook.stateCode})
                </span>
              )}
            </div>
            <h2 className="mt-1.5 font-serif text-xl text-[var(--text-primary)]">
              {localizedName}{' '}
              <span className="font-sans text-sm font-normal text-[var(--text-secondary)]">
                · {med.dosage} ({med.route}) · {med.frequency}
              </span>
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close med-pass modal"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Structured API Error Banner */}
          {apiError && (
            <div
              style={{
                backgroundColor: 'var(--accent-danger-soft)',
                color: 'var(--accent-danger)',
              }}
              className="flex items-start gap-2.5 rounded-xl border border-[var(--accent-danger)]/40 p-3.5 text-xs"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  HTTP {apiError.status} · Med-Pass Blocked
                </div>
                <p className="mt-0.5 opacity-95">{apiError.detail}</p>
              </div>
            </div>
          )}

          {/* HIGH-VISIBILITY VITAL-SIGN HOLD GUARDRAIL BANNER */}
          {holdBreaches.length > 0 && (
            <div
              style={{
                backgroundColor: 'var(--accent-danger-soft)',
                borderColor: 'color-mix(in srgb, var(--accent-danger) 65%, var(--border-subtle))',
              }}
              className="rounded-2xl border-2 p-4 space-y-2"
            >
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--accent-danger)]">
                <PauseOctagon className="h-4 w-4 shrink-0" />
                Vital-Sign Hold Guardrail Triggered · Do Not Administer
              </div>
              <ul className="space-y-1 text-xs text-[var(--text-primary)] list-disc pl-5 tabular-nums">
                {holdBreaches.map((breach) => (
                  <li key={breach.parameter} className="font-medium">
                    {breach.message}
                  </li>
                ))}
              </ul>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Order rule:{' '}
                <strong className="text-[var(--text-primary)]">{med.holdRule?.label}</strong>.
                Submitting with these vitals records an audited clinical hold (
                <code className="font-mono text-[10.5px]">was_held: true</code>) without decrementing
                inventory. Re-check vitals if readings have stabilized.
              </p>
            </div>
          )}

          {/* Active Controlled Override Notice */}
          {hasActiveOverride && med.controlledOverride && (
            <div
              style={{
                backgroundColor: 'var(--accent-warm-soft)',
                color: 'var(--accent-warm)',
              }}
              className="flex items-start gap-2.5 rounded-xl border border-[var(--accent-warm)]/40 p-3 text-xs"
            >
              <Scale className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  Active Facility Controlled Override ({med.controlledOverride.classification} in{' '}
                  {med.controlledOverride.stateCode})
                </div>
                <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  Override ID:{' '}
                  <code className="font-mono">{med.controlledOverride.id ?? 'local-override'}</code>{' '}
                  · {med.controlledOverride.reason}. Independent clinical witness &amp; shift PIN
                  required.
                </p>
              </div>
            </div>
          )}

          {/* Dose & Administration Site */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                Dose Given *
              </label>
              <input
                type="text"
                required
                value={doseGiven}
                onChange={(e) => setDoseGiven(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                Administration Site (Optional)
              </label>
              <input
                type="text"
                value={site}
                onChange={(e) => setSite(e.target.value)}
                placeholder="e.g., Oral, Right Deltoid, Left Abdomen"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
          </div>

          {/* Pre-Pass Vitals Grid */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <HeartPulse className="h-4 w-4 text-[var(--accent-primary)]" />
                Pre-Pass Vital Signs
              </div>
              {med.holdRule ? (
                <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-card)] border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                  <ShieldCheck className="h-3 w-3 text-[var(--accent-primary)]" />
                  {med.holdRule.label}
                </span>
              ) : (
                <span className="text-[10.5px] text-[var(--text-muted)]">
                  Captured with administration record
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div>
                <label className="block text-[10.5px] font-medium text-[var(--text-secondary)] mb-1">
                  Systolic BP (mmHg)
                </label>
                <input
                  type="number"
                  value={systolicBp}
                  onChange={(e) => setSystolicBp(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-medium text-[var(--text-secondary)] mb-1">
                  Diastolic BP (mmHg)
                </label>
                <input
                  type="number"
                  value={diastolicBp}
                  onChange={(e) => setDiastolicBp(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-medium text-[var(--text-secondary)] mb-1">
                  Heart Rate (bpm)
                </label>
                <input
                  type="number"
                  value={heartRate}
                  onChange={(e) => setHeartRate(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-medium text-[var(--text-secondary)] mb-1">
                  Temp (°C)
                </label>
                <input
                  type="number"
                  step="0.1"
                  value={temperatureC}
                  onChange={(e) => setTemperatureC(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-medium text-[var(--text-secondary)] mb-1">
                  SpO2 (%)
                </label>
                <input
                  type="number"
                  min={50}
                  max={100}
                  value={oxygenSat}
                  onChange={(e) => setOxygenSat(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-medium text-[var(--text-secondary)] mb-1">
                  Resp. Rate (/min)
                </label>
                <input
                  type="number"
                  value={respiratoryRate}
                  onChange={(e) => setRespiratoryRate(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)] tabular-nums"
                />
              </div>
              <div className="col-span-2">
                <label className="flex items-center justify-between text-[10.5px] font-medium text-[var(--text-secondary)] mb-1">
                  <span>Pain Scale (0–10)</span>
                  <span className="font-mono font-semibold text-[var(--text-primary)] tabular-nums">
                    {painScale || '0'} / 10
                  </span>
                </label>
                <input
                  type="range"
                  min={0}
                  max={10}
                  value={painScale || '0'}
                  onChange={(e) => setPainScale(e.target.value)}
                  className="w-full accent-[var(--accent-primary)] cursor-pointer"
                />
              </div>
            </div>
          </div>

          {/* Inventory Stock Deduction Link */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <Boxes className="h-4 w-4 text-[var(--accent-primary)]" />
                Facility Inventory Stock Deduction (Optional)
              </div>
              {selectedInventoryItem && !selectedStockZero && holdBreaches.length === 0 && !wasRefused && (
                <span
                  style={{
                    backgroundColor: 'var(--accent-success-soft)',
                    color: 'var(--accent-success)',
                  }}
                  className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums"
                >
                  Will decrement -1 ({selectedInventoryItem.quantity_on_hand} →{' '}
                  {Math.max(0, Number(selectedInventoryItem.quantity_on_hand) - 1)})
                </span>
              )}
            </div>

            <select
              value={selectedInventoryId}
              onChange={(e) => setSelectedInventoryId(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
            >
              <option value="">No inventory lot deduction (external / blister strip only)</option>
              {inventoryItems.map((item) => {
                const isRxcuiMatch = Boolean(med.rxcui && item.rxcui === med.rxcui);
                return (
                  <option key={item.id} value={item.id}>
                    {isRxcuiMatch ? '★ Match · ' : ''}
                    {item.medication_name} · Lot {item.lot_number ?? 'N/A'} · On Hand:{' '}
                    {item.quantity_on_hand} {item.unit_of_measure} ({item.storage_location})
                  </option>
                );
              })}
            </select>

            {selectedStockZero && (
              <div
                style={{
                  backgroundColor: 'var(--accent-warm-soft)',
                  color: 'var(--accent-warm)',
                }}
                className="flex items-center gap-2 rounded-lg border border-[var(--accent-warm)]/40 px-2.5 py-1.5 text-[11px] font-medium"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Selected lot has 0 units on hand. Administering against this lot will be rejected
                (HTTP 400 Insufficient stock) — choose another lot or restock first.
              </div>
            )}
          </div>

          {/* Dual-Witness SOX SoD Section (Required for C-II or Active Override) */}
          {requiresDualWitness && (
            <div className="rounded-xl border border-[var(--accent-primary)]/40 bg-[var(--accent-primary-soft)]/50 p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-primary)]">
                  <Lock className="h-4 w-4" />
                  Mandatory Independent Clinical Witness (SOX SoD)
                </div>
                <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                  {activeCommunity.name} · Self-witnessing blocked
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                    Licensed Clinical Witness *
                  </label>
                  <select
                    required
                    value={witnessId}
                    onChange={(e) => setWitnessId(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  >
                    {eligibleWitnesses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.credential}) · {w.wingAssignment}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-semibold text-[var(--text-secondary)]">
                      Witness Shift PIN *
                    </label>
                    {selectedWitness && (
                      <button
                        type="button"
                        onClick={() => setWitnessPin(selectedWitness.pinCode)}
                        className="inline-flex items-center gap-1 text-[10px] font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                      >
                        <KeyRound className="h-2.5 w-2.5" />
                        Fill demo PIN
                      </button>
                    )}
                  </div>
                  <input
                    type="password"
                    required
                    autoComplete="off"
                    value={witnessPin}
                    onChange={(e) => setWitnessPin(e.target.value)}
                    placeholder="Enter 6-digit witness shift PIN"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Refusal Toggle & Clinical Notes */}
          <div className="space-y-2.5">
            <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={wasRefused}
                onChange={(e) => setWasRefused(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-[var(--border-subtle)] accent-[var(--accent-warm)]"
              />
              <span>Resident refused dose (was_refused)</span>
            </label>

            {wasRefused && (
              <div>
                <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                  Refusal Reason *
                </label>
                <input
                  type="text"
                  required
                  value={refusalReason}
                  onChange={(e) => setRefusalReason(e.target.value)}
                  placeholder="e.g., Resident declined morning dose; provider notified"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                />
              </div>
            )}

            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                Clinical Notes (Optional)
              </label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Tolerance, resident education, or follow-up notes..."
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-5 py-3.5">
          <div className="text-[10.5px] font-mono text-[var(--text-muted)]">
            {holdBreaches.length > 0
              ? 'Hold guardrail active · will log was_held: true'
              : requiresDualWitness
                ? 'Dual-witness Argon2id PIN + SHA-256 audit'
                : 'Append-only core_audit.ledger verified'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              Cancel
            </button>
            {holdBreaches.length === 0 && !wasRefused && (
              <button
                type="button"
                disabled={submitting}
                onClick={(e) => void handleSubmit(e, true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-warm)]/50 bg-[var(--accent-warm-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-warm)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <PauseOctagon className="h-3.5 w-3.5" />
                Document Hold
              </button>
            )}
            <button
              type="submit"
              disabled={submitting}
              style={{
                backgroundColor:
                  holdBreaches.length > 0
                    ? 'var(--accent-danger)'
                    : wasRefused
                      ? 'var(--accent-warm)'
                      : requiresDualWitness
                        ? 'var(--accent-primary)'
                        : 'var(--accent-success)',
              }}
              className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {holdBreaches.length > 0 ? (
                <>
                  <ShieldAlert className="h-3.5 w-3.5" />
                  {submitting ? 'Documenting Hold…' : 'Document Vital-Sign Hold (was_held)'}
                </>
              ) : wasRefused ? (
                <>
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {submitting ? 'Recording…' : 'Record Resident Refusal'}
                </>
              ) : requiresDualWitness ? (
                <>
                  <Lock className="h-3.5 w-3.5" />
                  {submitting ? 'Verifying Witness…' : 'Co-Sign & Administer'}
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {submitting ? 'Submitting…' : 'Confirm Administration'}
                </>
              )}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
