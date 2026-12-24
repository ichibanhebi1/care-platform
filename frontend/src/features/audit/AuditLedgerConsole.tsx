import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Code2,
  Filter,
  KeyRound,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import {
  AUDIT_CONSOLE_ROLES,
  fetchAuditLedger,
  fetchAuditStats,
  isRoleAuthorizedForAuditConsole,
  SymphonyApiError,
  verifyAuditChain,
  type AuditLedgerRead,
  type AuditStatsRead,
  type AuditVerifyChainResponse,
  type LedgerEntryRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../auth/LiveAuthContext';

const PAGE_LIMIT = 20;

const SOURCE_CHANNEL_OPTIONS = [
  'web_ui',
  'hl7_inbound',
  'ncpdp_inbound',
  'fhir_api',
  'ai_agent',
  'system_cron',
];

function truncateMiddle(val: string | null | undefined, start = 8, end = 6): string {
  if (!val) return '—';
  if (val.length <= start + end + 1) return val;
  return `${val.slice(0, start)}…${val.slice(-end)}`;
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const AuditLedgerConsole: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const { activeRole, pushToast, t } = useSymphony();
  const { accessToken, profile, isLiveAuthenticated, setSignInModalOpen } = useLiveAuth();

  const effectiveRoleCode = profile?.active_role ?? activeRole.shortCode;
  const isAuthorized = useMemo(
    () =>
      isRoleAuthorizedForAuditConsole(effectiveRoleCode) ||
      isRoleAuthorizedForAuditConsole(profile?.platform_role) ||
      isRoleAuthorizedForAuditConsole(activeRole.id) ||
      isRoleAuthorizedForAuditConsole(activeRole.name),
    [effectiveRoleCode, profile?.platform_role, activeRole.id, activeRole.name]
  );

  // KPI stats & ledger pagination state
  const [stats, setStats] = useState<AuditStatsRead | null>(null);
  const [ledger, setLedger] = useState<AuditLedgerRead | null>(null);
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState<{ status: number; detail: string } | null>(null);

  // Filters & pagination
  const [eventTypeInput, setEventTypeInput] = useState('');
  const [tableNameInput, setTableNameInput] = useState('');
  const [sourceChannelInput, setSourceChannelInput] = useState('');

  const [appliedFilters, setAppliedFilters] = useState<{
    event_type?: string;
    table_name?: string;
    source_channel?: string;
  }>({});
  const [offset, setOffset] = useState(0);

  // Chain verification state
  const [verifying, setVerifying] = useState(false);
  const [chainResult, setChainResult] = useState<AuditVerifyChainResponse | null>(null);

  // Selected row slide-over inspector
  const [selectedEntry, setSelectedEntry] = useState<LedgerEntryRead | null>(null);

  const loadAuditData = useCallback(async () => {
    if (!isAuthorized || !accessToken) return;
    setLoading(true);
    setApiError(null);
    try {
      const ctx = { authToken: accessToken };
      const [statsRes, ledgerRes] = await Promise.all([
        fetchAuditStats(ctx),
        fetchAuditLedger(
          {
            event_type: appliedFilters.event_type || null,
            table_name: appliedFilters.table_name || null,
            source_channel: appliedFilters.source_channel || null,
            limit: PAGE_LIMIT,
            offset,
          },
          ctx
        ),
      ]);
      setStats(statsRes);
      setLedger(ledgerRes);
    } catch (err) {
      if (err instanceof SymphonyApiError) {
        setApiError({ status: err.status, detail: err.detail });
      } else {
        setApiError({
          status: 500,
          detail: err instanceof Error ? err.message : 'Unable to fetch audit ledger.',
        });
      }
    } finally {
      setLoading(false);
    }
  }, [isAuthorized, accessToken, appliedFilters, offset]);

  useEffect(() => {
    void loadAuditData();
  }, [loadAuditData]);

  const handleVerifyChain = async () => {
    if (!accessToken) {
      setSignInModalOpen(true);
      return;
    }
    setVerifying(true);
    setApiError(null);
    try {
      const res = await verifyAuditChain({ limit: 1000, offset: 0 }, { authToken: accessToken });
      setChainResult(res);
      pushToast({
        title: res.is_valid ? t.auditConsole.chainValidTitle : t.auditConsole.chainBrokenTitle,
        detail: res.is_valid
          ? `${res.entries_checked} ${t.auditConsole.entriesCheckedLabel.toLowerCase()}`
          : res.failure_reason ?? 'Hash chain mismatch detected',
        tone: res.is_valid ? 'matcha' : 'coral',
      });
    } catch (err) {
      if (err instanceof SymphonyApiError) {
        setApiError({ status: err.status, detail: err.detail });
      } else {
        setApiError({
          status: 500,
          detail: err instanceof Error ? err.message : 'Unable to verify hash chain.',
        });
      }
    } finally {
      setVerifying(false);
    }
  };

  const handleApplyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    setOffset(0);
    setAppliedFilters({
      event_type: eventTypeInput.trim() || undefined,
      table_name: tableNameInput.trim() || undefined,
      source_channel: sourceChannelInput || undefined,
    });
  };

  const handleResetFilters = () => {
    setEventTypeInput('');
    setTableNameInput('');
    setSourceChannelInput('');
    setOffset(0);
    setAppliedFilters({});
  };

  // RBAC Guardrail Notice for unauthorized roles
  if (!isAuthorized) {
    return (
      <div className="mx-auto max-w-2xl p-6 py-12">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-8 text-center space-y-4">
          <div
            style={{
              backgroundColor: 'var(--accent-warm-soft)',
              color: 'var(--accent-warm)',
            }}
            className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-subtle)]"
          >
            <Lock className="h-6 w-6" />
          </div>
          <div className="space-y-1.5">
            <div className="font-mono text-[10.5px] uppercase tracking-widest text-[var(--accent-warm)]">
              HTTP 403 · core_audit.ledger RBAC Boundary
            </div>
            <h1 className="font-serif text-2xl text-[var(--text-primary)]">
              {t.auditConsole.rbacRestrictedTitle}
            </h1>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              {t.auditConsole.rbacRestrictedDesc}
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-1.5 pt-1">
            {AUDIT_CONSOLE_ROLES.map((r) => (
              <span
                key={r}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 font-mono text-[10.5px] font-semibold text-[var(--text-primary)]"
              >
                {r}
              </span>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const total = ledger?.total ?? 0;
  const entries = ledger?.entries ?? [];
  const startIndex = total === 0 ? 0 : offset + 1;
  const endIndex = Math.min(offset + entries.length, total);
  const channelBreakdown = Object.entries(stats?.events_by_source_channel ?? {});

  return (
    <div className={embedded ? 'space-y-5' : 'mx-auto max-w-7xl space-y-5 p-5 sm:p-6'}>
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest text-[var(--accent-primary)]">
            <ShieldCheck className="h-3.5 w-3.5" />
            core_audit.ledger · HIPAA 45 CFR § 164.312 &amp; SOX
          </div>
          <h1 className="mt-1 font-serif text-3xl text-[var(--text-primary)]">
            {t.auditConsole.title}
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">{t.auditConsole.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isLiveAuthenticated && (
            <button
              type="button"
              onClick={() => setSignInModalOpen(true)}
              style={{ backgroundColor: 'var(--accent-warm)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
            >
              <KeyRound className="h-3.5 w-3.5" />
              {t.authLive.connectLiveBtn}
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadAuditData()}
            disabled={loading || !accessToken}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t.auditConsole.refreshBtn}
          </button>
          <button
            type="button"
            onClick={() => void handleVerifyChain()}
            disabled={verifying}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <ShieldCheck className={`h-4 w-4 ${verifying ? 'animate-pulse' : ''}`} />
            {verifying ? t.auditConsole.verifyingChainBtn : t.auditConsole.verifyChainBtn}
          </button>
        </div>
      </div>

      {/* Prompt to sign in against Live API if viewing from unauthenticated sandbox */}
      {!isLiveAuthenticated && (
        <div
          style={{
            backgroundColor: 'var(--accent-warm-soft)',
            color: 'var(--accent-warm)',
          }}
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--accent-warm)]/40 p-4 text-xs"
        >
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-4 w-4 shrink-0" />
            <span>{t.auditConsole.authRequiredNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setSignInModalOpen(true)}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="rounded-lg px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
          >
            {t.authLive.signInBtn}
          </button>
        </div>
      )}

      {/* Structured API Error Banner */}
      {apiError && (
        <div
          style={{
            backgroundColor: 'var(--accent-danger-soft)',
            color: 'var(--accent-danger)',
          }}
          className="flex items-start gap-2.5 rounded-2xl border border-[var(--accent-danger)]/40 p-4 text-xs"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">
              {apiError.status > 0 ? `HTTP ${apiError.status}` : 'Network Error'}
            </div>
            <p className="mt-0.5">{apiError.detail}</p>
          </div>
        </div>
      )}

      {/* Cryptographic Hash-Chain Verification Banner */}
      <section
        style={
          chainResult
            ? {
                backgroundColor: chainResult.is_valid
                  ? 'var(--accent-success-soft)'
                  : 'var(--accent-danger-soft)',
                borderColor: chainResult.is_valid
                  ? 'color-mix(in srgb, var(--accent-success) 45%, var(--border-subtle))'
                  : 'color-mix(in srgb, var(--accent-danger) 55%, var(--border-subtle))',
              }
            : undefined
        }
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4"
      >
        {!chainResult ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--accent-primary)]">
                <ShieldCheck className="h-4 w-4" />
              </div>
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  POST /api/v1/audit/verify-chain
                </div>
                <p className="text-[11.5px] text-[var(--text-secondary)]">
                  {t.auditConsole.chainIdleHint}
                </p>
              </div>
            </div>
          </div>
        ) : chainResult.is_valid ? (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-[var(--accent-success)] mt-0.5" />
              <div className="space-y-1">
                <div className="text-sm font-semibold text-[var(--accent-success)]">
                  {t.auditConsole.chainValidTitle}
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-[var(--text-primary)] tabular-nums">
                  <span>
                    {t.auditConsole.entriesCheckedLabel}:{' '}
                    <strong>{chainResult.entries_checked}</strong>
                  </span>
                  <span>
                    {t.auditConsole.eventRangeLabel}:{' '}
                    <strong>{truncateMiddle(chainResult.first_event_id)}</strong> →{' '}
                    <strong>{truncateMiddle(chainResult.last_event_id)}</strong>
                  </span>
                  <span>
                    {t.auditConsole.verifiedAtLabel}:{' '}
                    <strong>{formatTimestamp(chainResult.verified_at)}</strong>
                  </span>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-start gap-3">
            <ShieldAlert className="h-5 w-5 shrink-0 text-[var(--accent-danger)] mt-0.5" />
            <div className="space-y-1">
              <div className="text-sm font-bold text-[var(--accent-danger)]">
                {t.auditConsole.chainBrokenTitle}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-[var(--text-primary)] tabular-nums">
                <span>
                  {t.auditConsole.brokenEventLabel}:{' '}
                  <strong className="text-[var(--accent-danger)]">
                    #{chainResult.broken_event_id ?? '—'}
                  </strong>
                </span>
                <span>
                  {t.auditConsole.entriesCheckedLabel}:{' '}
                  <strong>{chainResult.entries_checked}</strong>
                </span>
                <span>
                  {t.auditConsole.verifiedAtLabel}:{' '}
                  <strong>{formatTimestamp(chainResult.verified_at)}</strong>
                </span>
              </div>
              {chainResult.failure_reason && (
                <p className="text-xs text-[var(--accent-danger)]">
                  <strong>{t.auditConsole.failureReasonLabel}:</strong>{' '}
                  {chainResult.failure_reason}
                </p>
              )}
            </div>
          </div>
        )}
      </section>

      {/* KPI Telemetry Strip (GET /api/v1/audit/stats) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 tabular-nums">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            {t.auditConsole.totalEntries}
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold text-[var(--text-primary)]">
            {stats ? stats.total_entries.toLocaleString() : '—'}
          </div>
          <div className="mt-1 font-mono text-[10px] text-[var(--text-muted)]">
            GET /api/v1/audit/stats
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <span>{t.auditConsole.eventsLast24h}</span>
            <Activity className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold text-[var(--accent-primary)]">
            {stats ? stats.events_last_24h.toLocaleString() : '—'}
          </div>
          <div className="mt-1 text-[10.5px] text-[var(--text-secondary)]">
            Rolling 24-hour window
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <span>{t.auditConsole.uniqueActors24h}</span>
            <Users className="h-3.5 w-3.5 text-[var(--accent-success)]" />
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold text-[var(--accent-success)]">
            {stats ? stats.unique_actors_last_24h.toLocaleString() : '—'}
          </div>
          <div className="mt-1 text-[10.5px] text-[var(--text-secondary)]">
            Distinct authenticated principals
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            {t.auditConsole.sourceChannelsLabel}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {channelBreakdown.length === 0 ? (
              <span className="text-xs text-[var(--text-muted)]">—</span>
            ) : (
              channelBreakdown.map(([ch, count]) => (
                <span
                  key={ch}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-primary)]"
                >
                  <span className="text-[var(--accent-primary)]">{ch}</span>
                  <strong>{count}</strong>
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Filter Bar + Paginated Audit Ledger Table */}
      <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
        <form
          onSubmit={handleApplyFilters}
          className="flex flex-wrap items-end gap-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-4 py-3"
        >
          <div className="min-w-[160px] flex-1">
            <label className="mb-1 block text-[10.5px] font-semibold text-[var(--text-secondary)]">
              {t.auditConsole.filterEventType}
            </label>
            <input
              type="text"
              value={eventTypeInput}
              onChange={(e) => setEventTypeInput(e.target.value)}
              placeholder="e.g., auth_login, MED_ADMIN"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
            />
          </div>

          <div className="min-w-[160px] flex-1">
            <label className="mb-1 block text-[10.5px] font-semibold text-[var(--text-secondary)]">
              {t.auditConsole.filterTableName}
            </label>
            <input
              type="text"
              value={tableNameInput}
              onChange={(e) => setTableNameInput(e.target.value)}
              placeholder="e.g., core_auth.sessions"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
            />
          </div>

          <div className="min-w-[150px]">
            <label className="mb-1 block text-[10.5px] font-semibold text-[var(--text-secondary)]">
              {t.auditConsole.filterSourceChannel}
            </label>
            <select
              value={sourceChannelInput}
              onChange={(e) => setSourceChannelInput(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              <option value="">{t.auditConsole.allChannelsOption}</option>
              {SOURCE_CHANNEL_OPTIONS.map((ch) => (
                <option key={ch} value={ch}>
                  {ch}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="submit"
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
            >
              <Filter className="h-3.5 w-3.5" />
              {t.auditConsole.applyFiltersBtn}
            </button>
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t.auditConsole.resetFiltersBtn}
            </button>
          </div>
        </form>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <th className="px-4 py-2.5">{t.auditConsole.colTimestamp}</th>
                <th className="px-4 py-2.5">{t.auditConsole.colEventType}</th>
                <th className="px-4 py-2.5">{t.auditConsole.colActorRole}</th>
                <th className="px-4 py-2.5">{t.auditConsole.colSourceChannel}</th>
                <th className="px-4 py-2.5">{t.auditConsole.colTarget}</th>
                <th className="px-4 py-2.5">{t.auditConsole.colHashChain}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {entries.map((entry) => (
                <tr
                  key={`${entry.id}-${entry.event_id}`}
                  onClick={() => setSelectedEntry(entry)}
                  className="transition hover:bg-[var(--bg-subtle)]/60 cursor-pointer"
                >
                  <td className="px-4 py-3 font-mono text-[10.5px] text-[var(--text-secondary)] tabular-nums whitespace-nowrap">
                    {formatTimestamp(entry.created_at)}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-primary)]">
                        {entry.operation}
                      </span>
                      <span className="font-mono text-[11px] font-semibold text-[var(--text-primary)]">
                        {entry.event_type}
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-[var(--text-secondary)]">
                    {entry.actor_role ?? 'system'}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      style={{
                        backgroundColor: 'var(--accent-primary-soft)',
                        color: 'var(--accent-primary)',
                      }}
                      className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] font-semibold"
                    >
                      {entry.source_channel ?? 'api'}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-[10.5px] text-[var(--text-secondary)]">
                    <div>{entry.table_name ?? '—'}</div>
                    {entry.record_id && (
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {truncateMiddle(entry.record_id, 8, 4)}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-[10.5px] text-[var(--text-muted)] whitespace-nowrap">
                    <span>{truncateMiddle(entry.prev_hash, 8, 4)}</span>
                    <span className="mx-1.5 text-[var(--accent-primary)]">→</span>
                    <span className="font-semibold text-[var(--accent-success)]">
                      {truncateMiddle(entry.self_hash, 8, 4)}
                    </span>
                  </td>
                </tr>
              ))}

              {entries.length === 0 && !loading && (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-12 text-center text-xs text-[var(--text-muted)]"
                  >
                    {t.auditConsole.emptyLedger}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-4 py-2.5 text-xs">
          <span className="font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
            {t.auditConsole.showingRange} {startIndex}–{endIndex} / {total}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={offset === 0 || loading}
              onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_LIMIT))}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              {t.auditConsole.prevPageBtn}
            </button>
            <button
              type="button"
              disabled={offset + PAGE_LIMIT >= total || loading}
              onClick={() => setOffset((prev) => prev + PAGE_LIMIT)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
            >
              {t.auditConsole.nextPageBtn}
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Slide-Over JSON Payload Inspector */}
      {selectedEntry && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
          onClick={() => setSelectedEntry(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-xl flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-canvas)] shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-card)] px-5 py-4">
              <div>
                <div className="flex items-center gap-2 font-mono text-[10.5px] text-[var(--accent-primary)]">
                  <Code2 className="h-3.5 w-3.5" />
                  Ledger #{selectedEntry.id} · {selectedEntry.operation}
                </div>
                <h2 className="mt-1 font-serif text-xl text-[var(--text-primary)]">
                  {t.auditConsole.inspectorTitle}
                </h2>
                <p className="font-mono text-[11px] text-[var(--text-secondary)]">
                  {selectedEntry.event_type} · {formatTimestamp(selectedEntry.created_at)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEntry(null)}
                aria-label="Close ledger inspector"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 font-mono text-[11px]">
                <div className="col-span-2">
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">event_id</div>
                  <div className="break-all text-[var(--text-primary)]">
                    {selectedEntry.event_id}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">actor_role</div>
                  <div className="text-[var(--text-primary)]">
                    {selectedEntry.actor_role ?? 'system'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">
                    source_channel
                  </div>
                  <div className="text-[var(--text-primary)]">
                    {selectedEntry.source_channel ?? 'api'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">table_name</div>
                  <div className="text-[var(--text-primary)]">
                    {selectedEntry.table_name ?? '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">reason_code</div>
                  <div className="text-[var(--accent-warm)]">
                    {selectedEntry.reason_code ?? '—'}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">prev_hash</div>
                  <div className="break-all text-[10px] text-[var(--text-secondary)]">
                    {selectedEntry.prev_hash ?? 'GENESIS'}
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">self_hash</div>
                  <div className="break-all text-[10px] text-[var(--accent-success)]">
                    {selectedEntry.self_hash ?? '—'}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  {t.auditConsole.oldValuesLabel}
                </div>
                <pre className="max-h-56 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 font-mono text-[11px] text-[var(--text-secondary)]">
                  {selectedEntry.old_values
                    ? JSON.stringify(selectedEntry.old_values, null, 2)
                    : 'null'}
                </pre>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  {t.auditConsole.newValuesLabel}
                </div>
                <pre className="max-h-56 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 font-mono text-[11px] text-[var(--text-primary)]">
                  {selectedEntry.new_values
                    ? JSON.stringify(selectedEntry.new_values, null, 2)
                    : 'null'}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
