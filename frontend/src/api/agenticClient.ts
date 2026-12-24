// frontend/src/api/agenticClient.ts
// Symphony (care-platform) — Typed API clients for:
//   1. /api/v1/agentic       (Migration 045: Agent Swarm, Runs, Traces, Certifications, Radar, Privacy Shield)
//   2. /api/v1/mcp           (Migration 046: Stateless Symphony MCP 2026-07-28 + RFC 9728 discovery)
//   3. /api/v1/pairing       (Migration 046: Shared-Canvas AI Pairing co-editing)

import { SymphonyApiError, type ApiClientContext } from './regulatoryClient';

const DEFAULT_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';

async function parseErrorDetail(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: string | Array<{ msg?: string }> };
    if (typeof body.detail === 'string') return body.detail;
    if (Array.isArray(body.detail) && body.detail[0]?.msg) {
      return body.detail.map((d) => d.msg).filter(Boolean).join('; ');
    }
  } catch {
    // ignore non-JSON body
  }
  return `HTTP ${res.status} ${res.statusText}`;
}

async function requestJson<T>(
  path: string,
  init: RequestInit,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<T> {
  const base = ctx?.baseUrl ?? DEFAULT_BASE_URL;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    ...(ctx?.authToken ? { Authorization: `Bearer ${ctx.authToken}` } : {}),
  };

  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
    });
  } catch (err) {
    throw new SymphonyApiError(
      0,
      err instanceof Error ? err.message : 'Backend API unreachable.',
      'NETWORK'
    );
  }

  if (!res.ok) {
    const detail = await parseErrorDetail(res);
    throw new SymphonyApiError(res.status, detail);
  }

  return (await res.json()) as T;
}

// ============================================================================
// 1. Agentic Core — Agents, Grants, Runs, Traces, Certifications, Radar
// ============================================================================

