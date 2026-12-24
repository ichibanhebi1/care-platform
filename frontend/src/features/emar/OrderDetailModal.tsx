import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  ArrowRight,
  Clock,
  FileText,
  History,
  Lock,
  Save,
  X,
} from 'lucide-react';
import {
  fetchEmarOrderDetail,
  formatFriendlyApiError,
  updateEmarOrder,
  type OrderDetailRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

type DetailTab = 'details' | 'changelog' | 'history';

interface OrderDetailModalProps {
  orderId: string;
  residentName: string;
  onClose: () => void;
  onEditSchedule: () => void;
  onUpdated: () => void;
}

export const OrderDetailModal: React.FC<OrderDetailModalProps> = ({
  orderId,
  residentName,
  onClose,
  onEditSchedule,
  onUpdated,
}) => {
  const { getApiClientContext, pushToast, openResidentChart } = useSymphony();
  const [tab, setTab] = useState<DetailTab>('details');
  const [detail, setDetail] = useState<OrderDetailRead | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Editable form state
  const [medicationName, setMedicationName] = useState('');
  const [strength, setStrength] = useState('');
  const [route, setRoute] = useState('');
  const [rxNumber, setRxNumber] = useState('');
  const [ndc, setNdc] = useState('');
  const [prescriberName, setPrescriberName] = useState('');
  const [instructions, setInstructions] = useState('');
  const [isRelatedMed, setIsRelatedMed] = useState(false);
  const [editReason, setEditReason] = useState('');

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchEmarOrderDetail(orderId, getApiClientContext());
      setDetail(res.data);
      const o = res.data.order;
      setMedicationName(o.medication_name);
      setStrength(o.strength);
      setRoute(o.route);
      setRxNumber(o.rx_number ?? '');
      setNdc(o.ndc ?? '');
      setPrescriberName(o.prescriber_name ?? '');
      setInstructions(o.instructions ?? '');
      setIsRelatedMed(res.data.is_related_med);
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err, 'Unable to load medication order details.'));
    } finally {
      setLoading(false);
    }
  }, [orderId, getApiClientContext]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const locked = detail.is_clinically_locked;
      const payload = locked
        ? {
            is_related_med: isRelatedMed,
            reason: editReason.trim() || 'Updated related medication flag',
          }
        : {
            medication_name: medicationName.trim(),
            strength: strength.trim(),
            route: route.trim(),
            rx_number: rxNumber.trim() || undefined,
            ndc: ndc.trim() || undefined,
            prescriber_name: prescriberName.trim() || undefined,
            instructions: instructions.trim() || undefined,
            is_related_med: isRelatedMed,
            reason: editReason.trim() || 'Updated order details',
          };
      await updateEmarOrder(orderId, payload, getApiClientContext());
      pushToast({
        title: 'Medication order updated',
        detail: `${medicationName} · Logged to core_audit`,
        tone: 'matcha',
      });
      onUpdated();
      await loadDetail();
      setEditReason('');
    } catch (err) {
      setErrorMsg(formatFriendlyApiError(err, 'Unable to update medication order.'));
    } finally {
      setSaving(false);
    }
  };

  if (typeof document === 'undefined') return null;

  const locked = Boolean(detail?.is_clinically_locked);

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] px-6 py-4 shrink-0">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-[var(--accent-primary)]">{residentName}</span>
              {detail?.order.rx_number && (
                <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                  {detail.order.rx_number}
                </span>
              )}
              {locked && (
                <span
                  style={{
                    backgroundColor: 'var(--accent-warm-soft)',
                    color: 'var(--accent-warm)',
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-warm)]/40 px-2 py-0.5 text-[10px] font-semibold"
                >
                  <Lock className="h-3 w-3" />
                  Clinically Locked ({detail?.administration_count} MAR admin{detail?.administration_count === 1 ? '' : 's'})
                </span>
              )}
            </div>
            <h2 className="text-lg font-semibold text-[var(--text-primary)]">
              {detail ? `${detail.order.medication_name} ${detail.order.strength}` : 'Medication Details'}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!detail?.order.resident_id}
              onClick={() => {
                const residentId = detail?.order.resident_id;
                if (!residentId) return;
                onClose();
                openResidentChart(residentId, 'emar');
              }}
              style={{
                backgroundColor: 'var(--accent-success-soft)',
                color: 'var(--accent-success)',
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-success)]/40 px-3 py-1.5 text-xs font-semibold hover:opacity-90 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Open in eMAR
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onEditSchedule();
              }}
              style={{
                backgroundColor: 'var(--accent-primary-soft)',
                color: 'var(--accent-primary)',
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-semibold hover:opacity-90 cursor-pointer"
            >
              <Clock className="h-3.5 w-3.5" />
              Edit Schedule
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Tab Bar */}
        <div className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] px-6 py-2.5 shrink-0 text-xs">
          {(
            [
              { id: 'details', label: 'Details', icon: FileText },
              { id: 'changelog', label: `Change Log (${detail?.change_log.length ?? 0})`, icon: History },
              { id: 'history', label: `Admin History (${detail?.admin_history.length ?? 0})`, icon: Activity },
            ] as const
          ).map((tItem) => {
            const Icon = tItem.icon;
            const active = tab === tItem.id;
            return (
              <button
                key={tItem.id}
                type="button"
                onClick={() => setTab(tItem.id)}
                style={
                  active
                    ? {
                        backgroundColor: 'var(--accent-primary-soft)',
                        color: 'var(--accent-primary)',
                        borderColor: 'var(--accent-primary)',
                      }
                    : undefined
                }
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-semibold transition cursor-pointer ${
                  active
                    ? ''
                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tItem.label}
              </button>
            );
          })}
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-4">
          {errorMsg && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}

          {loading ? (
            <div className="py-12 text-center text-xs text-[var(--text-muted)]">
              Loading medication order details…
            </div>
          ) : tab === 'details' && detail ? (
            <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
              {locked && (
                <div className="flex items-start gap-2.5 rounded-xl border border-amber-400/35 bg-amber-500/[0.08] p-3.5 text-xs text-amber-100">
                  <Lock className="h-4 w-4 text-amber-300 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold text-amber-200">
                      Clinical Identity Fields Locked (3-Stage Edit Lock)
                    </div>
                    <p className="text-[11px] text-amber-100/80 mt-0.5">
                      This order has {detail.administration_count} recorded MAR administration(s).
                      Clinical identity fields are locked to prevent MAR variances. You may still
                      toggle <strong>Related Med</strong> or use <strong>Edit Schedule</strong> with
                      an audit reason.
                    </p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Medication Name</label>
                  <input
                    type="text"
                    disabled={locked}
                    value={medicationName}
                    onChange={(e) => setMedicationName(e.target.value)}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Strength</label>
                  <input
                    type="text"
                    disabled={locked}
                    value={strength}
                    onChange={(e) => setStrength(e.target.value)}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Route</label>
                  <input
                    type="text"
                    disabled={locked}
                    value={route}
                    onChange={(e) => setRoute(e.target.value)}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Rx Number</label>
                  <input
                    type="text"
                    disabled={locked}
                    value={rxNumber}
                    onChange={(e) => setRxNumber(e.target.value)}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">NDC</label>
                  <input
                    type="text"
                    disabled={locked}
                    value={ndc}
                    onChange={(e) => setNdc(e.target.value)}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Prescriber</label>
                  <input
                    type="text"
                    disabled={locked}
                    value={prescriberName}
                    onChange={(e) => setPrescriberName(e.target.value)}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] disabled:opacity-50 disabled:cursor-not-allowed"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Sig / Instructions</label>
                <textarea
                  rows={2}
                  disabled={locked}
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] disabled:opacity-50 disabled:cursor-not-allowed"
                />
              </div>

              {/* Full Prescription Summary: Split/Titration Parts & Vitals Hold Rules */}
              {((detail.order.parts && detail.order.parts.length > 0) || detail.order.vitals_hold_rule) && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 space-y-2 text-xs">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--accent-primary)]">
                    Prescription Schedule Steps &amp; Safety Guardrails
                  </div>
                  {detail.order.parts && detail.order.parts.length > 0 && (
                    <div className="space-y-1.5">
                      {detail.order.parts.map((p, idx) => (
                        <div
                          key={p.id}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                        >
                          <div>
                            <span className="font-mono text-[10px] text-[var(--accent-primary)] mr-1.5">
                              Step {p.tq1_sequence || p.part_number || idx + 1}
                            </span>
                            <span className="font-semibold text-[var(--text-primary)]">{p.dose}</span>
                            <span className="text-[var(--text-secondary)]"> · {p.frequency}</span>
                            {p.part_instructions && (
                              <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{p.part_instructions}</div>
                            )}
                          </div>
                          <div className="font-mono text-[10px] text-[var(--text-muted)]">
                            {(p.scheduled_times ?? []).join(', ') || p.part_type}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {detail.order.vitals_hold_rule && (
                    <div
                      style={{
                        backgroundColor: 'var(--accent-warm-soft)',
                        color: 'var(--accent-warm)',
                      }}
                      className="rounded-lg border border-[var(--accent-warm)]/35 px-3 py-1.5 text-[11px]"
                    >
                      <strong>Vitals Hold Rule:</strong> {JSON.stringify(detail.order.vitals_hold_rule)}
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Audit Reason / Note</label>
                <input
                  type="text"
                  value={editReason}
                  onChange={(e) => setEditReason(e.target.value)}
                  placeholder="Reason logged to core_audit.ledger"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                />
              </div>

              <label className="flex items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={isRelatedMed}
                  onChange={(e) => setIsRelatedMed(e.target.checked)}
                  className="h-4 w-4 accent-[var(--accent-primary)]"
                />
                <span>
                  <strong>Related Med</strong> — remains editable even after MAR administrations
                </span>
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </form>
          ) : tab === 'changelog' && detail ? (
            <div className="space-y-3">
              {detail.change_log.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--text-muted)]">
                  No change log entries recorded yet for this order.
                </div>
              ) : (
                detail.change_log.map((entry) => (
                  <div
                    key={entry.event_id}
                    className="rounded-xl border border-white/10 bg-white/[0.02] p-3.5 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            entry.actor_type === 'pharmacy_interface'
                              ? 'border-sky-400/40 bg-sky-500/15 text-sky-200'
                              : entry.actor_type === 'manual_user'
                                ? 'border-indigo-400/40 bg-indigo-500/15 text-indigo-200'
                                : 'border-white/15 bg-white/[0.05] text-[var(--text-secondary)]'
                          }`}
                        >
                          {entry.actor_type === 'pharmacy_interface'
                            ? 'Pharmacy Interface'
                            : entry.actor_type === 'manual_user'
                              ? 'Manual User'
                              : 'System'}
                        </span>
                        <span className="font-semibold text-white">{entry.actor_label}</span>
                        <span className="font-mono text-[10.5px] text-[var(--text-muted)]">{entry.action}</span>
                      </div>
                      <span className="tabular-nums text-[10.5px] text-[var(--text-muted)]">
                        {new Date(entry.timestamp).toLocaleString()}
                      </span>
                    </div>
                    {entry.reason && (
                      <div className="text-[11px] text-amber-200/90">Reason: {entry.reason}</div>
                    )}
                    {entry.changes.length > 0 && (
                      <div className="space-y-1 border-t border-white/[0.06] pt-2 font-mono text-[10.5px]">
                        {entry.changes.map((c, idx) => (
                          <div key={`${c.field}-${idx}`} className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[var(--text-muted)]">{c.field}:</span>
                            <span className="text-rose-300/80 line-through">
                              {c.from_value !== undefined && c.from_value !== null ? String(c.from_value) : '—'}
                            </span>
                            <span className="text-[var(--text-muted)]">→</span>
                            <span className="text-emerald-300">
                              {c.to_value !== undefined && c.to_value !== null ? String(c.to_value) : '—'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          ) : tab === 'history' && detail ? (
            <div className="overflow-x-auto rounded-xl border border-white/10">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 bg-white/[0.02] text-[10.5px] uppercase text-[var(--text-muted)]">
                    <th className="px-3 py-2">Administered</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Clinician</th>
                    <th className="px-3 py-2">Vitals / Hold / PRN</th>
                    <th className="px-3 py-2">Witness / Waste</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {detail.admin_history.map((a) => (
                    <tr key={a.id}>
                      <td className="px-3 py-2 tabular-nums text-[var(--text-muted)]">
                        <div>{new Date(a.administered_at).toLocaleString()}</div>
                        {a.is_late_entry && (
                          <span className="rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-200">
                            Late Entry
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 uppercase font-semibold text-white">{a.status}</td>
                      <td className="px-3 py-2 text-[var(--text-secondary)]">{a.administered_by_name}</td>
                      <td className="px-3 py-2 text-[11px] text-[var(--text-secondary)] space-y-0.5">
                        {a.hold_override_reason && (
                          <div className="text-rose-200">Hold Override: {a.hold_override_reason}</div>
                        )}
                        {a.cooldown_override && (
                          <div className="text-amber-200">
                            Cooldown Override: {a.cooldown_override_reason || 'Licensed nurse early override'}
                          </div>
                        )}
                        {a.prn_reason && (
                          <div>
                            PRN: {a.prn_reason}
                            {a.prn_followup_outcome ? ` → ${a.prn_followup_outcome}` : ''}
                          </div>
                        )}
                        {a.notes && <div className="text-[var(--text-muted)]">{a.notes}</div>}
                      </td>
                      <td className="px-3 py-2 text-[11px] text-emerald-200">
                        {a.witness_name ?? '—'}
                        {a.waste_quantity && (
                          <div className="text-amber-200">Waste: {a.waste_quantity}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {detail.admin_history.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-3 py-6 text-center text-[var(--text-muted)]">
                        No MAR administrations recorded yet for this order.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </div>
    </div>,
    document.body
  );
};
