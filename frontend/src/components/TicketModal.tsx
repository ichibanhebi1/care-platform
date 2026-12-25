import React, { useEffect, useState } from 'react';
import { Link2, Plus, X } from 'lucide-react';
import { formatFriendlyApiError } from '../api';
import { useSymphony } from '../context/SymphonyContext';
import { useLiveAuth } from '../features/auth/LiveAuthContext';
import type { CrossModuleTicket } from '../types';

export const TicketModal: React.FC = () => {
  const { ticketModal, closeTicketModal, residents, createTicket, featureFlags } = useSymphony();
  const { isLiveAuthenticated, isPlatformStaff } = useLiveAuth();

  const [targetModule, setTargetModule] = useState<CrossModuleTicket['targetModule']>('property');
  const [priority, setPriority] = useState<CrossModuleTicket['priority']>('Priority');
  const [linkedResidentId, setLinkedResidentId] = useState<string>('');
  const [linkedRoom, setLinkedRoom] = useState<string>('');
  const [linkedMedName, setLinkedMedName] = useState<string>('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (ticketModal.isOpen) {
      const preferred = ticketModal.defaultModule ?? 'property';
      const fallback: CrossModuleTicket['targetModule'] =
        preferred === 'property' && !featureFlags.ENABLE_PROPERTY
          ? featureFlags.ENABLE_PHARMACY
            ? 'pharmacy'
            : 'ehr'
          : preferred === 'billing' && !featureFlags.ENABLE_BILLING
            ? 'ehr'
            : preferred;
      setTargetModule(fallback);
      setPriority('Priority');
      setLinkedResidentId(ticketModal.linkedResidentId ?? '');
      setLinkedRoom(ticketModal.linkedRoom ?? '');
      setLinkedMedName(ticketModal.linkedMedName ?? '');
      setTitle(ticketModal.prefillTitle ?? '');
      setDescription('');
      setSubmitError(null);
      setSubmitting(false);
    }
  }, [ticketModal, featureFlags.ENABLE_BILLING, featureFlags.ENABLE_PHARMACY, featureFlags.ENABLE_PROPERTY]);

  if (!ticketModal.isOpen) return null;

  const handleResidentChange = (resId: string) => {
    setLinkedResidentId(resId);
    const res = residents.find((r) => r.id === resId);
    if (res) {
      setLinkedRoom(res.room);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await createTicket({
        title: title.trim(),
        description: description.trim() || 'Submitted via Symphony universal + Ticket workflow.',
        targetModule,
        priority,
        linkedResidentId: linkedResidentId || undefined,
        linkedRoom: linkedRoom || undefined,
        linkedMedName: linkedMedName || undefined,
      });
      closeTicketModal();
    } catch (err) {
      setSubmitError(formatFriendlyApiError(err, 'Unable to dispatch ticket.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={closeTicketModal}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Universal Cross-Module Ticket
            </h2>
            <p className="text-[11px] text-[var(--text-secondary)]">
              mod_ticketing · Auto-linked to active clinical or room context
            </p>
          </div>
          <button
            type="button"
            onClick={closeTicketModal}
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {submitError && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
              {submitError}
            </div>
          )}
          {(linkedResidentId || linkedRoom || linkedMedName) && (
            <div
              style={{
                backgroundColor: 'var(--accent-primary-soft)',
                color: 'var(--accent-primary)',
              }}
              className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] px-3 py-2 text-[11px]"
            >
              <Link2 className="h-3.5 w-3.5 shrink-0" />
              <span className="font-semibold">Context Linked:</span>
              {linkedResidentId && (
                <span className="rounded bg-[var(--bg-card)] px-1.5 py-0.5 font-mono text-[10.5px] border border-[var(--border-subtle)]">
                  {linkedResidentId}
                </span>
              )}
              {linkedRoom && (
                <span className="rounded bg-[var(--bg-card)] px-1.5 py-0.5 font-mono text-[10.5px] border border-[var(--border-subtle)]">
                  Room {linkedRoom}
                </span>
              )}
              {linkedMedName && (
                <span className="rounded bg-[var(--bg-card)] px-1.5 py-0.5 text-[10.5px] border border-[var(--border-subtle)]">
                  Med: {linkedMedName}
                </span>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Destination Module
              </label>
              <select
                value={targetModule}
                onChange={(e) =>
                  setTargetModule(e.target.value as CrossModuleTicket['targetModule'])
                }
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                {featureFlags.ENABLE_PROPERTY && (
                  <option value="property">Property › Maintenance &amp; Work Orders</option>
                )}
                {featureFlags.ENABLE_PHARMACY && (
                  <option value="pharmacy">Pharmacy / Dispensing</option>
                )}
                {isPlatformStaff && (
                  <option value="platform_support">Platform Support › Operator Console</option>
                )}
                {!isLiveAuthenticated && featureFlags.ENABLE_EHR && (
                  <option value="ehr">EHR › Clinical Nursing</option>
                )}
                {!isLiveAuthenticated && featureFlags.ENABLE_BILLING && (
                  <option value="billing">Billing / Revenue Office</option>
                )}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Priority
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as CrossModuleTicket['priority'])}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="Routine">Routine</option>
                <option value="Priority">Priority</option>
                <option value="Urgent">Urgent</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Linked Synthetic Resident
              </label>
              <select
                value={linkedResidentId}
                onChange={(e) => handleResidentChange(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value="">None (Facility-Wide)</option>
                {residents.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id} · {r.room}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Room / Location
              </label>
              <input
                type="text"
                value={linkedRoom}
                onChange={(e) => setLinkedRoom(e.target.value)}
                placeholder="e.g., AL-204"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Ticket Summary
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Replace grab bar anchor or confirm STAT blister pack refill"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Details (Zero PHI — Use Synthetic IDs)
            </label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Provide actionable handoff context for the destination team..."
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <button
              type="button"
              onClick={closeTicketModal}
              className="rounded-lg border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              {submitting ? 'Dispatching…' : 'Dispatch Ticket'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
