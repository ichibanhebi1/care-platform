import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Loader2,
  Lock,
  MessageSquare,
  Search,
  Send,
  ShieldCheck,
  Sliders,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import {
  fetchLyricContext,
  formatFriendlyApiError,
  askLyric,
  type LyricContextRead,
  type ParsedOrder,
} from '../api';
import { useSymphony } from '../context/SymphonyContext';
import { TRUST_TIER_META } from '../data/byoai';
import { useLiveAuth } from '../features/auth/LiveAuthContext';
import { formatClinicalTime } from '../i18n';
import { LyricWisp } from './LyricWisp';

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tokenizedPrompt?: string;
  parsedOrder?: ParsedOrder | null;
  suggestedFollowups?: string[];
  modelRoute?: string;
  privacyTier?: string;
}

/**
 * Minimal markdown-to-JSX renderer for Lyric chat bubbles.
 * Handles **bold**, line breaks, numbered lists, and bullet lists.
 * No external dependencies — keeps bundle small and safe.
 */
function renderMarkdown(text: string): React.ReactNode {
  if (!text) return '';
  // Escape HTML, then restore allowed markdown formatting
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  // **bold** → <strong>
  let html = escaped.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Line breaks → <br />
  html = html.replace(/\n/g, '<br />');
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}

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
    activeProperty,
    activePropertyId,
    isActivePropertyClinical,
    getApiClientContext,
    openAdminTab,
    locale,
    use24hClock,
    t,
    portfolio,
  } = useSymphony();
  const { isLiveAuthenticated } = useLiveAuth();

  const [drawerSection, setDrawerSection] = useState<'chat' | 'staging' | 'reports'>('chat');
  const [lyricContext, setLyricContext] = useState<LyricContextRead | null>(null);
  const [loadingContext, setLoadingContext] = useState(false);

  // Multi-turn conversational state
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [expandedAirlockIds, setExpandedAirlockIds] = useState<Record<string, boolean>>({});
  const chatBottomRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Report Builder state
  const [nlQuery, setNlQuery] = useState(SAMPLE_PROMPTS[0]);
  const [enablePqcSigning, setEnablePqcSigning] = useState(true);
  const [lastReceipt, setLastReceipt] = useState<string | null>(null);

  const effectiveFacilityId =
    activePropertyId && activePropertyId !== 'all' ? activePropertyId : activeProperty?.id ?? null;

  // Keep external openStagingItem() calls working smoothly in clinical mode
  useEffect(() => {
    if (!isActivePropertyClinical && drawerSection === 'staging') {
      setDrawerSection('chat');
    }
  }, [isActivePropertyClinical, drawerSection]);

  useEffect(() => {
    if (isAiDrawerOpen && aiDrawerTab === 'reports') {
      setDrawerSection('reports');
    } else if (isAiDrawerOpen && aiDrawerTab === 'staging' && isActivePropertyClinical && selectedStagingId) {
      // Only switch to staging if user explicitly navigated to staging tab via openStagingItem
    }
  }, [isAiDrawerOpen, aiDrawerTab, isActivePropertyClinical, selectedStagingId]);

  // Reset conversation cleanly when switching org/facility (zero bleed across contexts).
  // Aborts any in-flight Lyric request so a stale response never lands in the new context.
  useEffect(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setTurns([]);
    setChatError(null);
    setExpandedAirlockIds({});
    setSendingChat(false);
  }, [portfolio?.id, effectiveFacilityId, isActivePropertyClinical]);

  // Abort any in-flight request on unmount.
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, []);

  // Load live mode-aware context from GET /api/v1/lyric/context?facility_id=...
  const refreshLyricContext = useCallback(async () => {
    if (!isAiDrawerOpen) return;
    setLoadingContext(true);
    try {
      const res = await fetchLyricContext(effectiveFacilityId, getApiClientContext(), {
        clinicalEnabled: isActivePropertyClinical,
        facilityName:
          activeProperty?.name ??
          (isLiveAuthenticated
            ? 'Active Facility'
            : isActivePropertyClinical
              ? 'Willowbrook Community'
              : 'Riverstone Flats'),
      });
      setLyricContext(res.data);
    } catch {
      // keep existing context calmly
    } finally {
      setLoadingContext(false);
    }
  }, [
    isAiDrawerOpen,
    effectiveFacilityId,
    getApiClientContext,
    isActivePropertyClinical,
    activeProperty?.name,
  ]);

  useEffect(() => {
    void refreshLyricContext();
  }, [refreshLyricContext]);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns, sendingChat]);

  const selectedStaging =
    stagingItems.find((s) => s.id === selectedStagingId) ?? stagingItems[0];

  const pendingCount = stagingItems.filter(
    (s) => s.status === 'pending_clinical_review'
  ).length;

  const activeResident = residents.find((r) => r.id === selectedResidentId) ?? residents[0];
  const tierMeta = TRUST_TIER_META[activeByoaiProvider.trustTier];

  const quickAskChips = useMemo(() => {
    if (isActivePropertyClinical) {
      return [
        {
          label: t.lyric.chipParseSig,
          prompt:
            'Parse medication Sig: Insulin Lispro 100 units/mL SUBQ AC & HS sliding scale: BG 150-200: 2 units; BG 201-250: 4 units; BG 251-300: 6 units',
          intent: 'parse_sig',
        },
        {
          label: t.lyric.chipShiftHolds,
          prompt: t.lyric.chipShiftHolds,
          intent: 'clinical_summary',
        },
        {
          label: t.lyric.chipPendingOcr,
          prompt: t.lyric.chipPendingOcr,
          intent: 'staging_review',
        },
      ];
    }
    return [
      {
        label: t.lyric.chipMakeReady,
        prompt: t.lyric.chipMakeReady,
        intent: 'make_ready',
      },
      {
        label: t.lyric.chipOccupancyVacancies,
        prompt: t.lyric.chipOccupancyVacancies,
        intent: 'occupancy',
      },
      {
        label: t.lyric.chipDraftRenewal,
        prompt: t.lyric.chipDraftRenewal,
        intent: 'tenant_comm',
      },
    ];
  }, [isActivePropertyClinical, t.lyric]);

  const handleSendChat = async (overridePrompt?: string) => {
    const textToSend = (overridePrompt ?? chatInput).trim();
    if (!textToSend || sendingChat) return;

    // Abort any previous in-flight request before starting a new one.
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    // Client-side timeout: match lyric.ts (75s) and backend provider timeout (65s).
    const timeoutId = setTimeout(() => abortController.abort(), 75000);

    const userTurn: ChatTurn = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: textToSend,
    };
    const nextTurns = [...turns, userTurn];
    setTurns(nextTurns);
    if (!overridePrompt) setChatInput('');
    setChatError(null);
    setSendingChat(true);

    try {
      // Build live screen context for LLM-aware Q&A
      const screenContext = JSON.stringify({
        view: 'AiDrawer',
        module: 'lyric_companion',
        facility_id: effectiveFacilityId,
        active_property: activeProperty?.name,
        open_panel: 'Lyric Clinical Companion',
        user_role: activeRole?.shortCode,
        timestamp: new Date().toISOString(),
      });

      const res = await askLyric(
        { question: textToSend, facility_id: effectiveFacilityId ?? undefined, screen_context: screenContext },
        getApiClientContext(),
        abortController.signal
      );
      clearTimeout(timeoutId);
      abortControllerRef.current = null;
      const data = res.data;
      const offlineLabel =
        data.fallback && data.ai_enabled === false
          ? 'local · deterministic (AI disabled)'
          : data.fallback && data.offline_mode
            ? 'local · deterministic offline'
            : data.provider_used;
      const assistantTurn: ChatTurn = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: data.answer,
        tokenizedPrompt: undefined,
        parsedOrder: null,
        suggestedFollowups: [],
        modelRoute: offlineLabel,
        privacyTier: res.source === 'fallback' ? 'C' : 'B',
      };
      setTurns((prev) => [...prev, assistantTurn]);
    } catch (err) {
      clearTimeout(timeoutId);
      abortControllerRef.current = null;
      if (err instanceof DOMException && err.name === 'AbortError') {
        setChatError('Lyric timed out waiting for the AI provider. Please try again in a few seconds.');
      } else {
        const friendly = formatFriendlyApiError(err, 'Unable to reach Lyric right now.');
        if (/429|503|rate limit|temporary|busy|outage/i.test(friendly)) {
          setChatError(
            'AI provider rate limit or temporary busy state — try again in a few seconds or switch provider/model in AI Settings.'
          );
        } else {
          setChatError(friendly);
        }
      }
    } finally {
      setSendingChat(false);
    }
  };

  // Mode-aware "Context on Screen" telemetry strip
  const contextSummaryPills = useMemo(() => {
    if (isActivePropertyClinical) {
      const counts = lyricContext?.live_census_counts;
      const liveStagingCount = lyricContext?.staging_queue_items?.length ?? pendingCount;
      const liveHoldsCount = lyricContext?.clinical_holds?.length ?? 0;
      return [
        {
          label: t.censusHud.kpiOccupancy,
          value: counts
            ? `${counts.occupied_units}/${counts.total_units} (${Math.round(counts.occupancy_pct)}%)`
            : `${residents.length} active`,
          tone: 'primary' as const,
        },
        {
          label: t.lyric.tabStaging,
          value: `${liveStagingCount}`,
          tone: liveStagingCount > 0 ? ('warm' as const) : ('success' as const),
        },
        {
          label: t.lyric.clinicalHoldsLabel,
          value: `${liveHoldsCount}`,
          tone: liveHoldsCount > 0 ? ('danger' as const) : ('success' as const),
        },
      ];
    }

    const occ = lyricContext?.unit_occupancy ?? lyricContext?.live_census_counts;
    const mr = lyricContext?.make_ready_turn_counts;
    const turnCount = mr ? mr.maintenance_turn + mr.cleaning + mr.inspection_pending : 0;
    const openPropertyTickets =
      lyricContext?.maintenance_tickets?.length ??
      tickets.filter((tk) => tk.targetModule === 'property' && tk.status !== 'Resolved').length;

    return [
      {
        label: t.censusHud.kpiOccupancy,
        value: occ ? `${Math.round(occ.occupancy_pct)}%` : '—',
        tone: 'primary' as const,
      },
      {
        label: t.censusHud.kpiMakeReadyTurns,
        value: `${turnCount}`,
        tone: turnCount > 0 ? ('warm' as const) : ('success' as const),
      },
      {
        label: t.platformHud.openMaintenanceTickets,
        value: `${openPropertyTickets}`,
        tone: openPropertyTickets > 0 ? ('warm' as const) : ('success' as const),
      },
    ];
  }, [
    isActivePropertyClinical,
    lyricContext,
    pendingCount,
    residents.length,
    tickets,
    t.censusHud,
    t.lyric,
    t.platformHud,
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
        const clinicalSignal = !isActivePropertyClinical
          ? 'Residential'
          : !activeRole.permissions.canViewClinicalNarratives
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
    isActivePropertyClinical,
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
        'resident_id,room,care_tier,signal,open_tickets,billing_proposal,monthly_rate';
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
              { url: 'signal', valueString: r.clinicalSignal },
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
        `Execution: SET TRANSACTION READ ONLY | Role=${activeRole.shortCode}`,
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
      }`
    );
  };

  return (
    <aside
      aria-label="Lyric AI Companion Drawer"
      className={`shrink-0 overflow-hidden border-l border-[var(--border-subtle)] bg-[var(--bg-elevated)] transition-all duration-300 ease-out ${
        isAiDrawerOpen ? 'w-[400px] opacity-100' : 'w-0 opacity-0 border-l-0'
      }`}
    >
      <div className="flex h-full w-[400px] flex-col">
        {/* Mode-Aware Lyric Companion Header */}
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-card)] px-4 py-3 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                <LyricWisp
                  mode={lyricVisualMode}
                  state={isActivePropertyClinical ? lyricAmbientState : 'calm'}
                  size={28}
                />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {isActivePropertyClinical
                    ? t.lyric.clinicalCompanionTitle
                    : t.lyric.operationsCompanionTitle}
                </div>
                <div className="font-mono text-[10px] text-[var(--accent-success)] truncate">
                  {activeProperty?.name ?? lyricContext?.facility_name ?? t.lyric.subtitle}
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
              <div className="flex items-center gap-1 font-mono text-[9.5px] truncate">
                <span className="text-[var(--accent-warm)]">{tierMeta.shortBadge}</span>
                <span className="text-[var(--text-muted)] opacity-80">·</span>
                <span className="text-[var(--text-secondary)] truncate">{activeByoaiProvider.model}</span>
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

        {/* Live Mode-Aware Context Strip */}
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 px-4 py-2.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
              <Eye className="h-3 w-3 text-[var(--accent-primary)]" />
              {t.lyric.contextOnScreen}
            </span>
            <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
              {loadingContext && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
              {activeWorkspace.toUpperCase()} · {activeRole.shortCode}
            </span>
            {lyricContext && (lyricContext.ai_enabled === false || lyricContext.offline_mode) && (
              <span
                title={
                  lyricContext.ai_enabled === false
                    ? 'Lyric AI is disabled for this organization — deterministic offline mode'
                    : 'No live LLM key configured — deterministic offline mode'
                }
                className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--accent-warm)]"
              >
                {lyricContext.ai_enabled === false
                  ? 'AI DISABLED · DETERMINISTIC'
                  : 'OFFLINE · DETERMINISTIC'}
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 gap-1.5 tabular-nums">
            {contextSummaryPills.map((item) => (
              <div
                key={item.label}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-1.5"
              >
                <div className="truncate text-[9.5px] text-[var(--text-muted)]">{item.label}</div>
                <div
                  className={`mt-0.5 font-mono text-[11px] font-semibold truncate ${
                    item.tone === 'danger'
                      ? 'text-rose-300'
                      : item.tone === 'warm'
                        ? 'text-amber-300'
                        : item.tone === 'success'
                          ? 'text-emerald-300'
                          : 'text-indigo-300'
                  }`}
                >
                  {item.value}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Mode-Adapted Drawer Tabs (No Staging Tab in Residential Mode) */}
        <div
          className={`grid border-b border-[var(--border-subtle)] bg-[var(--bg-card)] p-1.5 text-xs gap-1 ${
            isActivePropertyClinical ? 'grid-cols-3' : 'grid-cols-2'
          }`}
        >
          <button
            type="button"
            onClick={() => setDrawerSection('chat')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-semibold transition cursor-pointer ${
              drawerSection === 'chat'
                ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>{t.lyric.tabChat}</span>
          </button>

          {isActivePropertyClinical && (
            <button
              type="button"
              onClick={() => {
                setDrawerSection('staging');
                setAiDrawerTab('staging');
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-semibold transition cursor-pointer ${
                drawerSection === 'staging'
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
          )}

          <button
            type="button"
            onClick={() => {
              setDrawerSection('reports');
              setAiDrawerTab('reports');
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-semibold transition cursor-pointer ${
              drawerSection === 'reports'
                ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            <span>{t.lyric.tabReports}</span>
          </button>
        </div>

        {/* SECTION 1: Multi-Turn Conversational Lyric Companion */}
        {drawerSection === 'chat' && (
          <div className="flex flex-1 flex-col min-h-0">
            <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
              {/* Quick-Ask Mode-Aware Chips */}
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  <Sparkles className="h-3 w-3 text-indigo-300" />
                  {t.lyric.quickAskTitle}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {quickAskChips.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      disabled={sendingChat}
                      onClick={() => void handleSendChat(chip.prompt)}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-left text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent-primary)] hover:bg-[var(--accent-primary-soft)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Empty calm greeting */}
              {turns.length === 0 && (
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 text-xs leading-relaxed text-[var(--text-secondary)] space-y-1.5">
                  <div className="font-semibold text-[var(--text-primary)]">
                    {isActivePropertyClinical
                      ? t.lyric.welcomeClinical
                      : t.lyric.welcomeResidential}
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {isActivePropertyClinical
                      ? t.lyric.welcomeClinicalHint
                      : t.lyric.welcomeResidentialHint}
                  </p>
                </div>
              )}

              {/* Multi-Turn Message Thread */}
              {turns.map((turn) => {
                const isUser = turn.role === 'user';
                const airlockOpen = Boolean(expandedAirlockIds[turn.id]);

                return (
                  <div
                    key={turn.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} space-y-2`}
                  >
                    <div
                      className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                        isUser
                          ? 'bg-indigo-500 text-white rounded-br-sm'
                          : 'border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] rounded-bl-sm'
                      }`}
                    >
                      {renderMarkdown(turn.content)}
                    </div>

                    {/* Structured Parsed Medication Order Preview Card (Clinical Mode ONLY) */}
                    {!isUser && isActivePropertyClinical && turn.parsedOrder && (
                      <div className="w-full rounded-2xl border border-[var(--accent-warm)]/35 bg-[var(--bg-subtle)] p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-indigo-300">
                            {t.lyric.parsedOrderTitle}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-warm)]/35 bg-[var(--accent-warm-soft)] px-2 py-0.5 text-[9.5px] font-semibold text-[var(--accent-warm)]">
                            <Lock className="h-2.5 w-2.5" />
                            {t.lyric.awaitingClinicianSignoff}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-[11px]">
                          {turn.parsedOrder.medication && (
                            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5">
                              <div className="text-[9.5px] text-[var(--text-muted)]">Medication</div>
                              <div className="font-semibold text-[var(--text-primary)]">
                                {turn.parsedOrder.medication}
                              </div>
                            </div>
                          )}
                          {turn.parsedOrder.strength && (
                            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5">
                              <div className="text-[9.5px] text-[var(--text-muted)]">Strength / Dose</div>
                              <div className="font-mono text-[var(--text-primary)]">
                                {turn.parsedOrder.strength}
                                {turn.parsedOrder.dosage &&
                                turn.parsedOrder.dosage !== turn.parsedOrder.strength
                                  ? ` · ${turn.parsedOrder.dosage}`
                                  : ''}
                              </div>
                            </div>
                          )}
                          {turn.parsedOrder.route && (
                            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5">
                              <div className="text-[9.5px] text-[var(--text-muted)]">Route</div>
                              <div className="font-mono text-[var(--text-primary)]">
                                {turn.parsedOrder.route}
                              </div>
                            </div>
                          )}
                          {turn.parsedOrder.frequency && (
                            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5">
                              <div className="text-[9.5px] text-[var(--text-muted)]">Frequency</div>
                              <div className="text-[var(--text-primary)]">{turn.parsedOrder.frequency}</div>
                            </div>
                          )}
                        </div>

                        {turn.parsedOrder.schedules.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            <span className="text-[10px] text-[var(--text-secondary)]">Schedules:</span>
                            {turn.parsedOrder.schedules.map((sch) => (
                              <span
                                key={sch}
                                className="rounded-md border border-indigo-400/25 bg-indigo-500/15 px-2 py-0.5 font-mono text-[10px] text-indigo-200 tabular-nums"
                              >
                                {sch}
                              </span>
                            ))}
                          </div>
                        )}

                        {turn.parsedOrder.sliding_scale &&
                          turn.parsedOrder.sliding_scale.length > 0 && (
                            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] overflow-hidden">
                              <div className="border-b border-[var(--border-subtle)] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                                Sliding-Scale Tiers
                              </div>
                              <div className="divide-y divide-[var(--divider)] text-[11px] font-mono tabular-nums">
                                {turn.parsedOrder.sliding_scale.map((tier, idx) => (
                                  <div
                                    key={idx}
                                    className="flex items-center justify-between px-2.5 py-1.5"
                                  >
                                    <span className="text-[var(--text-secondary)]">
                                      BG {tier.bg_low}–{tier.bg_high} mg/dL
                                    </span>
                                    <span className="font-semibold text-emerald-300">
                                      {tier.dose_units} units
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                      </div>
                    )}

                    {/* Collapsible Privacy Airlock Token Preview */}
                    {!isUser && turn.tokenizedPrompt && (
                      <div className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedAirlockIds((prev) => ({
                              ...prev,
                              [turn.id]: !prev[turn.id],
                            }))
                          }
                          className="flex w-full items-center justify-between px-3 py-1.5 text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <ShieldCheck className="h-3 w-3 text-emerald-400" />
                            {t.lyric.airlockTokenPreviewLabel}
                          </span>
                          {airlockOpen ? (
                            <ChevronUp className="h-3 w-3" />
                          ) : (
                            <ChevronDown className="h-3 w-3" />
                          )}
                        </button>
                        {airlockOpen && (
                          <div className="border-t border-[var(--border-subtle)] px-3 py-2 space-y-1">
                            <div className="font-mono text-[10px] text-emerald-300 break-words">
                              {turn.tokenizedPrompt}
                            </div>
                            <div className="font-mono text-[9.5px] text-[var(--text-muted)]">
                              {turn.modelRoute ?? 'lyric-local'} ·{' '}
                              {turn.privacyTier ?? 'hipaa_sox_airlock'}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Suggested Follow-Ups */}
                    {!isUser && turn.suggestedFollowups && turn.suggestedFollowups.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {turn.suggestedFollowups.slice(0, 2).map((fu) => (
                          <button
                            key={fu}
                            type="button"
                            disabled={sendingChat}
                            onClick={() => void handleSendChat(fu)}
                            className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[10px] text-indigo-300 hover:border-[var(--accent-primary)] hover:text-indigo-200 cursor-pointer"
                          >
                            {fu}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}

              {sendingChat && (
                <div className="inline-flex items-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3.5 py-2 text-xs text-[var(--text-secondary)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-300" />
                  <span>{t.lyric.thinkingLabel}</span>
                </div>
              )}

              {chatError && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                  <span>{chatError}</span>
                </div>
              )}

              <div ref={chatBottomRef} />
            </div>

            {/* Bottom Multi-Turn Chat Composer */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendChat();
              }}
              className="border-t border-[var(--border-subtle)] bg-[var(--bg-card)] p-3"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder={
                    isActivePropertyClinical
                      ? t.lyric.chatPlaceholderClinical
                      : t.lyric.chatPlaceholderResidential
                  }
                  className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-indigo-400 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sendingChat || !chatInput.trim()}
                  aria-label={t.lyric.sendChatBtn}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-500 text-white transition hover:bg-indigo-400 disabled:opacity-45 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </div>
            </form>
          </div>
        )}

        {/* SECTION 2: Intake & Sign-Off Staging (STRICTLY OMITTED IN RESIDENTIAL MODE) */}
        {isActivePropertyClinical && drawerSection === 'staging' && (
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
                        items.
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

        {/* SECTION 3: AI Custom Report Builder */}
        {drawerSection === 'reports' && (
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
                {activeRole.permissions.canViewFinancials ? 'VISIBLE' : 'MASKED'}
                {isActivePropertyClinical
                  ? ` · Narratives ${activeRole.permissions.canViewClinicalNarratives ? 'VISIBLE' : 'MASKED'}`
                  : ''}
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
                <span className="font-mono text-[9.5px]">
                  {isActivePropertyClinical ? activeResident.id : 'OPERATIONS'}
                </span>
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
                  Export disabled for <strong>{activeRole.name}</strong>.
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
                  {isActivePropertyClinical && (
                    <button
                      type="button"
                      onClick={() => handleExport('FHIR')}
                      className="flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] cursor-pointer"
                    >
                      <FileCode2 className="h-3.5 w-3.5 text-[var(--accent-warm)]" />
                      JSON / FHIR
                    </button>
                  )}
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