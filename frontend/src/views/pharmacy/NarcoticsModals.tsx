import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Droplets,
  Lock,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  createNarcoticShiftCount,
  createNarcoticWasteEvent,
  resolveNarcoticDiscrepancy,
  SymphonyApiError,
  type FacilityInventoryRead,
  type NarcoticShiftCountRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

interface ShiftCountModalProps {
  isOpen: boolean;
  inventoryItems: FacilityInventoryRead[];
  onClose: () => void;
  onSuccess: () => Promise<void>;
}

export const ShiftNarcoticCountModal: React.FC<ShiftCountModalProps> = ({
  isOpen,
  inventoryItems,
  onClose,
  onSuccess,
}) => {
  const {
    activeStaff,
    activeCommunity,
    staffAccounts,
    roles,
    getApiClientContext,
    pushToast,
  } = useSymphony();

  const controlledItems = useMemo(
    () =>
      inventoryItems.filter(
        (i) => i.controlled_schedule && i.controlled_schedule !== 'Legend'
      ),
    [inventoryItems]
  );

  // Exclude active clinician & require same-facility clinical witness (SOX SoD)
  const eligibleWitnesses = useMemo(
    () =>
      staffAccounts.filter((s) => {
        if (s.id === activeStaff.id) return false;
        if (s.assignedCommunityId !== activeCommunity.id) return false;
        const r = roles.find((role) => role.id === s.roleId);
        return Boolean(r?.isLicensedClinician);
      }),
    [staffAccounts, activeStaff.id, activeCommunity.id, roles]
  );

  const [selectedInvId, setSelectedInvId] = useState('');
  const [shiftLabel, setShiftLabel] = useState('0700-1500');
  const [witnessId, setWitnessId] = useState('');
  const [witnessPin, setWitnessPin] = useState('');
  const [actualCount, setActualCount] = useState('');
  const [wasteAmount, setWasteAmount] = useState('0');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorAlert, setErrorAlert] = useState<{ status: number; detail: string } | null>(null);

  useEffect(() => {
    if (isOpen) {
      const first = controlledItems[0];
      setSelectedInvId(first?.id ?? '');
      setActualCount(first?.quantity_on_hand ?? '0');
      setWasteAmount('0');
      setWitnessId(eligibleWitnesses[0]?.id ?? '');
      setWitnessPin('');
      setReason('');
      setErrorAlert(null);
    }
  }, [isOpen, controlledItems, eligibleWitnesses]);

  if (!isOpen) return null;

  const selectedItem =
    controlledItems.find((i) => i.id === selectedInvId) ?? controlledItems[0];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem) return;
    setErrorAlert(null);

    if (!witnessId || witnessId === activeStaff.id) {
      setErrorAlert({
        status: 403,
        detail: 'Self-witnessing is prohibited (SOX Segregation of Duties).',
      });
      return;
    }

    setSubmitting(true);
    try {
      const res = await createNarcoticShiftCount(
        {
          facility_id: activeCommunity.id,
          inventory_id: selectedItem.id,
          rxcui: selectedItem.rxcui,
          medication_name: selectedItem.medication_name,
          controlled_schedule: selectedItem.controlled_schedule ?? 'C-II',
          shift_label: shiftLabel,
          outgoing_clinician_id: activeStaff.id,
          incoming_witness_id: witnessId,
          witness_pin: witnessPin.trim(),
          expected_count: Number(selectedItem.quantity_on_hand),
          actual_count: Number(actualCount),
          waste_amount: Number(wasteAmount) || 0,
          clinical_reason: reason.trim() || null,
        },
        getApiClientContext()
      );
      pushToast({
        title: `Shift Count Recorded (${res.data.discrepancy_status})`,
        detail: `${selectedItem.medication_name} · Delta ${res.data.discrepancy_delta}`,
        tone: res.data.discrepancy_status === 'matched' ? 'matcha' : 'coral',
      });
      await onSuccess();
      onClose();
    } catch (err) {
      if (err instanceof SymphonyApiError) {
        setErrorAlert({ status: err.status, detail: err.detail });
      } else {
        setErrorAlert({ status: 500, detail: 'Unable to record shift count.' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-[var(--accent-primary)]">
              <Lock className="h-4 w-4" />
              <h3 className="text-sm font-semibold">
                Dual-Witness Shift Narcotic Count (SOX SoD)
              </h3>
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
              POST /api/v1/narcotics/shift-counts · Outgoing: {activeStaff.name}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {errorAlert && (
          <div
            role="alert"
            style={{
              backgroundColor: 'var(--accent-danger-soft)',
              color: 'var(--accent-danger)',
            }}
            className="rounded-xl border border-[var(--border-subtle)] p-3 text-xs flex items-start gap-2"
          >
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-mono text-[10.5px] font-bold">HTTP {errorAlert.status}</div>
              <div>{errorAlert.detail}</div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Controlled Stock Item
            </label>
            <select
              value={selectedInvId}
              onChange={(e) => {
                setSelectedInvId(e.target.value);
                const found = controlledItems.find((i) => i.id === e.target.value);
                if (found) setActualCount(found.quantity_on_hand);
              }}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
            >
              {controlledItems.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.medication_name} ({i.controlled_schedule} · Exp {i.quantity_on_hand})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Shift Label
            </label>
            <select
              value={shiftLabel}
              onChange={(e) => setShiftLabel(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
            >
              <option value="0700-1500">0700-1500 (Day)</option>
              <option value="1500-2300">1500-2300 (Evening)</option>
              <option value="2300-0700">2300-0700 (Night)</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3 tabular-nums">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Expected
            </label>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs font-bold text-[var(--text-primary)]">
              {selectedItem?.quantity_on_hand ?? '0'}
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Actual Count
            </label>
            <input
              type="number"
              step="0.5"
              min={0}
              required
              value={actualCount}
              onChange={(e) => setActualCount(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Waste Amt
            </label>
            <input
              type="number"
              step="0.5"
              min={0}
              value={wasteAmount}
              onChange={(e) => setWasteAmount(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Incoming Witness (Same Facility, ≠ You)
            </label>
            <select
              required
              value={witnessId}
              onChange={(e) => {
                setWitnessId(e.target.value);
                setErrorAlert(null);
              }}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
            >
              {eligibleWitnesses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.id})
                </option>
              ))}
            </select>
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">
                Witness Shift PIN
              </label>
              <button
                type="button"
                onClick={() => {
                  const w = eligibleWitnesses.find((s) => s.id === witnessId);
                  setWitnessPin(w?.pinCode ?? '123456');
                  setErrorAlert(null);
                }}
                className="font-mono text-[10px] text-[var(--accent-warm)] hover:underline cursor-pointer"
              >
                Fill demo PIN
              </button>
            </div>
            <input
              type="password"
              inputMode="numeric"
              required
              value={witnessPin}
              onChange={(e) => {
                setWitnessPin(e.target.value);
                setErrorAlert(null);
              }}
              placeholder="••••••"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs tracking-[0.25em] text-[var(--text-primary)]"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
            Clinical / Discrepancy Notes (Optional)
          </label>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g., Blister seal intact; matched shift balance"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
          />
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="rounded-lg px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? 'Verifying Witness PIN...' : 'Verify PIN & Sign Shift Count'}
          </button>
        </div>
      </form>
    </div>
  );
};

interface WasteModalProps {
  isOpen: boolean;
  inventoryItems: FacilityInventoryRead[];
  onClose: () => void;
  onSuccess: () => Promise<void>;
}

export const PartialDoseWasteModal: React.FC<WasteModalProps> = ({
  isOpen,
  inventoryItems,
  onClose,
  onSuccess,
}) => {
  const {
    activeStaff,
    activeCommunity,
    staffAccounts,
    roles,
    getApiClientContext,
    pushToast,
  } = useSymphony();

  const controlledItems = useMemo(
    () =>
      inventoryItems.filter(
        (i) => i.controlled_schedule && i.controlled_schedule !== 'Legend'
      ),
    [inventoryItems]
  );

  const eligibleWitnesses = useMemo(
    () =>
      staffAccounts.filter((s) => {
        if (s.id === activeStaff.id) return false;
        if (s.assignedCommunityId !== activeCommunity.id) return false;
        const r = roles.find((role) => role.id === s.roleId);
        return Boolean(r?.isLicensedClinician);
      }),
    [staffAccounts, activeStaff.id, activeCommunity.id, roles]
  );

  const [selectedInvId, setSelectedInvId] = useState('');
  const [wasteAmount, setWasteAmount] = useState('0.5');
  const [witnessId, setWitnessId] = useState('');
  const [witnessPin, setWitnessPin] = useState('');
  const [clinicalReason, setClinicalReason] = useState(
    'Partial dose administered; remainder witnessed & destroyed in Rx Destroyer.'
  );
  const [submitting, setSubmitting] = useState(false);
  const [errorAlert, setErrorAlert] = useState<{ status: number; detail: string } | null>(null);

  useEffect(() => {
    if (isOpen) {
      setSelectedInvId(controlledItems[0]?.id ?? '');
      setWitnessId(eligibleWitnesses[0]?.id ?? '');
      setWitnessPin('');
      setWasteAmount('0.5');
      setErrorAlert(null);
    }
  }, [isOpen, controlledItems, eligibleWitnesses]);

  if (!isOpen) return null;

  const selectedItem =
    controlledItems.find((i) => i.id === selectedInvId) ?? controlledItems[0];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem) return;
    setErrorAlert(null);
    setSubmitting(true);
    try {
      await createNarcoticWasteEvent(
        {
          facility_id: activeCommunity.id,
          inventory_id: selectedItem.id,
          rxcui: selectedItem.rxcui,
          medication_name: selectedItem.medication_name,
          controlled_schedule: selectedItem.controlled_schedule ?? 'C-II',
          shift_label: '0700-1500',
          outgoing_clinician_id: activeStaff.id,
          incoming_witness_id: witnessId,
          witness_pin: witnessPin.trim(),
          waste_amount: Number(wasteAmount),
          clinical_reason: clinicalReason.trim(),
        },
        getApiClientContext()
      );
      pushToast({
        title: 'Partial-Dose Wastage Logged',
        detail: `${wasteAmount} ${selectedItem.unit_of_measure} of ${selectedItem.medication_name} witnessed.`,
        tone: 'matcha',
      });
      await onSuccess();
      onClose();
    } catch (err) {
      if (err instanceof SymphonyApiError) {
        setErrorAlert({ status: err.status, detail: err.detail });
      } else {
        setErrorAlert({ status: 500, detail: 'Unable to log wastage event.' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-[var(--accent-warm)]">
              <Droplets className="h-4 w-4" />
              <h3 className="text-sm font-semibold">
                Partial-Dose Controlled Wastage (SOX SoD)
              </h3>
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
              POST /api/v1/narcotics/waste-events · Dual-witness destruction proof
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {errorAlert && (
          <div
            role="alert"
            style={{
              backgroundColor: 'var(--accent-danger-soft)',
              color: 'var(--accent-danger)',
            }}
            className="rounded-xl border border-[var(--border-subtle)] p-3 text-xs flex items-start gap-2"
          >
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-mono text-[10.5px] font-bold">HTTP {errorAlert.status}</div>
              <div>{errorAlert.detail}</div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Controlled Stock Item
            </label>
            <select
              value={selectedInvId}
              onChange={(e) => setSelectedInvId(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
            >
              {controlledItems.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.medication_name} ({i.controlled_schedule})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Waste Amount
            </label>
            <input
              type="number"
              step="0.25"
              min="0.25"
              required
              value={wasteAmount}
              onChange={(e) => setWasteAmount(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Witnessing Clinician (≠ You)
            </label>
            <select
              required
              value={witnessId}
              onChange={(e) => setWitnessId(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
            >
              {eligibleWitnesses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.id})
                </option>
              ))}
            </select>
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium text-[var(--text-secondary)]">
                Witness Shift PIN
              </label>
              <button
                type="button"
                onClick={() => {
                  const w = eligibleWitnesses.find((s) => s.id === witnessId);
                  setWitnessPin(w?.pinCode ?? '123456');
                  setErrorAlert(null);
                }}
                className="font-mono text-[10px] text-[var(--accent-warm)] hover:underline cursor-pointer"
              >
                Fill demo PIN
              </button>
            </div>
            <input
              type="password"
              inputMode="numeric"
              required
              value={witnessPin}
              onChange={(e) => setWitnessPin(e.target.value)}
              placeholder="••••••"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs tracking-[0.25em] text-[var(--text-primary)]"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
            Mandatory Clinical Reason
          </label>
          <textarea
            rows={2}
            required
            value={clinicalReason}
            onChange={(e) => setClinicalReason(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
          />
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            style={{ backgroundColor: 'var(--accent-warm)' }}
            className="rounded-lg px-4 py-1.5 text-xs font-semibold text-slate-950 hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? 'Verifying Witness PIN...' : 'Verify PIN & Log Wastage'}
          </button>
        </div>
      </form>
    </div>
  );
};

interface ResolveModalProps {
  countItem: NarcoticShiftCountRead | null;
  onClose: () => void;
  onSuccess: () => Promise<void>;
}

export const ResolveDiscrepancyModal: React.FC<ResolveModalProps> = ({
  countItem,
  onClose,
  onSuccess,
}) => {
  const { getApiClientContext, pushToast } = useSymphony();
  const [notes, setNotes] = useState(
    'Audited eMAR administration timestamp and blister card; 06:45 dose charted late by night nurse.'
  );
  const [submitting, setSubmitting] = useState(false);
  const [errorAlert, setErrorAlert] = useState<{ status: number; detail: string } | null>(null);

  useEffect(() => {
    if (countItem) {
      setErrorAlert(null);
    }
  }, [countItem]);

  if (!countItem) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorAlert(null);
    setSubmitting(true);
    try {
      await resolveNarcoticDiscrepancy(
        countItem.id,
        {
          discrepancy_status: 'resolved',
          resolution_notes: notes.trim(),
        },
        getApiClientContext()
      );
      pushToast({
        title: 'Narcotic Count Discrepancy Resolved',
        detail: `${countItem.medication_name} (${countItem.shift_label}) logged to core_audit.ledger`,
        tone: 'matcha',
      });
      await onSuccess();
      onClose();
    } catch (err) {
      if (err instanceof SymphonyApiError) {
        setErrorAlert({ status: err.status, detail: err.detail });
      } else {
        setErrorAlert({ status: 500, detail: 'Unable to resolve discrepancy.' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl border border-[var(--accent-danger)]/45 bg-[var(--bg-card)] p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-[var(--accent-danger)]">
              <AlertTriangle className="h-4 w-4" />
              <h3 className="text-sm font-semibold">Resolve Narcotic Discrepancy</h3>
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
              DON / RPh / Admin Sign-Off · {countItem.medication_name} (Delta{' '}
              <strong className="font-mono">{countItem.discrepancy_delta}</strong>)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {errorAlert && (
          <div
            role="alert"
            style={{
              backgroundColor: 'var(--accent-danger-soft)',
              color: 'var(--accent-danger)',
            }}
            className="rounded-xl border border-[var(--border-subtle)] p-3 text-xs flex items-start gap-2"
          >
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-mono text-[10.5px] font-bold">HTTP {errorAlert.status}</div>
              <div>{errorAlert.detail}</div>
            </div>
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
            Investigation &amp; Resolution Notes
          </label>
          <textarea
            rows={3}
            required
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
          />
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            style={{ backgroundColor: 'var(--accent-success)' }}
            className="inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {submitting ? 'Resolving...' : 'Mark Resolved'}
          </button>
        </div>
      </form>
    </div>
  );
};
