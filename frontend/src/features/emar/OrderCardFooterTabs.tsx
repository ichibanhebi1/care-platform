import React, { useState } from 'react';
import { Check, ClipboardList, Code2, Copy, History, Loader2 } from 'lucide-react';
import { useSymphony } from '../../context/SymphonyContext';

type FooterTabId = 'admin_history' | 'change_log' | 'technical' | null;

interface AdminHistoryRow {
  id: string;
  status: string;
  dose_given?: string | null;
  scheduled_time?: string | null;
  administered_at?: string | null;
  administered_by_name?: string | null;
  vitals_snapshot?: Record<string, unknown> | null;
  prn_followup_note?: string | null;
  notes?: string | null;
  is_late_entry?: boolean;
}

interface ChangeLogRow {
  id: string;
  event_type?: string | null;
  operation?: string | null;
  actor_role?: string | null;
  created_at?: string | null;
  after_data?: Record<string, unknown> | null;
}

interface TechnicalDetails {
  order_id: string;
  rx_number?: string | null;
  ndc?: string | null;
  order_source?: string | null;
  message_type?: string | null;
  can_view_raw_message: boolean;
  raw_message?: string | null;
  raw_message_restricted: boolean;
}

interface OrderCardFooterTabsProps {
  orderId: string;
}

