import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Lock,
  Search,
  ShieldCheck,
  Sliders,
  X,
  XCircle,
} from 'lucide-react';
import { useSymphony } from '../context/SymphonyContext';
import { TRUST_TIER_META } from '../data/byoai';
import { formatClinicalTime } from '../i18n';
import { LyricWisp } from './LyricWisp';

const SAMPLE_PROMPTS = [
  'Residents with active vitals holds, fall risks, or billing rate proposals',
  'SNF and MC acuity roster with wearable alerts and open tickets',
  'All synthetic residents census & monthly rate summary',
];

function triggerSyntheticDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const AiDrawer: React.FC = () => {
  const {
    isAiDrawerOpen,
    setAiDrawerOpen,
    aiDrawerTab,
    setAiDrawerTab,
    stagingItems,
    selectedStagingId,
    setSelectedStagingId,
    approveStagingItem,
    rejectStagingItem,
    activeRole,
    activeWorkspace,
    selectedResidentId,
    residents,
    tickets,
    billingProposals,
    logReportExport,
    openResidentChart,
    lyricVisualMode,
    lyricAmbientState,
    activeByoaiProvider,
    openAdminTab,
    locale,
    use24hClock,
    t,
  } = useSymphony();

  const [nlQuery, setNlQuery] = useState(SAMPLE_PROMPTS[0]);
  const [enablePqcSigning, setEnablePqcSigning] = useState(true);
  const [lastReceipt, setLastReceipt] = useState<string | null>(null);

  const selectedStaging =
    stagingItems.find((s) => s.id === selectedStagingId) ?? stagingItems[0];

  const pendingCount = stagingItems.filter(
    (s) => s.status === 'pending_clinical_review'
  ).length;

  const activeResident = residents.find((r) => r.id === selectedResidentId) ?? residents[0];
  const tierMeta = TRUST_TIER_META[activeByoaiProvider.trustTier];

  // RBAC-filtered "Context on Screen" insight card bound to active workspace & selected resident
  const contextOnScreen = useMemo(() => {
    const bullets: Array<{ label: string; detail: string; tone: 'danger' | 'warm' | 'primary' }> =
      [];

    const resStaging = stagingItems.filter(
      (s) => s.residentId === activeResident.id && s.status === 'pending_clinical_review'
    );
    const resTickets = tickets.filter(
      (tk) => tk.linkedResidentId === activeResident.id && tk.status !== 'Resolved'
    );
    const resBilling = billingProposals.filter(
      (bp) => bp.residentId === activeResident.id && bp.status === 'Pending Review'
    );

    if (activeRole.permissions.workspaces.ehr) {
      const bpHold = activeResident.medications.find(
        (m) =>
          m.status === 'due-now' &&
          m.holdRule?.type === 'sbp-min' &&
          activeResident.vitals.systolic < m.holdRule.threshold
      );
      if (bpHold) {
        bullets.push({
          label: `Clinical Hold · ${activeResident.id}`,
          detail: `${bpHold.name} blocked by SBP ${activeResident.vitals.systolic}/${activeResident.vitals.diastolic} mmHg (<${bpHold.holdRule?.threshold}).`,
          tone: 'danger',
        });
      }
      if (resStaging.length > 0) {
        bullets.push({
          label: `Staged AI Order (${resStaging[0].intent})`,
          detail: `${resStaging[0].title} awaits clinician sign-off.`,
          tone: 'warm',
        });
      }
    } else {
      bullets.push({
        label: 'Clinical Context Masked (RBAC)',
        detail: `${activeRole.shortCode} scope restricts clinical chart telemetry on screen.`,
        tone: 'primary',
      });
    }

    if (activeRole.permissions.workspaces.property && resTickets.length > 0) {
      bullets.push({
        label: `Linked Room Ticket (${activeResident.room})`,
        detail: `${resTickets[0].id}: ${resTickets[0].title}`,
        tone: 'warm',
      });
    }

    if (activeRole.permissions.workspaces.billing && resBilling.length > 0) {
      bullets.push({
        label: 'Acuity Billing Impact',
        detail: `${resBilling[0].currentLevel} → ${resBilling[0].proposedLevel} (+$${(
          resBilling[0].proposedRateUsd - resBilling[0].currentRateUsd
        ).toLocaleString()}/mo)`,
        tone: 'primary',
      });
    }

    if (bullets.length === 0) {
      bullets.push({
        label: `Harmony Clear · ${activeWorkspace.toUpperCase()}`,
        detail: `No active clinical holds on ${activeResident.id}. ${pendingCount} facility staging items in queue.`,
        tone: 'primary',
      });
    }

    return bullets.slice(0, 3);
  }, [
    activeResident,
    activeRole.permissions.workspaces.billing,
    activeRole.permissions.workspaces.ehr,
    activeRole.permissions.workspaces.property,
    activeRole.shortCode,
    activeWorkspace,
    billingProposals,
    pendingCount,
    stagingItems,
    tickets,
  ]);

  const reportRows = useMemo(() => {
    const q = nlQuery.toLowerCase();
    return residents
      .filter((r) => {
        if (q.includes('snf') && !q.includes('all')) {
          return r.careLevel === 'SNF' || r.careLevel === 'MC' || r.acuityOverride === 'MC';
        }
        if (q.includes('hold') || q.includes('billing') || q.includes('fall')) {
          const hasChip = r.chips.some(
            (c) => c.kind === 'vitals-hold' || c.kind === 'fall-risk'
          );
          const hasProposal = billingProposals.some((p) => p.residentId === r.id);
          return hasChip || hasProposal;
        }
        return true;
      })
      .map((r) => {
        const linkedTickets = tickets.filter((tk) => tk.linkedResidentId === r.id).length;
        const hasProposal = billingProposals.some(
          (p) => p.residentId === r.id && p.status === 'Pending Review'
        );
        const clinicalSignal = !activeRole.permissions.canViewClinicalNarratives
          ? '[MASKED · RBAC]'
          : r.vitals.systolic < 100
            ? `SBP ${r.vitals.systolic} Hold`
            : r.vitals.wearableFlag
              ? `AFib HR ${r.vitals.heartRate}`
              : r.careLevel === 'SNF'
                ? 'Post-Acute / C-II'
                : 'Stable';

        const rateCell = activeRole.permissions.canViewFinancials
          ? `$${r.monthlyRateUsd.toLocaleString()}`
          : '[MASKED]';

        return {
          id: r.id,
          room: r.room,
          tier: r.acuityOverride ? `${r.careLevel}→${r.acuityOverride}` : r.careLevel,
          clinicalSignal,
          tickets: linkedTickets,
          proposal: hasProposal ? 'Pending' : '—',
          rateCell,
        };
      });
  }, [
    nlQuery,
    residents,
    tickets,
    billingProposals,
    activeRole.permissions.canViewClinicalNarratives,
    activeRole.permissions.canViewFinancials,
  ]);

  const handleExport = (format: 'PDF' | 'CSV' | 'XLSX' | 'DOCX' | 'FHIR') => {
    if (!activeRole.permissions.canExportCrossModuleReports) return;
    const pqcTag = enablePqcSigning && format !== 'CSV';
    const sigFooter = pqcTag
      ? 'ECDSA-P384+ML-DSA-65:9f41e8c02b...verified'
      : 'HMAC-SHA256:6a19bd04e2...verified';

    if (format === 'CSV') {
      const header =
        'resident_id,room,care_tier,clinical_signal,open_tickets,billing_proposal,monthly_rate';
      const body = reportRows
        .map(
          (r) =>
            `${r.id},${r.room},${r.tier},"${r.clinicalSignal}",${r.tickets},${r.proposal},"${r.rateCell}"`
        )
        .join('\n');
      triggerSyntheticDownload(
        'symphony-cross-module-report.csv',
        `${header}\n${body}\n# ${sigFooter}\n`,
        'text/csv;charset=utf-8'
      );
    } else if (format === 'FHIR') {
      const bundle = {
        resourceType: 'Bundle',
        type: 'collection',
        timestamp: new Date().toISOString(),
        meta: {
          profile: ['https://symphony.care/fhir/r4/core-reports'],
          security: [
            { system: 'core_crypto', code: pqcTag ? 'ECDSA-P384+ML-DSA-65' : 'UNSIGNED' },
          ],
        },
        entry: reportRows.map((r) => ({
          resource: {
            resourceType: 'Patient',
            id: r.id,
            extension: [
              { url: 'room', valueString: r.room },
              { url: 'careTier', valueString: r.tier },
              { url: 'clinicalSignal', valueString: r.clinicalSignal },
            ],
          },
        })),
      };
      triggerSyntheticDownload(
        'symphony-fhir-r4-bundle.json',
        JSON.stringify(bundle, null, 2),
        'application/json'
      );
    } else {
      const ext = format === 'PDF' ? 'txt' : format === 'XLSX' ? 'csv' : 'md';
      const summary = [
        `# Symphony Governed Cross-Module Report (${format})`,
        `Query: ${nlQuery}`,
        `Execution: SET TRANSACTION READ ONLY | RLS app.tenant_id=willowbrook | Role=${activeRole.shortCode}`,
        `Signature: ${sigFooter}`,
        '',
        ...reportRows.map(
          (r) =>
            `- ${r.id} (${r.room}, ${r.tier}) | ${r.clinicalSignal} | Tickets: ${r.tickets} | Rate: ${r.rateCell}`
        ),
      ].join('\n');
      triggerSyntheticDownload(
        `symphony-report-${format.toLowerCase()}.${ext}`,
        summary,
        'text/plain;charset=utf-8'
      );
    }

    logReportExport(format, pqcTag, reportRows.length);
    setLastReceipt(
      `${format} exported (${reportRows.length} rows) · ${
        pqcTag ? 'Hybrid ML-DSA-65 Signed' : 'HMAC-SHA256'
      } · Logged PHI_READ + REPORT_EXPORT`
    );
  };

  return (
    <aside
      aria-label="Lyric AI Companion Drawer"
      className={`shrink-0 overflow-hidden border-l border-[var(--border-subtle)] bg-[var(--bg-elevated)] transition-all duration-300 ease-out ${
        isAiDrawerOpen ? 'w-[380px] opacity-100' : 'w-0 opacity-0 border-l-0'
      }`}
    >
      <div className="flex h-full w-[380px] flex-col">
        {/* Lyric Companion Header */}
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                <LyricWisp mode={lyricVisualMode} state={lyricAmbientState} size={28} />
              </div>
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  {t.lyric.title}
                </div>
                <div className="font-mono text-[10px] text-[var(--accent-success)]">
                  {t.lyric.subtitle}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setAiDrawerOpen(false)}
              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] cursor-pointer"
              title="Close Lyric Drawer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Active BYOAI Gateway + Privacy Airlock Jump */}
          <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[10.5px]">
            <div className="min-w-0">
              <div className="font-semibold text-[var(--text-primary)] truncate">
                {activeByoaiProvider.vendor}
              </div>
              <div className="font-mono text-[9.5px] text-[var(--accent-warm)] truncate">
                {tierMeta.shortBadge}
              </div>
            </div>
            <button
              type="button"
              onClick={() => openAdminTab('byoai')}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-card)] px-2 py-1 text-[10px] font-semibold text-[var(--accent-primary)] hover:border-[var(--accent-primary)] cursor-pointer"
            >
              <Sliders className="h-3 w-3" />
              {t.lyric.airlockShortcut}
            </button>
          </div>
        </div>

        {/* RBAC-Filtered Context on Screen Card */}
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 px-4 py-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              <Eye className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              {t.lyric.contextOnScreen}
            </span>
            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
              {activeWorkspace.toUpperCase()} · {activeRole.shortCode}
            </span>
          </div>

          <div className="space-y-1.5">
            {contextOnScreen.map((ctx, i) => {
              const colorVar =
                ctx.tone === 'danger'
                  ? 'var(--accent-danger)'
                  : ctx.tone === 'warm'
                    ? 'var(--accent-warm)'
                    : 'var(--accent-primary)';
              const softVar =
                ctx.tone === 'danger'
                  ? 'var(--accent-danger-soft)'
                  : ctx.tone === 'warm'
                    ? 'var(--accent-warm-soft)'
                    : 'var(--accent-primary-soft)';

              return (
                <div
                  key={i}
                  style={{
                    backgroundColor: softVar,
                    borderColor: `color-mix(in srgb, ${colorVar} 30%, transparent)`,
                  }}
                  className="rounded-lg border px-2.5 py-2 text-[11px]"
                >
                  <div style={{ color: colorVar }} className="font-semibold leading-tight">
                    {ctx.label}
                  </div>
                  <div className="mt-0.5 text-[var(--text-primary)] leading-snug">{ctx.detail}</div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Two Drawer Tabs */}
        <div className="grid grid-cols-2 border-b border-[var(--border-subtle)] bg-[var(--bg-card)] p-1.5 text-xs gap-1">
          <button
            type="button"
            onClick={() => setAiDrawerTab('staging')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-semibold transition cursor-pointer ${
              aiDrawerTab === 'staging'
                ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
            }`}
          >
            <span>{t.lyric.tabStaging}</span>
            {pendingCount > 0 && (
              <span
                style={{
                  backgroundColor: 'var(--accent-warm-soft)',
                  color: 'var(--accent-warm)',
                }}
                className="rounded-full px-1.5 py-0.2 font-mono text-[10px] tabular-nums"
              >
                {pendingCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setAiDrawerTab('reports')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-semibold transition cursor-pointer ${
              aiDrawerTab === 'reports'
                ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            <span>{t.lyric.tabReports}</span>
          </button>
        </div>

        {/* TAB 1: Intake & Sign-Off Staging */}
        {aiDrawerTab === 'staging' && (
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div
              style={{
                backgroundColor: 'var(--accent-warm-soft)',
                color: 'var(--accent-warm)',
              }}
              className="rounded-xl border border-[var(--border-subtle)] px-3 py-2 text-[11px]"
            >
              <strong>Mandatory HITL Gate:</strong> Models write exclusively to{' '}
              <code className="font-mono">core_ai.staging_queue</code>. Licensed clinician sign-off
              required before chart promotion.
            </div>

            <div className="space-y-1.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Staging Queue ({stagingItems.length})
              </div>
              <div className="space-y-1.5">
                {stagingItems.map((item) => {
                  const isSel = item.id === selectedStaging.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedStagingId(item.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition cursor-pointer ${
                        isSel
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10px] font-semibold text-[var(--accent-primary)]">
                            {item.intent}
                          </span>
                          <span className="text-[10px] text-[var(--text-muted)]">·</span>
                          <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                            {item.residentId}
                          </span>
                        </div>
                        <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                          {item.title}
                        </div>
                      </div>
                      <span
                        style={{
                          backgroundColor:
                            item.status === 'approved_promoted'
                              ? 'var(--accent-success-soft)'
                              : item.status === 'rejected'
                                ? 'var(--bg-subtle)'
                                : 'var(--accent-warm-soft)',
                          color:
                            item.status === 'approved_promoted'
                              ? 'var(--accent-success)'
                              : item.status === 'rejected'
                                ? 'var(--text-muted)'
                                : 'var(--accent-warm)',
                        }}
                        className="shrink-0 rounded-full px-2 py-0.5 text-[9.5px] font-semibold"
                      >
                        {item.status === 'approved_promoted'
                          ? 'Promoted'
                          : item.status === 'rejected'
                            ? 'Rejected'
                            : 'Pending'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedStaging && (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                    {selectedStaging.privacyTier}
                  </span>
                  <button
                    type="button"
                    onClick={() => openResidentChart(selectedStaging.residentId, 'emar')}
                    className="font-mono text-[10.5px] font-semibold text-[var(--accent-primary)] hover:underline cursor-pointer"
                  >
                    Open {selectedStaging.residentId} →
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2.5 flex flex-col">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
                      Raw Input
                    </div>
                    <div className="text-[10px] text-[var(--text-secondary)] mb-1 truncate">
                      {selectedStaging.rawSourceLabel}
                    </div>
                    <pre className="flex-1 whitespace-pre-wrap break-words rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2 font-mono text-[9.5px] leading-relaxed text-[var(--text-secondary)]">
                      {selectedStaging.rawSourceContent}
                    </pre>
                  </div>

                  <div className="rounded-xl border border-[var(--accent-primary)]/40 bg-[var(--accent-primary-soft)] p-2.5 flex flex-col">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--accent-primary)]">
                        AI Structured
                      </span>
                      <span className="font-mono text-[9.5px] font-semibold text-[var(--accent-success)] tabular-nums">
                        {(selectedStaging.confidence * 100).toFixed(1)}%
                      </span>
                    </div>
                    <div className="space-y-2 flex-1">
                      {selectedStaging.structuredFields.map((f) => (
                        <div
                          key={f.label}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2"
                        >
                          <div className="text-[9.5px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                            {f.label}
                          </div>
                          <div className="text-[11px] font-medium text-[var(--text-primary)] leading-snug mt-0.5">
                            {f.value}
                          </div>
                          {f.flag && (
                            <div
                              style={{
                                backgroundColor: 'var(--accent-danger-soft)',
                                color: 'var(--accent-danger)',
                              }}
                              className="mt-1 rounded px-1.5 py-0.5 text-[9.5px] font-semibold"
                            >
                              {f.flag}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {selectedStaging.status === 'pending_clinical_review' ? (
                  activeRole.permissions.canApproveAiStaging ? (
                    <div className="space-y-2 pt-1">
                      <button
                        type="button"
                        onClick={() => approveStagingItem(selectedStaging.id)}
                        style={{ backgroundColor: 'var(--accent-success)' }}
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:opacity-90 cursor-pointer"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        Clinician Sign-Off &amp; Promote to Chart
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          rejectStagingItem(selectedStaging.id, 'Rejected during RN staging review')
                        }
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--accent-danger)] hover:text-[var(--accent-danger)] cursor-pointer"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Reject &amp; Keep Out of Chart
                      </button>
                    </div>
                  ) : (
                    <div
                      style={{
                        backgroundColor: 'var(--accent-danger-soft)',
                        color: 'var(--accent-danger)',
                      }}
                      className="rounded-xl border border-[var(--border-subtle)] p-3 text-[11px] space-y-1"
                    >
                      <div className="flex items-center gap-1.5 font-semibold">
                        <Lock className="h-3.5 w-3.5" />
                        Licensed Clinician Sign-Off Required
                      </div>
                      <p className="opacity-90 leading-relaxed">
                        Current role (<strong>{activeRole.name}</strong>) cannot promote AI staging
                        items. Switch to <strong>RN Supervisor</strong> to execute electronic
                        sign-off.
                      </p>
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
                    {selectedStaging.status === 'approved_promoted' ? (
                      <>
                        <strong>Promoted to active chart</strong> by {selectedStaging.approvedBy} at{' '}
                        <span className="tabular-nums">
                          {selectedStaging.approvedAt
                            ? formatClinicalTime(selectedStaging.approvedAt, locale, use24hClock)
                            : ''}
                        </span>
                        .
                      </>
                    ) : (
                      <span className="text-[var(--text-secondary)]">
                        Item rejected — zero mutation to active clinical tables.
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: AI Custom Report Builder */}
        {aiDrawerTab === 'reports' && (
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div
              style={{
                backgroundColor: 'var(--accent-success-soft)',
                color: 'var(--accent-success)',
              }}
              className="rounded-xl border border-[var(--border-subtle)] p-2.5 text-[10.5px] space-y-1"
            >
              <div className="flex items-center gap-1.5 font-semibold">
                <ShieldCheck className="h-3.5 w-3.5" />
                SET TRANSACTION READ ONLY · RLS Enforced
              </div>
              <div className="font-mono text-[9.5px] opacity-85">
                Role Masking ({activeRole.shortCode}): Financials{' '}
                {activeRole.permissions.canViewFinancials ? 'VISIBLE' : 'MASKED'} · Narratives{' '}
                {activeRole.permissions.canViewClinicalNarratives ? 'VISIBLE' : 'MASKED'}
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)]">
                Natural-Language Cross-Module Query
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[var(--accent-primary)]" />
                <textarea
                  rows={2}
                  value={nlQuery}
                  onChange={(e) => setNlQuery(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] pl-8 pr-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {SAMPLE_PROMPTS.map((p, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setNlQuery(p)}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-1 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer text-left"
                  >
                    Preset {idx + 1}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span>Live Preview ({reportRows.length} rows)</span>
                <span className="font-mono text-[9.5px]">SYNTH-ONLY</span>
              </div>
              <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
                <table className="w-full text-left text-[10.5px] tabular-nums">
                  <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[9.5px] uppercase text-[var(--text-muted)]">
                    <tr>
                      <th className="px-2 py-2">ID</th>
                      <th className="px-2 py-2">Tier</th>
                      <th className="px-2 py-2">Signal</th>
                      <th className="px-2 py-2 text-right">Rate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {reportRows.map((row) => (
                      <tr key={row.id}>
                        <td className="px-2 py-1.5 font-mono font-semibold text-[var(--accent-primary)]">
                          {row.id}
                        </td>
                        <td className="px-2 py-1.5 font-mono text-[var(--text-primary)]">
                          {row.tier}
                        </td>
                        <td className="px-2 py-1.5 text-[var(--text-secondary)]">
                          {row.clinicalSignal}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono text-[var(--text-primary)]">
                          {row.rateCell}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 space-y-3">
              <label className="flex items-start gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={enablePqcSigning}
                  onChange={(e) => setEnablePqcSigning(e.target.checked)}
                  className="mt-0.5 rounded accent-[var(--accent-primary)]"
                />
                <div>
                  <div className="font-semibold text-[11.5px]">
                    Attach Hybrid ECDSA P-384 + ML-DSA-65 Signature
                  </div>
                  <div className="font-mono text-[9.5px] text-[var(--text-muted)]">
                    ENABLE_PQC_SIGNING · Routed via core_crypto
                  </div>
                </div>
              </label>

              {!activeRole.permissions.canExportCrossModuleReports ? (
                <div
                  style={{
                    backgroundColor: 'var(--accent-warm-soft)',
                    color: 'var(--accent-warm)',
                  }}
                  className="rounded-lg border border-[var(--border-subtle)] p-2.5 text-[11px]"
                >
                  Export disabled for <strong>{activeRole.name}</strong>. Grant{' '}
                  <code>reports.cross_module_export</code> in Admin &amp; Roles.
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleExport('PDF')}
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                    className="col-span-2 flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export PDF {enablePqcSigning ? '(ML-DSA-65 Signed)' : ''}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport('CSV')}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--accent-success)]" />
                    CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport('XLSX')}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--accent-success)]" />
                    XLSX
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport('DOCX')}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
                  >
                    <FileText className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                    DOCX
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport('FHIR')}
                    className="flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
                  >
                    <FileCode2 className="h-3.5 w-3.5 text-[var(--accent-warm)]" />
                    JSON / FHIR
                  </button>
                </div>
              )}

              {lastReceipt && (
                <div
                  style={{
                    backgroundColor: 'var(--accent-success-soft)',
                    color: 'var(--accent-success)',
                  }}
                  className="rounded-lg border border-[var(--border-subtle)] px-2.5 py-2 font-mono text-[10px]"
                >
                  {lastReceipt}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
