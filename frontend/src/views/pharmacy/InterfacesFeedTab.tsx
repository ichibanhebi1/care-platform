import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Database,
  FlaskConical,
  Radio,
  RefreshCw,
  Repeat,
  Send,
  ShieldCheck,
  Wifi,
  X,
} from 'lucide-react';
import {
  fetchInterfaceMessages,
  SAMPLE_HL7_PAYLOADS,
  SAMPLE_NCPDP_PAYLOADS,
  submitHl7Message,
  submitNcpdpMessage,
  SymphonyApiError,
  type InterfaceMessageRead,
  type InterfaceSourceChannel,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

interface InterfacesFeedTabProps {
  onMessageCountChange?: (count: number) => void;
}

function formatStatusPill(status: string): { label: string; bg: string; fg: string } {
  const normalized = status.toLowerCase();
  if (normalized === 'processed') {
    return {
      label: 'processed',
      bg: 'var(--accent-success-soft)',
      fg: 'var(--accent-success)',
    };
  }
  if (normalized === 'duplicate_ignored') {
    return {
      label: 'duplicate_ignored',
      bg: 'var(--accent-warm-soft)',
      fg: 'var(--accent-warm)',
    };
  }
  return {
    label: normalized || 'rejected',
    bg: 'var(--accent-danger-soft)',
    fg: 'var(--accent-danger)',
  };
}

function formatIsoTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const InterfacesFeedTab: React.FC<InterfacesFeedTabProps> = ({
  onMessageCountChange,
}) => {
  const { activeRole, getApiClientContext, pushToast } = useSymphony();

  const [channelFilter, setChannelFilter] = useState<'all' | InterfaceSourceChannel>('all');
  const [messages, setMessages] = useState<InterfaceMessageRead[]>([]);
  const [apiSource, setApiSource] = useState<'live' | 'fallback'>('fallback');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  // Test Pharmacy Feed Sandbox modal state
  const [sandboxOpen, setSandboxOpen] = useState(false);
  const [sandboxChannel, setSandboxChannel] = useState<InterfaceSourceChannel>('hl7_interface');
  const [msgType, setMsgType] = useState<string>(SAMPLE_HL7_PAYLOADS[0].messageType);
  const [extMsgId, setExtMsgId] = useState<string>(SAMPLE_HL7_PAYLOADS[0].externalMessageId);
  const [pharmacyName, setPharmacyName] = useState<string>(SAMPLE_HL7_PAYLOADS[0].pharmacyName);
  const [pharmacyNcpdpId, setPharmacyNcpdpId] = useState<string>(SAMPLE_HL7_PAYLOADS[0].ncpdpId);
  const [rawPayload, setRawPayload] = useState<string>(SAMPLE_HL7_PAYLOADS[0].rawPayload);
  const [submitting, setSubmitting] = useState(false);
  const [sandboxError, setSandboxError] = useState<{ status: number; detail: string } | null>(
    null
  );
  const [lastSubmitted, setLastSubmitted] = useState<InterfaceMessageRead | null>(null);

  const canUseSandbox =
    activeRole.permissions.workspaces.pharmacy ||
    activeRole.permissions.canManageUsers ||
    activeRole.permissions.canManageRoles;

  const loadMessages = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchInterfaceMessages(
        channelFilter === 'all' ? undefined : { source_channel: channelFilter },
        getApiClientContext()
      );
      setMessages(res.data);
      setApiSource(res.source);
      if (channelFilter === 'all') {
        onMessageCountChange?.(res.data.length);
      }
    } catch (err) {
      setLoadError(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : err instanceof Error
            ? err.message
            : 'Unable to fetch inbound interface messages.'
      );
    } finally {
      setLoading(false);
    }
  }, [channelFilter, getApiClientContext, onMessageCountChange]);

  useEffect(() => {
    void loadMessages();
  }, [loadMessages]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const applyChannelPreset = (
    channel: InterfaceSourceChannel,
    presetIndex = 0
  ) => {
    setSandboxChannel(channel);
    setSandboxError(null);
    if (channel === 'hl7_interface') {
      const p = SAMPLE_HL7_PAYLOADS[presetIndex] ?? SAMPLE_HL7_PAYLOADS[0];
      setMsgType(p.messageType);
      setExtMsgId(p.externalMessageId);
      setPharmacyName(p.pharmacyName);
      setPharmacyNcpdpId(p.ncpdpId);
      setRawPayload(p.rawPayload);
    } else {
      const p = SAMPLE_NCPDP_PAYLOADS[presetIndex] ?? SAMPLE_NCPDP_PAYLOADS[0];
      setMsgType(p.messageType);
      setExtMsgId(p.externalMessageId);
      setPharmacyName(p.pharmacyName);
      setPharmacyNcpdpId(p.ncpdpId);
      setRawPayload(p.rawPayload);
    }
  };

  const handleSandboxSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setSandboxError(null);

    const payload = {
      source_channel: sandboxChannel,
      message_type: msgType.trim(),
      external_message_id: extMsgId.trim(),
      sending_pharmacy_name: pharmacyName.trim() || null,
      sending_pharmacy_ncpdp_id: pharmacyNcpdpId.trim() || null,
      raw_payload: rawPayload,
    };

    try {
      const res =
        sandboxChannel === 'hl7_interface'
          ? await submitHl7Message(payload, getApiClientContext())
          : await submitNcpdpMessage(payload, getApiClientContext());

      setLastSubmitted(res.data);
      setExpandedIds((prev) => ({ ...prev, [res.data.id]: true }));
      pushToast({
        title:
          res.data.processing_status === 'duplicate_ignored'
            ? `Idempotent Replay Detected (${res.data.external_message_id})`
            : res.data.processing_status === 'rejected'
              ? `Interface Message Rejected (${res.data.external_message_id})`
              : `${res.data.message_type} Processed (${res.data.external_message_id})`,
        detail:
          res.data.processing_status === 'duplicate_ignored'
            ? 'Duplicate external_message_id safely ignored without creating duplicate orders.'
            : `SHA-256 ${res.data.raw_payload_hash.slice(0, 14)}… logged in core_audit.ledger.`,
        tone:
          res.data.processing_status === 'processed'
            ? 'matcha'
            : res.data.processing_status === 'duplicate_ignored'
              ? 'amber'
              : 'coral',
      });
      await loadMessages();
    } catch (err) {
      if (err instanceof SymphonyApiError) {
        setSandboxError({ status: err.status, detail: err.detail });
      } else {
        setSandboxError({
          status: 500,
          detail: err instanceof Error ? err.message : 'Submission failed.',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const processedCount = messages.filter((m) => m.processing_status === 'processed').length;
  const duplicateCount = messages.filter(
    (m) => m.processing_status === 'duplicate_ignored'
  ).length;
  const rejectedCount = messages.filter((m) => m.processing_status === 'rejected').length;

  return (
    <div className="space-y-4">
      {/* Top Controls & Telemetry Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)] mr-1">
            <Radio className="h-4 w-4 text-[var(--accent-primary)]" />
            Inbound Pharmacy Feed
          </div>
          {(
            [
              { id: 'all', label: 'All Channels' },
              { id: 'hl7_interface', label: 'HL7 v2.5.1' },
              { id: 'ncpdp_interface', label: 'NCPDP SCRIPT' },
            ] as const
          ).map((f) => {
            const active = channelFilter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => setChannelFilter(f.id)}
                style={
                  active
                    ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                    : undefined
                }
                className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                  active
                    ? 'border-[var(--accent-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {f.label}
              </button>
            );
          })}
          <span
            style={{
              backgroundColor:
                apiSource === 'live'
                  ? 'var(--accent-success-soft)'
                  : 'var(--accent-warm-soft)',
              color: apiSource === 'live' ? 'var(--accent-success)' : 'var(--accent-warm)',
            }}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] font-semibold"
          >
            {apiSource === 'live' ? (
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

        <div className="flex flex-wrap items-center gap-2">
          <div className="hidden sm:flex items-center gap-2 text-[11px] font-mono tabular-nums mr-1">
            <span className="text-[var(--accent-success)]">{processedCount} processed</span>
            <span className="text-[var(--border-strong)]">·</span>
            <span className="text-[var(--accent-warm)]">{duplicateCount} deduped</span>
            <span className="text-[var(--border-strong)]">·</span>
            <span className="text-[var(--accent-danger)]">{rejectedCount} rejected</span>
          </div>
          <button
            type="button"
            onClick={() => void loadMessages()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canUseSandbox && (
            <button
              type="button"
              onClick={() => {
                setSandboxError(null);
                setLastSubmitted(null);
                setSandboxOpen(true);
              }}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              Test Pharmacy Feed Sandbox
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div
          style={{
            backgroundColor: 'var(--accent-danger-soft)',
            color: 'var(--accent-danger)',
          }}
          className="flex items-center gap-2 rounded-xl border border-[var(--accent-danger)]/40 p-3 text-xs"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {loadError}
        </div>
      )}

      {/* Inbound Interface Feed Table */}
      <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <th className="w-8 px-3 py-2.5" />
                <th className="px-3 py-2.5">Source / Type</th>
                <th className="px-3 py-2.5">External Message ID</th>
                <th className="px-3 py-2.5">Sending Pharmacy / NCPDP</th>
                <th className="px-3 py-2.5">SHA-256 Payload Hash</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5 text-right">Received</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {messages.map((msg) => {
                const isHl7 = msg.source_channel === 'hl7_interface';
                const statusSpec = formatStatusPill(msg.processing_status);
                const expanded = Boolean(expandedIds[msg.id]);

                return (
                  <React.Fragment key={msg.id}>
                    <tr
                      onClick={() => toggleExpand(msg.id)}
                      className="transition hover:bg-[var(--bg-subtle)]/60 cursor-pointer"
                    >
                      <td className="px-3 py-3 text-[var(--text-muted)]">
                        {expanded ? (
                          <ChevronDown className="h-4 w-4" />
                        ) : (
                          <ChevronRight className="h-4 w-4" />
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            style={{
                              backgroundColor: isHl7
                                ? 'var(--accent-primary-soft)'
                                : 'var(--accent-warm-soft)',
                              color: isHl7
                                ? 'var(--accent-primary)'
                                : 'var(--accent-warm)',
                            }}
                            className="inline-flex items-center rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] font-semibold"
                          >
                            {isHl7 ? 'HL7 v2.5.1' : 'NCPDP SCRIPT'}
                          </span>
                          <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--text-primary)]">
                            {msg.message_type}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-3 font-mono text-[11px] font-semibold text-[var(--text-primary)]">
                        {msg.external_message_id}
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-medium text-[var(--text-primary)]">
                          {msg.sending_pharmacy_name ?? 'Unspecified Pharmacy'}
                        </div>
                        {msg.sending_pharmacy_ncpdp_id && (
                          <div className="font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                            NCPDP {msg.sending_pharmacy_ncpdp_id}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <div className="inline-flex items-center gap-1.5">
                          <span
                            title={msg.raw_payload_hash}
                            className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]"
                          >
                            {msg.raw_payload_hash.slice(0, 12)}…{msg.raw_payload_hash.slice(-6)}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void navigator.clipboard?.writeText(msg.raw_payload_hash);
                              pushToast({
                                title: 'SHA-256 hash copied',
                                detail: msg.raw_payload_hash,
                                tone: 'indigo',
                              });
                            }}
                            title="Copy full SHA-256 payload hash"
                            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <span
                          style={{
                            backgroundColor: statusSpec.bg,
                            color: statusSpec.fg,
                          }}
                          className="inline-flex items-center rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 font-mono text-[10.5px] font-semibold"
                        >
                          {statusSpec.label}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                        {formatIsoTime(msg.created_at)}
                      </td>
                    </tr>

                    {expanded && (
                      <tr className="bg-[var(--bg-subtle)]/70">
                        <td colSpan={7} className="px-5 py-3.5 space-y-2.5">
                          {msg.error_detail && (
                            <div
                              style={{
                                backgroundColor: 'var(--accent-danger-soft)',
                                color: 'var(--accent-danger)',
                              }}
                              className="flex items-start gap-2 rounded-lg border border-[var(--accent-danger)]/40 px-3 py-2 text-xs"
                            >
                              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                              <div>
                                <span className="font-semibold">Parser Error Detail:</span>{' '}
                                {msg.error_detail}
                              </div>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[var(--text-secondary)]">
                            <div className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                              <Code2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                              parsed_summary_jsonb Inspector
                            </div>
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[var(--accent-success)]">
                              <ShieldCheck className="h-3 w-3" />
                              SHA-256: {msg.raw_payload_hash}
                            </span>
                          </div>

                          <pre className="max-h-60 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]">
                            {JSON.stringify(msg.parsed_summary_jsonb, null, 2)}
                          </pre>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}

              {messages.length === 0 && !loading && (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-10 text-center text-xs text-[var(--text-muted)]"
                  >
                    No inbound pharmacy interface messages match the selected channel filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal: Test Pharmacy Feed Sandbox */}
      {sandboxOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          onClick={() => setSandboxOpen(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleSandboxSubmit(e)}
            className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
              <div>
                <div className="flex items-center gap-2">
                  <span
                    style={{
                      backgroundColor: 'var(--accent-primary-soft)',
                      color: 'var(--accent-primary)',
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] font-semibold"
                  >
                    <FlaskConical className="h-3 w-3" />
                    Test Pharmacy Feed Sandbox
                  </span>
                  <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                    POST /api/v1/interfaces/
                    {sandboxChannel === 'hl7_interface' ? 'hl7' : 'ncpdp'}
                  </span>
                </div>
                <h3 className="mt-1.5 font-serif text-xl text-[var(--text-primary)]">
                  Submit Sample HL7 v2.5.1 or NCPDP SCRIPT Payload
                </h3>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Strictly synthetic <code className="font-mono">SYNTH-*</code> test payloads.
                  Submit twice with the same <code className="font-mono">external_message_id</code>{' '}
                  to verify idempotent <code className="font-mono">duplicate_ignored</code> replay
                  handling.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSandboxOpen(false)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {/* Protocol Switcher + Sample Presets */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-2">
                  {(
                    [
                      { id: 'hl7_interface', label: 'HL7 v2.5.1 (POST /interfaces/hl7)' },
                      { id: 'ncpdp_interface', label: 'NCPDP SCRIPT (POST /interfaces/ncpdp)' },
                    ] as const
                  ).map((ch) => {
                    const active = sandboxChannel === ch.id;
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => applyChannelPreset(ch.id, 0)}
                        style={
                          active
                            ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                            : undefined
                        }
                        className={`flex-1 rounded-lg border px-3 py-2 text-xs font-semibold transition cursor-pointer ${
                          active
                            ? 'border-[var(--accent-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                        }`}
                      >
                        {ch.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10.5px] font-semibold text-[var(--text-muted)] mr-1">
                    Presets:
                  </span>
                  {(sandboxChannel === 'hl7_interface'
                    ? SAMPLE_HL7_PAYLOADS
                    : SAMPLE_NCPDP_PAYLOADS
                  ).map((preset, idx) => (
                    <button
                      key={preset.externalMessageId}
                      type="button"
                      onClick={() => applyChannelPreset(sandboxChannel, idx)}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              {sandboxError && (
                <div
                  style={{
                    backgroundColor: 'var(--accent-danger-soft)',
                    color: 'var(--accent-danger)',
                  }}
                  className="flex items-start gap-2 rounded-xl border border-[var(--accent-danger)]/40 p-3 text-xs"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">HTTP {sandboxError.status}</div>
                    <p>{sandboxError.detail}</p>
                  </div>
                </div>
              )}

              {lastSubmitted && (
                <div
                  style={{
                    backgroundColor:
                      lastSubmitted.processing_status === 'processed'
                        ? 'var(--accent-success-soft)'
                        : lastSubmitted.processing_status === 'duplicate_ignored'
                          ? 'var(--accent-warm-soft)'
                          : 'var(--accent-danger-soft)',
                    color:
                      lastSubmitted.processing_status === 'processed'
                        ? 'var(--accent-success)'
                        : lastSubmitted.processing_status === 'duplicate_ignored'
                          ? 'var(--accent-warm)'
                          : 'var(--accent-danger)',
                  }}
                  className="rounded-xl border border-[var(--border-subtle)] p-3 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span className="inline-flex items-center gap-1.5">
                      {lastSubmitted.processing_status === 'duplicate_ignored' ? (
                        <Repeat className="h-4 w-4" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4" />
                      )}
                      Result: {lastSubmitted.processing_status} ({lastSubmitted.external_message_id}
                      )
                    </span>
                    <span className="font-mono text-[10px]">
                      SHA-256 {lastSubmitted.raw_payload_hash.slice(0, 12)}…
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    {lastSubmitted.processing_status === 'processed'
                      ? 'Click "Submit Payload" again without changing External Message ID to verify idempotent duplicate_ignored detection.'
                      : lastSubmitted.processing_status === 'duplicate_ignored'
                        ? 'Idempotency verified! Replay was safely ignored without duplicating orders.'
                        : lastSubmitted.error_detail ?? 'Message rejected by interface parser.'}
                  </p>
                </div>
              )}

              {/* Metadata Inputs */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                    Message Type *
                  </label>
                  <input
                    type="text"
                    required
                    value={msgType}
                    onChange={(e) => setMsgType(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-semibold text-[var(--text-secondary)]">
                      External Message ID (Idempotency Key) *
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setExtMsgId(
                          `${sandboxChannel === 'hl7_interface' ? 'MSH' : 'NCPDP'}-${Date.now()
                            .toString()
                            .slice(-6)}`
                        )
                      }
                      className="text-[10px] font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                    >
                      New ID
                    </button>
                  </div>
                  <input
                    type="text"
                    required
                    value={extMsgId}
                    onChange={(e) => setExtMsgId(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                    Sending Pharmacy Name
                  </label>
                  <input
                    type="text"
                    value={pharmacyName}
                    onChange={(e) => setPharmacyName(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                    Sending Pharmacy NCPDP ID
                  </label>
                  <input
                    type="text"
                    value={pharmacyNcpdpId}
                    onChange={(e) => setPharmacyNcpdpId(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                  Raw {sandboxChannel === 'hl7_interface' ? 'HL7 v2.5.1' : 'NCPDP SCRIPT'} Payload *
                </label>
                <textarea
                  rows={7}
                  required
                  value={rawPayload}
                  onChange={(e) => setRawPayload(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-5 py-3.5">
              <span className="text-[10.5px] font-mono text-[var(--text-muted)]">
                Governed staging · SHA-256 payload digest recorded
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSandboxOpen(false)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-xs text-[var(--text-secondary)] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                  {submitting
                    ? 'Submitting…'
                    : lastSubmitted?.external_message_id === extMsgId
                      ? 'Replay Same ID (Test Idempotency)'
                      : 'Submit Payload'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
