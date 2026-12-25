import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  Bot,
  Check,
  Copy,
  KeyRound,
  Lock,
  Play,
  Plus,
  Power,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  compactAgentRun,
  createAgentGrant,
  createMcpClient,
  fetchAISettings,
  fetchMcpDiscoveryMetadata,
  formatFriendlyApiError,
  killSwitchAgent,
  listAgentRuns,
  listAgentRunTraces,
  listAgents,
  listMcpClients,
  listMcpInvocations,
  listSkillCertifications,
  mintMcpToken,
  patchMcpClient,
  resumeAgentRun,
  revokeAgentGrant,
  revokeMcpToken,
  updateAgent,
  type AgentGrantRead,
  type AgentIdentityRead,
  type AgentRunRead,
  type AgentTraceRead,
  type McpClientRead,
  type McpDiscoveryMetadata,
  type McpInvocationRead,
  type OrgAISettingsRead,
  type SkillCertificationRead,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../../features/auth/LiveAuthContext';

type GovernanceSubTab = 'agents' | 'runs' | 'mcp';

const TIER_LABELS: Record<number, { label: string; cls: string }> = {
  0: {
    label: 'Tier 0 · Observe',
    cls: 'border-slate-400/35 bg-slate-500/10 text-slate-200',
  },
  1: {
    label: 'Tier 1 · Stage Drafts',
    cls: 'border-indigo-400/35 bg-indigo-500/10 text-indigo-200',
  },
  2: {
    label: 'Tier 2 · Auto-Route',
    cls: 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200',
  },
};

const MCP_SCOPES = [
  'symphony:pulse:read',
  'symphony:radar:read',
  'symphony:chart:read',
  'symphony:draft:stage',
];

function decisionBadgeCls(decision: string): string {
  const d = decision.toLowerCase();
  if (d === 'allowed') return 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200';
  if (d === 'denied_kill_switch' || d === 'denied_hard_block') {
    return 'border-rose-400/45 bg-rose-500/15 text-rose-200';
  }
  return 'border-amber-400/40 bg-amber-500/15 text-amber-200';
}

