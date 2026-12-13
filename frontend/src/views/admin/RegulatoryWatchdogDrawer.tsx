import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  GitCompare,
  Play,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { SymphonyApiError, type RegulatoryUpdateRead } from '../../api';
import { useSymphony } from '../../context/SymphonyContext';

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

function flattenJsonEntries(
  obj: Record<string, unknown>,
  prefix = ''
): Array<{ path: string; value: string }> {
  const rows: Array<{ path: string; value: string }> = [];
  for (const [key, val] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      rows.push(...flattenJsonEntries(val as Record<string, unknown>, path));
    } else {
      rows.push({
        path,
        value: Array.isArray(val) ? val.join(', ') : String(val),
      });
    }
  }
  return rows;
}

export const RegulatoryWatchdogDrawer: React.FC<Props> = ({ isOpen, onClose }) => {
  const {
    activeCommunity,
    activeRole,
    activeStaff,
    regulatoryUpdates,
    regulatoryApiSource,
    lastWatchdogRun,
    triggerWatchdogRunNow,
    adoptStagedRegulatoryUpdate,
  } = useSymphony();

  const [statusFilter, setStatusFilter] = useState<'pending_review' | 'all'>('pending_review');
  const [stateOnly, setStateOnly] = useState<boolean>(false);
  const [selectedUpdateId, setSelectedUpdateId] = useState<string>('');
  const [versionTag, setVersionTag] = useState<string>('');
  const [effectiveDate, setEffectiveDate] = useState<string>('2027-01-15');
  const [reviewNotes, setReviewNotes] = useState<string>('');
  const [runningWatchdog, setRunningWatchdog] = useState(false);
  const [adopting, setAdopting] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const isAdmin =
    activeRole.permissions.canManageRoles ||
    Boolean(activeRole.permissions.canManageCorporatePortfolio) ||
    Boolean(activeStaff.isCorporateAdmin);

  const filteredUpdates = useMemo(() => {
    return regulatoryUpdates.filter((u) => {
      if (statusFilter === 'pending_review' && u.status !== 'pending_review') return false;
      if (stateOnly && u.state_code !== activeCommunity.stateCode) return false;
      return true;
    });
  }, [regulatoryUpdates, statusFilter, stateOnly, activeCommunity.stateCode]);

  const selectedUpdate: RegulatoryUpdateRead | undefined =
    filteredUpdates.find((u) => u.id === selectedUpdateId) ?? filteredUpdates[0];

  const diffRows = useMemo(
    () => (selectedUpdate ? flattenJsonEntries(selectedUpdate.diff_jsonb) : []),
    [selectedUpdate]
  );

  if (!isOpen) return null;

  const handleRunWatchdog = async () => {
    setErrorBanner(null);
    setRunningWatchdog(true);
    try {
      await triggerWatchdogRunNow([activeCommunity.stateCode]);
    } catch (err) {
      setErrorBanner(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : 'Failed to run regulatory watchdog.'
      );
    } finally {
      setRunningWatchdog(false);
    }
  };

  const handleAdopt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUpdate) return;
    setErrorBanner(null);
    setAdopting(true);
    try {
      const defaultTag =
        versionTag.trim() ||
        `${selectedUpdate.state_code}-${
          selectedUpdate.watchdog_type === 'state_assessment' ? 'ASSESS' : 'BOP'
        }-2027.1`;
      await adoptStagedRegulatoryUpdate(selectedUpdate.id, {
        version_tag: defaultTag,
        effective_date: effectiveDate || null,
        review_notes: reviewNotes.trim() || 'Reviewed and adopted via Admin Watchdog Drawer.',
      });
      setVersionTag('');
      setReviewNotes('');
    } catch (err) {
      setErrorBanner(
        err instanceof SymphonyApiError
          ? `HTTP ${err.status}: ${err.detail}`
          : 'Failed to adopt regulatory update.'
      );
    } finally {
      setAdopting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-2xl flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-card)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-warm-soft)] text-[var(--accent-warm)]">
              <GitCompare className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Regulatory Watchdog &amp; Staged Diff Review
                </h2>
                <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[var(--text-secondary)]">
                  {regulatoryApiSource === 'live' ? 'LIVE API' : 'OPENAPI PREVIEW'}
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                core_ai.regulatory_updates → deep_merge into core_org.state_rulebooks
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Action & Filter Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-card)]/60 px-5 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5">
              <button
                type="button"
                onClick={() => setStatusFilter('pending_review')}
                style={
                  statusFilter === 'pending_review'
                    ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                    : undefined
                }
                className="rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
              >
                Pending Review
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('all')}
                style={
                  statusFilter === 'all'
                    ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                    : undefined
                }
                className="rounded-md px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
              >
                All ({regulatoryUpdates.length})
              </button>
            </div>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={stateOnly}
                onChange={(e) => setStateOnly(e.target.checked)}
                className="rounded accent-[var(--accent-primary)]"
              />
              {activeCommunity.stateCode} Only
            </label>
          </div>

          <button
            type="button"
            disabled={runningWatchdog || !isAdmin}
            onClick={handleRunWatchdog}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {runningWatchdog ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            Run Watchdog Now ({activeCommunity.stateCode})
          </button>
        </div>

        {/* Last Watchdog Run Summary Banner */}
        {lastWatchdogRun && (
          <div
            style={{
              backgroundColor: 'var(--accent-primary-soft)',
              color: 'var(--text-primary)',
            }}
            className="border-b border-[var(--border-subtle)] px-5 py-2.5 text-[11px] flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
              <span>{lastWatchdogRun.message}</span>
            </div>
            <div className="flex items-center gap-2 font-mono text-[10.5px] tabular-nums">
              <span className="rounded bg-[var(--bg-card)] px-2 py-0.5 text-[var(--accent-warm)]">
                updates_staged: {lastWatchdogRun.updates_staged}
              </span>
              <span className="rounded bg-[var(--bg-card)] px-2 py-0.5 text-[var(--accent-success)]">
                duplicates_skipped: {lastWatchdogRun.duplicates_skipped}
              </span>
            </div>
          </div>
        )}

        {errorBanner && (
          <div
            style={{
              backgroundColor: 'var(--accent-danger-soft)',
              color: 'var(--accent-danger)',
            }}
            className="border-b border-[var(--border-subtle)] px-5 py-2.5 text-xs flex items-center gap-2"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{errorBanner}</span>
          </div>
        )}

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {filteredUpdates.length === 0 ? (
            <div
              style={{
                backgroundColor: 'var(--accent-success-soft)',
                color: 'var(--accent-success)',
              }}
              className="rounded-xl border border-[var(--border-subtle)] p-5 text-xs flex items-center gap-3"
            >
              <CheckCircle2 className="h-5 w-5 shrink-0" />
              <div>
                <div className="font-semibold">No staged updates matching filter.</div>
                <div className="opacity-85 mt-0.5">
                  Click <strong>Run Watchdog Now</strong> to scan active state boards or toggle{' '}
                  <strong>All</strong> to view adopted history.
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Queue Selector */}
              <div className="space-y-2">
                {filteredUpdates.map((upd) => {
                  const isSel = selectedUpdate?.id === upd.id;
                  return (
                    <button
                      key={upd.id}
                      type="button"
                      onClick={() => {
                        setSelectedUpdateId(upd.id);
                        setErrorBanner(null);
                      }}
                      className={`w-full rounded-xl border p-3.5 text-left transition cursor-pointer ${
                        isSel
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[var(--accent-warm)]">
                            {upd.state_code}
                          </span>
                          <span className="font-mono text-[10px] text-[var(--accent-primary)]">
                            {upd.watchdog_type}
                          </span>
                        </div>
                        <span
                          style={{
                            backgroundColor:
                              upd.status === 'adopted'
                                ? 'var(--accent-success-soft)'
                                : 'var(--accent-warm-soft)',
                            color:
                              upd.status === 'adopted'
                                ? 'var(--accent-success)'
                                : 'var(--accent-warm)',
                          }}
                          className="rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold"
                        >
                          {upd.status}
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs font-medium text-[var(--text-primary)]">
                        {upd.summary}
                      </p>
                      <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-[var(--text-muted)]">
                        <span className="font-mono">{upd.source_citation ?? 'State Citation'}</span>
                        <span className="tabular-nums">{upd.created_at.slice(0, 10)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Selected Update Diff & Adoption Form */}
              {selectedUpdate && (
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        Staged `diff_jsonb` Payload ({selectedUpdate.state_code})
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                        Citation: <strong>{selectedUpdate.source_citation ?? 'N/A'}</strong>
                      </div>
                    </div>
                    {selectedUpdate.source_url && (
                      <a
                        href={selectedUpdate.source_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-primary)] hover:border-[var(--accent-primary)]"
                      >
                        Official Source
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>

                  {/* Structured Key-Path Diff Preview */}
                  <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                    <div className="border-b border-[var(--border-subtle)] px-3 py-1.5 font-mono text-[10px] uppercase text-[var(--text-muted)]">
                      Deep-Merge Patch Operations ({diffRows.length} fields)
                    </div>
                    <div className="divide-y divide-[var(--border-subtle)] font-mono text-[11px]">
                      {diffRows.map((row) => (
                        <div
                          key={row.path}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                        >
                          <span className="text-[var(--text-secondary)]">{row.path}</span>
                          <span
                            style={{
                              backgroundColor: 'var(--accent-success-soft)',
                              color: 'var(--accent-success)',
                            }}
                            className="rounded px-2 py-0.5 font-semibold"
                          >
                            + {row.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Adopt Flow */}
                  {selectedUpdate.status === 'pending_review' ? (
                    isAdmin ? (
                      <form onSubmit={handleAdopt} className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                        <div className="text-xs font-semibold text-[var(--text-primary)]">
                          Adopt Rulebook Update (`POST /api/v1/regulatory/updates/{'{id}'}/adopt`)
                        </div>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                              version_tag
                            </label>
                            <input
                              type="text"
                              value={versionTag}
                              onChange={(e) => setVersionTag(e.target.value)}
                              placeholder={`${selectedUpdate.state_code}-2027.1`}
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                              effective_date
                            </label>
                            <input
                              type="date"
                              value={effectiveDate}
                              onChange={(e) => setEffectiveDate(e.target.value)}
                              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                            review_notes
                          </label>
                          <textarea
                            rows={2}
                            value={reviewNotes}
                            onChange={(e) => setReviewNotes(e.target.value)}
                            placeholder="Document clinical & compliance review justification..."
                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={adopting}
                          style={{ backgroundColor: 'var(--accent-success)' }}
                          className="w-full rounded-xl px-4 py-2.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60 cursor-pointer"
                        >
                          {adopting ? 'Adopting & Deep-Merging...' : 'Adopt Rulebook Update'}
                        </button>
                      </form>
                    ) : (
                      <div
                        style={{
                          backgroundColor: 'var(--accent-warm-soft)',
                          color: 'var(--accent-warm)',
                        }}
                        className="rounded-xl border border-[var(--border-subtle)] p-3 text-xs"
                      >
                        Adoption restricted to <code>org_admin</code> / <code>super_admin</code> roles.
                      </div>
                    )
                  ) : (
                    <div
                      style={{
                        backgroundColor: 'var(--accent-success-soft)',
                        color: 'var(--accent-success)',
                      }}
                      className="rounded-xl border border-[var(--border-subtle)] p-3 text-xs"
                    >
                      <strong>Adopted</strong> by {selectedUpdate.reviewed_by ?? 'Admin'} ·{' '}
                      {selectedUpdate.review_notes}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
