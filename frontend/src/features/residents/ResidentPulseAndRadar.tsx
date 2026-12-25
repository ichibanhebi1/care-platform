import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Loader2,
  Radar,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  formatFriendlyApiError,
  fetchAISettings,
  listResidentHypotheses,
  runResidentRadarScan,
  submitHypothesisVerdict,
  type OrgAISettingsRead,
  type RadarHypothesisRead,
} from '../../api';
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

const LOOP_STAGES = ['frame', 'observe', 'design', 'experiment', 'analyze', 'evolve'] as const;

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
  const { getApiClientContext, pushToast } = useSymphony();
  const [pulse, setPulse] = useState<ClinicalPulseResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Persisted Agentic Radar Hypotheses (Migration 045 Pillar 6)
  const [hypotheses, setHypotheses] = useState<RadarHypothesisRead[]>([]);
  const [scanningRadar, setScanningRadar] = useState(false);
  const [expandedEvidenceIds, setExpandedEvidenceIds] = useState<Record<string, boolean>>({});
  const [verdictNotes, setVerdictNotes] = useState<Record<string, string>>({});
  const [verdictBusyId, setVerdictBusyId] = useState<string | null>(null);
  const [lastGradedBanner, setLastGradedBanner] = useState<string | null>(null);

  // Honest AI degradation: whether this org/facility has a live LLM key.
  const [aiSettings, setAiSettings] = useState<OrgAISettingsRead | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetchAISettings(getApiClientContext())
      .then((res) => {
        if (!cancelled) setAiSettings(res.data);
      })
      .catch(() => {
        if (!cancelled) setAiSettings(null);
      });
    return () => {
      cancelled = true;
    };
  }, [getApiClientContext]);
  const hasLiveKey = Boolean(aiSettings?.has_live_llm_key);
  const aiEnabled = Boolean(aiSettings?.is_enabled);

  const loadPulseAndHypotheses = useCallback(async () => {
    if (!residentId || !/^[0-9a-f-]{36}$/i.test(residentId)) {
      setPulse(null);
      setHypotheses([]);
      return;
    }
    setLoading(true);
    setError(null);
    const ctx = getApiClientContext();
    try {
      const headers: Record<string, string> = {};
      if (ctx.authToken) headers.Authorization = `Bearer ${ctx.authToken}`;
      const [pulseRes, hypList] = await Promise.all([
        fetch(`/api/v1/residents/${encodeURIComponent(residentId)}/clinical-pulse?days=30`, {
          headers,
        }),
        listResidentHypotheses(residentId, ctx).catch(() => []),
      ]);
      if (!pulseRes.ok) throw new Error(`HTTP ${pulseRes.status}`);
      const json = (await pulseRes.json()) as ClinicalPulseResponse;
      setPulse(json);
      setHypotheses(hypList);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to load Resident Pulse.');
      setPulse(null);
    } finally {
      setLoading(false);
    }
  }, [residentId, getApiClientContext]);

  useEffect(() => {
    void loadPulseAndHypotheses();
  }, [loadPulseAndHypotheses]);

  // True Zero-AI Opt-Out: when the org disables AI entirely, render a pure
  // clinical/operations surface with zero AI footprint (no Radar, no pills).
  // NOTE: keep this return AFTER all hooks so hook order stays stable across renders.
  if (!aiEnabled) return null;

  const handleRunRadarScan = async () => {
    if (!residentId || !/^[0-9a-f-]{36}$/i.test(residentId)) return;
    setScanningRadar(true);
    try {
      await runResidentRadarScan(residentId, getApiClientContext());
      pushToast({
        title: 'Resident Radar scan completed',
        detail: 'Clinical hypotheses updated with verifiable MAR/vital/PRN evidence.',
        tone: 'matcha',
      });
      await loadPulseAndHypotheses();
    } catch (err) {
      pushToast({
        title: 'Radar scan unavailable',
        detail: formatFriendlyApiError(err, 'Could not run Resident Radar scan.'),
        tone: 'coral',
      });
    } finally {
      setScanningRadar(false);
    }
  };

  const handleVerdict = async (
    hyp: RadarHypothesisRead,
    verdict: 'confirmed' | 'reassessment_staged' | 'dismissed'
  ) => {
    setVerdictBusyId(hyp.id);
    try {
      const note = verdictNotes[hyp.id] ?? '';
      await submitHypothesisVerdict(hyp.id, verdict, note, getApiClientContext());
      setLastGradedBanner(
        `Verdict "${verdict.replace(/_/g, ' ')}" recorded — nurse feedback logged to agent_trace_grades for Radar continual learning.`
      );
      pushToast({
        title: 'Radar hypothesis verdict saved',
        detail: 'Clinician feedback graded Radar trace for continual learning.',
        tone: 'matcha',
      });
      await loadPulseAndHypotheses();
    } catch (err) {
      pushToast({
        title: 'Unable to record verdict',
        detail: formatFriendlyApiError(err, 'Verdict submission failed.'),
        tone: 'coral',
      });
    } finally {
      setVerdictBusyId(null);
    }
  };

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
                  {pulse?.adherence?.adherence_rate_pct != null
                    ? `${Math.round(pulse.adherence.adherence_rate_pct)}%`
                    : '—'}
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  {pulse ? `${pulse.adherence?.given_count ?? 0}/${pulse.adherence?.scheduled_count ?? 0} doses` : 'No doses yet'}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Active Meds</div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {pulse?.medications?.active_count ?? 0}
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  {pulse?.medications?.pending_review_count ?? 0} pending review
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">PRN Effect.</div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--text-primary)]">
                  {pulse?.prn?.effectiveness_rate_pct != null
                    ? `${Math.round(pulse.prn?.effectiveness_rate_pct ?? 0)}%`
                    : '—'}
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  {pulse?.prn?.total_given ?? 0} PRN given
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

      {/* Resident Radar (Hypothesis Evidence & Nurse Continual Learning Feedback Loop) */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Radar className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Resident Radar</h2>
            <span className="rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] text-indigo-200">
              AI Surveillance
            </span>
          </div>
          {!hasLiveKey && (
            <span className="rounded-full border border-amber-400/35 bg-amber-500/10 px-2.5 py-0.5 font-mono text-[10px] text-amber-200">
              Offline Mode · Connect AI Key in Settings
            </span>
          )}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={scanningRadar}
              onClick={() => void handleRunRadarScan()}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/40 bg-indigo-500/15 px-2.5 py-1 text-[10.5px] font-semibold text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50 cursor-pointer"
            >
              <Sparkles className={`h-3 w-3 ${scanningRadar ? 'animate-pulse' : ''}`} />
              {scanningRadar ? 'Scanning…' : 'Run Radar Scan'}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadPulseAndHypotheses()}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {lastGradedBanner && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span>{lastGradedBanner}</span>
          </div>
        )}

        {hypotheses.length > 0 ? (
          <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-0.5">
            {hypotheses.map((hyp) => {
              const sev = (hyp.severity || 'medium').toLowerCase();
              const sevCls =
                sev === 'high' || sev === 'critical'
                  ? 'border-rose-400/40 bg-rose-500/10 text-rose-200'
                  : sev === 'medium'
                    ? 'border-amber-400/40 bg-amber-500/10 text-amber-200'
                    : 'border-indigo-400/35 bg-indigo-500/10 text-indigo-200';
              const evidenceOpen = Boolean(expandedEvidenceIds[hyp.id]);
              const stageIdx = Math.max(
                0,
                LOOP_STAGES.indexOf((hyp.loop_stage || 'observe').toLowerCase() as (typeof LOOP_STAGES)[number])
              );
              const isResolved = hyp.clinician_verdict && hyp.clinician_verdict !== 'pending';

              return (
                <div
                  key={hyp.id}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-[var(--text-primary)]">{hyp.title}</div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                        {hyp.summary}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1 shrink-0">
                      <span className={`rounded-full border px-2 py-0.5 font-mono text-[9.5px] font-semibold uppercase ${sevCls}`}>
                        {hyp.severity}
                      </span>
                      {hyp.confidence_score != null && (
                        <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[9.5px] text-[var(--text-secondary)]">
                          {Math.round(hyp.confidence_score * 100)}% conf
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Hypothesis Loop Stage Indicator */}
                  <div className="flex flex-wrap items-center gap-1 text-[9.5px] font-mono">
                    {LOOP_STAGES.map((st, idx) => (
                      <React.Fragment key={st}>
                        <span
                          className={
                            idx <= stageIdx
                              ? 'font-semibold text-indigo-300'
                              : 'text-[var(--text-muted)] opacity-60'
                          }
                        >
                          {st.charAt(0).toUpperCase() + st.slice(1)}
                        </span>
                        {idx < LOOP_STAGES.length - 1 && (
                          <span className="text-[var(--text-muted)]">→</span>
                        )}
                      </React.Fragment>
                    ))}
                  </div>

                  {hyp.recommended_action && (
                    <div className="rounded-lg border border-indigo-400/20 bg-indigo-500/[0.06] px-2.5 py-1.5 text-[11px] text-indigo-100">
                      <span className="font-semibold">Recommended:</span> {hyp.recommended_action}
                    </div>
                  )}

                  {/* Clickable/Expandable Evidence Citations */}
                  {hyp.evidence_refs && hyp.evidence_refs.length > 0 && (
                    <div>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedEvidenceIds((prev) => ({
                            ...prev,
                            [hyp.id]: !prev[hyp.id],
                          }))
                        }
                        className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-indigo-300 hover:text-indigo-200 cursor-pointer"
                      >
                        {evidenceOpen ? (
                          <ChevronUp className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        )}
                        Evidence Citations ({hyp.evidence_refs.length})
                      </button>
                      {evidenceOpen && (
                        <div className="mt-1.5 space-y-1 rounded-lg border border-white/10 bg-[var(--bg-input)] p-2 font-mono text-[10px] text-[var(--text-secondary)]">
                          {hyp.evidence_refs.map((ev, idx) => (
                            <div key={idx} className="break-words">
                              • {typeof ev === 'string' ? ev : JSON.stringify(ev)}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Nurse Feedback Loop (POST /api/v1/agentic/hypotheses/{id}/verdict) */}
                  {isResolved ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2 text-[10.5px]">
                      <span className="rounded-full border border-emerald-400/35 bg-emerald-500/10 px-2 py-0.5 font-mono font-semibold text-emerald-200">
                        Verdict: {hyp.clinician_verdict.replace(/_/g, ' ')}
                      </span>
                      {hyp.verdict_note && (
                        <span className="text-[var(--text-muted)] italic">“{hyp.verdict_note}”</span>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-1.5 border-t border-white/10 pt-2">
                      <input
                        type="text"
                        value={verdictNotes[hyp.id] ?? ''}
                        onChange={(e) =>
                          setVerdictNotes((prev) => ({ ...prev, [hyp.id]: e.target.value }))
                        }
                        placeholder="Optional nurse note (trains Radar continual learning)…"
                        className="w-full rounded-lg border border-white/10 bg-[var(--bg-input)] px-2.5 py-1 text-[11px] text-white placeholder:text-[var(--text-muted)]"
                      />
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={verdictBusyId === hyp.id}
                          onClick={() => void handleVerdict(hyp, 'confirmed')}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 text-[10.5px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50 cursor-pointer"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          Confirm
                        </button>
                        <button
                          type="button"
                          disabled={verdictBusyId === hyp.id}
                          onClick={() => void handleVerdict(hyp, 'reassessment_staged')}
                          className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/40 bg-indigo-500/15 px-2.5 py-1 text-[10.5px] font-semibold text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50 cursor-pointer"
                        >
                          <ClipboardCheck className="h-3 w-3" />
                          Stage Reassessment
                        </button>
                        <button
                          type="button"
                          disabled={verdictBusyId === hyp.id}
                          onClick={() => void handleVerdict(hyp, 'dismissed')}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[0.04] px-2.5 py-1 text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-white disabled:opacity-50 cursor-pointer"
                        >
                          <XCircle className="h-3 w-3" />
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : signals.length === 0 ? (
          <div className="flex items-center gap-2.5 rounded-xl border border-emerald-400/25 bg-emerald-500/[0.06] p-3.5 text-xs text-emerald-200">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>
              No active PRN spikes, missed-dose patterns, or vitals drift signals detected. Click{' '}
              <span className="font-semibold">Run Radar Scan</span> to synthesize a fresh clinical
              hypothesis check.
            </span>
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
