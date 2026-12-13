import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  PackageCheck,
  X,
} from 'lucide-react';
import {
  reconcileCycleFillBatch,
  SymphonyApiError,
  type CycleFillBatchRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

interface Props {
  batch: CycleFillBatchRead | null;
  onClose: () => void;
  onReconciled: () => Promise<void>;
}

export function formatSourceChannelBadge(channel: string): {
  label: string;
  tone: 'primary' | 'warm' | 'muted';
} {
  if (channel === 'hl7_interface') return { label: 'HL7 Interface', tone: 'primary' };
  if (channel === 'ncpdp_interface') return { label: 'NCPDP Interface', tone: 'warm' };
  return { label: 'Manual', tone: 'muted' };
}

export const CycleFillReconcileDrawer: React.FC<Props> = ({
  batch,
  onClose,
  onReconciled,
}) => {
  const { getApiClientContext, pushToast } = useSymphony();
  const [receivedQty, setReceivedQty] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  useEffect(() => {
    if (batch) {
      setReceivedQty(
        Number(batch.received_quantity) > 0
          ? String(batch.received_quantity)
          : String(batch.expected_quantity)
      );
      setNotes(batch.discrepancy_notes ?? '');
      setErrorBanner(null);
    }
  }, [batch]);

  if (!batch) return null;

  const expectedNum = Number(batch.expected_quantity);
  const receivedNum = Number(receivedQty);
  const delta = Number.isNaN(receivedNum) ? 0 : receivedNum - expectedNum;
  const badge = formatSourceChannelBadge(batch.source_channel);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorBanner(null);
    setSubmitting(true);
    try {
      const res = await reconcileCycleFillBatch(
        batch.id,
        {
          received_quantity: Number(receivedQty),
          discrepancy_notes: notes.trim() || null,
        },
        getApiClientContext()
      );
      pushToast({
        title: `Cycle-Fill ${batch.external_batch_id} → ${res.data.status}`,
        detail:
          res.data.status === 'reconciled'
            ? `Matched expected quantity (${res.data.received_quantity}).`
            : `Placed on discrepancy_hold (delta ${delta}).`,
        tone: res.data.status === 'reconciled' ? 'matcha' : 'amber',
      });
      await onReconciled();
      onClose();
    } catch (err) {
      setErrorBanner(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : 'Failed to reconcile cycle-fill batch.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-lg flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-card)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
              <PackageCheck className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Cycle-Fill Manifest Reconciliation
              </h2>
              <p className="font-mono text-[11px] text-[var(--text-secondary)]">
                {batch.external_batch_id} · {batch.pharmacy_name}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[var(--text-primary)]">
                {batch.pharmacy_name}
              </span>
              <span
                style={{
                  backgroundColor:
                    badge.tone === 'primary'
                      ? 'var(--accent-primary-soft)'
                      : badge.tone === 'warm'
                        ? 'var(--accent-warm-soft)'
                        : 'var(--bg-subtle)',
                  color:
                    badge.tone === 'primary'
                      ? 'var(--accent-primary)'
                      : badge.tone === 'warm'
                        ? 'var(--accent-warm)'
                        : 'var(--text-secondary)',
                }}
                className="rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 font-mono text-[10px] font-semibold"
              >
                {badge.label}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
              <div>NCPDP ID: {batch.pharmacy_ncpdp_id}</div>
              <div>Status: {batch.status}</div>
              <div>Start: {batch.cycle_start_date}</div>
              <div>End: {batch.cycle_end_date}</div>
            </div>
          </div>

          {errorBanner && (
            <div
              role="alert"
              style={{
                backgroundColor: 'var(--accent-danger-soft)',
                color: 'var(--accent-danger)',
              }}
              className="rounded-xl border border-[var(--border-subtle)] p-3 text-xs flex items-start gap-2"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorBanner}</span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 tabular-nums">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5">
              <div className="text-[10.5px] text-[var(--text-muted)] uppercase font-semibold">
                Expected Qty
              </div>
              <div className="mt-1 text-2xl font-bold text-[var(--text-primary)]">
                {batch.expected_quantity}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5">
              <label
                htmlFor="cf-received-qty"
                className="block text-[10.5px] text-[var(--text-muted)] uppercase font-semibold"
              >
                Received Qty
              </label>
              <input
                id="cf-received-qty"
                type="number"
                min={0}
                required
                value={receivedQty}
                onChange={(e) => setReceivedQty(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-lg font-bold text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
          </div>

          <div
            style={{
              backgroundColor:
                delta === 0 ? 'var(--accent-success-soft)' : 'var(--accent-warm-soft)',
              color: delta === 0 ? 'var(--accent-success)' : 'var(--accent-warm)',
            }}
            className="rounded-xl border border-[var(--border-subtle)] px-3.5 py-2.5 text-xs flex items-center justify-between tabular-nums"
          >
            <span className="inline-flex items-center gap-1.5 font-semibold">
              {delta === 0 ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : (
                <AlertTriangle className="h-4 w-4" />
              )}
              {delta === 0
                ? 'Exact manifest match → will mark Reconciled'
                : `Discrepancy detected (${delta > 0 ? `+${delta}` : delta}) → will flag discrepancy_hold`}
            </span>
          </div>

          <div>
            <label
              htmlFor="cf-discrepancy-notes"
              className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
            >
              Discrepancy / Reconciliation Notes
            </label>
            <textarea
              id="cf-discrepancy-notes"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Document backordered blister cards, seal verification numbers, or pharmacist callback notes..."
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-4">
            <span className="font-mono text-[10px] text-[var(--text-muted)]">
              POST /api/v1/inventory/cycle-fill-batches/{'{id}'}/reconcile
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <ClipboardCheck className="h-3.5 w-3.5" />
                {submitting ? 'Reconciling...' : 'Commit Reconciliation'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