export interface AgentIdentityRead {
  id: string;
  org_id: string;
  facility_id?: string | null;
  agent_key: string;
  display_name: string;
  role_domain: string;
  allowed_tools: string[];
  hard_denied_actions: string[];
  certification_tier: number; // 0 = Observe, 1 = Stage Drafts, 2 = Auto-Route
  owner_user_id?: string | null;
  is_active: boolean;
  kill_switch_reason?: string | null;
  killed_at?: string | null;
  killed_by_user_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface AgentUpdatePayload {
  display_name?: string;
  role_domain?: string;
  facility_id?: string | null;
  allowed_tools?: string[];
  certification_tier?: number;
  is_active?: boolean;
  kill_switch_reason?: string | null;
}

export interface KillSwitchRead {
  id: string;
  agent_key: string;
  is_active: boolean;
  killed_at?: string | null;
  kill_switch_reason?: string | null;
}

export interface AgentGrantCreate {
  agent_identity_id: string;
  facility_id: string;
  delegating_user_id: string;
  task_scope: string;
  allowed_actions: string[];
  denied_actions?: string[];
  max_tier_allowed?: number | null;
  expires_at: string;
}

export interface AgentGrantRead {
  id: string;
  org_id: string;
  facility_id: string;
  agent_identity_id: string;
  delegating_user_id: string;
  task_scope: string;
  allowed_actions: string[];
  denied_actions: string[];
  max_tier_allowed?: number | null;
  expires_at: string;
  revoked_at?: string | null;
  revoked_by_user_id?: string | null;
  created_at: string;
}

export interface AgentRunRead {
  id: string;
  org_id: string;
  facility_id?: string | null;
  agent_identity_id: string;
  delegating_user_id: string;
  workflow_type: string;
  routing_tier: string;
  complexity_score?: number | null;
  status: string;
  input_summary: Record<string, unknown>;
  output_summary: Record<string, unknown>;
  error_detail?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  created_at: string;
}

export interface AgentTraceRead {
  id: string;
  org_id: string;
  facility_id?: string | null;
  run_id: string;
  step_index: number;
  step_type: string;
  tool_name?: string | null;
  routing_tier?: string | null;
  model_id?: string | null;
  latency_ms?: number | null;
  input_hash?: string | null;
  output_hash?: string | null;
  step_payload: Record<string, unknown>;
  validation_passed: boolean;
  created_at: string;
}

export interface SkillCertificationRead {
  id: string;
  org_id?: string;
  agent_identity_id?: string;
  agent_key?: string;
  skill_key: string;
  skill_version?: string;
  artifact_sha256?: string | null;
  content_sha256?: string | null;
  certified_tier?: number | null;
  graded_runs_count: number;
  pass_rate: number;
  regression_blocked?: boolean;
  status?: string;
  promoted_at?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
}

export interface RadarHypothesisRead {
  id: string;
  org_id: string;
  facility_id: string;
  resident_id: string;
  run_id?: string | null;
  hypothesis_type: string;
  loop_stage: string;
  title: string;
  summary: string;
  confidence_score?: number | null;
  severity: string;
  evidence_refs: Array<Record<string, unknown> | string>;
  recommended_action?: string | null;
  clinician_verdict: string;
  verdict_by_user_id?: string | null;
  verdict_note?: string | null;
  verdict_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PrivacyShieldPreviewRequest {
  provider: string;
  model_id?: string | null;
  instruction?: string | null;
  ai_deployment_mode?: string | null;
  hipaa_strict_mode?: boolean | null;
}

export interface PrivacyShieldPreviewResponse {
  route_decision: string;
  reason: string;
  baa_signed: boolean;
  zdr_enabled: boolean;
  sanitized_instruction?: string | null;
  redacted_counts: Record<string, number>;
  token_map: Record<string, string>;
}

export interface PrivacyShieldEventRead {
  id: string;
  org_id: string;
  facility_id?: string | null;
  run_id?: string | null;
  provider: string;
  model_id?: string | null;
  route_decision: string;
  redacted_entity_counts: Record<string, number>;
  created_at: string;
}

export async function listAgents(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AgentIdentityRead[]> {
  return requestJson<AgentIdentityRead[]>('/api/v1/agentic/agents', { method: 'GET' }, ctx);
}

export async function updateAgent(
  agentId: string,
  payload: AgentUpdatePayload,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AgentIdentityRead> {
  return requestJson<AgentIdentityRead>(
    `/api/v1/agentic/agents/${encodeURIComponent(agentId)}`,
    { method: 'PATCH', body: JSON.stringify(payload) },
    ctx
  );
}

export async function killSwitchAgent(
  agentId: string,
  reason: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<KillSwitchRead> {
  return requestJson<KillSwitchRead>(
    `/api/v1/agentic/agents/${encodeURIComponent(agentId)}/kill-switch`,
    { method: 'POST', body: JSON.stringify({ reason }) },
    ctx
  );
}

export async function createAgentGrant(
  payload: AgentGrantCreate,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AgentGrantRead> {
  return requestJson<AgentGrantRead>(
    '/api/v1/agentic/grants',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function revokeAgentGrant(
  grantId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<{ id: string; agent_identity_id: string; revoked_at: string }> {
  return requestJson(
    `/api/v1/agentic/grants/${encodeURIComponent(grantId)}/revoke`,
    { method: 'POST' },
    ctx
  );
}

export async function listAgentRuns(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AgentRunRead[]> {
  return requestJson<AgentRunRead[]>('/api/v1/agentic/runs', { method: 'GET' }, ctx);
}

export async function listAgentRunTraces(
  runId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<AgentTraceRead[]> {
  return requestJson<AgentTraceRead[]>(
    `/api/v1/agentic/runs/${encodeURIComponent(runId)}/traces`,
    { method: 'GET' },
    ctx
  );
}

export async function compactAgentRun(
  runId: string,
  payload: {
    from_step_index: number;
    to_step_index: number;
    compacted_summary: string;
    original_token_estimate?: number;
    compacted_token_estimate?: number;
  },
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<Record<string, unknown>> {
  return requestJson(
    `/api/v1/agentic/runs/${encodeURIComponent(runId)}/compact`,
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function resumeAgentRun(
  runId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<Record<string, unknown>> {
  return requestJson(
    `/api/v1/agentic/runs/${encodeURIComponent(runId)}/resume`,
    { method: 'POST' },
    ctx
  );
}

export async function listSkillCertifications(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<SkillCertificationRead[]> {
  return requestJson<SkillCertificationRead[]>(
    '/api/v1/agentic/certifications',
    { method: 'GET' },
    ctx
  );
}

export async function listResidentHypotheses(
  residentId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<RadarHypothesisRead[]> {
  return requestJson<RadarHypothesisRead[]>(
    `/api/v1/agentic/residents/${encodeURIComponent(residentId)}/hypotheses`,
    { method: 'GET' },
    ctx
  );
}

export async function runResidentRadarScan(
  residentId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<Record<string, unknown>> {
  return requestJson(
    `/api/v1/agentic/residents/${encodeURIComponent(residentId)}/radar-scan`,
    { method: 'POST', body: JSON.stringify({ resident_id: residentId }) },
    ctx
  );
}

export async function submitHypothesisVerdict(
  hypothesisId: string,
  verdict: 'confirmed' | 'dismissed' | 'reassessment_staged',
  verdictNote?: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<{ id: string; run_id?: string | null; clinician_verdict: string }> {
  return requestJson(
    `/api/v1/agentic/hypotheses/${encodeURIComponent(hypothesisId)}/verdict`,
    {
      method: 'POST',
      body: JSON.stringify({
        verdict,
        ...(verdictNote?.trim() ? { verdict_note: verdictNote.trim() } : {}),
      }),
    },
    ctx
  );
}

export async function previewPrivacyShield(
  payload: PrivacyShieldPreviewRequest,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<PrivacyShieldPreviewResponse> {
  return requestJson<PrivacyShieldPreviewResponse>(
    '/api/v1/agentic/privacy-shield/preview',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function listPrivacyShieldEvents(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<PrivacyShieldEventRead[]> {
  return requestJson<PrivacyShieldEventRead[]>(
    '/api/v1/agentic/privacy-shield/events',
    { method: 'GET' },
    ctx
  );
}

// ======================================================

export interface ThemeComposeRequest {
  prompt: string;
  base_mode?: 'auto' | 'light' | 'dark';
  accessibility_target?: 'aa' | 'aaa';
  circadian_hint?: 'morning' | 'afternoon' | 'evening' | 'night_shift' | null;
}

export interface ThemeComposeResponse {
  theme_name: string;
  mode: string;
  description: string;
  tokens: Record<string, string>;
  contrast_report: Record<string, unknown>;
  source: 'llm' | 'deterministic';
  provider_used?: string;
  model_used?: string | null;
  fallback_reason?: string | null;
}

export async function composeTheme(
  payload: ThemeComposeRequest,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<ThemeComposeResponse> {
  return requestJson<ThemeComposeResponse>(
    '/api/v1/agentic/themes/compose',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}
// ======================================================
// 2. Symphony MCP (2026-07-28) — RFC 9728 Discovery, Clients, Tokens, Invocations
// ============================================================================

export interface McpDiscoveryMetadata {
  resource?: string;
  authorization_servers?: string[];
  scopes_supported?: string[];
  bearer_methods_supported?: string[];
  mcp_protocol_version?: string;
  [key: string]: unknown;
}

export interface McpClientRead {
  id: string;
  org_id: string;
  facility_id?: string | null;
  client_id_url: string;
  client_name?: string | null;
  bound_agent_identity_id?: string | null;
  allowed_scopes: string[];
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface McpMintTokenResponse {
  token_id?: string;
  id?: string;
  access_token?: string;
  token?: string;
  expires_at?: string;
  scopes?: string[];
  resource_indicator?: string;
  [key: string]: unknown;
}

export interface McpInvocationRead {
  id: string;
  org_id: string;
  facility_id?: string | null;
  agent_identity_id?: string | null;
  delegating_user_id?: string | null;
  client_id_url?: string | null;
  protocol_version?: string | null;
  rpc_method?: string | null;
  tool_name?: string | null;
  required_scope?: string | null;
  decision: string;
  request_hash?: string | null;
  response_hash?: string | null;
  latency_ms?: number | null;
  error_detail?: string | null;
  created_at: string;
}

export async function fetchMcpDiscoveryMetadata(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<McpDiscoveryMetadata> {
  return requestJson<McpDiscoveryMetadata>(
    '/.well-known/oauth-protected-resource',
    { method: 'GET' },
    ctx
  );
}

export async function listMcpClients(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<McpClientRead[]> {
  return requestJson<McpClientRead[]>('/api/v1/mcp/clients', { method: 'GET' }, ctx);
}

export async function createMcpClient(
  payload: {
    client_id_url: string;
    client_name?: string;
    bound_agent_identity_id?: string | null;
    allowed_scopes: string[];
    is_active?: boolean;
  },
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<McpClientRead> {
  return requestJson<McpClientRead>(
    '/api/v1/mcp/clients',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function patchMcpClient(
  clientId: string,
  payload: Partial<{
    client_name: string;
    bound_agent_identity_id: string | null;
    allowed_scopes: string[];
    is_active: boolean;
  }>,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<McpClientRead> {
  return requestJson<McpClientRead>(
    `/api/v1/mcp/clients/${encodeURIComponent(clientId)}`,
    { method: 'PATCH', body: JSON.stringify(payload) },
    ctx
  );
}

export async function mintMcpToken(
  payload: {
    client_registration_id: string;
    agent_identity_id: string;
    delegating_user_id?: string;
    task_grant_id?: string | null;
    resource_indicator?: string;
    scopes: string[];
  },
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<McpMintTokenResponse> {
  return requestJson<McpMintTokenResponse>(
    '/api/v1/mcp/tokens',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function revokeMcpToken(
  tokenId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<Record<string, unknown>> {
  return requestJson(
    `/api/v1/mcp/tokens/${encodeURIComponent(tokenId)}/revoke`,
    { method: 'POST' },
    ctx
  );
}

export async function listMcpInvocations(
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<McpInvocationRead[]> {
  return requestJson<McpInvocationRead[]>('/api/v1/mcp/invocations', { method: 'GET' }, ctx);
}

// ============================================================================
// 3. Shared-Canvas AI Pairing (/api/v1/pairing)
// ============================================================================

export type PairingEntityType =
  | 'manual_order'
  | 'resident_chart'
  | 'assessment'
  | 'care_plan'
  | 'crm_move_in';

export interface PairingSessionRead {
  id: string;
  org_id: string;
  facility_id?: string | null;
  resident_id?: string | null;
  entity_type: PairingEntityType | string;
  entity_id?: string | null;
  human_user_id: string;
  agent_identity_id: string;
  status: string;
  active_turn: string;
  canvas_state: Record<string, unknown>;
  field_attributions: Record<string, string>;
  pending_agent_diff: Record<string, unknown>;
  staging_queue_id?: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  committed_at?: string | null;
}

export interface PairingFieldDecision {
  field: string;
  decision: 'accept' | 'edit' | 'reject';
  value?: unknown;
}

export async function createPairingSession(
  payload: {
    entity_type: PairingEntityType;
    entity_id?: string | null;
    resident_id?: string | null;
    canvas_state?: Record<string, unknown>;
    field_attributions?: Record<string, string>;
  },
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<PairingSessionRead> {
  return requestJson<PairingSessionRead>(
    '/api/v1/pairing/sessions',
    { method: 'POST', body: JSON.stringify(payload) },
    ctx
  );
}

export async function getPairingSession(
  sessionId: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<PairingSessionRead> {
  return requestJson<PairingSessionRead>(
    `/api/v1/pairing/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'GET' },
    ctx
  );
}

export async function applyPairingHumanEdit(
  sessionId: string,
  expectedVersion: number,
  updates: Record<string, unknown>,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<PairingSessionRead> {
  return requestJson<PairingSessionRead>(
    `/api/v1/pairing/sessions/${encodeURIComponent(sessionId)}/human-edit`,
    {
      method: 'PATCH',
      body: JSON.stringify({ expected_version: expectedVersion, updates }),
    },
    ctx
  );
}

export async function handoffPairingToAgent(
  sessionId: string,
  prompt?: string,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<PairingSessionRead> {
  return requestJson<PairingSessionRead>(
    `/api/v1/pairing/sessions/${encodeURIComponent(sessionId)}/handoff`,
    {
      method: 'POST',
      body: JSON.stringify({ ...(prompt?.trim() ? { prompt: prompt.trim() } : {}) }),
    },
    ctx
  );
}

export async function reviewPairingFields(
  sessionId: string,
  decisions: PairingFieldDecision[],
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<PairingSessionRead> {
  return requestJson<PairingSessionRead>(
    `/api/v1/pairing/sessions/${encodeURIComponent(sessionId)}/review-fields`,
    { method: 'POST', body: JSON.stringify({ decisions }) },
    ctx
  );
}

export async function commitPairingSession(
  sessionId: string,
  discardPending = false,
  ctx?: Pick<ApiClientContext, 'baseUrl' | 'authToken'>
): Promise<PairingSessionRead> {
  return requestJson<PairingSessionRead>(
    `/api/v1/pairing/sessions/${encodeURIComponent(sessionId)}/commit`,
    { method: 'POST', body: JSON.stringify({ discard_pending: discardPending }) },
    ctx
  );
}