export const OrderCardFooterTabs: React.FC<OrderCardFooterTabsProps> = ({ orderId }) => {
  const { getApiClientContext } = useSymphony();
  const [activeTab, setActiveTab] = useState<FooterTabId>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adminRows, setAdminRows] = useState<AdminHistoryRow[] | null>(null);
  const [changeRows, setChangeRows] = useState<ChangeLogRow[] | null>(null);
  const [techDetails, setTechDetails] = useState<TechnicalDetails | null>(null);
  const [rawOpen, setRawOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const toggleTab = async (tab: Exclude<FooterTabId, null>) => {
    if (activeTab === tab) {
      setActiveTab(null);
      return;
    }
    setActiveTab(tab);
    setError(null);
    const ctx = getApiClientContext();
    const headers: Record<string, string> = {};
    if (ctx.authToken) headers.Authorization = `Bearer ${ctx.authToken}`;

    if (tab === 'admin_history' && adminRows === null) {
      setLoading(true);
      try {
        const res = await fetch(`/api/v1/emar/orders/${encodeURIComponent(orderId)}/administrations`, { headers });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { administrations?: AdminHistoryRow[] };
        setAdminRows(json.administrations ?? []);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Unable to load administration history.');
      } finally {
        setLoading(false);
      }
    } else if (tab === 'change_log' && changeRows === null) {
      setLoading(true);
      try {
        const res = await fetch(`/api/v1/emar/orders/${encodeURIComponent(orderId)}/history`, { headers });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as ChangeLogRow[];
        setChangeRows(Array.isArray(json) ? json : []);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Unable to load change log.');
      } finally {
        setLoading(false);
      }
    } else if (tab === 'technical' && techDetails === null) {
      setLoading(true);
      try {
        const res = await fetch(`/api/v1/emar/orders/${encodeURIComponent(orderId)}/technical`, { headers });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as TechnicalDetails;
        setTechDetails(json);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Unable to load technical details.');
      } finally {
        setLoading(false);
      }
    }
  };

  const handleCopyRaw = async () => {
    if (!techDetails?.raw_message) return;
    try {
      await navigator.clipboard.writeText(techDetails.raw_message);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const btnClass = (tab: Exclude<FooterTabId, null>) =>
    `inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10.5px] font-medium transition cursor-pointer ${
      activeTab === tab
        ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-100'
        : 'border-white/10 bg-white/[0.02] text-[var(--text-muted)] hover:text-white'
    }`;

  return (
    <div className="mt-2 border-t border-white/[0.06] pt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" onClick={() => void toggleTab('admin_history')} className={btnClass('admin_history')}>
          <ClipboardList className="h-3 w-3" />
          Admin History
        </button>
        <button type="button" onClick={() => void toggleTab('change_log')} className={btnClass('change_log')}>
          <History className="h-3 w-3" />
          Change Log
        </button>
        <button type="button" onClick={() => void toggleTab('technical')} className={btnClass('technical')}>
          <Code2 className="h-3 w-3" />
          Technical / HL7
        </button>
      </div>

      {activeTab && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] p-3 text-[11px] space-y-2">
          {loading ? (
            <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
            </div>
          ) : error ? (
            <div className="text-rose-300">{error}</div>
          ) : activeTab === 'admin_history' ? (
            !adminRows || adminRows.length === 0 ? (
              <div className="text-[var(--text-secondary)]">No administrations recorded for this order yet.</div>
            ) : (
              <div className="space-y-1.5 max-h-56 overflow-y-auto">
                {adminRows.map((r) => (
                  <div
                    key={r.id}
                    className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5 flex flex-wrap items-start justify-between gap-2"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded px-1.5 py-px font-mono text-[9.5px] font-semibold uppercase ${
                            r.status === 'given'
                              ? 'bg-emerald-500/20 text-emerald-200'
                              : r.status === 'held'
                                ? 'bg-amber-500/20 text-amber-200'
                                : 'bg-rose-500/20 text-rose-200'
                          }`}
                        >
                          {r.status}
                        </span>
                        {r.is_late_entry && (
                          <span className="rounded bg-amber-500/15 px-1 py-px text-[9px] text-amber-200">Late</span>
                        )}
                        <span className="font-medium text-white">{r.administered_by_name || 'Clinician'}</span>
                        {r.dose_given && <span className="text-[var(--text-secondary)]">· {r.dose_given}</span>}
                      </div>
                      {r.prn_followup_note && (
                        <div className="text-[10.5px] text-sky-200/90">PRN Follow-up: {r.prn_followup_note}</div>
                      )}
                      {r.notes && <div className="text-[10.5px] text-slate-300">{r.notes}</div>}
                    </div>
                    <div className="font-mono text-[10px] text-[var(--text-secondary)] shrink-0">
                      {r.administered_at ? new Date(r.administered_at).toLocaleString() : '—'}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : activeTab === 'change_log' ? (
            !changeRows || changeRows.length === 0 ? (
              <div className="text-[var(--text-secondary)]">No change audit entries recorded for this order yet.</div>
            ) : (
              <div className="space-y-1.5 max-h-56 overflow-y-auto">
                {changeRows.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div>
                      <span className="font-mono text-[10px] font-semibold text-indigo-200">
                        {c.operation || c.event_type || 'AUDIT'}
                      </span>{' '}
                      <span className="text-slate-300">· {c.actor_role || 'system'}</span>
                    </div>
                    <div className="font-mono text-[10px] text-[var(--text-secondary)]">
                      {c.created_at ? new Date(c.created_at).toLocaleString() : '—'}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : techDetails ? (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-3 font-mono text-[10.5px] text-slate-300">
                <span>Rx #: {techDetails.rx_number || '—'}</span>
                <span>NDC: {techDetails.ndc || '—'}</span>
                <span>Source: {techDetails.order_source || '—'}</span>
                {techDetails.message_type && <span>Type: {techDetails.message_type}</span>}
              </div>
              {techDetails.can_view_raw_message && techDetails.raw_message && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setRawOpen((v) => !v)}
                      className="rounded-lg border border-white/15 bg-white/[0.04] px-2 py-1 text-[10.5px] font-semibold text-slate-200 hover:text-white cursor-pointer"
                    >
                      {rawOpen ? 'Hide' : 'View'} Raw Pharmacy Message (HL7 / SCRIPT)
                    </button>
                    {rawOpen && (
                      <button
                        type="button"
                        onClick={() => void handleCopyRaw()}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/15 px-2 py-1 text-[10.5px] font-semibold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
                      >
                        {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {copied ? 'Copied' : 'Copy'}
                      </button>
                    )}
                  </div>
                  {rawOpen && (
                    <pre className="max-h-48 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2.5 font-mono text-[10px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-all">
                      {techDetails.raw_message}
                    </pre>
                  )}
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};
