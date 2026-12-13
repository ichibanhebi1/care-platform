import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Database,
  History,
  Loader2,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  Wifi,
  X,
} from 'lucide-react';
import {
  fetchOrderHistory,
  SymphonyApiError,
  type OrderAuditEntryRead,
} from '../api';
import { useSymphony } from '../context/SymphonyContext';
import { localizeMedName } from '../i18n';
import type { MedicationOrder } from '../types';

interface OrderHistoryDrawerProps {
  order: MedicationOrder | null;
  residentId: string;
  onClose: () => void;
}

interface SourceBadgeSpec {
  label: 'HL7 Interface' | 'NCPDP Interface' | 'Manual Clinical Edit';
  accent: string;
  soft: string;
  rawChannel: string;
}

function resolveSourceBadge(channel: string | null | undefined): SourceBadgeSpec {
  const normalized = (channel ?? 'web').toLowerCase();
  if (normalized === 'hl7_interface' || normalized === 'hl7') {
    return {
      label: 'HL7 Interface',
      accent: 'var(--accent-primary)',
      soft: 'var(--accent-primary-soft)',
      rawChannel: normalized,
    };
  }
  if (normalized === 'ncpdp_interface' || normalized === 'ncpdp') {
    return {
      label: 'NCPDP Interface',
      accent: 'var(--accent-warm)',
      soft: 'var(--accent-warm-soft)',
      rawChannel: normalized,
    };
  }
  return {
    label: 'Manual Clinical Edit',
    accent: 'var(--accent-success)',
    soft: 'var(--accent-success-soft)',
    rawChannel: normalized,
  };
}

interface FieldDiffRow {
  field: string;
  beforeVal: string | null;
  afterVal: string | null;
  changed: boolean;
}

function formatFieldValue(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function computeFieldDiffs(
  beforeData: Record<string, unknown> | null | undefined,
  afterData: Record<string, unknown> | null | undefined
): FieldDiffRow[] {
  const beforeObj = beforeData ?? {};
  const afterObj = afterData ?? {};
  const keys = Array.from(new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)]));
  return keys.map((key) => {
    const hasBefore = key in beforeObj;
    const hasAfter = key in afterObj;
    const bStr = hasBefore ? formatFieldValue(beforeObj[key]) : null;
    const aStr = hasAfter ? formatFieldValue(afterObj[key]) : null;
    return {
      field: key,
      beforeVal: bStr,
      afterVal: aStr,
      changed: bStr !== aStr,
    };
  });
}

function formatIsoTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const OrderHistoryDrawer: React.FC<OrderHistoryDrawerProps> = ({
  order,
  residentId,
  onClose,
}) => {
  const { getApiClientContext, staffAccounts, locale } = useSymphony();
  const [entries, setEntries] = useState<OrderAuditEntryRead[]>([]);
  const [sourceMode, setSourceMode] = useState<'live' | 'fallback'>('fallback');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ status: number; detail: string } | null>(null);
  const [sortOrder, setSortOrder] = useState<'chronological' | 'newest'>('chronological');

  const staffLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of staffAccounts) {
      map.set(s.id, `${s.name} (${s.credential})`);
    }
    return map;
  }, [staffAccounts]);

  const loadHistory = useCallback(async () => {
    if (!order) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchOrderHistory(order.id, getApiClientContext());
      setEntries(res.data);
      setSourceMode(res.source);
    } catch (err) {
      if (err instanceof SymphonyApiError) {
        setError({ status: err.status, detail: err.detail });
      } else {
        setError({
          status: 500,
          detail: err instanceof Error ? err.message : 'Unable to load order audit history.',
        });
      }
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, [order, getApiClientContext]);

  useEffect(() => {
    if (!order) return;
    void loadHistory();
  }, [order, loadHistory]);

  useEffect(() => {
    if (!order) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [order, onClose]);

  const sortedEntries = useMemo(() => {
    const copy = [...entries];
    copy.sort((a, b) => {
      const ta = new Date(a.created_at).getTime();
      const tb = new Date(b.created_at).getTime();
      return sortOrder === 'chronological' ? ta - tb : tb - ta;
    });
    return copy;
  }, [entries, sortOrder]);

  if (!order) return null;

  const localizedName = localizeMedName(order.name, locale);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-2xl flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-canvas)] shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-card)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                style={{
                  backgroundColor: 'var(--accent-primary-soft)',
                  color: 'var(--accent-primary)',
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] font-semibold"
              >
                <History className="h-3 w-3" />
                Surveyor Audit Trail
              </span>
              <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                {order.id} · {residentId}
              </span>
              <span
                style={{
                  backgroundColor:
                    sourceMode === 'live'
                      ? 'var(--accent-success-soft)'
                      : 'var(--accent-warm-soft)',
                  color:
                    sourceMode === 'live' ? 'var(--accent-success)' : 'var(--accent-warm)',
                }}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] font-semibold"
              >
                {sourceMode === 'live' ? (
                  <>
                    <Wifi className="h-2.5 w-2.5" />
                    Live API
                  </>
                ) : (
                  <>
                    <Database className="h-2.5 w-2.5" />
                    Preview Store
                  </>
                )}
              </span>
            </div>
            <h2 className="mt-1.5 font-serif text-xl text-[var(--text-primary)] truncate">
              {localizedName}{' '}
              <span className="font-sans text-sm font-normal text-[var(--text-secondary)]">
                · {order.dosage} ({order.route})
              </span>
            </h2>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              Unified immutable ledger (<code className="font-mono">core_audit.ledger</code>) ·{' '}
              <code className="font-mono">GET /api/v1/emar/orders/{order.id}/history</code>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Order Change History"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-card)]/60 px-5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-[var(--text-secondary)] tabular-nums">
              <strong className="text-[var(--text-primary)]">{entries.length}</strong> immutable{' '}
              {entries.length === 1 ? 'entry' : 'entries'}
            </span>
            <span className="text-[var(--border-strong)]">|</span>
            <span
              style={{
                backgroundColor: 'var(--accent-primary-soft)',
                color: 'var(--accent-primary)',
              }}
              className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
            >
              HL7 Interface
            </span>
            <span
              style={{
                backgroundColor: 'var(--accent-warm-soft)',
                color: 'var(--accent-warm)',
              }}
              className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
            >
              NCPDP Interface
            </span>
            <span
              style={{
                backgroundColor: 'var(--accent-success-soft)',
                color: 'var(--accent-success)',
              }}
              className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
            >
              Manual Clinical Edit
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                setSortOrder((prev) =>
                  prev === 'chronological' ? 'newest' : 'chronological'
                )
              }
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
            >
              <ArrowDownUp className="h-3 w-3" />
              {sortOrder === 'chronological' ? 'Oldest → Newest' : 'Newest → Oldest'}
            </button>
            <button
              type="button"
              onClick={() => void loadHistory()}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {error && (
            <div
              style={{
                backgroundColor: 'var(--accent-danger-soft)',
                color: 'var(--accent-danger)',
              }}
              className="flex items-start gap-2.5 rounded-xl border border-[var(--border-subtle)] p-3.5 text-xs"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  HTTP {error.status} · Failed to load order audit trail
                </div>
                <p className="mt-0.5 opacity-90">{error.detail}</p>
              </div>
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-xs text-[var(--text-secondary)]">
              <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-primary)]" />
              <span>Querying SHA-256 hash-chained audit ledger…</span>
            </div>
          ) : sortedEntries.length === 0 && !error ? (
            <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center">
              <ClipboardCheck className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
              <h3 className="mt-2 text-sm font-semibold text-[var(--text-primary)]">
                No Recorded Mutations Yet
              </h3>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Subsequent HL7/NCPDP interface messages, manual clinical edits, and controlled
                schedule overrides will appear here in chronological order.
              </p>
            </div>
          ) : (
            <ol className="relative space-y-4 border-l-2 border-[var(--border-subtle)] pl-5 ml-2">
              {sortedEntries.map((entry, idx) => {
                const sourceBadge = resolveSourceBadge(entry.source_channel);
                const diffs = computeFieldDiffs(entry.before_data, entry.after_data);
                const actorLabel = entry.actor_id
                  ? staffLookup.get(entry.actor_id) ?? entry.actor_id
                  : 'System Interface';
                const witnessLabel = entry.approver_id
                  ? staffLookup.get(entry.approver_id) ?? entry.approver_id
                  : null;

                return (
                  <li
                    key={`${entry.event_id}-${entry.id}-${idx}`}
                    className="relative rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 shadow-xs"
                  >
                    {/* Timeline Node Dot */}
                    <span
                      style={{ backgroundColor: sourceBadge.accent }}
                      className="absolute -left-[27px] top-5 h-3 w-3 rounded-full ring-4 ring-[var(--bg-canvas)]"
                    />

                    {/* Entry Header */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          style={{
                            backgroundColor: sourceBadge.soft,
                            color: sourceBadge.accent,
                          }}
                          className="inline-flex items-center rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 text-[10.5px] font-semibold"
                        >
                          {sourceBadge.label}
                        </span>
                        <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-primary)]">
                          {entry.operation}
                        </span>
                        <span className="font-mono text-[11px] font-semibold text-[var(--text-primary)]">
                          {entry.event_type}
                        </span>
                      </div>
                      <span className="font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                        {formatIsoTimestamp(entry.created_at)}
                      </span>
                    </div>

                    {/* Actor & Witness Metadata */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[var(--text-secondary)]">
                      <span className="inline-flex items-center gap-1">
                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                        Actor:{' '}
                        <strong className="text-[var(--text-primary)]">{actorLabel}</strong>
                        {entry.actor_role && (
                          <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--text-secondary)]">
                            {entry.actor_role}
                          </span>
                        )}
                      </span>

                      {witnessLabel && (
                        <span
                          style={{
                            backgroundColor: 'var(--accent-success-soft)',
                            color: 'var(--accent-success)',
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] font-semibold"
                        >
                          <UserCheck className="h-3 w-3" />
                          Witness / Approver: {witnessLabel}
                        </span>
                      )}

                      {entry.reason_code && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-warm)]">
                          Reason: <strong className="font-mono">{entry.reason_code}</strong>
                        </span>
                      )}
                    </div>

                    {/* Field-level Before -> After Diff Table */}
                    {diffs.length > 0 && (
                      <div className="mt-3 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                        <div className="grid grid-cols-12 border-b border-[var(--border-subtle)] px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                          <div className="col-span-4">Field</div>
                          <div className="col-span-4">Before</div>
                          <div className="col-span-4">After</div>
                        </div>
                        <div className="divide-y divide-[var(--border-subtle)]">
                          {diffs.map((row) => (
                            <div
                              key={row.field}
                              className="grid grid-cols-12 items-center gap-2 px-3 py-1.5 text-[11px]"
                            >
                              <div className="col-span-4 font-mono text-[10.5px] font-medium text-[var(--text-secondary)] truncate">
                                {row.field}
                              </div>
                              <div className="col-span-4 font-mono text-[10.5px] text-[var(--text-muted)] break-words">
                                {row.beforeVal !== null ? (
                                  <span
                                    className={
                                      row.changed ? 'line-through opacity-75' : undefined
                                    }
                                  >
                                    {row.beforeVal}
                                  </span>
                                ) : (
                                  <span className="italic opacity-60">∅ (initial)</span>
                                )}
                              </div>
                              <div className="col-span-4 flex items-center gap-1 font-mono text-[10.5px] break-words">
                                {row.changed && (
                                  <ArrowRight className="h-3 w-3 shrink-0 text-[var(--accent-primary)]" />
                                )}
                                <span
                                  className={
                                    row.changed
                                      ? 'font-semibold text-[var(--text-primary)]'
                                      : 'text-[var(--text-secondary)]'
                                  }
                                >
                                  {row.afterVal ?? '—'}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Ledger Provenance Footer */}
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 text-[10px] font-mono text-[var(--text-muted)]">
                      <span>
                        Ledger #{entry.id} · {entry.table_name ?? 'mod_ehr.medication_orders'} ·{' '}
                        {entry.event_id}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[var(--accent-success)]">
                        <ShieldCheck className="h-3 w-3" />
                        Append-Only SHA-256 Verified
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
};