export const AgenticGovernanceTab: React.FC = () => {
  const { activeProperty, activePropertyId, getApiClientContext, pushToast } = useSymphony();
  const { profile } = useLiveAuth();
  const resolvedFacilityId =
    activePropertyId && activePropertyId !== 'all' ? activePropertyId : activeProperty?.id ?? '';

  const [subTab, setSubTab] = useState<GovernanceSubTab>('agents');
  const [settings, setSettings] = useState<OrgAISettingsRead | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sub-tab 1: Agents & Grants
  const [agents, setAgents] = useState<AgentIdentityRead[]>([]);
  const [killTarget, setKillTarget] = useState<AgentIdentityRead | null>(null);
  const [killReason, setKillReason] = useState('');
  const [killBusy, setKillBusy] = useState(false);
  const [issuedGrants, setIssuedGrants] = useState<AgentGrantRead[]>([]);
  const [grantAgentId, setGrantAgentId] = useState('');
  const [grantScope, setGrantScope] = useState('radar_surveillance_sweep');
  const [grantActions, setGrantActions] = useState('read_pulse,stage_hypothesis');
  const [grantHours, setGrantHours] = useState(4);
  const [grantBusy, setGrantBusy] = useState(false);

  // Sub-tab 2: Runs, Traces & Certifications
  const [runs, setRuns] = useState<AgentRunRead[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [traces, setTraces] = useState<AgentTraceRead[]>([]);
  const [tracesLoading, setTracesLoading] = useState(false);
  const [certifications, setCertifications] = useState<SkillCertificationRead[]>([]);
  const [runActionBusy, setRunActionBusy] = useState<string | null>(null);

  // Sub-tab 3: Symphony MCP 2026-07-28 Console
  const [discovery, setDiscovery] = useState<McpDiscoveryMetadata | null>(null);
  const [mcpClients, setMcpClients] = useState<McpClientRead[]>([]);
  const [mcpInvocations, setMcpInvocations] = useState<McpInvocationRead[]>([]);
  const [newClientUrl, setNewClientUrl] = useState('');
  const [newClientName, setNewClientName] = useState('');
  const [newClientAgentId, setNewClientAgentId] = useState('');
  const [newClientScopes, setNewClientScopes] = useState<string[]>([
    'symphony:pulse:read',
    'symphony:radar:read',
  ]);
  const [creatingClient, setCreatingClient] = useState(false);
  const [mintedTokens, setMintedTokens] = useState<
    Array<{ id: string; clientName: string; scopes: string[]; expiresAt?: string; revoked?: boolean }>
  >([]);
  const [oneTimeTokenModal, setOneTimeTokenModal] = useState<{
    tokenId: string;
    rawToken: string;
    scopes: string[];
    expiresAt?: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    const ctx = getApiClientContext();
    try {
      const [agentList, runList, certList, disc, clients, invs, settingsRes] =
        await Promise.all([
          listAgents(ctx).catch(() => []),
          listAgentRuns(ctx).catch(() => []),
          listSkillCertifications(ctx).catch(() => []),
          fetchMcpDiscoveryMetadata(ctx).catch(() => null),
          listMcpClients(ctx).catch(() => []),
          listMcpInvocations(ctx).catch(() => []),
          fetchAISettings(ctx, resolvedFacilityId || undefined).catch(() => null),
        ]);
      setAgents(agentList);
      if (agentList.length > 0 && !grantAgentId) {
        setGrantAgentId(agentList[0].id);
        setNewClientAgentId(agentList[0].id);
      }
      setRuns(runList);
      setCertifications(certList);
      setDiscovery(disc);
      setMcpClients(clients);
      setMcpInvocations(invs);
      if (settingsRes?.data) setSettings(settingsRes.data);
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to load Agentic Governance data.'));
    } finally {
      setLoading(false);
    }
  }, [getApiClientContext, grantAgentId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (subTab === 'mcp' && !settings?.enable_mcp_console) {
      setSubTab('agents');
    }
  }, [subTab, settings?.enable_mcp_console]);

  const handleSelectRun = async (runId: string) => {
    setSelectedRunId(runId);
    setTracesLoading(true);
    try {
      const t = await listAgentRunTraces(runId, getApiClientContext());
      setTraces(t);
    } catch (err) {
      setTraces([]);
      pushToast({
        title: 'Unable to load run traces',
        detail: formatFriendlyApiError(err, 'Trace query failed.'),
        tone: 'coral',
      });
    } finally {
      setTracesLoading(false);
    }
  };

  const handleKillSwitchSubmit = async () => {
    if (!killTarget || !killReason.trim()) return;
    setKillBusy(true);
    try {
      await killSwitchAgent(killTarget.id, killReason.trim(), getApiClientContext());
      pushToast({
        title: `Kill-Switch engaged · ${killTarget.agent_key}`,
        detail: killReason.trim(),
        tone: 'coral',
      });
      setKillTarget(null);
      setKillReason('');
      await loadAll();
    } catch (err) {
      pushToast({
        title: 'Kill-Switch failed',
        detail: formatFriendlyApiError(err, 'Could not kill-switch agent.'),
        tone: 'coral',
      });
    } finally {
      setKillBusy(false);
    }
  };

  const handleReactivateAgent = async (agent: AgentIdentityRead) => {
    try {
      await updateAgent(
        agent.id,
        { is_active: true, kill_switch_reason: '' },
        getApiClientContext()
      );
      pushToast({
        title: `Agent reactivated · ${agent.agent_key}`,
        detail: 'Agent returned to active governed status.',
        tone: 'matcha',
      });
      await loadAll();
    } catch (err) {
      pushToast({
        title: 'Reactivation failed',
        detail: formatFriendlyApiError(err, 'Unable to reactivate agent.'),
        tone: 'coral',
      });
    }
  };

  const handleIssueGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grantAgentId || !resolvedFacilityId || !profile?.id) {
      pushToast({
        title: 'Facility & agent required',
        detail: 'Select an active community (FAC ID) and agent to issue a task grant.',
        tone: 'amber',
      });
      return;
    }
    setGrantBusy(true);
    try {
      const expiresAt = new Date(Date.now() + Math.max(1, grantHours) * 3600_000).toISOString();
      const created = await createAgentGrant(
        {
          agent_identity_id: grantAgentId,
          facility_id: resolvedFacilityId,
          delegating_user_id: profile.id,
          task_scope: grantScope.trim() || 'clinical_staging_task',
          allowed_actions: grantActions
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          denied_actions: ['sign_mar', 'administer_med', 'finalize_narcotic_count'],
          max_tier_allowed: 1,
          expires_at: expiresAt,
        },
        getApiClientContext()
      );
      setIssuedGrants((prev) => [created, ...prev]);
      pushToast({
        title: 'Task-scoped grant issued',
        detail: `Expires in ${grantHours}h · ${created.task_scope}`,
        tone: 'matcha',
      });
    } catch (err) {
      pushToast({
        title: 'Unable to issue grant',
        detail: formatFriendlyApiError(err, 'Grant creation failed.'),
        tone: 'coral',
      });
    } finally {
      setGrantBusy(false);
    }
  };

  const handleRevokeGrant = async (grantId: string) => {
    try {
      const res = await revokeAgentGrant(grantId, getApiClientContext());
      setIssuedGrants((prev) =>
        prev.map((g) => (g.id === grantId ? { ...g, revoked_at: res.revoked_at } : g))
      );
      pushToast({ title: 'Grant revoked', detail: `Grant ${grantId.slice(0, 8)} revoked.`, tone: 'matcha' });
    } catch (err) {
      pushToast({
        title: 'Unable to revoke grant',
        detail: formatFriendlyApiError(err, 'Revocation failed.'),
        tone: 'coral',
      });
    }
  };

  const handleCompactRun = async (run: AgentRunRead) => {
    setRunActionBusy(run.id);
    try {
      await compactAgentRun(
        run.id,
        {
          from_step_index: 0,
          to_step_index: Math.max(1, traces.length - 1),
          compacted_summary: `Compacted ${traces.length} steps for ${run.workflow_type} via Governance Console.`,
          original_token_estimate: traces.length * 420,
          compacted_token_estimate: 180,
        },
        getApiClientContext()
      );
      pushToast({ title: 'Context compacted', detail: `Run ${run.id.slice(0, 8)} compacted.`, tone: 'matcha' });
      await loadAll();
    } catch (err) {
      pushToast({
        title: 'Compact failed',
        detail: formatFriendlyApiError(err, 'Could not compact run.'),
        tone: 'coral',
      });
    } finally {
      setRunActionBusy(null);
    }
  };

  const handleResumeRun = async (run: AgentRunRead) => {
    setRunActionBusy(run.id);
    try {
      await resumeAgentRun(run.id, getApiClientContext());
      pushToast({
        title: 'Checkpoint resumed',
        detail: `Resumed run ${run.id.slice(0, 8)} from latest checkpoint.`,
        tone: 'matcha',
      });
      await loadAll();
    } catch (err) {
      pushToast({
        title: 'Resume failed',
        detail: formatFriendlyApiError(err, 'Could not resume checkpoint.'),
        tone: 'coral',
      });
    } finally {
      setRunActionBusy(null);
    }
  };

  const handleRegisterMcpClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newClientUrl.trim()) return;
    setCreatingClient(true);
    try {
      await createMcpClient(
        {
          client_id_url: newClientUrl.trim(),
          client_name: newClientName.trim() || undefined,
          bound_agent_identity_id: newClientAgentId || null,
          allowed_scopes: newClientScopes,
          is_active: true,
        },
        getApiClientContext()
      );
      setNewClientUrl('');
      setNewClientName('');
      pushToast({ title: 'MCP client registered', detail: 'CIMD client saved.', tone: 'matcha' });
      await loadAll();
    } catch (err) {
      pushToast({
        title: 'MCP client registration failed',
        detail: formatFriendlyApiError(err, 'Could not register client.'),
        tone: 'coral',
      });
    } finally {
      setCreatingClient(false);
    }
  };

  const handleToggleMcpClient = async (client: McpClientRead) => {
    try {
      await patchMcpClient(client.id, { is_active: !client.is_active }, getApiClientContext());
      await loadAll();
    } catch (err) {
      pushToast({
        title: 'Update failed',
        detail: formatFriendlyApiError(err, 'Could not toggle MCP client.'),
        tone: 'coral',
      });
    }
  };

  const handleMintToken = async (client: McpClientRead) => {
    const agentId = client.bound_agent_identity_id || agents[0]?.id;
    if (!agentId) {
      pushToast({
        title: 'Bind an agent first',
        detail: 'MCP tokens must be bound to a registered agent identity.',
        tone: 'amber',
      });
      return;
    }
    try {
      const res = await mintMcpToken(
        {
          client_registration_id: client.id,
          agent_identity_id: agentId,
          delegating_user_id: profile?.id,
          scopes: client.allowed_scopes.length > 0 ? client.allowed_scopes : ['symphony:pulse:read'],
        },
        getApiClientContext()
      );
      const tokenId = String(res.token_id ?? res.id ?? '');
      const rawToken = String(res.access_token ?? res.token ?? '');
      if (rawToken) {
        setOneTimeTokenModal({
          tokenId,
          rawToken,
          scopes: (res.scopes as string[] | undefined) ?? client.allowed_scopes,
          expiresAt: res.expires_at,
        });
      }
      if (tokenId) {
        setMintedTokens((prev) => [
          {
            id: tokenId,
            clientName: client.client_name || client.client_id_url,
            scopes: (res.scopes as string[] | undefined) ?? client.allowed_scopes,
            expiresAt: res.expires_at,
          },
          ...prev,
        ]);
      }
    } catch (err) {
      pushToast({
        title: 'Token mint failed',
        detail: formatFriendlyApiError(err, 'Unable to mint MCP token.'),
        tone: 'coral',
      });
    }
  };

  const handleRevokeMcpToken = async (tokenId: string) => {
    try {
      await revokeMcpToken(tokenId, getApiClientContext());
      setMintedTokens((prev) =>
        prev.map((t) => (t.id === tokenId ? { ...t, revoked: true } : t))
      );
      pushToast({ title: 'MCP token revoked', detail: `Token ${tokenId.slice(0, 8)} invalidated.`, tone: 'matcha' });
    } catch (err) {
      pushToast({
        title: 'Revoke failed',
        detail: formatFriendlyApiError(err, 'Unable to revoke MCP token.'),
        tone: 'coral',
      });
    }
  };

  const copyText = (val: string, key: string) => {
    void navigator.clipboard?.writeText(val);
    setCopiedId(key);
    window.setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1800);
  };

  return (
    <div className="space-y-5">
      {/* Header & Sub-tab Bar */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider text-indigo-300">
              <Bot className="h-3.5 w-3.5" />
              core_ai · Symphony Agentic Core &amp; MCP 2026-07-28
            </div>
            <h2 className="mt-0.5 font-serif text-2xl text-[var(--text-primary)]">
              Agentic Governance Console
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              Govern registered AI agents, instant kill-switches, short-lived task grants, trace
              audits, skill certifications, and stateless OAuth 2.1 MCP clients.
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5 border-t border-[var(--border-subtle)] pt-3 text-xs">
          {(
            [
              { id: 'agents', label: `Agent Swarm & Kill-Switches (${agents.length})`, icon: Bot },
              {
                id: 'runs',
                label: `Trace Audit & Certifications (${runs.length})`,
                icon: Activity,
              },
              {
                id: 'mcp',
                label: `Symphony MCP 2026-07-28 (${mcpClients.length})`,
                icon: Server,
              },
            ] as const
          )
            .filter((tab) => tab.id !== 'mcp' || Boolean(settings?.enable_mcp_console))
            .map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                style={active ? { backgroundColor: 'var(--accent-primary)', color: '#fff' } : undefined}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 font-semibold transition cursor-pointer ${
                  active
                    ? ''
                    : 'border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* SUB-TAB 1: Agent Swarm & Kill-Switches */}
      {subTab === 'agents' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {agents.map((agent) => {
              const tier = TIER_LABELS[agent.certification_tier] ?? TIER_LABELS[0];
              return (
                <div
                  key={agent.id}
                  className={`rounded-2xl border p-4 space-y-3 ${
                    agent.is_active
                      ? 'border-[var(--border-subtle)] bg-[var(--bg-card)]'
                      : 'border-rose-500/40 bg-rose-500/[0.06]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                          {agent.display_name}
                        </h3>
                        <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                          {agent.agent_key}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${tier.cls}`}>
                          {tier.label}
                        </span>
                        <span className="rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                          {agent.role_domain}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                            agent.is_active
                              ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                              : 'border-rose-400/45 bg-rose-500/15 text-rose-200'
                          }`}
                        >
                          {agent.is_active ? 'ACTIVE' : 'KILLED'}
                        </span>
                      </div>
                    </div>

                    {agent.is_active ? (
                      <button
                        type="button"
                        onClick={() => {
                          setKillTarget(agent);
                          setKillReason('');
                        }}
                        className="inline-flex items-center gap-1 rounded-xl border border-rose-400/40 bg-rose-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25 cursor-pointer shrink-0"
                      >
                        <Power className="h-3.5 w-3.5" />
                        Kill-Switch
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleReactivateAgent(agent)}
                        className="inline-flex items-center gap-1 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer shrink-0"
                      >
                        <Play className="h-3.5 w-3.5" />
                        Reactivate
                      </button>
                    )}
                  </div>

                  {!agent.is_active && agent.kill_switch_reason && (
                    <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
                      <span className="font-semibold">Kill-Switch Reason:</span>{' '}
                      {agent.kill_switch_reason}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Allowed Tools
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {(agent.allowed_tools ?? []).length === 0 ? (
                        <span className="text-[11px] text-[var(--text-muted)]">Read-only observe</span>
                      ) : (
                        agent.allowed_tools.map((tool) => (
                          <span
                            key={tool}
                            className="rounded-md border border-indigo-400/25 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] text-indigo-200"
                          >
                            {tool}
                          </span>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                    <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-rose-300/90">
                      <Lock className="h-3 w-3" />
                      Permanently Hard-Denied Actions (Non-Overridable)
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {(agent.hard_denied_actions ?? []).map((act) => (
                        <span
                          key={act}
                          className="rounded-md border border-rose-400/30 bg-rose-500/10 px-2 py-0.5 font-mono text-[10px] text-rose-200"
                        >
                          {act}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
            {agents.length === 0 && !loading && (
              <div className="col-span-full rounded-2xl border border-dashed border-[var(--border-subtle)] p-8 text-center text-xs text-[var(--text-muted)]">
                No agents registered for this organization yet.
              </div>
            )}
          </div>

          {/* Task-Scoped Grants */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-indigo-400" />
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Issue Short-Lived Task-Scoped Grant
              </h3>
            </div>
            <form onSubmit={handleIssueGrant} className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div>
                <label className="block text-[10.5px] font-semibold text-[var(--text-secondary)] mb-1">
                  Agent
                </label>
                <select
                  value={grantAgentId}
                  onChange={(e) => setGrantAgentId(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
                >
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.display_name} ({a.agent_key})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10.5px] font-semibold text-[var(--text-secondary)] mb-1">
                  Task Scope
                </label>
                <input
                  type="text"
                  value={grantScope}
                  onChange={(e) => setGrantScope(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block text-[10.5px] font-semibold text-[var(--text-secondary)] mb-1">
                  Allowed Actions (CSV)
                </label>
                <input
                  type="text"
                  value={grantActions}
                  onChange={(e) => setGrantActions(e.target.value)}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                />
              </div>
              <div className="flex items-end gap-2">
                <div className="w-20">
                  <label className="block text-[10.5px] font-semibold text-[var(--text-secondary)] mb-1">
                    TTL (hrs)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={72}
                    value={grantHours}
                    onChange={(e) => setGrantHours(Number(e.target.value) || 4)}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={grantBusy || !grantAgentId}
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  className="flex-1 inline-flex items-center justify-center gap-1 rounded-xl px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Issue Grant
                </button>
              </div>
            </form>

            {issuedGrants.length > 0 && (
              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Session Grants
                </div>
                {issuedGrants.map((g) => (
                  <div
                    key={g.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="font-mono text-[11px] text-[var(--text-primary)]">
                        {g.task_scope} ·{' '}
                        <span className="text-[var(--text-muted)]">{g.id.slice(0, 8)}</span>
                      </div>
                      <div className="text-[10.5px] text-[var(--text-secondary)]">
                        Expires {new Date(g.expires_at).toLocaleString()} · Actions:{' '}
                        {g.allowed_actions.join(', ')}
                      </div>
                    </div>
                    {g.revoked_at ? (
                      <span className="rounded-full border border-rose-400/35 bg-rose-500/10 px-2.5 py-0.5 font-mono text-[10px] text-rose-200">
                        REVOKED
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleRevokeGrant(g.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-400/35 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/20 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                        Revoke
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* SUB-TAB 2: Trace Audit & Skill Certifications */}
      {subTab === 'runs' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Recent Agent Runs */}
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-3">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Recent Agent Runs ({runs.length})
              </h3>
              {runs.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-6 text-center text-xs text-[var(--text-muted)]">
                  No agent runs recorded yet.
                </div>
              ) : (
                <div className="space-y-2 max-h-[420px] overflow-y-auto">
                  {runs.map((run) => {
                    const selected = selectedRunId === run.id;
                    return (
                      <div
                        key={run.id}
                        onClick={() => void handleSelectRun(run.id)}
                        className={`rounded-xl border p-3 text-xs transition cursor-pointer ${
                          selected
                            ? 'border-indigo-400/60 bg-indigo-500/10'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 hover:border-white/20'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--text-primary)]">
                            {run.workflow_type}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span className="rounded-full border border-indigo-400/35 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] text-indigo-200">
                              {run.routing_tier}
                            </span>
                            <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                              {run.status}
                            </span>
                          </div>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
                          <span className="font-mono">
                            Score: {run.complexity_score != null ? run.complexity_score.toFixed(2) : '—'} ·{' '}
                            {new Date(run.created_at).toLocaleString()}
                          </span>
                          <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              disabled={runActionBusy === run.id}
                              onClick={() => void handleCompactRun(run)}
                              className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:text-white cursor-pointer"
                            >
                              Compact Context
                            </button>
                            <button
                              type="button"
                              disabled={runActionBusy === run.id}
                              onClick={() => void handleResumeRun(run)}
                              className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/20 cursor-pointer"
                            >
                              Resume Checkpoint
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Step-by-Step Trace Inspector */}
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-3">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Step-by-Step Trace Audit
              </h3>
              {!selectedRunId ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-6 text-center text-xs text-[var(--text-muted)]">
                  Select an agent run on the left to inspect its immutable execution traces.
                </div>
              ) : tracesLoading ? (
                <div className="p-6 text-center text-xs text-[var(--text-muted)]">
                  Loading traces…
                </div>
              ) : traces.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-6 text-center text-xs text-[var(--text-muted)]">
                  No trace steps recorded for this run.
                </div>
              ) : (
                <div className="space-y-2 max-h-[420px] overflow-y-auto">
                  {traces.map((tr) => (
                    <div
                      key={tr.id}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-semibold text-[var(--text-primary)]">
                          #{tr.step_index} · {tr.step_type}
                          {tr.tool_name ? ` (${tr.tool_name})` : ''}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[9.5px] ${
                            tr.validation_passed
                              ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                              : 'border-rose-400/40 bg-rose-500/10 text-rose-300'
                          }`}
                        >
                          {tr.validation_passed ? 'VALIDATED' : 'FLAGGED'}
                        </span>
                      </div>
                      <div className="font-mono text-[10px] text-[var(--text-muted)]">
                        {tr.model_id || 'deterministic'} · {tr.latency_ms ?? 0}ms · hash:{' '}
                        {tr.output_hash?.slice(0, 12) ?? '—'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Verifiable SHA-256 Skill Certifications */}
          {Boolean(settings?.enable_skill_certifications) && (
            <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Award className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Verifiable Skill Certifications (SHA-256)
              </h3>
            </div>
            {certifications.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-xs text-[var(--text-muted)]">
                No skill certifications recorded yet. Nurse verdicts and trace grades automatically
                populate certification gates.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
                    <tr>
                      <th className="px-3 py-2">Skill</th>
                      <th className="px-3 py-2">SHA-256 Digest</th>
                      <th className="px-3 py-2 text-right">Graded Runs</th>
                      <th className="px-3 py-2 text-right">Pass Rate</th>
                      <th className="px-3 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {certifications.map((c) => (
                      <tr key={c.id}>
                        <td className="px-3 py-2 font-mono text-[11px] text-[var(--text-primary)]">
                          {c.skill_key}
                        </td>
                        <td className="px-3 py-2 font-mono text-[10.5px] text-[var(--text-muted)]">
                          {(c.artifact_sha256 || c.content_sha256 || '—').slice(0, 16)}…
                        </td>
                        <td className="px-3 py-2 text-right font-mono">{c.graded_runs_count ?? 0}</td>
                        <td className="px-3 py-2 text-right font-mono text-emerald-300">
                          {typeof c.pass_rate === 'number'
                            ? `${Math.round(c.pass_rate * 100)}%`
                            : '—'}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                              c.regression_blocked
                                ? 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                                : 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                            }`}
                          >
                            {c.regression_blocked ? 'REGRESSION BLOCKED' : c.status || 'CERTIFIED'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          )}
        </div>
      )}

      {/* SUB-TAB 3: Symphony MCP 2026-07-28 Console */}
      {subTab === 'mcp' &&
        Boolean(settings?.enable_mcp_console) && (
        <div className="space-y-5">
          {/* RFC 9728 Discovery Card */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-indigo-400" />
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  RFC 9728 Protected Resource Metadata · MCP 2026-07-28
                </h3>
              </div>
              <button
                type="button"
                onClick={() =>
                  copyText(
                    String(discovery?.resource ?? `${window.location.origin}/mcp`),
                    'mcp-url'
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {copiedId === 'mcp-url' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                Copy MCP Endpoint
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Stateless Streamable HTTP Endpoint
                </div>
                <div className="mt-1 font-mono text-xs text-[var(--text-primary)] break-all">
                  {String(discovery?.resource ?? `${window.location.origin}/mcp`)}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  Supported Scopes
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {(discovery?.scopes_supported ?? MCP_SCOPES).map((sc) => (
                    <span
                      key={sc}
                      className="rounded-md border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] text-indigo-200"
                    >
                      {sc}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* Register CIMD Client */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              CIMD Client Registrations &amp; Resource-Bound Tokens
            </h3>
            <form onSubmit={handleRegisterMcpClient} className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <input
                type="url"
                required
                value={newClientUrl}
                onChange={(e) => setNewClientUrl(e.target.value)}
                placeholder="https://client.example.org/mcp-metadata.json"
                className="sm:col-span-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
              />
              <input
                type="text"
                value={newClientName}
                onChange={(e) => setNewClientName(e.target.value)}
                placeholder="Client Name (optional)"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
              <select
                value={newClientAgentId}
                onChange={(e) => setNewClientAgentId(e.target.value)}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                <option value="">Bind Agent Identity…</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.agent_key}
                  </option>
                ))}
              </select>
              <div className="sm:col-span-3 flex flex-wrap items-center gap-3 text-[11px]">
                {MCP_SCOPES.map((sc) => {
                  const checked = newClientScopes.includes(sc);
                  return (
                    <label key={sc} className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setNewClientScopes((prev) =>
                            e.target.checked ? [...prev, sc] : prev.filter((x) => x !== sc)
                          )
                        }
                        className="h-3.5 w-3.5 accent-indigo-500"
                      />
                      <span className="font-mono">{sc}</span>
                    </label>
                  );
                })}
              </div>
              <button
                type="submit"
                disabled={creatingClient}
                style={{ backgroundColor: 'var(--accent-primary)' }}
                className="inline-flex items-center justify-center gap-1 rounded-xl px-3 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Register Client
              </button>
            </form>

            <div className="space-y-2">
              {mcpClients.map((client) => (
                <div
                  key={client.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold text-[var(--text-primary)]">
                      {client.client_name || 'Registered MCP Client'}{' '}
                      <span
                        className={`ml-1 rounded-full border px-2 py-0.5 font-mono text-[9.5px] ${
                          client.is_active
                            ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                            : 'border-rose-400/35 bg-rose-500/10 text-rose-300'
                        }`}
                      >
                        {client.is_active ? 'ACTIVE' : 'DISABLED'}
                      </span>
                    </div>
                    <div className="font-mono text-[10.5px] text-[var(--text-muted)] break-all">
                      {client.client_id_url}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!client.is_active}
                      onClick={() => void handleMintToken(client)}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-semibold text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-45 cursor-pointer"
                    >
                      <KeyRound className="h-3 w-3" />
                      Mint Token
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleMcpClient(client)}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      {client.is_active ? 'Disable' : 'Enable'}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {mintedTokens.length > 0 && (
              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Minted Tokens (Raw Secret Never Stored)
                </div>
                {mintedTokens.map((t) => (
                  <div
                    key={t.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-semibold text-[var(--text-primary)]">{t.clientName}</span>{' '}
                      <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                        {t.id.slice(0, 8)} · {t.scopes.join(', ')}
                      </span>
                    </div>
                    {t.revoked ? (
                      <span className="rounded-full border border-rose-400/35 bg-rose-500/10 px-2 py-0.5 font-mono text-[10px] text-rose-200">
                        REVOKED
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleRevokeMcpToken(t.id)}
                        className="rounded-lg border border-rose-400/35 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/20 cursor-pointer"
                      >
                        Revoke Token
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* MCP Runtime Provenance Log */}
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                MCP Runtime Provenance Log ({mcpInvocations.length})
              </h3>
            </div>
            {mcpInvocations.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-xs text-[var(--text-muted)]">
                No MCP tool invocations recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
                    <tr>
                      <th className="px-3 py-2">Timestamp</th>
                      <th className="px-3 py-2">Method / Tool</th>
                      <th className="px-3 py-2">Scope</th>
                      <th className="px-3 py-2">Decision</th>
                      <th className="px-3 py-2 text-right">Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {mcpInvocations.slice(0, 25).map((inv) => (
                      <tr key={inv.id}>
                        <td className="px-3 py-2 font-mono text-[10.5px] text-[var(--text-secondary)] whitespace-nowrap">
                          {new Date(inv.created_at).toLocaleString()}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-[var(--text-primary)]">
                          {inv.tool_name || inv.rpc_method || '—'}
                        </td>
                        <td className="px-3 py-2 font-mono text-[10.5px] text-[var(--text-muted)]">
                          {inv.required_scope || '—'}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${decisionBadgeCls(
                              inv.decision
                            )}`}
                          >
                            {inv.decision}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-[10.5px] text-[var(--text-secondary)]">
                          {inv.latency_ms != null ? `${inv.latency_ms}ms` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Kill-Switch Confirmation Modal */}
      {killTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-rose-300">
                <ShieldAlert className="h-5 w-5" />
                <h3 className="text-sm font-semibold">
                  Engage Agent Kill-Switch · {killTarget.agent_key}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setKillTarget(null)}
                className="text-[var(--text-muted)] hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Immediately halts all autonomous runs, MCP tool invocations, and shared-canvas
              handoffs for <span className="font-semibold text-white">{killTarget.display_name}</span>.
              Logged permanently to <span className="font-mono">core_audit.ledger</span>.
            </p>
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                Mandatory Kill-Switch Reason
              </label>
              <textarea
                rows={3}
                value={killReason}
                onChange={(e) => setKillReason(e.target.value)}
                placeholder="Describe why this agent is being halted…"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-rose-400 focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setKillTarget(null)}
                className="rounded-xl border border-white/10 px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={killBusy || !killReason.trim()}
                onClick={() => void handleKillSwitchSubmit()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer"
              >
                <Power className="h-3.5 w-3.5" />
                {killBusy ? 'Halting…' : 'Confirm Kill-Switch'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* One-Time MCP Access Token Copy Modal */}
      {oneTimeTokenModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl border border-[var(--accent-primary)]/40 bg-[var(--bg-card)] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-indigo-300">
                <KeyRound className="h-5 w-5" />
                <h3 className="text-sm font-semibold">
                  One-Time Resource-Bound MCP Access Token
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setOneTimeTokenModal(null)}
                className="text-[var(--text-muted)] hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 p-3 text-xs text-amber-200">
              Copy this bearer token now. It is displayed ONCE and will never be shown again or
              stored in frontend state.
            </div>
            <div className="rounded-xl border border-white/15 bg-[var(--bg-input)] p-3 font-mono text-[11px] text-emerald-300 break-all">
              {oneTimeTokenModal.rawToken}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--text-muted)]">
                Scopes: {oneTimeTokenModal.scopes.join(', ')}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => copyText(oneTimeTokenModal.rawToken, 'raw-token')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer"
                >
                  {copiedId === 'raw-token' ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedId === 'raw-token' ? 'Copied' : 'Copy Token'}
                </button>
                <button
                  type="button"
                  onClick={() => setOneTimeTokenModal(null)}
                  className="rounded-xl border border-white/10 px-3.5 py-2 text-xs font-medium text-white cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
