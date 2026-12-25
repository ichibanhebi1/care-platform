import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Edit3,
  RefreshCw,
  Send,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import {
  applyPairingHumanEdit,
  commitPairingSession,
  createPairingSession,
  fetchAISettings,
  formatFriendlyApiError,
  getPairingSession,
  handoffPairingToAgent,
  reviewPairingFields,
  SymphonyApiError,
  type PairingEntityType,
  type PairingSessionRead,
  type OrgAISettingsRead,
} from '../api';
import { useSymphony } from '../context/SymphonyContext';

export interface PairWithLyricBarProps {
  entityType: PairingEntityType;
  entityId?: string | null;
  residentId?: string | null;
  /** Current live form canvas state (synced to pairing session when pairing is active). */
  canvasState: Record<string, unknown>;
  /** Friendly labels for field keys shown in attribution chips and diff cards. */
  fieldLabels?: Record<string, string>;
  /** Called whenever a clinician accepts or edits a Lyric-proposed field so the host form updates. */
  onApplyField: (field: string, value: unknown) => void;
  /** Optional callback after Commit to Staging Queue succeeds. */
  onCommitted?: (session: PairingSessionRead) => void;
}

function formatVal(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'string') return val || '—';
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export const PairWithLyricBar: React.FC<PairWithLyricBarProps> = ({
  entityType,
  entityId,
  residentId,
  canvasState,
  fieldLabels = {},
  onApplyField,
  onCommitted,
}) => {
  const { getApiClientContext, pushToast } = useSymphony();
  const [session, setSession] = useState<PairingSessionRead | null>(null);
  const [starting, setStarting] = useState(false);
  const [syncingHuman, setSyncingHuman] = useState(false);
  const [handingOff, setHandingOff] = useState(false);
  const [reviewingField, setReviewingField] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [handoffPrompt, setHandoffPrompt] = useState('');
  const [conflictBanner, setConflictBanner] = useState<string | null>(null);
  const [gradeNote, setGradeNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingField, setEditingField] = useState<string | null>(null);
  const [editDraftValue, setEditDraftValue] = useState('');

  const [collapsed, setCollapsed] = useState(true);
  const [aiSettings, setAiSettings] = useState<OrgAISettingsRead | null>(null);

  const lastSyncedRef = useRef<string>('');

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

  const labelFor = (field: string) =>
    fieldLabels[field] ??
    field
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());

  const handleTogglePairing = async () => {
    if (session) {
      setSession(null);
      setConflictBanner(null);
      setGradeNote(null);
      setError(null);
      return;
    }
    setStarting(true);
    setError(null);
    setConflictBanner(null);
    try {
      const initialAttributions: Record<string, string> = {};
      for (const [k, v] of Object.entries(canvasState)) {
        if (v !== '' && v !== null && v !== undefined) {
          initialAttributions[k] = 'human';
        }
      }
      const created = await createPairingSession(
        {
          entity_type: entityType,
          entity_id: entityId ?? null,
          resident_id: residentId && /^[0-9a-f-]{36}$/i.test(residentId) ? residentId : null,
          canvas_state: canvasState,
          field_attributions: initialAttributions,
        },
        getApiClientContext()
      );
      lastSyncedRef.current = JSON.stringify(canvasState);
      setSession(created);
      pushToast({
        title: 'Shared-Canvas Pairing active',
        detail: 'Co-editing with Lyric chart-pairing agent (human retains final sign-off).',
        tone: 'matcha',
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to start Pair with Lyric session.'));
    } finally {
      setStarting(false);
    }
  };

  const handleRefreshConflict = useCallback(async () => {
    if (!session) return;
    setError(null);
    try {
      const latest = await getPairingSession(session.id, getApiClientContext());
      setSession(latest);
      setConflictBanner(null);
      lastSyncedRef.current = JSON.stringify(canvasState);
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to refresh pairing session.'));
    }
  }, [session, canvasState, getApiClientContext]);

  // Debounced sync of human edits to PATCH /human-edit with optimistic concurrency (expected_version)
  useEffect(() => {
    if (!session || session.status === 'committed') return;
    const serialized = JSON.stringify(canvasState);
    if (serialized === lastSyncedRef.current) return;

    const timer = window.setTimeout(async () => {
      const prevCanvas = (() => {
        try {
          return JSON.parse(lastSyncedRef.current || '{}') as Record<string, unknown>;
        } catch {
          return {};
        }
      })();
      const updates: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(canvasState)) {
        if (JSON.stringify(prevCanvas[k]) !== JSON.stringify(v)) {
          updates[k] = v;
        }
      }
      if (Object.keys(updates).length === 0) return;

      setSyncingHuman(true);
      try {
        const updated = await applyPairingHumanEdit(
          session.id,
          session.version,
          updates,
          getApiClientContext()
        );
        lastSyncedRef.current = serialized;
        setSession(updated);
        setConflictBanner(null);
      } catch (err) {
        if (err instanceof SymphonyApiError && err.status === 409) {
          setConflictBanner(
            'Version conflict (HTTP 409): This shared canvas was updated concurrently. Refresh to sync the latest version before continuing.'
          );
        } else {
          setError(formatFriendlyApiError(err, 'Failed to sync human edit to pairing session.'));
        }
      } finally {
        setSyncingHuman(false);
      }
    }, 650);

    return () => window.clearTimeout(timer);
  }, [canvasState, session, getApiClientContext]);

  const handleHandoff = async () => {
    if (!session) return;
    setHandingOff(true);
    setError(null);
    try {
      const updated = await handoffPairingToAgent(
        session.id,
        handoffPrompt,
        getApiClientContext()
      );
      setSession(updated);
      setHandoffPrompt('');
      pushToast({
        title: 'Lyric proposed field updates',
        detail: 'Review each proposed diff inline — human-edited values are never overwritten silently.',
        tone: 'matcha',
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Hand off to Lyric failed.'));
    } finally {
      setHandingOff(false);
    }
  };

  const handleFieldDecision = async (
    field: string,
    decision: 'accept' | 'edit' | 'reject',
    proposedValue: unknown,
    editedValue?: string
  ) => {
    if (!session) return;
    setReviewingField(field);
    setError(null);
    try {
      const valueToSend = decision === 'edit' ? editedValue : proposedValue;
      const updated = await reviewPairingFields(
        session.id,
        [
          {
            field,
            decision,
            ...(decision !== 'reject' ? { value: valueToSend } : {}),
          },
        ],
        getApiClientContext()
      );
      setSession(updated);
      setEditingField(null);
      if (decision === 'accept' || decision === 'edit') {
        onApplyField(field, valueToSend);
      }
      setGradeNote(
        `Field "${labelFor(field)}" ${decision === 'accept' ? 'accepted' : decision === 'edit' ? 'edited & applied' : 'rejected'} — recorded in agent_trace_grades for Lyric continual learning.`
      );
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to record field decision.'));
    } finally {
      setReviewingField(null);
    }
  };

  const handleCommitToStaging = async () => {
    if (!session) return;
    setCommitting(true);
    setError(null);
    try {
      const committed = await commitPairingSession(session.id, false, getApiClientContext());
      setSession(committed);
      pushToast({
        title: 'Committed to core_ai.staging_queue',
        detail: `Dual provenance recorded (staging ID ${committed.staging_queue_id?.slice(0, 8) ?? 'created'}). Final clinical sign-off remains 100% human-owned.`,
        tone: 'matcha',
      });
      onCommitted?.(committed);
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to commit pairing session to staging queue.'));
    } finally {
      setCommitting(false);
    }
  };

  const pendingEntries = Object.entries(session?.pending_agent_diff ?? {});
  const attributionEntries = Object.entries(session?.field_attributions ?? {});

  // True Zero-AI Opt-Out: when the org disables AI entirely, render a pure
  // clinical/operations surface with zero AI footprint (no cards, no nagging pills).
  // NOTE: keep this return AFTER every hook so hook order stays stable across renders.
  if (!aiEnabled) return null;

  return (
    <div className="rounded-2xl border border-indigo-400/30 bg-indigo-500/[0.06] p-3.5 space-y-3">
      {collapsed ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-3 w-3 text-indigo-300" />
            <span className="text-xs font-semibold text-indigo-100">Pair with Lyric</span>
          </div>
          <div className="flex items-center gap-1.5">
            {!hasLiveKey && (
              <span className="rounded-full border border-amber-400/35 bg-amber-500/10 px-2 py-0.5 font-mono text-[9.5px] text-amber-200">
                Offline Mode · Connect AI Key in Settings
              </span>
            )}
            <button
              type="button"
              disabled={starting}
              onClick={() => void setCollapsed(false)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/45 bg-indigo-600 text-white px-3 py-1.5 text-[11px] font-semibold hover:bg-indigo-500 disabled:opacity-45 cursor-pointer"
            >
              <Sparkles className="h-3 w-3" />
              Pair with Lyric
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-indigo-300" />
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-indigo-100">
              <span>Pair with Lyric · Shared-Canvas Co-Editing</span>
              {session && (
                <span className="rounded-full border border-indigo-400/40 bg-indigo-500/20 px-2 py-0.5 font-mono text-[9.5px] text-indigo-200">
                  v{session.version} · {session.status}
                </span>
              )}
              {syncingHuman && (
                <span className="font-mono text-[10px] text-indigo-300/80">Syncing…</span>
              )}
            </div>
            <p className="text-[10.5px] text-indigo-200/75">
              Co-author this draft alongside the <span className="font-mono">chart-pairing</span>{' '}
              agent with field-level provenance and inline diff review.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={starting}
          onClick={() => void handleTogglePairing()}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
            session
              ? 'border-white/15 bg-white/[0.06] text-slate-200 hover:bg-white/10'
              : 'border-indigo-400/45 bg-indigo-600 text-white hover:bg-indigo-500'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" />
          {starting ? 'Starting…' : session ? 'Close Pairing' : 'Pair with Lyric'}
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {conflictBanner && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/45 bg-amber-500/15 px-3 py-2 text-[11px] text-amber-100">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" />
            <span>{conflictBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => void handleRefreshConflict()}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-300/40 bg-amber-500/20 px-2.5 py-1 text-[10.5px] font-semibold text-amber-100 hover:bg-amber-500/30 cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" />
            Refresh Latest Version
          </button>
        </div>
      )}

      {session && (
        <div className="space-y-3 border-t border-indigo-400/20 pt-3">
          {/* Field Attribution Pills (Human vs. Lyric) */}
          {attributionEntries.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-indigo-200/75 mr-1">
                Attribution:
              </span>
              {attributionEntries.map(([field, owner]) => {
                const isAgent = String(owner).toLowerCase().includes('agent') || String(owner).toLowerCase().includes('lyric');
                return (
                  <span
                    key={field}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9.5px] font-semibold ${
                      isAgent
                        ? 'border-indigo-400/40 bg-indigo-500/15 text-indigo-200'
                        : 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                    }`}
                  >
                    {isAgent ? <Sparkles className="h-2.5 w-2.5" /> : <User className="h-2.5 w-2.5" />}
                    {labelFor(field)}: {isAgent ? 'Lyric' : 'Human'}
                  </span>
                );
              })}
            </div>
          )}

          {/* Hand Off to Lyric Bar */}
          {session.status !== 'committed' && (
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={handoffPrompt}
                onChange={(e) => setHandoffPrompt(e.target.value)}
                placeholder="Optional instruction for Lyric (e.g., verify dose/route & suggest hold criteria)…"
                className="flex-1 rounded-xl border border-white/15 bg-[var(--bg-input)] px-3 py-1.5 text-xs text-white placeholder:text-[var(--text-muted)] focus:border-indigo-400 focus:outline-none"
              />
              <button
                type="button"
                disabled={handingOff}
                onClick={() => void handleHandoff()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-400/45 bg-indigo-600/90 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 cursor-pointer shrink-0"
              >
                <Send className="h-3.5 w-3.5" />
                {handingOff ? 'Handing Off…' : 'Hand Off to Lyric'}
              </button>
            </div>
          )}

          {/* Inline Proposed Diff Cards (Never Silently Overwrites Human Edits) */}
          {pendingEntries.length > 0 && (
            <div className="space-y-2">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider text-indigo-200">
                Proposed Lyric Diffs ({pendingEntries.length}) — Review Inline
              </div>
              {pendingEntries.map(([field, proposed]) => {
                const currentVal = canvasState[field];
                const isEditing = editingField === field;
                const busy = reviewingField === field;
                return (
                  <div
                    key={field}
                    className="rounded-xl border border-indigo-400/30 bg-[var(--bg-input)]/90 p-3 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-white">{labelFor(field)}</span>
                      <span className="rounded-full border border-indigo-400/35 bg-indigo-500/15 px-2 py-0.5 font-mono text-[9.5px] text-indigo-200">
                        Lyric Proposal
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-[11px]">
                      <div className="rounded-lg border border-white/10 bg-white/[0.02] px-2.5 py-1.5">
                        <div className="text-[9.5px] uppercase text-[var(--text-muted)]">
                          Current (Human)
                        </div>
                        <div className="mt-0.5 font-mono text-slate-300">
                          {formatVal(currentVal)}
                        </div>
                      </div>
                      <div className="rounded-lg border border-indigo-400/30 bg-indigo-500/10 px-2.5 py-1.5">
                        <div className="text-[9.5px] uppercase text-indigo-300">
                          Proposed (Lyric)
                        </div>
                        <div className="mt-0.5 font-mono text-indigo-100">
                          {formatVal(proposed)}
                        </div>
                      </div>
                    </div>

                    {isEditing ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={editDraftValue}
                          onChange={(e) => setEditDraftValue(e.target.value)}
                          className="flex-1 rounded-lg border border-indigo-400/40 bg-[var(--bg-input)] px-2.5 py-1 text-xs text-white"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void handleFieldDecision(field, 'edit', proposed, editDraftValue)
                          }
                          className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 cursor-pointer"
                        >
                          Save Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingField(null)}
                          className="rounded-lg border border-white/10 px-2 py-1 text-[11px] text-slate-300 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleFieldDecision(field, 'accept', proposed)}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 text-[10.5px] font-semibold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
                        >
                          <Check className="h-3 w-3" />
                          Accept
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setEditingField(field);
                            setEditDraftValue(formatVal(proposed) === '—' ? '' : formatVal(proposed));
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/40 bg-indigo-500/15 px-2.5 py-1 text-[10.5px] font-semibold text-indigo-200 hover:bg-indigo-500/25 cursor-pointer"
                        >
                          <Edit3 className="h-3 w-3" />
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleFieldDecision(field, 'reject', proposed)}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[0.04] px-2.5 py-1 text-[10.5px] font-medium text-slate-300 hover:text-white cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {gradeNote && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-3 py-1.5 text-[11px] text-emerald-200">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>{gradeNote}</span>
            </div>
          )}

          {/* Commit to Staging Queue (Dual Provenance, Human Sign-Off Mandatory) */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-indigo-400/20 pt-2.5">
            {session.status === 'committed' ? (
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                Committed to core_ai.staging_queue ({session.staging_queue_id?.slice(0, 8) ?? 'staged'})
              </div>
            ) : (
              <>
                <span className="text-[10.5px] text-indigo-200/75">
                  Final clinical sign-off stays 100% human-owned.
                </span>
                <button
                  type="button"
                  disabled={committing || pendingEntries.length > 0}
                  onClick={() => void handleCommitToStaging()}
                  title={
                    pendingEntries.length > 0
                      ? 'Review pending Lyric diffs before committing'
                      : 'Commit paired draft to core_ai.staging_queue'
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-45 cursor-pointer"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {committing ? 'Committing…' : 'Commit to Staging Queue'}
                </button>
              </>
            )}
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
};
