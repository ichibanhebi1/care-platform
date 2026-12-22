import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, Loader2, Radar, RefreshCw, ShieldCheck } from 'lucide-react';
import { useSymphony } from '../../context/SymphonyContext';

export interface ClinicalPulseResponse {
  resident_id: string;
  resident_name: string;
  mrn?: string | null;
  facility_id?: string | null;
  lookback_days: number;
  as_of: string;
  vitals_history: Array<{
    recorded_at?: string;
    systolic?: number | null;
    diastolic?: number | null;
    heart_rate?: number | null;
    spo2?: number | null;
    blood_glucose?: number | null;
    weight_lbs?: number | null;
    type?: string;
    value?: number | string;
  }>;
  adherence: {
    scheduled_count: number;
    given_count: number;
    adherence_rate_pct: number | null;
  };
  prn: {
    total_given: number;
    outcomes: Record<string, number>;
    effectiveness_rate_pct: number | null;
  };
  medications: {
    active_count: number;
    pending_review_count: number;
  };
  risk_signals: Array<{
    category?: string;
    severity?: string;
    title?: string;
    detail?: string;
    signal?: string;
    message?: string;
  }>;
}

const MiniSparkline: React.FC<{ values: number[]; color: string }> = ({ values, color }) => {
  if (values.length < 2) {
    return (
      <div className="h-8 flex items-center text-[10px] text-[var(--text-muted)]">
        {values.length === 1 ? values[0] : 'No 30d points'}
      </div>
    );
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * 100;
      const y = 26 - ((v - min) / span) * 20;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg viewBox="0 0 100 30" className="h-8 w-full overflow-visible">
      <polyline fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={pts} />
    </svg>
  );
};

interface ResidentPulseAndRadarProps {
  residentId: string;
}

export const ResidentPulseAndRadar: React.FC<ResidentPulseAndRadarProps> = ({ residentId }) => {
  const { getApiClientContext } = useSymphony();
  const [pulse, setPulse] = useState<ClinicalPulseResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPulse = useCallback(async () => {
    if (!residentId || !/^[0-9a-f-]{36}$/i.test(residentId)) {
      setPulse(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const ctx = getApiClientContext();
      const headers: Record<string, string> = {};
      if (ctx.authToken) headers.Authorization = `Bearer ${ctx.authToken}`;
      const res = await fetch(
        `/api/v1/residents/${encodeURIComponent(residentId)}/clinical-pulse?days=30`,
        { headers }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as ClinicalPulseResponse;
      setPulse(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load Resident Pulse.');
      setPulse(null);
    } finally {
      setLoading(false);
    }
  }, [residentId, getApiClientContext]);

  useEffect(() => {
    void loadPulse();
  }, [loadPulse]);

  const sysValues = (pulse?.vitals_history ?? [])
    .map((v) => (typeof v.systolic === 'number' ? v.systolic : null))
    .filter((n): n is number => n !== null);
  const hrValues = (pulse?.vitals_history ?? [])
    .map((v) => (typeof v.heart_rate === 'number' ? v.heart_rate : null))
    .filter((n): n is number => n !== null);

  const signals = pulse?.risk_signals ?? [];

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* Resident Pulse (Live Current Data & Charts) */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Resident Pulse</h2>
            <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
              30d Live
            </span>
          </div>
          {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--text-muted)]" />}
        </div>

        {error ? (
          <div className="rounded-xl border border-white/10 bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-muted)]">
            Live clinical pulse unavailable for this record ({error}).
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2.5 text-xs">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Adherence</div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {pulse?.adherence.adherence_rate_pct != null
                    ? `${Math.round(pulse.adherence.adherence_rate_pct)}%`
                    : '—'}
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  {pulse ? `${pulse.adherence.given_count}/${pulse.adherence.scheduled_count} doses` : 'No doses yet'}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Active Meds</div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {pulse?.medications.active_count ?? 0}
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  {pulse?.medications.pending_review_count ?? 0} pending review
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">PRN Effect.</div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {pulse?.prn.effectiveness_rate_pct != null
                    ? `${Math.round(pulse.prn.effectiveness_rate_pct)}%`
                    : '—'}
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  {pulse?.prn.total_given ?? 0} PRN given
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Systolic BP Trend</div>
                <MiniSparkline values={sysValues} color="#34d399" />
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Heart Rate Trend</div>
                <MiniSparkline values={hrValues} color="#818cf8" />
              </div>
            </div>
          </>
        )}
      </section>

      {/* Resident Radar (AI Clinical Surveillance) */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Radar className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Resident Radar</h2>
            <span className="rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] text-indigo-200">
              AI Surveillance
            </span>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadPulse()}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            Refresh Radar
          </button>
        </div>

        {signals.length === 0 ? (
          <div className="flex items-center gap-2.5 rounded-xl border border-emerald-400/25 bg-emerald-500/[0.06] p-3.5 text-xs text-emerald-200">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>No active PRN spikes, missed-dose patterns, or vitals drift signals detected in the last 30 days.</span>
          </div>
        ) : (
          <div className="space-y-2 max-h-44 overflow-y-auto">
            {signals.map((sig, idx) => {
              const sev = (sig.severity || 'info').toLowerCase();
              const isHigh = sev === 'high' || sev === 'critical';
              return (
                <div
                  key={`${sig.category ?? sig.signal ?? idx}-${idx}`}
                  className={`rounded-xl border px-3 py-2 text-xs flex items-start gap-2 ${
                    isHigh
                      ? 'border-rose-400/40 bg-rose-500/10 text-rose-100'
                      : 'border-amber-400/35 bg-amber-500/10 text-amber-100'
                  }`}
                >
                  <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <div className="font-semibold">
                      {sig.title || sig.signal || sig.category || 'Clinical Signal'}
                    </div>
                    {(sig.detail || sig.message) && (
                      <div className="text-[11px] opacity-90">{sig.detail || sig.message}</div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
