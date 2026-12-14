import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Database,
  Eye,
  Lock,
  Radar,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Wifi,
  X,
} from 'lucide-react';
import {
  AUTHORIZED_DIVERSION_ROLES,
  fetchDiversionAlerts,
  fetchDiversionAnomalies,
  fetchDiversionSummary,
  fetchDiversionTrends,
  isRoleAuthorizedForDiversion,
  reviewDiversionAlert,
  scanDiversionAlerts,
  SymphonyApiError,
  type DiversionAlertRead,
  type DiversionAlertReviewResponse,
  type DiversionAlertScanResponse,
  type DiversionAnomaliesRead,
  type DiversionReviewTransition,
  type DiversionSummaryRead,
  type DiversionTrendEntry,
  type DiversionTrendsRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

const LOOKBACK_OPTIONS = [7, 30, 90, 365] as const;

const ANOMALY_LABELS: Record<string, string> = {
  high_waste_frequency: 'High Waste Frequency',
  unresolved_discrepancy: 'Unresolved Discrepancy',
  reciprocal_witness_pair: 'Reciprocal Witness Pair',
  after_hours_c2: 'After-Hours C-II Activity',
};

function formatStatusStyle(status: string): { label: string; bg: string; fg: string } {
  switch (status) {
    case 'open':
      return {
        label: 'open',
        bg: 'var(--accent-danger-soft)',
        fg: 'var(--accent-danger)',
      };
    case 'investigating':
      return {
        label: 'investigating',
        bg: 'var(--accent-warm-soft)',
        fg: 'var(--accent-warm)',
      };
    case 'escalated_dea':
      return {
        label: 'escalated_dea',
        bg: 'var(--accent-primary-soft)',
        fg: 'var(--accent-primary)',
      };
    case 'dismissed':
      return {
        label: 'dismissed',
        bg: 'var(--accent-success-soft)',
        fg: 'var(--accent-success)',
      };
    default:
      return {
        label: status,
        bg: 'var(--bg-subtle)',
        fg: 'var(--text-secondary)',
      };
  }
}

function formatSeverityStyle(severity: string): { bg: string; fg: string } {
  switch (severity) {
    case 'critical':
      return { bg: 'var(--accent-danger)', fg: '#FFFFFF' };
    case 'high':
      return { bg: 'var(--accent-danger-soft)', fg: 'var(--accent-danger)' };
    case 'medium':
      return { bg: 'var(--accent-warm-soft)', fg: 'var(--accent-warm)' };
    default:
      return { bg: 'var(--bg-subtle)', fg: 'var(--text-secondary)' };
  }
}

function formatIsoStamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

interface DiversionAnalyticsTabProps {
  onActiveAlertCountChange?: (count: number) => void;
}

export const DiversionAnalyticsTab: React.FC<DiversionAnalyticsTabProps> = ({
  onActiveAlertCountChange,
}) => {
  const { activeRole, activeCommunity, staffAccounts, getApiClientContext, pushToast } =
    useSymphony();

  const isAuthorized = useMemo(
    () =>
      isRoleAuthorizedForDiversion(activeRole.id) ||
      isRoleAuthorizedForDiversion(activeRole.shortCode) ||
      isRoleAuthorizedForDiversion(activeRole.name),
    [activeRole.id, activeRole.name, activeRole.shortCode]
  );

  const staffNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of staffAccounts) {
      m.set(s.id, `${s.name} (${s.credential})`);
    }
    return m;
  }, [staffAccounts]);

  const [days, setDays] = useState<number>(30);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [severityFilter, setSeverityFilter] = useState<string>('all');

  const [apiSource, setApiSource] = useState<'live' | 'fallback'>('fallback');
  const [loading, setLoading] = useState(false);
  const [errorBanner, setErrorBanner] = useState<{ status: number; detail: string } | null>(
    null
  );

  const [summary, setSummary] = useState<DiversionSummaryRead | null>(null);
  const [trends, setTrends] = useState<DiversionTrendsRead | null>(null);
  const [anomalies, setAnomalies] = useState<DiversionAnomaliesRead | null>(null);
  const [alerts, setAlerts] = useState<DiversionAlertRead[]>([]);

  // Interactive chart hover & expandable anomaly evidence
  const [hoveredBucket, setHoveredBucket] = useState<DiversionTrendEntry | null>(null);
  const [expandedEvidence, setExpandedEvidence] = useState<Record<string, boolean>>({});

  // Scan state
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<DiversionAlertScanResponse | null>(null);

  // Review drawer state
  const [reviewTarget, setReviewTarget] = useState<DiversionAlertRead | null>(null);
  const [reviewStatus, setReviewStatus] = useState<DiversionReviewTransition>('investigating');
  const [reviewNotes, setReviewNotes] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewError, setReviewError] = useState<{ status: number; detail: string } | null>(
    null
  );
  const [reviewReceipt, setReviewReceipt] = useState<DiversionAlertReviewResponse | null>(null);

  const loadAnalytics = useCallback(async () => {
    if (!isAuthorized) return;
    setLoading(true);
    setErrorBanner(null);
    try {
      const ctx = getApiClientContext();
      const [sumRes, trendRes, anomRes, alertRes] = await Promise.all([
        fetchDiversionSummary(days, ctx),
        fetchDiversionTrends(days, ctx),
        fetchDiversionAnomalies(days, ctx),
        fetchDiversionAlerts(
          {
            status: statusFilter === 'all' ? null : statusFilter,
            severity: severityFilter === 'all' ? null : severityFilter,
          },
          ctx
        ),
      ]);
      setSummary(sumRes.data);
      setTrends(trendRes.data);
      setAnomalies(anomRes.data);
      setAlerts(alertRes.data.alerts);
      setApiSource(sumRes.source);
      onActiveAlertCountChange?.(
        sumRes.data.open_diversion_alerts + sumRes.data.investigating_diversion_alerts
      );
    } catch (err) {
      if (err instanceof SymphonyApiError) {
        setErrorBanner({ status: err.status, detail: err.detail });
      } else {
        setErrorBanner({
          status: 500,
          detail: err instanceof Error ? err.message : 'Unable to load diversion analytics.',
        });
      }
    } finally {
      setLoading(false);
    }
  }, [
    isAuthorized,
    days,
    statusFilter,
    severityFilter,
    getApiClientContext,
    onActiveAlertCountChange,
  ]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const handleRunScan = async () => {
    setScanning(true);
    setErrorBanner(null);
    try {
      const res = await scanDiversionAlerts({ days }, getApiClientContext());
      setScanResult(res.data);
      pushToast({
        title: `Diversion Scan Complete (${res.data.days}d)`,
        detail: `${res.data.alerts_created} new alerts staged · ${res.data.alerts_skipped_duplicate} duplicates skipped.`,
        tone: res.data.alerts_created > 0 ? 'amber' : 'matcha',
      });
      await loadAnalytics();
    } catch (err) {
      if (err instanceof SymphonyApiError) {
        setErrorBanner({ status: err.status, detail: err.detail });
      } else {
        setErrorBanner({
          status: 500,
          detail: err instanceof Error ? err.message : 'Failed to run diversion scan.',
        });
      }
    } finally {
      setScanning(false);
    }
  };

  const openReviewDrawer = (alert: DiversionAlertRead) => {
    setReviewTarget(alert);
    setReviewStatus(
      alert.status === 'dismissed' || alert.status === 'escalated_dea'
        ? (alert.status as DiversionReviewTransition)
        : 'investigating'
    );
    setReviewNotes(alert.review_notes ?? '');
    setReviewError(null);
    setReviewReceipt(null);
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewTarget) return;
    setReviewSubmitting(true);
    setReviewError(null);

    try {
      const res = await reviewDiversionAlert(
        reviewTarget.id,
        {
          status: reviewStatus,
          review_notes: reviewNotes.trim() ? reviewNotes.trim() : null,
        },
        getApiClientContext()
      );
      setReviewReceipt(res.data);
      setReviewTarget((prev) =>
        prev
          ? {
              ...prev,
              status: res.data.status,
              reviewed_by: res.data.reviewed_by,
              reviewed_at: res.data.reviewed_at,
              review_notes: res.data.review_notes ?? null,
            }
          : null
      );
      pushToast({
        title: `Diversion Alert Updated → ${res.data.status}`,
        detail: `Reviewed by ${staffNameById.get(res.data.reviewed_by) ?? res.data.reviewed_by}`,
        tone: res.data.status === 'escalated_dea' ? 'coral' : 'matcha',
      });
      await loadAnalytics();
    } catch (err) {
      if (err instanceof SymphonyApiError) {
        setReviewError({ status: err.status, detail: err.detail });
      } else {
        setReviewError({
          status: 500,
          detail: err instanceof Error ? err.message : 'Unable to review diversion alert.',
        });
      }
    } finally {
      setReviewSubmitting(false);
    }
  };

  // ============================================================================
  // Calm Restricted-Access State for Unauthorized Roles (Backend HTTP 403 Guard)
  // ============================================================================
  if (!isAuthorized) {
    return (
      <div className="mx-auto max-w-2xl py-8">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-7 text-center space-y-4">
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
              HTTP 403 · Controlled-Substance Oversight Boundary
            </div>
            <h2 className="font-serif text-2xl text-[var(--text-primary)]">
              Diversion Analytics Restricted
            </h2>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)] max-w-lg mx-auto">
              Active role{' '}
              <strong className="text-[var(--text-primary)]">
                {activeRole.name} ({activeRole.shortCode})
              </strong>{' '}
              does not hold diversion surveillance privileges for{' '}
              <strong className="text-[var(--text-primary)]">{activeCommunity.name}</strong>.
              To preserve SOX Segregation of Duties and impartial controlled-substance oversight,
              this view is restricted to authorized clinical &amp; pharmacy leadership.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
            {AUTHORIZED_DIVERSION_ROLES.map((r) => (
              <span
                key={r}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 font-mono text-[10.5px] font-semibold text-[var(--text-primary)]"
              >
                {r}
              </span>
            ))}
          </div>
          <p className="text-[11px] text-[var(--text-muted)]">
            Switch to an Executive Director (org_admin), Corporate Admin (super_admin), Director of
            Nursing (director_nursing), or Pharmacist (rph) profile in the top bar to inspect
            diversion metrics and review alerts.
          </p>
        </div>
      </div>
    );
  }

  // Prepare SVG Trend Chart geometry
  const buckets = trends?.buckets ?? [];
  const maxDailyTotal = Math.max(
    4,
    ...buckets.map((b) =>
      Math.max(
        b.c2_administrations,
        b.after_hours_c2,
        b.waste_events,
        b.discrepancies_flagged
      )
    )
  );
  const chartHeight = 148;
  const chartWidth = Math.max(620, buckets.length * 26);

  return (
    <div className="space-y-5">
      {/* Top Lookback Bar & Run Diversion Scan CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)] mr-1">
            <Radar className="h-4 w-4 text-[var(--accent-primary)]" />
            Lookback Window
          </div>
          {LOOKBACK_OPTIONS.map((opt) => {
            const active = days === opt;
            return (
              <button
                key={opt}
                type="button"
                onClick={() => setDays(opt)}
                style={
                  active
                    ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                    : undefined
                }
                className={`rounded-lg border px-2.5 py-1 font-mono text-xs font-semibold tabular-nums transition cursor-pointer ${
                  active
                    ? 'border-[var(--accent-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {opt}d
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
          <button
            type="button"
            onClick={() => void loadAnalytics()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void handleRunScan()}
            disabled={scanning}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <Radar className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
            {scanning ? 'Scanning Anomalies…' : 'Run Diversion Scan'}
          </button>
        </div>
      </div>

      {/* Structured Error Banner */}
      {errorBanner && (
        <div
          style={{
            backgroundColor: 'var(--accent-danger-soft)',
            color: 'var(--accent-danger)',
          }}
          className="flex items-start gap-2.5 rounded-xl border border-[var(--accent-danger)]/40 p-3.5 text-xs"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">HTTP {errorBanner.status} · Diversion Analytics Error</div>
            <p className="mt-0.5">{errorBanner.detail}</p>
          </div>
        </div>
      )}

      {/* Scan Result Banner */}
      {scanResult && (
        <div
          style={{
            backgroundColor:
              scanResult.alerts_created > 0
                ? 'var(--accent-warm-soft)'
                : 'var(--accent-success-soft)',
            color:
              scanResult.alerts_created > 0
                ? 'var(--accent-warm)'
                : 'var(--accent-success)',
          }}
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] px-4 py-2.5 text-xs"
        >
          <div className="flex items-center gap-2 font-medium tabular-nums">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>
              POST /api/v1/analytics/diversion-alerts/scan ({scanResult.days}d):{' '}
              <strong>{scanResult.alerts_created}</strong> alerts created ·{' '}
              <strong>{scanResult.alerts_skipped_duplicate}</strong> duplicates skipped
              (idempotent)
            </span>
          </div>
          <button
            type="button"
            onClick={() => setScanResult(null)}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* KPI Rollup Row (DiversionSummaryRead) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 tabular-nums">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            C-II &amp; Override Admins
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-[var(--text-primary)]">
              {summary?.total_c2_administrations ?? 0}
            </span>
            <span className="font-mono text-xs text-[var(--accent-primary)]">
              +{summary?.total_override_elevated_administrations ?? 0} override
            </span>
          </div>
          <div className="mt-1 text-[10.5px] text-[var(--text-secondary)]">
            Last {days} days · Facility scoped
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <span>After-Hours C-II</span>
            <Clock className="h-3.5 w-3.5 text-[var(--accent-warm)]" />
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold text-[var(--accent-warm)]">
            {summary?.after_hours_c2_count ?? 0}
          </div>
          <div className="mt-1 text-[10.5px] text-[var(--text-secondary)]">
            22:00–06:00 UTC window
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Waste Events &amp; Units
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-[var(--text-primary)]">
              {summary?.total_waste_events ?? 0}
            </span>
            <span className="font-mono text-xs text-[var(--text-secondary)]">
              ({summary?.total_wasted_quantity ?? 0} units)
            </span>
          </div>
          <div className="mt-1 text-[10.5px] text-[var(--text-secondary)]">
            Dual-witness partial wastage
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Unresolved Discrepancies
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span
              style={{
                color:
                  (summary?.unresolved_shift_discrepancies ?? 0) > 0
                    ? 'var(--accent-danger)'
                    : 'var(--accent-success)',
              }}
              className="font-mono text-2xl font-bold"
            >
              {summary?.unresolved_shift_discrepancies ?? 0}
            </span>
            <span className="font-mono text-xs text-[var(--text-secondary)]">
              Δ {summary?.cumulative_discrepancy_delta ?? 0}
            </span>
          </div>
          <div className="mt-1 text-[10.5px] text-[var(--text-secondary)]">
            Cumulative shift-count delta
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <span>Controlled Overrides</span>
            <Scale className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold text-[var(--accent-primary)]">
            {summary?.active_controlled_overrides ?? 0}
          </div>
          <div className="mt-1 text-[10.5px] text-[var(--text-secondary)]">
            Active state/facility overrides
          </div>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Diversion Alerts
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span
              style={{
                backgroundColor: 'var(--accent-danger-soft)',
                color: 'var(--accent-danger)',
              }}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 font-mono text-xs font-bold"
            >
              {summary?.open_diversion_alerts ?? 0} open
            </span>
            <span
              style={{
                backgroundColor: 'var(--accent-warm-soft)',
                color: 'var(--accent-warm)',
              }}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 font-mono text-xs font-bold"
            >
              {summary?.investigating_diversion_alerts ?? 0} investigating
            </span>
          </div>
          <div className="mt-1.5 text-[10.5px] text-[var(--text-secondary)]">
            Disjoint open vs investigating
          </div>
        </div>
      </div>

      {/* Daily Trend Chart (DiversionTrendsRead.buckets) */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <BarChart3 className="h-4 w-4 text-[var(--accent-primary)]" />
              Daily Controlled-Substance &amp; Diversion Trend ({buckets.length} buckets · {days}d)
            </div>
            <p className="text-[11px] text-[var(--text-secondary)]">
              Hover any day column to inspect C-II administrations, after-hours pulls, waste
              events, and flagged discrepancies.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="h-2.5 w-2.5 rounded-xs"
              />
              C-II Admins
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                style={{ backgroundColor: 'var(--accent-warm)' }}
                className="h-2.5 w-2.5 rounded-xs"
              />
              After-Hours C-II
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-sky-400" />
              Waste Events
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                style={{ backgroundColor: 'var(--accent-danger)' }}
                className="h-2.5 w-2.5 rounded-xs"
              />
              Discrepancies
            </span>
          </div>
        </div>

        {/* Hover Readout Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2 text-[11px] font-mono tabular-nums">
          {hoveredBucket ? (
            <>
              <span className="font-semibold text-[var(--text-primary)]">
                {hoveredBucket.date}
              </span>
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-[var(--accent-primary)]">
                  C-II: <strong>{hoveredBucket.c2_administrations}</strong>
                </span>
                <span className="text-[var(--accent-warm)]">
                  After-Hours: <strong>{hoveredBucket.after_hours_c2}</strong>
                </span>
                <span className="text-sky-400">
                  Waste: <strong>{hoveredBucket.waste_events}</strong>
                </span>
                <span className="text-[var(--accent-danger)]">
                  Discrepancies: <strong>{hoveredBucket.discrepancies_flagged}</strong>
                </span>
              </div>
            </>
          ) : (
            <span className="text-[var(--text-muted)]">
              Move cursor over a daily bar group to inspect exact bucket counts ·
              GET /api/v1/analytics/diversion-trends?days={days}
            </span>
          )}
        </div>

        {/* Lightweight Responsive SVG Grouped Bar Chart */}
        <div className="overflow-x-auto pb-1">
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight + 28}`}
            className="h-44 w-full min-w-[600px]"
            role="img"
            aria-label="Daily diversion trend chart"
          >
            {/* Subtle Horizontal Gridlines */}
            {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
              const y = chartHeight - ratio * (chartHeight - 16) - 4;
              return (
                <g key={ratio}>
                  <line
                    x1={28}
                    y1={y}
                    x2={chartWidth - 8}
                    y2={y}
                    stroke="var(--border-subtle)"
                    strokeDasharray={ratio === 0 ? undefined : '3 3'}
                    strokeWidth={1}
                  />
                  <text
                    x={22}
                    y={y + 3}
                    textAnchor="end"
                    fill="var(--text-muted)"
                    fontSize={9}
                    fontFamily="monospace"
                  >
                    {Math.round(ratio * maxDailyTotal)}
                  </text>
                </g>
              );
            })}

            {buckets.map((b, idx) => {
              const plotW = chartWidth - 40;
              const slotW = plotW / Math.max(1, buckets.length);
              const x0 = 32 + idx * slotW;
              const barW = Math.max(3, Math.min(6, (slotW - 6) / 4));
              const scaleY = (v: number) => (v / maxDailyTotal) * (chartHeight - 20);
              const isHovered = hoveredBucket?.date === b.date;

              const hC2 = scaleY(b.c2_administrations);
              const hAh = scaleY(b.after_hours_c2);
              const hWa = scaleY(b.waste_events);
              const hDi = scaleY(b.discrepancies_flagged);
              const showLabel =
                buckets.length <= 10 ||
                idx === 0 ||
                idx === buckets.length - 1 ||
                idx % Math.ceil(buckets.length / 7) === 0;

              return (
                <g
                  key={b.date}
                  onMouseEnter={() => setHoveredBucket(b)}
                  onMouseLeave={() => setHoveredBucket(null)}
                  className="cursor-pointer"
                >
                  {isHovered && (
                    <rect
                      x={x0 - 2}
                      y={4}
                      width={slotW}
                      height={chartHeight - 4}
                      rx={4}
                      fill="var(--accent-primary-soft)"
                      opacity={0.45}
                    />
                  )}
                  <rect
                    x={x0 + 1}
                    y={chartHeight - 4 - hC2}
                    width={barW}
                    height={Math.max(0, hC2)}
                    rx={1.5}
                    fill="var(--accent-primary)"
                  />
                  <rect
                    x={x0 + 1 + barW + 1}
                    y={chartHeight - 4 - hAh}
                    width={barW}
                    height={Math.max(0, hAh)}
                    rx={1.5}
                    fill="var(--accent-warm)"
                  />
                  <rect
                    x={x0 + 1 + (barW + 1) * 2}
                    y={chartHeight - 4 - hWa}
                    width={barW}
                    height={Math.max(0, hWa)}
                    rx={1.5}
                    fill="#38BDF8"
                  />
                  <rect
                    x={x0 + 1 + (barW + 1) * 3}
                    y={chartHeight - 4 - hDi}
                    width={barW}
                    height={Math.max(0, hDi)}
                    rx={1.5}
                    fill="var(--accent-danger)"
                  />
                  {showLabel && (
                    <text
                      x={x0 + slotW / 2 - 2}
                      y={chartHeight + 14}
                      textAnchor="middle"
                      fill="var(--text-muted)"
                      fontSize={9}
                      fontFamily="monospace"
                    >
                      {b.date.slice(5)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Deterministic Anomaly Flags (DiversionAnomaliesRead.flags) */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <Activity className="h-4 w-4 text-[var(--accent-warm)]" />
              Deterministic Anomaly Indicators ({anomalies?.flags.length ?? 0} active in {days}d)
            </div>
            <p className="text-[11px] text-[var(--text-secondary)]">
              Explainable rule-based surveillance flags (<code className="font-mono">GET /api/v1/analytics/diversion-anomalies</code>). Expand any indicator to inspect raw evidence.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {(anomalies?.flags ?? []).map((flag, idx) => {
            const key = `${flag.anomaly_type}-${flag.clinician_id ?? idx}-${flag.medication_rxcui ?? idx}`;
            const expanded = Boolean(expandedEvidence[key]);
            const isCritical = flag.anomaly_type === 'unresolved_discrepancy';
            return (
              <div
                key={key}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 space-y-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        style={{
                          backgroundColor: isCritical
                            ? 'var(--accent-danger-soft)'
                            : 'var(--accent-warm-soft)',
                          color: isCritical ? 'var(--accent-danger)' : 'var(--accent-warm)',
                        }}
                        className="rounded-md border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] font-semibold"
                      >
                        {ANOMALY_LABELS[flag.anomaly_type] ?? flag.anomaly_type}
                      </span>
                      {flag.medication_rxcui && (
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          RxCUI {flag.medication_rxcui}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      {flag.clinician_name ?? flag.clinician_id ?? 'Facility-Wide'} ·{' '}
                      <span className="font-normal text-[var(--text-secondary)]">
                        {flag.medication_name ?? 'Controlled Schedule'}
                      </span>
                    </div>
                  </div>

                  <div
                    style={{
                      backgroundColor: 'var(--bg-card)',
                      color: isCritical ? 'var(--accent-danger)' : 'var(--accent-warm)',
                    }}
                    className="rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-right font-mono text-[11px] font-bold tabular-nums"
                  >
                    {flag.metric_value}{' '}
                    <span className="font-normal text-[var(--text-muted)]">
                      / thresh {flag.threshold}
                    </span>
                  </div>
                </div>

                <p className="text-[11.5px] text-[var(--text-secondary)]">{flag.description}</p>

                <button
                  type="button"
                  onClick={() =>
                    setExpandedEvidence((prev) => ({ ...prev, [key]: !prev[key] }))
                  }
                  className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  {expanded ? (
                    <ChevronDown className="h-3 w-3" />
                  ) : (
                    <ChevronRight className="h-3 w-3" />
                  )}
                  {expanded ? 'Hide Evidence JSON' : 'Inspect Evidence JSON'}
                </button>

                {expanded && (
                  <pre className="max-h-44 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[10.5px] text-[var(--text-primary)]">
                    {JSON.stringify(flag.evidence, null, 2)}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Filterable Diversion Alerts Queue */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <ShieldAlert className="h-4 w-4 text-[var(--accent-danger)]" />
              Diversion Alert Investigation Queue ({alerts.length})
            </div>
            <div className="text-[10.5px] text-[var(--text-muted)] font-mono">
              GET /api/v1/analytics/diversion-alerts · PATCH /diversion-alerts/{'{alert_id}'}/review
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              aria-label="Filter alerts by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              <option value="all">Status: All</option>
              <option value="open">Status: open</option>
              <option value="investigating">Status: investigating</option>
              <option value="dismissed">Status: dismissed</option>
              <option value="escalated_dea">Status: escalated_dea</option>
            </select>

            <select
              aria-label="Filter alerts by severity"
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              <option value="all">Severity: All</option>
              <option value="critical">Severity: critical</option>
              <option value="high">Severity: high</option>
              <option value="medium">Severity: medium</option>
              <option value="low">Severity: low</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <th className="px-4 py-2.5">Alert Type / Severity</th>
                <th className="px-4 py-2.5">Subject / Medication</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Review Provenance</th>
                <th className="px-4 py-2.5">Created</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {alerts.map((alert) => {
                const statusSpec = formatStatusStyle(alert.status);
                const sevSpec = formatSeverityStyle(alert.severity);
                const subjectLabel = alert.subject_clinician_id
                  ? staffNameById.get(alert.subject_clinician_id) ?? alert.subject_clinician_id
                  : 'Facility-Wide';
                const reviewerLabel = alert.reviewed_by
                  ? staffNameById.get(alert.reviewed_by) ?? alert.reviewed_by
                  : null;

                return (
                  <tr key={alert.id} className="hover:bg-[var(--bg-subtle)]/50 transition">
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          style={{ backgroundColor: sevSpec.bg, color: sevSpec.fg }}
                          className="rounded-md px-2 py-0.5 font-mono text-[10px] font-bold uppercase"
                        >
                          {alert.severity}
                        </span>
                        <span className="font-semibold text-[var(--text-primary)]">
                          {ANOMALY_LABELS[alert.alert_type] ?? alert.alert_type}
                        </span>
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                        {alert.id}
                      </div>
                    </td>

                    <td className="px-4 py-3">
                      <div className="font-medium text-[var(--text-primary)]">{subjectLabel}</div>
                      {alert.medication_rxcui && (
                        <div className="font-mono text-[10.5px] text-[var(--text-secondary)]">
                          RxCUI {alert.medication_rxcui}
                        </div>
                      )}
                    </td>

                    <td className="px-4 py-3">
                      <span
                        style={{ backgroundColor: statusSpec.bg, color: statusSpec.fg }}
                        className="inline-flex items-center rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 font-mono text-[10.5px] font-semibold"
                      >
                        {statusSpec.label}
                      </span>
                    </td>

                    <td className="px-4 py-3 text-[11px] text-[var(--text-secondary)]">
                      {reviewerLabel ? (
                        <div>
                          <div className="font-medium text-[var(--text-primary)]">
                            {reviewerLabel}
                          </div>
                          <div className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                            {formatIsoStamp(alert.reviewed_at)}
                          </div>
                        </div>
                      ) : (
                        <span className="italic text-[var(--text-muted)]">Awaiting review</span>
                      )}
                    </td>

                    <td className="px-4 py-3 font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                      {formatIsoStamp(alert.created_at)}
                    </td>

                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => openReviewDrawer(alert)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Inspect &amp; Review
                      </button>
                    </td>
                  </tr>
                );
              })}

              {alerts.length === 0 && !loading && (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-10 text-center text-xs text-[var(--text-muted)]"
                  >
                    No diversion alerts match the selected status and severity filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Slide-Over Diversion Alert Review Drawer */}
      {reviewTarget && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
          onClick={() => setReviewTarget(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleReviewSubmit(e)}
            className="flex h-full w-full max-w-xl flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-canvas)] shadow-2xl"
          >
            {/* Drawer Header */}
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-card)] px-5 py-4">
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    style={{
                      backgroundColor: formatSeverityStyle(reviewTarget.severity).bg,
                      color: formatSeverityStyle(reviewTarget.severity).fg,
                    }}
                    className="rounded-md px-2 py-0.5 font-mono text-[10px] font-bold uppercase"
                  >
                    {reviewTarget.severity}
                  </span>
                  <span
                    style={{
                      backgroundColor: formatStatusStyle(reviewTarget.status).bg,
                      color: formatStatusStyle(reviewTarget.status).fg,
                    }}
                    className="rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 font-mono text-[10px] font-semibold"
                  >
                    {reviewTarget.status}
                  </span>
                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                    {reviewTarget.id}
                  </span>
                </div>
                <h3 className="mt-1.5 font-serif text-xl text-[var(--text-primary)]">
                  {ANOMALY_LABELS[reviewTarget.alert_type] ?? reviewTarget.alert_type}
                </h3>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  PATCH /api/v1/analytics/diversion-alerts/{reviewTarget.id}/review
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewTarget(null)}
                aria-label="Close review drawer"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {reviewError && (
                <div
                  style={{
                    backgroundColor: 'var(--accent-danger-soft)',
                    color: 'var(--accent-danger)',
                  }}
                  className="flex items-start gap-2 rounded-xl border border-[var(--accent-danger)]/40 p-3 text-xs"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">HTTP {reviewError.status}</div>
                    <p>{reviewError.detail}</p>
                  </div>
                </div>
              )}

              {/* Server-Derived Review Confirmation Receipt */}
              {reviewReceipt && (
                <div
                  style={{
                    backgroundColor: 'var(--accent-success-soft)',
                    color: 'var(--accent-success)',
                  }}
                  className="rounded-xl border border-[var(--accent-success)]/40 p-3.5 text-xs space-y-1.5"
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <UserCheck className="h-4 w-4" />
                    Review Recorded in Append-Only Audit Ledger
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11px] font-mono text-[var(--text-primary)]">
                    <div>
                      status: <strong>{reviewReceipt.status}</strong>
                    </div>
                    <div>
                      reviewed_by:{' '}
                      <strong>
                        {staffNameById.get(reviewReceipt.reviewed_by) ??
                          reviewReceipt.reviewed_by}
                      </strong>
                    </div>
                    <div className="col-span-2 tabular-nums">
                      reviewed_at: <strong>{reviewReceipt.reviewed_at}</strong>
                    </div>
                  </div>
                </div>
              )}

              {/* Subject & Provenance Summary */}
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5 text-xs">
                <div>
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">
                    Subject Clinician
                  </div>
                  <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                    {reviewTarget.subject_clinician_id
                      ? staffNameById.get(reviewTarget.subject_clinician_id) ??
                        reviewTarget.subject_clinician_id
                      : 'Facility-Wide'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">
                    Medication RxCUI
                  </div>
                  <div className="mt-0.5 font-mono font-semibold text-[var(--text-primary)]">
                    {reviewTarget.medication_rxcui ?? 'N/A'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">Created</div>
                  <div className="mt-0.5 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
                    {formatIsoStamp(reviewTarget.created_at)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-[var(--text-muted)]">
                    Last Reviewed By
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                    {reviewTarget.reviewed_by
                      ? `${staffNameById.get(reviewTarget.reviewed_by) ?? reviewTarget.reviewed_by} (${formatIsoStamp(reviewTarget.reviewed_at)})`
                      : 'Not yet reviewed'}
                  </div>
                </div>
              </div>

              {/* metric_payload_jsonb Inspector */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                  <Code2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                  metric_payload_jsonb Evidence
                </div>
                <pre className="max-h-56 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]">
                  {JSON.stringify(reviewTarget.metric_payload_jsonb, null, 2)}
                </pre>
              </div>

              {/* Status Transition Picker */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-[var(--text-primary)]">
                  Disposition / Status Transition *
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      {
                        value: 'investigating',
                        label: 'Investigating',
                        desc: 'Active DON / RPh inquiry',
                        accent: 'var(--accent-warm)',
                      },
                      {
                        value: 'dismissed',
                        label: 'Dismissed',
                        desc: 'Clinically verified benign',
                        accent: 'var(--accent-success)',
                      },
                      {
                        value: 'escalated_dea',
                        label: 'Escalate DEA',
                        desc: 'Form 106 / regulatory report',
                        accent: 'var(--accent-danger)',
                      },
                    ] as const
                  ).map((opt) => {
                    const selected = reviewStatus === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setReviewStatus(opt.value)}
                        style={
                          selected
                            ? {
                                borderColor: opt.accent,
                                backgroundColor: 'var(--bg-card)',
                              }
                            : undefined
                        }
                        className={`rounded-xl border p-2.5 text-left transition cursor-pointer ${
                          selected
                            ? 'ring-1 ring-[var(--accent-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] opacity-80 hover:opacity-100'
                        }`}
                      >
                        <div
                          style={{ color: selected ? opt.accent : 'var(--text-primary)' }}
                          className="text-xs font-semibold"
                        >
                          {opt.label}
                        </div>
                        <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Review Notes */}
              <div>
                <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1">
                  Investigation &amp; Review Notes
                </label>
                <textarea
                  rows={4}
                  value={reviewNotes}
                  onChange={(e) => setReviewNotes(e.target.value)}
                  placeholder="Document chart verification, witness interviews, blister-pack reconciliation, or DEA Form 106 escalation steps..."
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 text-xs text-[var(--text-primary)]"
                />
              </div>
            </div>

            {/* Drawer Footer */}
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-card)] px-5 py-3.5">
              <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[var(--accent-success)]">
                <ShieldCheck className="h-3.5 w-3.5" />
                reviewed_by derived server-side
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setReviewTarget(null)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)] cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={reviewSubmitting}
                  style={{
                    backgroundColor:
                      reviewStatus === 'escalated_dea'
                        ? 'var(--accent-danger)'
                        : reviewStatus === 'dismissed'
                          ? 'var(--accent-success)'
                          : 'var(--accent-primary)',
                  }}
                  className="rounded-lg px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {reviewSubmitting ? 'Submitting Review…' : `Save Transition (${reviewStatus})`}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
