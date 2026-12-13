import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  ExternalLink,
  GitCompare,
  Globe2,
  Layers,
  Play,
  RefreshCw,
  Scale,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { RulebookRead } from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import type { UsStateCode } from '../../data/stateRulebooks';
import { RegulatoryWatchdogDrawer } from './RegulatoryWatchdogDrawer';

const US_STATES: Array<{ code: UsStateCode; name: string }> = [
  { code: 'ID', name: 'Idaho (ID)' },
  { code: 'OH', name: 'Ohio (OH)' },
  { code: 'WA', name: 'Washington (WA)' },
  { code: 'KY', name: 'Kentucky (KY) — Gabapentin C-V' },
  { code: 'TN', name: 'Tennessee (TN) — Gabapentin C-V' },
  { code: 'CA', name: 'California (CA)' },
  { code: 'NY', name: 'New York (NY) — I-STOP' },
  { code: 'TX', name: 'Texas (TX)' },
  { code: 'FL', name: 'Florida (FL)' },
];

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

export const CorporateAndStateTab: React.FC = () => {
  const {
    activeStaff,
    activeRole,
    portfolio,
    communities,
    activeCommunity,
    setActiveCommunityId,
    syncCorporateTemplates,
    updateCommunityState,
    stateRulebooks,
    liveStateRulebooks,
    federalBaselineRulebooks,
    regulatoryUpdates,
    regulatoryApiSource,
    isLoadingRegulatory,
    lastWatchdogRun,
    triggerWatchdogRunNow,
  } = useSymphony();

  const [showFederalBaseline, setShowFederalBaseline] = useState(false);
  const [watchdogDrawerOpen, setWatchdogDrawerOpen] = useState(false);
  const [isTriggeringRun, setIsTriggeringRun] = useState(false);

  const isCorpAdmin = Boolean(
    activeStaff.isCorporateAdmin || activeRole.permissions.canManageCorporatePortfolio
  );
  const isAdmin = isCorpAdmin || activeRole.permissions.canManageRoles;

  const visibleCommunities = isCorpAdmin
    ? communities
    : communities.filter((c) => c.id === activeCommunity.id);

  // Use live StateRulebook (RulebookRead[]) for active state (or US federal baseline when toggled)
  const displayedRulebooks: RulebookRead[] = showFederalBaseline
    ? federalBaselineRulebooks
    : liveStateRulebooks.length > 0
      ? liveStateRulebooks
      : federalBaselineRulebooks;

  const assessmentRb = useMemo(
    () => displayedRulebooks.find((r) => r.rule_category === 'assessment'),
    [displayedRulebooks]
  );
  const controlledRb = useMemo(
    () => displayedRulebooks.find((r) => r.rule_category === 'controlled_substance'),
    [displayedRulebooks]
  );

  const pendingUpdatesForState = useMemo(
    () =>
      regulatoryUpdates.filter(
        (u) => u.status === 'pending_review' && u.state_code === activeCommunity.stateCode
      ),
    [regulatoryUpdates, activeCommunity.stateCode]
  );
  const allPendingCount = useMemo(
    () => regulatoryUpdates.filter((u) => u.status === 'pending_review').length,
    [regulatoryUpdates]
  );

  // Extract structured fields from live RulebookRead.rules_jsonb
  const assessmentTypes = asRecord(assessmentRb?.rules_jsonb?.assessment_types);
  const comprehensive = asRecord(assessmentTypes.comprehensive);
  const quarterly = asRecord(assessmentTypes.quarterly);
  const memoryCareAdditional = asRecord(assessmentRb?.rules_jsonb?.memory_care_additional);

  const scheduleVAdditions = Array.isArray(controlledRb?.rules_jsonb?.schedule_v_additions)
    ? (controlledRb?.rules_jsonb?.schedule_v_additions as string[])
    : [];
  const pdmpName = String(controlledRb?.rules_jsonb?.pdmp_name ?? 'State PDMP');
  const pdmpFreq = String(controlledRb?.rules_jsonb?.pdmp_reporting_frequency ?? '24_hours');
  const eprescribe = String(
    controlledRb?.rules_jsonb?.electronic_prescribing_mandate ?? 'C-II_and_above'
  );
  const rxLimits = asRecord(controlledRb?.rules_jsonb?.prescription_limits);

  const handleQuickRunWatchdog = async () => {
    setIsTriggeringRun(true);
    try {
      await triggerWatchdogRunNow([activeCommunity.stateCode]);
    } finally {
      setIsTriggeringRun(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Corporate Operator Multi-Community Portfolio Panel */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-[var(--accent-warm)]">
              <Globe2 className="h-3.5 w-3.5" />
              {isCorpAdmin
                ? `${portfolio.name} · Multi-Community Corporate Operator`
                : 'Single-Community Facility Scope'}
            </div>
            <h2 className="mt-1 text-base font-semibold text-[var(--text-primary)]">
              {isCorpAdmin
                ? 'Portfolio Communities & Shared Corporate Templates'
                : `${activeCommunity.name} (${activeCommunity.stateCode})`}
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              {isCorpAdmin
                ? 'Switch communities to load live StateRulebook schemas or sync shared corporate templates across all properties.'
                : 'Single-community administrators manage their assigned facility. Switch to Claire Sterling (Corporate Admin) to view Welltower portfolio.'}
            </p>
          </div>

          {isCorpAdmin && (
            <button
              type="button"
              onClick={syncCorporateTemplates}
              style={{ backgroundColor: 'var(--accent-primary)' }}
              className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Sync Shared Templates to All ({communities.length})
            </button>
          )}
        </div>

        {isCorpAdmin && (
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 sm:grid-cols-3 text-xs">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Corporate Care-Level Templates
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                {portfolio.sharedTemplates.customCareLevels.map((lvl) => (
                  <span
                    key={lvl}
                    className="rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-primary)]"
                  >
                    {lvl}
                  </span>
                ))}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Shared Formulary Safety Policy
              </div>
              <div className="mt-1 text-[11.5px] font-medium text-[var(--text-primary)]">
                {portfolio.sharedTemplates.formularySafetyPolicy}
              </div>
            </div>
            <div className="sm:text-right">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Last Corporate Template Sync
              </div>
              <div className="mt-1 font-mono text-xs text-[var(--accent-success)] tabular-nums">
                {portfolio.sharedTemplates.lastSyncedAt}
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {visibleCommunities.map((c) => {
            const isActive = c.id === activeCommunity.id;
            const rb = stateRulebooks[c.stateCode];
            const statePending = regulatoryUpdates.filter(
              (u) => u.state_code === c.stateCode && u.status === 'pending_review'
            ).length;
            return (
              <div
                key={c.id}
                onClick={() => setActiveCommunityId(c.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActiveCommunityId(c.id);
                  }
                }}
                className={`rounded-2xl border p-4 text-left transition cursor-pointer ${
                  isActive
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <Building2 className="h-4 w-4 text-[var(--accent-primary)] shrink-0" />
                      <span className="text-sm font-semibold text-[var(--text-primary)]">
                        {c.name}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      {c.city}, {c.stateCode} · {c.residentCount} residents
                    </div>
                  </div>
                  <span className="rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--accent-warm)]">
                    {c.stateCode}
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap gap-1 text-[10px]">
                  <span className="rounded bg-[var(--bg-card)] px-1.5 py-0.5 font-mono text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                    {rb.ruleVersion}
                  </span>
                  <span className="rounded bg-[var(--bg-card)] px-1.5 py-0.5 text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                    {c.floorStations.length} Stations
                  </span>
                  {statePending > 0 && (
                    <span
                      style={{
                        backgroundColor: 'var(--accent-warm-soft)',
                        color: 'var(--accent-warm)',
                      }}
                      className="rounded px-1.5 py-0.5 font-semibold"
                    >
                      {statePending} Staged Update{statePending > 1 ? 's' : ''}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Spatial Hierarchy */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-[var(--accent-primary)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Spatial Hierarchy · {activeCommunity.name}
            </h2>
          </div>
          <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
            Building → Wing → Floor → Nursing Station / Med Cart → Room
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {activeCommunity.floorStations.map((fs) => (
            <div
              key={fs.id}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-3.5 space-y-1"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] text-[var(--text-muted)]">{fs.id}</span>
                <span
                  style={{
                    backgroundColor: 'var(--accent-primary-soft)',
                    color: 'var(--accent-primary)',
                  }}
                  className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                >
                  {fs.careLevelTag}
                </span>
              </div>
              <div className="text-xs font-semibold text-[var(--text-primary)]">{fs.floor}</div>
              <div className="text-[11px] text-[var(--text-secondary)]">{fs.nursingStation}</div>
              <div className="text-[10px] text-[var(--text-muted)]">
                {fs.building} › {fs.wing}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Live OpenAPI StateRulebook Viewer + Admin Watchdog Card */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Live RulebookRead Data (State + US Federal Baseline toggle) */}
        <section className="lg:col-span-7 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Live StateRulebook (`GET /api/v1/regulatory/rulebooks/
                  {showFederalBaseline ? 'US' : activeCommunity.stateCode}`)
                </h2>
                <span className="rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-[var(--accent-success)]">
                  {isLoadingRegulatory
                    ? 'LOADING'
                    : regulatoryApiSource === 'live'
                      ? 'LIVE API'
                      : 'OPENAPI SCHEMA'}
                </span>
              </div>
              <p className="text-xs text-[var(--text-secondary)]">
                Scoped to the active facility&apos;s jurisdiction or Federal `US` OBRA/DEA baseline.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowFederalBaseline((v) => !v)}
                style={
                  showFederalBaseline
                    ? { backgroundColor: 'var(--accent-primary)', color: '#FFFFFF' }
                    : undefined
                }
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-[11px] font-semibold text-[var(--text-primary)] cursor-pointer"
              >
                {showFederalBaseline ? 'Showing US Baseline' : 'Compare US Baseline'}
              </button>
              <select
                value={activeCommunity.stateCode}
                onChange={(e) => {
                  setShowFederalBaseline(false);
                  updateCommunityState(activeCommunity.id, e.target.value as UsStateCode);
                }}
                className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-input)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)]"
              >
                {US_STATES.map((st) => (
                  <option key={st.code} value={st.code}>
                    {st.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Assessment RulebookRead Card */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <ClipboardCheck className="h-4 w-4 text-[var(--accent-primary)]" />
                Assessment Rulebook · {assessmentRb?.version_tag ?? 'US Baseline'}
              </span>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10.5px] text-[var(--accent-primary)]">
                  {assessmentRb?.source_citation ?? '42 CFR § 483.20'}
                </span>
                {assessmentRb?.source_url && (
                  <a
                    href={assessmentRb.source_url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[var(--accent-primary)] hover:opacity-80"
                    title="Open official state regulation"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 tabular-nums text-center">
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2">
                <div className="text-[10px] text-[var(--text-muted)]">Comprehensive</div>
                <div className="text-sm font-bold text-[var(--text-primary)]">
                  Every {String(comprehensive.frequency_days ?? 365)}d
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2">
                <div className="text-[10px] text-[var(--text-muted)]">Quarterly Review</div>
                <div className="text-sm font-bold text-[var(--text-primary)]">
                  Every {String(quarterly.frequency_days ?? 92)}d
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2">
                <div className="text-[10px] text-[var(--text-muted)]">Effective Date</div>
                <div className="text-xs font-mono font-bold text-[var(--accent-success)] mt-0.5">
                  {assessmentRb?.effective_date ?? '2024-07-01'}
                </div>
              </div>
            </div>

            {Object.keys(memoryCareAdditional).length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1 text-[10.5px]">
                {Object.entries(memoryCareAdditional).map(([k, v]) => (
                  <span
                    key={k}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-0.5 font-mono text-[var(--text-secondary)]"
                  >
                    {k}: <strong className="text-[var(--text-primary)]">{String(v)}</strong>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Controlled-Substance RulebookRead Card */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <Scale className="h-4 w-4 text-[var(--accent-warm)]" />
                Controlled-Substance Rulebook · {controlledRb?.version_tag ?? 'DEA Baseline'}
              </span>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10.5px] text-[var(--accent-warm)]">
                  {controlledRb?.source_citation ?? '21 CFR Part 1306'}
                </span>
                {controlledRb?.source_url && (
                  <a
                    href={controlledRb.source_url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[var(--accent-warm)] hover:opacity-80"
                    title="Open official pharmacy board rules"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            </div>

            <div className="text-xs text-[var(--text-secondary)] space-y-1">
              <div>
                <strong className="text-[var(--text-primary)]">PDMP:</strong> {pdmpName} (
                <code className="font-mono text-[11px]">{pdmpFreq}</code>)
              </div>
              <div>
                <strong className="text-[var(--text-primary)]">e-Prescribing Mandate:</strong>{' '}
                <code className="font-mono text-[11px]">{eprescribe}</code>
              </div>
            </div>

            {scheduleVAdditions.length > 0 && (
              <div className="rounded-lg border border-[var(--accent-warm)]/35 bg-[var(--accent-warm-soft)] px-3 py-2 text-xs">
                <span className="font-semibold text-[var(--accent-warm)]">
                  State Schedule V Additions ({controlledRb?.state_code}):
                </span>{' '}
                <span className="font-mono text-[var(--text-primary)]">
                  {scheduleVAdditions.join(', ')}
                </span>
              </div>
            )}

            {Object.keys(rxLimits).length > 0 && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 font-mono text-[10px]">
                {Object.entries(rxLimits).map(([sched, details]) => {
                  const d = asRecord(details);
                  return (
                    <div
                      key={sched}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2"
                    >
                      <div className="font-bold text-[var(--accent-primary)]">{sched}</div>
                      <div className="text-[var(--text-secondary)]">
                        Max {String(d.max_days_supply ?? 30)}d
                      </div>
                      {d.ltc_shift_count_required === true && (
                        <div className="text-[var(--accent-success)] font-semibold mt-0.5">
                          Shift Count ON
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Right: Regulatory & Pharmacy Watchdog Card + Diff Drawer Trigger */}
        <section className="lg:col-span-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-[var(--accent-success)]" />
                <div>
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    Regulatory &amp; Pharmacy Watchdog
                  </h2>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    Live staged diff review &amp; idempotent state scans
                  </p>
                </div>
              </div>
              <span
                style={{
                  backgroundColor: 'var(--accent-success-soft)',
                  color: 'var(--accent-success)',
                }}
                className="rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums"
              >
                {allPendingCount} PENDING
              </span>
            </div>

            {lastWatchdogRun && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 text-[11px] space-y-1">
                <div className="font-semibold text-[var(--accent-primary)]">
                  Last Run: {lastWatchdogRun.states_checked.join(', ')}
                </div>
                <div className="font-mono text-[10.5px] text-[var(--text-secondary)] tabular-nums">
                  updates_staged: {lastWatchdogRun.updates_staged} · duplicates_skipped:{' '}
                  {lastWatchdogRun.duplicates_skipped}
                </div>
              </div>
            )}

            {pendingUpdatesForState.length > 0 ? (
              <div
                style={{ backgroundColor: 'var(--accent-warm-soft)' }}
                className="rounded-xl border border-[var(--accent-warm)]/40 p-4 space-y-2.5"
              >
                <div className="flex items-start gap-2 text-[var(--accent-warm)]">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-semibold">
                      {pendingUpdatesForState.length} Pending Staged Update(s) for{' '}
                      {activeCommunity.stateCode}
                    </div>
                    <div className="text-[11px] font-medium text-[var(--text-primary)] mt-0.5">
                      {pendingUpdatesForState[0].summary}
                    </div>
                  </div>
                </div>
                <div className="font-mono text-[10px] text-[var(--text-muted)]">
                  {pendingUpdatesForState[0].source_citation}
                </div>
              </div>
            ) : (
              <div
                style={{
                  backgroundColor: 'var(--accent-success-soft)',
                  color: 'var(--accent-success)',
                }}
                className="rounded-xl border border-[var(--border-subtle)] p-4 flex items-start gap-2.5 text-xs"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">
                    {activeCommunity.stateCode} Rulebook Up to Date
                  </div>
                  <p className="mt-0.5 opacity-85 text-[11px]">
                    All staged directives for {activeCommunity.stateCode} have been reviewed and
                    adopted into `core_org.state_rulebooks`.
                  </p>
                </div>
              </div>
            )}

            {isAdmin && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={isTriggeringRun}
                  onClick={handleQuickRunWatchdog}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] disabled:opacity-50 cursor-pointer"
                >
                  {isTriggeringRun ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                  )}
                  Run Watchdog Now
                </button>
                <button
                  type="button"
                  onClick={() => setWatchdogDrawerOpen(true)}
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                >
                  <GitCompare className="h-3.5 w-3.5" />
                  Review Diff Drawer ({allPendingCount})
                </button>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 text-[11px] text-[var(--text-secondary)] flex items-start gap-2">
            <ShieldAlert className="h-4 w-4 text-[var(--accent-primary)] shrink-0 mt-0.5" />
            <span>
              Licensed clinicians can override individual medication schedules via{' '}
              <code className="font-mono text-[10px]">POST /api/v1/emar/controlled-override</code>{' '}
              inside <strong className="text-[var(--text-primary)]">EHR › eMAR</strong> with
              dual-witness PIN verification.
            </span>
          </div>
        </section>
      </div>

      {/* Admin Staged Diff Review Drawer */}
      <RegulatoryWatchdogDrawer
        isOpen={watchdogDrawerOpen}
        onClose={() => setWatchdogDrawerOpen(false)}
      />
    </div>
  );
};
