import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Brain,
  Building2,
  CheckCircle2,
  Eye,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  deleteAIFacilityOverride,
  fetchAISettings,
  fetchAIUsageAttribution,
  fetchOrgFacilities,
  listPrivacyShieldEvents,
  previewPrivacyShield,
  testAISettingsConnection,
  updateAIFacilityOverride,
  updateAIOrgDefaults,
  updateAISettings,
  type AITestRequest,
  type AITestResponse,
  type AIUsageSummaryRead,
  type OrgAISettingsRead,
  type OrgAISettingsUpdate,
  type OrgFacilityRead,
  type PrivacyShieldEventRead,
  type PrivacyShieldPreviewResponse,
} from '../../api';
import { useSymphony } from '../../context/SymphonyContext';
import { useLiveAuth } from '../../features/auth/LiveAuthContext';
import { formatFriendlyApiError } from '../../api';

// Simple HIPAA/SOX tokenizer used by the Live Tokenization Airlock Preview card.
// Mirrors backend _mask_phi_pii / frontend maskFallbackPrompt patterns.
function maskFallbackPrompt(raw: string): string {
  return raw
    .replace(/\bSYNTH-\d{4}\b/gi, '[RESIDENT_A]')
    .replace(/\bRS-\d{4}\b/gi, '[TENANT_A]')
    .replace(/\b(?:Unit|Room|Apt|AL|MC|SNF)[-\s#]?[A-Z0-9-]{2,6}\b/gi, '[UNIT_1]');
}

const PROVIDER_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'local', label: 'Local / Air-Gapped (Regex Fallback)' },
  { value: 'anthropic', label: 'Anthropic Claude' },
  { value: 'google', label: 'Google Gemini / Vertex AI' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'nvidia-nim', label: 'NVIDIA NIM' },
];

// Providers that support a custom base URL
const BASE_URL_PROVIDERS = new Set(['openai', 'local', 'nvidia-nim']);

// Curated model options per provider
const MODEL_OPTIONS: Record<string, Array<{ value: string; label: string }>> = {
  openai: [
    { value: 'gpt-4o', label: 'GPT-4o' },
    { value: 'gpt-4o-mini', label: 'GPT-4o Mini' },
    { value: 'o1-preview', label: 'o1-preview' },
    { value: 'o1-mini', label: 'o1-mini' },
    { value: 'custom', label: 'Custom model ID...' },
  ],
  anthropic: [
    { value: 'claude-3-7-sonnet-latest', label: 'Claude 3.7 Sonnet' },
    { value: 'claude-3-5-haiku-latest', label: 'Claude 3.5 Haiku' },
    { value: 'claude-3-haiku-20240307', label: 'Claude 3 Haiku' },
    { value: 'custom', label: 'Custom model ID...' },
  ],
  google: [
    { value: 'gemini-flash-latest', label: 'Gemini Flash Latest' },
    { value: 'gemini-flash-lite-latest', label: 'Gemini Flash Lite Latest' },
    { value: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite' },
    { value: 'gemini-1.5-flash-latest', label: 'Gemini 1.5 Flash' },
    { value: 'custom', label: 'Custom model ID...' },
  ],
  'nvidia-nim': [
    { value: 'nvidia/nemotron-3.5-lightning-30b-a3b', label: 'Nemotron 3.5 Lightning 30B (Fastest · Lyric Chat)' },
    { value: 'nvidia/nemotron-3.5-super-vl-120b-a12b', label: 'Nemotron 3.5 Super VL 120B (Balanced · Multimodal)' },
    { value: 'nvidia/nemotron-3-ultra-550b-a55b', label: 'Nemotron 3 Ultra 550B (Deep Reasoning · 1M)' },
    { value: 'meta/llama-3.1-70b-instruct', label: 'Llama 3.1 70B Instruct' },
    { value: 'meta/llama-3.1-405b-instruct', label: 'Llama 3.1 405B Instruct' },
    { value: 'custom', label: 'Custom model ID...' },
  ],
  local: [
    { value: 'custom', label: 'Custom model ID (Ollama/vLLM)...' },
  ],
};

const COMPLIANCE_TIER_OPTIONS: Array<{ value: string; label: string; desc: string }> = [
  {
    value: 'tier_a_local',
    label: 'Tier A: Local / Air-Gapped',
    desc: 'No data leaves the facility. Local inference only.',
  },
  {
    value: 'tier_b_baa',
    label: 'Tier B: BAA + Zero Data Retention',
    desc: 'Business Associate Agreement in place; provider retains no data.',
  },
  {
    value: 'tier_c_standard',
    label: 'Tier C: Standard API',
    desc: 'Standard API usage with pre-flight de-identification (PHI stripped).',
  },
];

const REASONING_EFFORT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'low', label: 'Low — faster, lower cost' },
  { value: 'medium', label: 'Medium — balanced' },
  { value: 'high', label: 'High — deeper reasoning, slower' },
];

const BAA_PROVIDER_CATALOG: Array<{
  key: string;
  label: string;
  tier: 'baa_eligible' | 'enterprise_zdr' | 'sandbox_dev';
  badge: string;
  desc: string;
}> = [
  {
    key: 'aws_bedrock',
    label: 'AWS Bedrock (HIPAA Eligible)',
    tier: 'baa_eligible',
    badge: 'Verified BAA Route',
    desc: 'AWS BAA + VPC PrivateLink zero-retention inference.',
  },
  {
    key: 'gcp_vertex',
    label: 'GCP Vertex AI (HIPAA Eligible)',
    tier: 'baa_eligible',
    badge: 'Verified BAA Route',
    desc: 'Google Cloud BAA + zero data retention regional endpoints.',
  },
  {
    key: 'azure_openai',
    label: 'Azure OpenAI / AI Foundry',
    tier: 'baa_eligible',
    badge: 'Verified BAA Route',
    desc: 'Microsoft BAA + abuse-monitoring opt-out (ZDR).',
  },
  {
    key: 'nvidia-nim',
    label: 'Private / Self-Hosted NVIDIA NIM',
    tier: 'baa_eligible',
    badge: 'Private / BAA',
    desc: 'Self-hosted or private VPC Nemotron NIM containers.',
  },
  {
    key: 'anthropic',
    label: 'Anthropic Enterprise ZDR',
    tier: 'enterprise_zdr',
    badge: 'Enterprise ZDR + BAA',
    desc: 'Requires signed Anthropic BAA + Zero Data Retention addendum.',
  },
  {
    key: 'openai',
    label: 'OpenAI Enterprise ZDR',
    tier: 'enterprise_zdr',
    badge: 'Enterprise ZDR + BAA',
    desc: 'Requires signed OpenAI BAA + Zero Data Retention org flag.',
  },
  {
    key: 'google',
    label: 'Google Gemini Developer API (Consumer/Dev)',
    tier: 'sandbox_dev',
    badge: 'Dev / Non-BAA',
    desc: 'Blocked in HIPAA Strict Mode unless routed via GCP Vertex AI BAA.',
  },
];

interface AISettingsForm {
  provider: string;
  model: string;
  base_url: string;
  api_key: string;
  is_enabled: boolean;
  allow_facility_ai_override: boolean;
  baa_verified: boolean;
  allowed_region: string;
  compliance_trust_tier: string;
  reasoning_effort: string;
  hitl_confidence_threshold: number;
  intent_routing: string; // JSON string for the routing editor
  // System 1 / System 2 Continuum (045)
  system1_provider: string;
  system1_model: string;
  system2_provider: string;
  system2_model: string;
  routing_escalation_threshold: number;
  // Two-Layer HIPAA Privacy Shield (047)
  ai_deployment_mode: 'managed_baa' | 'enterprise_byo_ai';
  hipaa_strict_mode: boolean;
  phi_minimization_enabled: boolean;
  zdr_attestation_confirmed: boolean;
  baa_provider_attestations: Record<
    string,
    { baa_signed?: boolean; zdr_enabled?: boolean; region?: string | null }
  >;
  allow_synthetic_sandbox_keys: boolean;
}

const FEATURE_TOGGLE_DEFS: Array<{
  key: string;
  label: string;
  desc: string;
  clinicalOnly?: boolean;
}> = [
  {
    key: 'lyric_staging',
    label: 'Lyric Staging & Order Parsing',
    desc: 'Stage AI-parsed prescriptions and documents for human-in-the-loop review.',
  },
  {
    key: 'ai_reports',
    label: 'AI Reports & Summaries',
    desc: 'Governed read-only natural language reporting and compliance summaries.',
  },
  {
    key: 'voice_scribing',
    label: 'Voice Scribing & Ambient Charting',
    desc: 'Multilingual voice-to-chart drafts staged in core_ai.staging_queue.',
    clinicalOnly: true,
  },
  {
    key: 'emar_copilot',
    label: 'eMAR Companion & Clinical Guards',
    desc: 'RxNorm/openFDA grounding, duplicate therapy checks, and hold-rule suggestions.',
    clinicalOnly: true,
  },
];

interface AISettingsTabProps {
  onSettingsUpdated?: (next: OrgAISettingsRead) => void;
}

export const AISettingsTab: React.FC<AISettingsTabProps> = ({
  onSettingsUpdated,
}) => {
  const {
    activeCommunity,
    activeProperty,
    activePropertyId,
    setActivePropertyId,
    activeRole,
    isActiveOrgCorporation,
    isActivePropertyClinical,
    platformOrganizations,
    getApiClientContext,
    pushToast,
    t,
  } = useSymphony();
  const {
    orgId: liveOrgId,
    enteredOrgName,
    platformRole: livePlatformRole,
    isPlatformSuperAdmin,
    isInPlatformRootOrg,
  } = useLiveAuth();
  const isCorpAdminRole = Boolean(
    activeRole.permissions.canManageCorporatePortfolio ||
      isPlatformSuperAdmin ||
      ['platform_super_admin', 'platform_impl'].includes(
        String(livePlatformRole || '').trim().toLowerCase(),
      ),
  );
  const isPlatformDefaultScope = Boolean(isPlatformSuperAdmin && isInPlatformRootOrg);

  const activeOrgName =
    (liveOrgId ? platformOrganizations.find((o) => o.id === liveOrgId)?.name : null) ||
    enteredOrgName ||
    'Corporation';

  const resolvedFacilityId =
    activePropertyId && activePropertyId !== 'all' ? activePropertyId : activeProperty?.id ?? null;

  const [settings, setSettings] = useState<OrgAISettingsRead | null>(null);
  const [usageSummary, setUsageSummary] = useState<AIUsageSummaryRead | null>(null);
  const [editScope, setEditScope] = useState<'org_default' | 'facility_override'>('org_default');
  const [featureToggles, setFeatureToggles] = useState<Record<string, boolean>>({
    lyric_staging: true,
    voice_scribing: true,
    ai_reports: true,
    emar_copilot: true,
  });
  const [savingToggles, setSavingToggles] = useState(false);
  const [savingOverridePolicy, setSavingOverridePolicy] = useState(false);
  const [corpFacilities, setCorpFacilities] = useState<OrgFacilityRead[]>([]);
  const [reverting, setReverting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<AITestResponse | null>(null);
  const [sampleText, setSampleText] = useState(
    'Resident Jane Doe (SYNTH-0001, age 93) in Room AL-204 had BP 154/88 on 2026-12-12; hold Metoprolol 25mg if SBP < 100.'
  );
  const [shieldPreview, setShieldPreview] = useState<PrivacyShieldPreviewResponse | null>(null);
  const [previewingShield, setPreviewingShield] = useState(false);
  const [shieldEvents, setShieldEvents] = useState<PrivacyShieldEventRead[]>([]);
  const [loadingShieldEvents, setLoadingShieldEvents] = useState(false);

  const [form, setForm] = useState<AISettingsForm>({
    provider: 'local',
    model: '',
    base_url: '',
    api_key: '',
    is_enabled: false,
    allow_facility_ai_override: false,
    baa_verified: false,
    allowed_region: '',
    compliance_trust_tier: 'tier_c_standard',
    reasoning_effort: 'medium',
    hitl_confidence_threshold: 0.85,
    intent_routing: '{}',
    system1_provider: 'local',
    system1_model: '',
    system2_provider: 'anthropic',
    system2_model: 'claude-3-7-sonnet-latest',
    routing_escalation_threshold: 0.65,
    ai_deployment_mode: 'managed_baa',
    hipaa_strict_mode: true,
    phi_minimization_enabled: true,
    zdr_attestation_confirmed: false,
    baa_provider_attestations: {},
    allow_synthetic_sandbox_keys: false,
  });

  const [showKey, setShowKey] = useState(false);
const [customModelValue, setCustomModelValue] = useState('');

  const isBaseUrlProvider = useMemo(
    () => BASE_URL_PROVIDERS.has(form.provider),
    [form.provider],
  );

  const providerModelOptions = useMemo(
    () => MODEL_OPTIONS[form.provider] || MODEL_OPTIONS.local,
    [form.provider],
  );

  const isCustomModel = form.model === 'custom';

  useEffect(() => {
    let cancelled = false;
    const ctx = getApiClientContext();
    void fetchAISettings(ctx, resolvedFacilityId)
      .then((res) => {
        if (!cancelled) {
          setSettings(res.data);
      onSettingsUpdated?.(res.data);
          setFeatureToggles({
            lyric_staging: true,
            voice_scribing: true,
            ai_reports: true,
            emar_copilot: true,
            ...(res.data.feature_toggles ?? {}),
          });
          setForm({
            provider: res.data.provider,
            model: res.data.model ?? '',
            base_url: res.data.base_url ?? '',
            api_key: '',
            is_enabled: res.data.is_enabled,
            allow_facility_ai_override: Boolean(res.data.allow_facility_ai_override),
            baa_verified: Boolean(res.data.baa_verified),
            allowed_region: res.data.allowed_region ?? '',
            compliance_trust_tier: res.data.compliance_trust_tier ?? 'tier_c_standard',
            reasoning_effort: res.data.reasoning_effort ?? 'medium',
            hitl_confidence_threshold: res.data.hitl_confidence_threshold ?? 0.85,
            intent_routing:
              typeof res.data.intent_routing === 'string'
                ? res.data.intent_routing
                : JSON.stringify(res.data.intent_routing ?? {}),
            system1_provider: res.data.system1_provider ?? 'local',
            system1_model: res.data.system1_model ?? '',
            system2_provider: res.data.system2_provider ?? 'anthropic',
            system2_model: res.data.system2_model ?? 'claude-3-7-sonnet-latest',
            routing_escalation_threshold:
              typeof res.data.routing_escalation_threshold === 'number'
                ? res.data.routing_escalation_threshold
                : 0.65,
            ai_deployment_mode:
              res.data.ai_deployment_mode === 'enterprise_byo_ai'
                ? 'enterprise_byo_ai'
                : 'managed_baa',
            hipaa_strict_mode: res.data.hipaa_strict_mode ?? true,
            phi_minimization_enabled: res.data.phi_minimization_enabled ?? true,
            zdr_attestation_confirmed: Boolean(res.data.zdr_attestation_confirmed),
            baa_provider_attestations: res.data.baa_provider_attestations ?? {},
            allow_synthetic_sandbox_keys: Boolean(res.data.allow_synthetic_sandbox_keys),
          });
          if (res.data.is_corporation === false) {
            setEditScope('facility_override');
          } else {
            setEditScope(res.data.source === 'facility_override' ? 'facility_override' : 'org_default');
          }
          if (res.data.model === 'custom') {
            setCustomModelValue('');
          }
        }
      })
      .catch((err) => {
        if (!cancelled) setError(formatFriendlyApiError(err, 'Unable to load AI settings.'));
      });

    void fetchAIUsageAttribution(ctx, 30, null)
      .then((res) => {
        if (!cancelled) setUsageSummary(res.data);
      })
      .catch(() => {
        if (!cancelled) setUsageSummary(null);
      });

    setLoadingShieldEvents(true);
    void listPrivacyShieldEvents(ctx)
      .then((events) => {
        if (!cancelled) setShieldEvents(events);
      })
      .catch(() => {
        if (!cancelled) setShieldEvents([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingShieldEvents(false);
      });

    return () => {
      cancelled = true;
    };
  }, [getApiClientContext, resolvedFacilityId]);

  // Corporate facilities (for the per-community override allowlist checklist).
  useEffect(() => {
    const isCorpScopeNow = Boolean(settings?.is_corporation ?? isActiveOrgCorporation);
    const orgForList = liveOrgId || settings?.org_id;
    if (!settings || !isCorpScopeNow || !orgForList) return;
    let cancelled = false;
    void fetchOrgFacilities(orgForList, getApiClientContext())
      .then((res) => {
        if (!cancelled) setCorpFacilities(Array.isArray(res.data) ? res.data : []);
      })
      .catch(() => {
        if (!cancelled) setCorpFacilities([]);
      });
    return () => {
      cancelled = true;
    };
  }, [
    isActiveOrgCorporation,
    liveOrgId,
    settings?.org_id,
    settings?.is_corporation,
    getApiClientContext,
  ]);

  const persistOrgOverridePolicy = async (
    payload: OrgAISettingsUpdate,
    successTitle: string,
    successDetail: string,
  ) => {
    setError(null);
    setSavingOverridePolicy(true);
    try {
      const res = await updateAIOrgDefaults(payload, getApiClientContext());
      setSettings(res.data);
      onSettingsUpdated?.(res.data);
      setForm((prev) => ({
        ...prev,
        allow_facility_ai_override: Boolean(res.data.allow_facility_ai_override),
      }));
      pushToast({ title: successTitle, detail: successDetail, tone: 'matcha' });
    } catch (err) {
      setError(
        formatFriendlyApiError(err, 'Unable to update Corporate AI override policy.'),
      );
      setForm((prev) => ({
        ...prev,
        allow_facility_ai_override: Boolean(settings?.allow_facility_ai_override),
      }));
    } finally {
      setSavingOverridePolicy(false);
    }
  };

  const handleToggleAllowOverride = async (nextVal: boolean) => {
    setForm((prev) => ({ ...prev, allow_facility_ai_override: nextVal }));
    await persistOrgOverridePolicy(
      { allow_facility_ai_override: nextVal },
      nextVal ? 'Per-community overrides allowed' : 'Per-community overrides locked',
      nextVal
        ? 'Communities may now override Corporate AI defaults.'
        : 'All communities are locked to Corporate AI defaults.',
    );
  };

  const handleToggleOverrideFacility = async (facilityId: string, checked: boolean) => {
    const allIds = corpFacilities.map((f) => f.id);
    const currentList = settings?.override_facility_ids ?? [];
    // Empty list means "all communities allowed" — expand it before toggling.
    const effective = currentList.length > 0 ? currentList : allIds;
    const nextSet = new Set(effective);
    if (checked) nextSet.add(facilityId);
    else nextSet.delete(facilityId);
    const nextList =
      allIds.length > 0 && allIds.every((id) => nextSet.has(id))
        ? []
        : Array.from(nextSet).filter((id) => allIds.length === 0 || allIds.includes(id));
    const facilityName = corpFacilities.find((f) => f.id === facilityId)?.name ?? 'Community';
    await persistOrgOverridePolicy(
      { override_facility_ids: nextList },
      checked ? 'Community override allowed' : 'Community override locked',
      `${facilityName} ${checked ? 'may now override' : 'is locked to'} Corporate AI defaults.`,
    );
  };

  const persistScopedAiUpdate = async (payload: OrgAISettingsUpdate) => {
    const ctx = getApiClientContext();
    const isCorpNow = Boolean(settings?.is_corporation ?? isActiveOrgCorporation);
    const scopeNow = settings?.effective_scope || settings?.source || 'org_default';
    if (isCorpNow && editScope === 'org_default') {
      return updateAIOrgDefaults(payload, ctx);
    }
    if (
      resolvedFacilityId &&
      (isCorpNow ? editScope === 'facility_override' : scopeNow === 'facility_override')
    ) {
      return updateAIFacilityOverride(payload, ctx, resolvedFacilityId);
    }
    return updateAISettings(payload, ctx);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const payload: OrgAISettingsUpdate = {
        provider: form.provider || 'local',
        model: form.model.trim() || undefined,
        base_url: isBaseUrlProvider ? (form.base_url.trim() || undefined) : undefined,
        api_key: form.api_key.trim() || undefined,
        is_enabled: form.is_enabled,
        baa_verified: form.baa_verified,
        allowed_region: form.allowed_region.trim() || null,
        compliance_trust_tier: form.compliance_trust_tier || 'tier_c_standard',
        reasoning_effort: form.reasoning_effort || 'medium',
        hitl_confidence_threshold: form.hitl_confidence_threshold,
        intent_routing: (() => {
          try {
            return JSON.parse(form.intent_routing || '{}');
          } catch {
            return {};
          }
        })(),
        ...(editScope === 'org_default'
          ? { allow_facility_ai_override: form.allow_facility_ai_override }
          : {}),
        system1_provider: form.system1_provider || null,
        system1_model: form.system1_model.trim() || null,
        system2_provider: form.system2_provider || null,
        system2_model: form.system2_model.trim() || null,
        routing_escalation_threshold: form.routing_escalation_threshold,
        ai_deployment_mode: form.ai_deployment_mode,
        hipaa_strict_mode: form.hipaa_strict_mode,
        phi_minimization_enabled: form.phi_minimization_enabled,
        zdr_attestation_confirmed: form.zdr_attestation_confirmed,
        baa_provider_attestations: form.baa_provider_attestations,
        allow_synthetic_sandbox_keys: form.allow_synthetic_sandbox_keys,
        ...(form.ai_deployment_mode === 'enterprise_byo_ai'
          ? { advanced_governance_enabled: true }
          : {}),
      };
      const isCorp = settings?.is_corporation ?? isActiveOrgCorporation;
      const res = await persistScopedAiUpdate(payload);
      setSettings(res.data);
      onSettingsUpdated?.(res.data);
      setForm((prev) => ({
        ...prev,
        provider: res.data.provider,
        model: res.data.model ?? '',
        base_url: res.data.base_url ?? '',
        api_key: '',
        allow_facility_ai_override: Boolean(res.data.allow_facility_ai_override),
        baa_verified: Boolean(res.data.baa_verified),
        allowed_region: res.data.allowed_region ?? '',
        compliance_trust_tier: res.data.compliance_trust_tier,
        reasoning_effort: res.data.reasoning_effort,
        hitl_confidence_threshold: res.data.hitl_confidence_threshold,
        intent_routing:
          typeof res.data.intent_routing === 'string'
            ? res.data.intent_routing
            : JSON.stringify(res.data.intent_routing ?? {}),
      }));
      setTestResult(null);
      pushToast({
        title: t.adminHub.aiSettingsSavedToast ?? 'AI settings saved',
        detail:
          isCorp && editScope === 'org_default'
            ? 'Corporate AI defaults & BAA policy updated.'
            : 'Community AI configuration updated.',
        tone: 'matcha',
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to save AI settings.'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleFeature = async (key: string, nextVal: boolean) => {
    const updated = { ...featureToggles, [key]: nextVal };
    setFeatureToggles(updated);
    if (!resolvedFacilityId) return;
    setSavingToggles(true);
    try {
      const res = await updateAIFacilityOverride(
        { feature_toggles: { [key]: nextVal } },
        getApiClientContext(),
        resolvedFacilityId
      );
      setSettings(res.data);
      onSettingsUpdated?.(res.data);
      pushToast({
        title: 'Community AI feature updated',
        detail: `${key.replace(/_/g, ' ')} ${nextVal ? 'enabled' : 'disabled'} for ${activeProperty?.name ?? (liveOrgId ? activeOrgName : activeCommunity.name)}`,
        tone: 'matcha',
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to update feature toggle.'));
    } finally {
      setSavingToggles(false);
    }
  };

  const handleRevertFacilityOverride = async () => {
    if (!resolvedFacilityId) return;
    if (
      settings?.source === 'facility_override' &&
      !window.confirm(
        `Switch ${activeProperty?.name ?? 'this community'} back to inherited Corporate AI settings from ${activeOrgName}? Any custom facility provider/API key override will be cleared.`
      )
    ) {
      return;
    }
    setReverting(true);
    setError(null);
    try {
      const res = await deleteAIFacilityOverride(getApiClientContext(), resolvedFacilityId);
      setSettings(res.data);
      onSettingsUpdated?.(res.data);
      setForm((prev) => ({
        ...prev,
        provider: res.data.provider,
        model: res.data.model ?? '',
        base_url: res.data.base_url ?? '',
        api_key: '',
        is_enabled: res.data.is_enabled,
        allow_facility_ai_override: Boolean(res.data.allow_facility_ai_override),
        baa_verified: Boolean(res.data.baa_verified),
        allowed_region: res.data.allowed_region ?? '',
        compliance_trust_tier: res.data.compliance_trust_tier ?? 'tier_c_standard',
        reasoning_effort: res.data.reasoning_effort ?? 'medium',
        hitl_confidence_threshold: res.data.hitl_confidence_threshold ?? 0.85,
      }));
      setEditScope('org_default');
      pushToast({
        title: 'Using Corporate AI Settings',
        detail: `${activeProperty?.name ?? 'Community'} now inherits the Corporate gateway & BAA from ${activeOrgName}.`,
        tone: 'matcha',
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to revert facility override.'));
    } finally {
      setReverting(false);
    }
  };

  const handleTest = async () => {
    setError(null);
    setTesting(true);
    setTestResult(null);
    try {
      const payload: AITestRequest = {
        provider: form.provider,
        model: form.model.trim() || undefined,
        base_url: isBaseUrlProvider ? (form.base_url.trim() || undefined) : undefined,
        api_key: form.api_key.trim() || undefined,
      };
      const res = await testAISettingsConnection(payload, getApiClientContext());
      setTestResult(res.data);
      if (res.data.success) {
        pushToast({
          title: t.adminHub.aiTestSuccessToast ?? 'Connection successful',
          detail: `Latency ~${res.data.latency_ms ?? 0}ms`,
          tone: 'matcha',
        });
      } else {
        pushToast({
          title: t.adminHub.aiTestFailedToast ?? 'Connection failed',
          detail: res.data.error ?? 'Unknown error',
          tone: 'coral',
        });
      }
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to test connection.'));
    } finally {
      setTesting(false);
    }
  };

  const handleRunShieldPreview = async () => {
    setPreviewingShield(true);
    setError(null);
    try {
      const res = await previewPrivacyShield(
        {
          provider: form.provider || 'local',
          model_id: form.model.trim() || null,
          instruction: sampleText,
          ai_deployment_mode: form.ai_deployment_mode,
          hipaa_strict_mode: form.hipaa_strict_mode,
        },
        getApiClientContext()
      );
      setShieldPreview(res);
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to run Privacy Shield preview.'));
    } finally {
      setPreviewingShield(false);
    }
  };

  const refreshShieldEvents = async () => {
    setLoadingShieldEvents(true);
    try {
      const events = await listPrivacyShieldEvents(getApiClientContext());
      setShieldEvents(events);
    } catch {
      // keep existing
    } finally {
      setLoadingShieldEvents(false);
    }
  };

  const toggleProviderAttestation = (
    providerKey: string,
    field: 'baa_signed' | 'zdr_enabled',
    checked: boolean
  ) => {
    setForm((prev) => {
      const current = prev.baa_provider_attestations[providerKey] ?? {};
      return {
        ...prev,
        baa_provider_attestations: {
          ...prev.baa_provider_attestations,
          [providerKey]: {
            ...current,
            [field]: checked,
          },
        },
      };
    });
  };

  if (!settings) return null;

  const maskedKey = settings.api_key_masked || null;
  const hasKey = settings.has_api_key;

  const advancedGovernanceEnabled = Boolean(settings.advanced_governance_enabled);
  const hasLiveKey = Boolean(settings.has_live_llm_key);
  const aiEnabled = Boolean(settings.is_enabled);
  const isCorpScope = Boolean(settings.is_corporation ?? isActiveOrgCorporation);
  const canEditCredentials = Boolean(
    settings.can_edit_credentials || settings.can_edit_corp_defaults || isPlatformDefaultScope
  );
  // A child community (FAC ID inside a corporation) whose parent corporation
  // does NOT permit overrides for this community is strictly read-only managed
  // by corporate — even for platform_super_admin / corp admins inside the
  // child community view. Standalone communities are never restricted.
  const isChildCommunityView = Boolean(isCorpScope && resolvedFacilityId);
  const facilityOverrideAllowed = Boolean(
    settings.facility_override_allowed ?? settings.allow_facility_ai_override ?? false,
  );
  const isRestrictedChildCommunity = isChildCommunityView && !facilityOverrideAllowed;
  const corpDisplayName = settings.parent_corp_name || activeOrgName;
  const canEditCorporateSettings = Boolean(
    isPlatformSuperAdmin ||
      settings.can_edit_corp_defaults ||
      isPlatformDefaultScope ||
      (isCorpScope && isCorpAdminRole),
  );

  // Effective AI route summary (single authoritative precedence view)
  const effectiveScope = settings.effective_scope || settings.source || 'org_default';
  const providerAttestation = settings.baa_provider_attestations?.[settings.provider] ?? {};
  const baaConfirmed = Boolean(
    settings.baa_confirmed ??
      (settings.provider === 'local' || settings.baa_verified || providerAttestation.baa_signed)
  );
  const zdrConfirmed = Boolean(
    settings.zdr_confirmed ??
      (settings.provider === 'local' ||
        settings.zdr_attestation_confirmed ||
        providerAttestation.zdr_enabled)
  );
  const aiRouteScopeLabel = isPlatformDefaultScope
    ? 'Platform Default (Symphony Orchestration)'
    : effectiveScope === 'platform_default'
      ? 'Platform Default (inherited)'
      : effectiveScope === 'facility_override'
        ? `Community / Facility override${activeProperty?.name ? ` · ${activeProperty.name}` : ''}`
        : isCorpScope
          ? `Corporate AI defaults${activeOrgName ? ` · ${activeOrgName}` : ''}`
          : `Community AI settings${activeOrgName ? ` · ${activeOrgName}` : ''}`;
  const aiRouteSourceLabel =
    effectiveScope === 'platform_default'
      ? 'Platform Default row (SYM-00000)'
      : effectiveScope === 'facility_override'
        ? 'Facility override row'
        : isCorpScope
          ? 'Organization default row (Corporation)'
          : 'Organization default row';
  const aiRouteModeLabel =
    (form.ai_deployment_mode || settings.ai_deployment_mode) === 'enterprise_byo_ai'
      ? 'Enterprise BYO-AI'
      : 'Symphony Managed BAA';

  const offlinePill =
    !aiEnabled
      ? 'AI Disabled'
      : hasLiveKey
      ? 'Live AI Connected'
      : 'Offline Mode · Connect AI Key in Settings';

  const handleToggleAiEnabled = async (nextVal: boolean) => {
    setError(null);
    setSaving(true);
    try {
      const payload: OrgAISettingsUpdate = { is_enabled: nextVal };
      const res = await persistScopedAiUpdate(payload);
      setSettings(res.data);
      onSettingsUpdated?.(res.data);
      setForm((prev) => ({ ...prev, is_enabled: nextVal }));
      pushToast({
        title: nextVal ? 'Lyric AI enabled' : 'Lyric AI disabled',
        tone: 'matcha',
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to update AI status.'));
    } finally {
      setSaving(false);
    }
  };

  const handleUnlockEnterprise = async () => {
    setError(null);
    setSaving(true);
    try {
      const payload: OrgAISettingsUpdate = { advanced_governance_enabled: true };
      const res = await persistScopedAiUpdate(payload);
      setSettings(res.data);
      onSettingsUpdated?.(res.data);
      pushToast({
        title: 'Enterprise Governance unlocked',
        detail: 'BYO-AI models, System 1/2 routing, Agent Kill-Switches, MCP Console & Skill Certifications are now available.',
        tone: 'matcha',
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to unlock Enterprise Governance.'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleModuleFlag = async (
    key: 'enable_mcp_console' | 'enable_skill_certifications',
    nextVal: boolean
  ) => {
    setError(null);
    setSavingToggles(true);
    try {
      const payload: OrgAISettingsUpdate = { [key]: nextVal };
      const res = await persistScopedAiUpdate(payload);
      setSettings(res.data);
      onSettingsUpdated?.(res.data);
      pushToast({ title: 'Enterprise module updated', tone: 'matcha' });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to update enterprise module flag.'));
    } finally {
      setSavingToggles(false);
    }
  };

  const handleReturnToEssentials = async () => {
    setError(null);
    setSaving(true);
    try {
      const payload: OrgAISettingsUpdate = {
        advanced_governance_enabled: false,
        ai_deployment_mode: 'managed_baa',
      };
      const res = await persistScopedAiUpdate(payload);
      setSettings(res.data);
      onSettingsUpdated?.(res.data);
      setForm((prev) => ({ ...prev, ai_deployment_mode: 'managed_baa' }));
      pushToast({
        title: 'Symphony Essentials Mode',
        detail: 'Calm, single-switch Lyric AI experience restored.',
        tone: 'matcha',
      });
    } catch (err) {
      setError(formatFriendlyApiError(err, 'Unable to return to Essentials Mode.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Prominent Enterprise Mode ON / Return to Essentials Mode toggle (top header bar) */}
      {!isRestrictedChildCommunity && (
      <div
        className={`rounded-2xl border p-4 flex flex-wrap items-center justify-between gap-3 ${
          advancedGovernanceEnabled
            ? 'border-indigo-400/40 bg-indigo-500/10'
            : 'border-[var(--border-subtle)] bg-[var(--bg-card)]'
        }`}
      >
        <div>
          <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Enterprise Governance Mode
          </div>
          <div className={`mt-0.5 text-sm font-semibold ${
            advancedGovernanceEnabled ? 'text-indigo-300' : 'text-[var(--text-primary)]'
          }`}>
            {advancedGovernanceEnabled ? 'Enterprise Mode ON' : 'Essentials Mode'}
          </div>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={() =>
            void (advancedGovernanceEnabled
              ? handleReturnToEssentials()
              : handleUnlockEnterprise())
          }
          className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition cursor-pointer disabled:opacity-45 ${
            advancedGovernanceEnabled
              ? 'border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20'
              : 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white hover:opacity-90'
          }`}
        >
          {advancedGovernanceEnabled ? (
            <>
              <RotateCcw className="h-3.5 w-3.5" />
              Return to Essentials Mode
            </>
          ) : (
            <>
              <Building2 className="h-3.5 w-3.5" />
              Unlock Enterprise Mode
            </>
          )}
        </button>
      </div>
      )}

      {/* Effective AI Route summary — single authoritative precedence view */}
      <div
        data-testid="effective-ai-route-banner"
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider text-[var(--accent-primary)]">
              <Sparkles className="h-3.5 w-3.5" />
              Effective AI Route
            </div>
            <h3 className="mt-0.5 text-sm font-semibold text-[var(--text-primary)]">
              {aiRouteScopeLabel}
            </h3>
            <p className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
              Precedence: Facility / Community override → Corporate / Org default → Platform
              Default (SYM-00000). The organization AI enable switch is authoritative.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!isRestrictedChildCommunity && (
              <button
                type="button"
                disabled={saving}
                data-testid="ai-master-toggle"
                onClick={() => void handleToggleAiEnabled(!aiEnabled)}
                title="Single source of truth: enable or disable Lyric AI for this scope"
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-45 ${
                  aiEnabled
                    ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                    : 'border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {aiEnabled ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5" />
                )}
                {aiEnabled ? 'Lyric AI Enabled — click to disable' : 'Lyric AI Disabled — click to enable'}
              </button>
            )}
            <span
              className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                aiEnabled && hasLiveKey
                  ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-400/35 bg-amber-500/10 text-amber-300'
              }`}
            >
              {offlinePill}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Scope
            </div>
            <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
              {aiRouteScopeLabel}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Source
            </div>
            <div className="mt-0.5 font-mono text-[var(--text-primary)]">
              {aiRouteSourceLabel}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Provider / Model
            </div>
            <div className="mt-0.5 font-mono text-[var(--text-primary)]">
              {settings.provider || 'local'}
              <span className="text-[var(--text-muted)]">
                {' '}
                · {settings.model || (settings.provider === 'local' ? 'deterministic fallback' : '—')}
              </span>
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2.5 space-y-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              BAA / ZDR · Mode
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <span
                className={`rounded-full border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold ${
                  settings.provider === 'local' || baaConfirmed
                    ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-400/35 bg-amber-500/10 text-amber-300'
                }`}
              >
                {settings.provider === 'local'
                  ? 'BAA · Local (no egress)'
                  : baaConfirmed
                    ? 'BAA Confirmed'
                    : 'BAA Not Verified'}
              </span>
              <span
                className={`rounded-full border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold ${
                  settings.provider === 'local' || zdrConfirmed
                    ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-400/35 bg-amber-500/10 text-amber-300'
                }`}
              >
                {settings.provider === 'local'
                  ? 'ZDR · Local'
                  : zdrConfirmed
                    ? 'ZDR Confirmed'
                    : 'ZDR Not Confirmed'}
              </span>
              <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-card)] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-[var(--text-secondary)]">
                {aiRouteModeLabel}
              </span>
            </div>
          </div>
        </div>
      </div>

      {isRestrictedChildCommunity && (
        <div
          data-testid="managed-by-corporate-card"
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2">
              <Lock className="h-4 w-4 text-[var(--text-muted)] mt-0.5" />
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  Managed by {corpDisplayName}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  AI provider, model, base URL, and API key are controlled by {corpDisplayName}.
                  Per-community overrides are not enabled for{' '}
                  {activeProperty?.name ?? (liveOrgId ? activeOrgName : activeCommunity.name)}.
                </div>
              </div>
            </div>
            {canEditCorporateSettings ? (
              <button
                type="button"
                data-testid="edit-in-corporate-settings-btn"
                onClick={() => setActivePropertyId('all')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                <Building2 className="h-3.5 w-3.5" />
                Edit in Corporate Settings
              </button>
            ) : (
              <div
                data-testid="corporate-access-required"
                className="inline-flex flex-col items-start gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-3 py-1.5 text-xs"
                title="Corporate or platform administrator permissions are required to edit corporate AI defaults."
              >
                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-secondary)]">
                  <Lock className="h-3.5 w-3.5" />
                  Corporate access required
                </span>
                <span className="text-[10.5px] text-[var(--text-muted)]">
                  Ask a corporate or platform administrator to change these defaults.
                </span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Effective AI Route
              </div>
              <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                {aiRouteScopeLabel}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Provider / Model
              </div>
              <div className="mt-0.5 font-mono text-[var(--text-primary)]">
                {settings.provider || 'local'}
                <span className="text-[var(--text-muted)]">
                  {' '}
                  · {settings.model || (settings.provider === 'local' ? 'deterministic fallback' : '—')}
                </span>
              </div>
            </div>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                BAA
              </div>
              <div
                className={`mt-0.5 font-mono font-semibold ${
                  baaConfirmed ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {settings.provider === 'local'
                  ? 'Local · no egress'
                  : baaConfirmed
                    ? 'Confirmed'
                    : 'Not Verified'}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                ZDR
              </div>
              <div
                className={`mt-0.5 font-mono font-semibold ${
                  zdrConfirmed ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {settings.provider === 'local'
                  ? 'Local'
                  : zdrConfirmed
                    ? 'Confirmed'
                    : 'Not Confirmed'}
              </div>
            </div>
          </div>
        </div>
      )}

      {!isRestrictedChildCommunity && advancedGovernanceEnabled && (
        <>
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider text-[var(--accent-primary)]">
              <Sparkles className="h-3.5 w-3.5" />
              {isPlatformDefaultScope
                ? 'Platform Default AI · Symphony Managed BAA'
                : settings.is_corporation ?? isActiveOrgCorporation
                  ? 'Corporate AI Defaults & BAA Governance'
                  : 'BYO-Model Configuration'}
            </div>
            <h2 className="mt-0.5 font-serif text-2xl text-[var(--text-primary)]">
              {isPlatformDefaultScope
                ? 'Platform Default AI (Symphony Managed BAA — inherited by all communities unless overridden)'
                : t.adminHub.aiSettingsTitle ?? 'AI / Lyric Model Settings'}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {isPlatformDefaultScope
                ? 'Configure Symphony’s managed BAA provider, model, and encrypted API key (e.g., NVIDIA NIM / Nemotron). All communities automatically inherit this key unless overridden at the organization or facility level.'
                : settings.is_corporation ?? isActiveOrgCorporation
                  ? 'Healthcare corporations inherit one BAA-covered AI gateway & model by default. Corporate Admins may optionally unlock per-community overrides.'
                  : t.adminHub.aiSettingsDesc ??
                    'Configure the Lyric AI provider for structured order parsing. API keys are encrypted at rest and never exposed in responses.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {settings.resident_scoped_only && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                <ShieldCheck className="h-3 w-3" />
                Resident-Scoped AI (FAC + Assigned Residents Only)
              </span>
            )}
            {(settings.is_corporation ?? isActiveOrgCorporation) && (
              <span className="inline-flex items-center gap-1 rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-300">
                <Building2 className="h-3 w-3" />
                {!settings.allow_facility_ai_override
                  ? `Using Corporate AI Settings · Enforced by ${activeOrgName}`
                  : settings.source === 'facility_override'
                    ? 'Custom Facility Override Active'
                    : `Using Corporate AI Settings · ${activeOrgName}`}
              </span>
            )}
            <span
              style={{
                backgroundColor: settings.is_enabled
                  ? 'var(--accent-success-soft)'
                  : 'var(--accent-warm-soft)',
                color: settings.is_enabled
                  ? 'var(--accent-success)'
                  : 'var(--accent-warm)',
              }}
              className="rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 font-mono text-[10px] font-semibold"
            >
              {settings.is_enabled ? 'ENABLED' : 'DISABLED'}
            </span>
          </div>
        </div>

        {/* Corporate Scope Switcher + allow_facility_ai_override policy toggle */}
        {(settings.is_corporation ?? isActiveOrgCorporation) && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
            {activeProperty !== null && facilityOverrideAllowed ? (
              <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1 text-xs">
                <button
                  type="button"
                  disabled={reverting}
                  onClick={() => {
                    if (settings.source === 'facility_override') {
                      void handleRevertFacilityOverride();
                    } else {
                      setEditScope('org_default');
                    }
                  }}
                  className={`rounded-lg px-3 py-1 font-medium cursor-pointer ${
                    editScope === 'org_default' && settings.source !== 'facility_override'
                      ? 'bg-[var(--accent-primary)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Use Corporate AI Settings
                </button>
                <button
                  type="button"
                  onClick={() => setEditScope('facility_override')}
                  className={`rounded-lg px-3 py-1 font-medium cursor-pointer ${
                    editScope === 'facility_override' || settings.source === 'facility_override'
                      ? 'bg-[var(--accent-primary)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  Custom Facility Override
                </button>
              </div>
            ) : (
              <div className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)]">
                <Lock className="h-3.5 w-3.5 text-indigo-400" />
                <span>
                  {activeProperty !== null
                    ? `Using Corporate AI Settings · Enforced by ${corpDisplayName}`
                    : `Corporate AI Defaults · ${corpDisplayName}`}
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              {settings.is_corporation === true &&
                !isChildCommunityView &&
                editScope === 'org_default' && (
                <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid="allow-facility-ai-override-toggle"
                    checked={form.allow_facility_ai_override}
                    disabled={savingOverridePolicy}
                    onChange={(e) => void handleToggleAllowOverride(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                  />
                  Allow per-community AI model/key overrides
                  {savingOverridePolicy && (
                    <span className="font-mono text-[10.5px] text-[var(--text-muted)]">Saving…</span>
                  )}
                </label>
              )}
              {settings.source === 'facility_override' && activeProperty !== null && (
                <button
                  type="button"
                  disabled={reverting}
                  onClick={() => void handleRevertFacilityOverride()}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset to Corporate Default
                </button>
              )}
            </div>

            {/* Per-community override allowlist checklist (corporate org view only) */}
            {settings.is_corporation === true &&
              !isChildCommunityView &&
              editScope === 'org_default' &&
              canEditCorporateSettings && (
                <div
                  data-testid="community-override-allowlist"
                  className="w-full space-y-2 border-t border-[var(--border-subtle)] pt-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Communities allowed to override Corporate AI defaults
                    </div>
                    {savingOverridePolicy && (
                      <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                        Saving policy…
                      </span>
                    )}
                  </div>
                  {!form.allow_facility_ai_override ? (
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Enable{' '}
                      <span className="font-semibold text-[var(--text-primary)]">
                        Allow per-community AI model/key overrides
                      </span>{' '}
                      to choose which communities may override Corporate AI defaults.
                    </div>
                  ) : corpFacilities.length === 0 ? (
                    <div className="text-[11px] text-[var(--text-muted)]">
                      All communities are allowed (no community-level restriction list configured).
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {corpFacilities.map((fac) => {
                          const allowlist = settings.override_facility_ids ?? [];
                          const isAllowed =
                            allowlist.length === 0 || allowlist.includes(fac.id);
                          return (
                            <label
                              key={fac.id}
                              className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-2.5 cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                  {fac.name}
                                </div>
                                <div className="font-mono text-[10px] text-[var(--text-muted)]">
                                  {fac.fac_code ?? fac.id}
                                </div>
                              </div>
                              <input
                                type="checkbox"
                                checked={isAllowed}
                                disabled={savingOverridePolicy}
                                onChange={(e) =>
                                  void handleToggleOverrideFacility(fac.id, e.target.checked)
                                }
                                className="h-4 w-4 accent-[var(--accent-primary)]"
                              />
                            </label>
                          );
                        })}
                      </div>
                      <p className="text-[10.5px] text-[var(--text-muted)]">
                        Unchecked communities stay locked to Corporate AI settings (read-only Managed
                        by Corporate view). Feature toggles remain editable per community.
                      </p>
                    </>
                  )}
                </div>
              )}
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-4">
        {/* Two-Mode Deployment Selector (Migration 047) */}
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                AI Deployment Mode &amp; Two-Layer HIPAA Privacy Shield
              </h3>
            </div>
            <span className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
              {form.ai_deployment_mode === 'managed_baa' ? 'SYMPHONY MANAGED BAA' : 'ENTERPRISE BYO-AI'}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <button
              type="button"
              onClick={() => setForm((prev) => ({ ...prev, ai_deployment_mode: 'managed_baa' }))}
              className={`rounded-xl border p-4 text-left transition cursor-pointer ${
                form.ai_deployment_mode === 'managed_baa'
                  ? 'border-emerald-400/60 bg-emerald-500/10 shadow-sm'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 hover:border-white/20'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  Symphony Managed BAA Mode
                </span>
                <span className="rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[9.5px] font-semibold text-emerald-200">
                  Recommended · Default
                </span>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                Turnkey single-BAA routing through Symphony&apos;s verified BAA + Zero Data Retention
                gateway. Zero external API key management required.
              </p>
            </button>

            <button
              type="button"
              onClick={() =>
                setForm((prev) => ({ ...prev, ai_deployment_mode: 'enterprise_byo_ai' }))
              }
              className={`rounded-xl border p-4 text-left transition cursor-pointer ${
                form.ai_deployment_mode === 'enterprise_byo_ai'
                  ? 'border-indigo-400/60 bg-indigo-500/10 shadow-sm'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 hover:border-white/20'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  Enterprise BYO-AI Mode
                </span>
                <span className="rounded-full border border-indigo-400/40 bg-indigo-500/15 px-2 py-0.5 font-mono text-[9.5px] font-semibold text-indigo-200">
                  Customer Cloud BAA
                </span>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                Bring your own BAA-covered AWS Bedrock, GCP Vertex AI, Azure OpenAI/Foundry,
                Private NVIDIA NIM, or Enterprise ZDR provider with explicit attestations.
              </p>
            </button>
          </div>

          {/* Privacy Shield Guardrail Controls */}
          <div className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-2">
            <label className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 cursor-pointer">
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  HIPAA Strict Mode (Route Lock)
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  Blocks any outbound LLM route lacking verified BAA + Zero Data Retention.
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.hipaa_strict_mode}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, hipaa_strict_mode: e.target.checked }))
                }
                className="mt-0.5 h-4 w-4 accent-emerald-500"
              />
            </label>

            <label className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 cursor-pointer">
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  PHI Minimization (Safe Harbor Airlock)
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  Tokenizes names, rooms, dates, and ages ≥ 90 before outbound inference.
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.phi_minimization_enabled}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, phi_minimization_enabled: e.target.checked }))
                }
                className="mt-0.5 h-4 w-4 accent-emerald-500"
              />
            </label>

            <label className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 cursor-pointer">
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  Zero Data Retention (ZDR) Attestation Confirmed
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  Org-level confirmation that configured enterprise providers retain zero prompt data.
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.zdr_attestation_confirmed}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, zdr_attestation_confirmed: e.target.checked }))
                }
                className="mt-0.5 h-4 w-4 accent-indigo-500"
              />
            </label>

            <label className="flex items-start justify-between gap-3 rounded-xl border border-amber-400/25 bg-amber-500/[0.05] p-3 cursor-pointer">
              <div>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-200">
                  Allow Synthetic Sandbox Keys
                  <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] uppercase">
                    Sandbox / Synthetic Data Only
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-amber-100/75">
                  Permits dev/sandbox keys only when HIPAA Strict Mode is off. Never use with real PHI.
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.allow_synthetic_sandbox_keys}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    allow_synthetic_sandbox_keys: e.target.checked,
                  }))
                }
                className="mt-0.5 h-4 w-4 accent-amber-500"
              />
            </label>
          </div>

          {!form.hipaa_strict_mode && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
              <div>
                <span className="font-semibold">HIPAA Strict Mode is disabled.</span> Unverified
                or consumer LLM routes will not be hard-blocked. Keep Strict Mode enabled for all
                production clinical communities handling real PHI.
              </div>
            </div>
          )}
        </div>

        {/* Provider & Credentials (Hidden raw API keys in Managed BAA mode; full BYO-AI + BAA Attestations in Enterprise BYO-AI mode) */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-[var(--accent-primary)]" />
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                {form.ai_deployment_mode === 'managed_baa'
                  ? 'Symphony Managed BAA Gateway'
                  : 'Enterprise BYO-AI Provider, Credentials & BAA Attestations'}
              </h3>
            </div>
            {form.ai_deployment_mode === 'managed_baa' && (
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                  baaConfirmed && zdrConfirmed
                    ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-400/35 bg-amber-500/10 text-amber-300'
                }`}
              >
                <ShieldCheck className="h-3 w-3" />
                {form.provider === 'local'
                  ? 'Local · No Egress · BAA/ZDR N/A'
                  : baaConfirmed && zdrConfirmed
                    ? 'Zero API Key Setup · BAA + ZDR Verified'
                    : `BAA ${baaConfirmed ? 'Confirmed' : 'Not Verified'} · ZDR ${zdrConfirmed ? 'Confirmed' : 'Not Confirmed'}`}
              </span>
            )}
          </div>

          {form.ai_deployment_mode === 'managed_baa' && !isPlatformDefaultScope ? (
            <div className="space-y-3">
              <div className="rounded-xl border border-emerald-400/25 bg-emerald-500/[0.06] p-3.5 text-xs text-emerald-100">
                Inference is routed through Symphony&apos;s HIPAA-compliant managed gateway under your
                master Business Associate Agreement with Zero Data Retention enabled. Switch to{' '}
                <span className="font-semibold">Enterprise BYO-AI Mode</span> above only if your
                organization requires direct cloud billing or custom VPC model endpoints.
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 text-[11px] text-[var(--text-secondary)]">
                Lyric AI is currently{' '}
                <span className="font-semibold text-[var(--text-primary)]">
                  {aiEnabled ? 'ENABLED' : 'DISABLED'}
                </span>{' '}
                for this scope. Use the single master switch in the{' '}
                <span className="font-semibold">Effective AI Route</span> banner above to
                enable or disable Lyric AI &amp; agentic workflows; select{' '}
                <span className="font-semibold">Enterprise BYO-AI Mode</span> above to configure a
                custom endpoint, API key, and BAA/ZDR attestations.
              </div>
            </div>
          ) : (
            (canEditCredentials || isPlatformDefaultScope) ? (
              <>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                LLM Provider
              </label>
              <select
                value={form.provider}
                onChange={(e) => {
                  const newProvider = e.target.value;
                  const firstModel = (MODEL_OPTIONS[newProvider] ?? MODEL_OPTIONS.local)[0]?.value ?? '';
                  setForm((prev) => ({
                    ...prev,
                    provider: newProvider,
                    model: firstModel,
                    base_url:
                      newProvider === 'nvidia-nim'
                        ? prev.base_url || 'https://integrate.api.nvidia.com/v1'
                        : BASE_URL_PROVIDERS.has(newProvider)
                          ? prev.base_url
                          : '',
                  }));
                }}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                {PROVIDER_OPTIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                Model ID <span className="font-normal text-[var(--text-muted)]">(Preset or Custom)</span>
              </label>
              <input
                type="text"
                list={`ai-model-presets-${form.provider}`}
                value={isCustomModel ? customModelValue : form.model}
                onChange={(e) => {
                  const val = e.target.value;
                  setCustomModelValue(val);
                  setForm((prev) => ({ ...prev, model: val }));
                }}
                placeholder="Pick a preset or type any custom model ID…"
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
              <datalist id={`ai-model-presets-${form.provider}`}>
                {providerModelOptions
                  .filter((m) => m.value !== 'custom')
                  .map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
              </datalist>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {providerModelOptions
                  .filter((m) => m.value !== 'custom')
                  .slice(0, 3)
                  .map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => {
                        setCustomModelValue('');
                        setForm((prev) => ({ ...prev, model: m.value }));
                      }}
                      className={`rounded-md border px-2 py-0.5 text-[10px] font-medium cursor-pointer ${
                        form.model === m.value
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {m.label.split('(')[0].trim()}
                    </button>
                  ))}
              </div>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                API Base URL {form.provider === 'nvidia-nim' ? '(NVIDIA NIM)' : '(OpenAI-compatible)'}
              </label>
              <input
                type="url"
                value={form.base_url}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, base_url: e.target.value }))}
                placeholder={
                  form.provider === 'nvidia-nim'
                    ? 'https://integrate.api.nvidia.com/v1'
                    : 'https://api.openai.com/v1'
                }
                className={`w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none ${
                  !isBaseUrlProvider ? 'opacity-50 cursor-not-allowed' : ''
                }`}
                disabled={!isBaseUrlProvider}
              />
              <p className={`mt-1 text-[10px] text-[var(--text-muted)] ${!isBaseUrlProvider ? 'opacity-60' : ''}`}>
                {form.provider === 'nvidia-nim'
                  ? 'Leave default for NVIDIA hosted cloud NIM (nvapi-... key). Change only for self-hosted NIM containers.'
                  : isBaseUrlProvider
                    ? 'Leave blank to use the provider default endpoint.'
                    : 'Custom base URL is only used for OpenAI-compatible providers (openai, local, nvidia-nim).'}
              </p>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)]">
                API Key
              </label>
              <button
                type="button"
                onClick={() => setShowKey(!showKey)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {showKey ? 'Hide' : 'Show'}
              </button>
            </div>
            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={form.api_key}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, api_key: e.target.value }))}
                placeholder={hasKey ? '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022 (key stored \u2014 leave blank to keep)' : 'sk-…'}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
              {hasKey && (
                <span className="absolute right-3 top-2.5 text-[10px] text-[var(--text-muted)]">
                  Stored: {maskedKey}
                </span>
              )}
            </div>
            <p className="mt-1 text-[10px] text-[var(--text-muted)]">
              The key is encrypted at rest (Fernet/AES-256) and is never returned
              in API responses. Only a masked suffix is shown above.
            </p>
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 text-[11px] text-[var(--text-secondary)]">
            Enterprise BYO-AI provider, endpoint, API key, and BAA/ZDR attestation controls are
            active below. Lyric AI enable/disable is controlled by the single master switch in the
            Effective AI Route banner above.
          </div>

          {/* Per-Provider BAA & ZDR Attestations */}
          <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  Enterprise BAA &amp; Zero Data Retention Attestations
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Confirm active BAA and ZDR agreements per provider route so HIPAA Strict Mode
                  permits outbound traffic.
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {BAA_PROVIDER_CATALOG.map((p) => {
                const att = form.baa_provider_attestations[p.key] ?? {};
                const badgeCls =
                  p.tier === 'baa_eligible'
                    ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                    : p.tier === 'enterprise_zdr'
                      ? 'border-indigo-400/35 bg-indigo-500/10 text-indigo-200'
                      : 'border-amber-400/35 bg-amber-500/10 text-amber-200';
                return (
                  <div
                    key={p.key}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-[var(--text-primary)]">
                          {p.label}
                        </div>
                        <div className="text-[10.5px] text-[var(--text-muted)]">{p.desc}</div>
                      </div>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[9.5px] font-semibold ${badgeCls}`}
                      >
                        {p.badge}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 pt-1 text-[11px]">
                      <label className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(att.baa_signed)}
                          onChange={(e) =>
                            toggleProviderAttestation(p.key, 'baa_signed', e.target.checked)
                          }
                          className="h-3.5 w-3.5 accent-emerald-500"
                        />
                        BAA Signed
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(att.zdr_enabled)}
                          onChange={(e) =>
                            toggleProviderAttestation(p.key, 'zdr_enabled', e.target.checked)
                          }
                          className="h-3.5 w-3.5 accent-indigo-500"
                        />
                        ZDR Enabled
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          </>
        ) : (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-[var(--text-muted)]" />
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">Managed by Corporate</div>
                <div className="text-[11px] text-[var(--text-muted)]">AI provider, model, base URL, and API key are controlled by {activeOrgName}. Per-community overrides are disabled.</div>
              </div>
            </div>
          </div>
        )
    )
    }
        </div>

        {/* Neuro-Architected System 1 <-> System 2 Continuum (Migration 045) */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
            <div className="flex items-center gap-2">
              <Brain className="h-4 w-4 text-indigo-400" />
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Neuro-Architected System 1 ↔ System 2 Continuum
              </h3>
            </div>
            <span className="rounded-full border border-indigo-400/30 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[10px] text-indigo-200">
              Deterministic → System 1 → System 2
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 space-y-2.5">
              <div className="text-xs font-semibold text-emerald-300">
                System 1 — Fast / Low-Cost Routine Sweeps
              </div>
              <div className="grid grid-cols-1 gap-2">
                <div>
                  <label className="block text-[10.5px] font-semibold text-[var(--text-secondary)] mb-1">
                    System 1 Provider
                  </label>
                  <select
                    value={form.system1_provider}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, system1_provider: e.target.value }))
                    }
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    {PROVIDER_OPTIONS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10.5px] font-semibold text-[var(--text-secondary)] mb-1">
                    System 1 Model ID
                  </label>
                  <input
                    type="text"
                    value={form.system1_model}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, system1_model: e.target.value }))
                    }
                    placeholder="e.g. nvidia/nemotron-3.5-lightning-30b-a3b"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                  />
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 space-y-2.5">
              <div className="text-xs font-semibold text-indigo-300">
                System 2 — Frontier Clinical Reasoning
              </div>
              <div className="grid grid-cols-1 gap-2">
                <div>
                  <label className="block text-[10.5px] font-semibold text-[var(--text-secondary)] mb-1">
                    System 2 Provider
                  </label>
                  <select
                    value={form.system2_provider}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, system2_provider: e.target.value }))
                    }
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    {PROVIDER_OPTIONS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10.5px] font-semibold text-[var(--text-secondary)] mb-1">
                    System 2 Model ID
                  </label>
                  <input
                    type="text"
                    value={form.system2_model}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, system2_model: e.target.value }))
                    }
                    placeholder="e.g. claude-3-7-sonnet-latest"
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-primary)]"
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[var(--text-primary)]">
                Dynamic Escalation Threshold
              </label>
              <span className="rounded-md border border-indigo-400/35 bg-indigo-500/10 px-2 py-0.5 font-mono text-xs font-semibold text-indigo-200">
                {form.routing_escalation_threshold.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={form.routing_escalation_threshold}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  routing_escalation_threshold: parseFloat(e.target.value),
                }))
              }
              className="w-full h-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] appearance-none cursor-pointer accent-indigo-500"
            />
            <p className="text-[11px] text-[var(--text-secondary)]">
              Routine checks resolve deterministically at zero LLM cost; moderate signals route to{' '}
              <span className="font-semibold text-emerald-300">System 1</span>; complexity scores
              above <span className="font-mono text-indigo-200">{form.routing_escalation_threshold.toFixed(2)}</span>{' '}
              escalate automatically to <span className="font-semibold text-indigo-300">System 2</span>.
            </p>
          </div>
        </div>

        {/* Compliance & Governance */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-4 space-y-4">
          <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-3">
            <ShieldAlert className="h-4 w-4 text-[var(--accent-primary)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Compliance & Trust Tier
            </h3>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                Trust Tier
              </label>
              <select
                value={form.compliance_trust_tier}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, compliance_trust_tier: e.target.value }))}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                {COMPLIANCE_TIER_OPTIONS.map((tier) => (
                  <option key={tier.value} value={tier.value}>
                    {tier.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[10px] text-[var(--text-muted)]">
                {COMPLIANCE_TIER_OPTIONS.find((t) => t.value === form.compliance_trust_tier)?.desc ?? ''}
              </p>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                Reasoning Effort
              </label>
              <select
                value={form.reasoning_effort}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, reasoning_effort: e.target.value }))}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                {REASONING_EFFORT_OPTIONS.map((e) => (
                  <option key={e.value} value={e.value}>
                    {e.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[10px] text-[var(--text-muted)]">
                Passed to the LLM provider as reasoning effort / thinking budget.
              </p>
            </div>

          <div>
            <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
              HITL Confidence Threshold
            </label>
            <div className="flex items-center gap-2">
              <input
                type="range"
                min="0.50"
                max="0.99"
                step="0.01"
                value={form.hitl_confidence_threshold}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    hitl_confidence_threshold: parseFloat(e.target.value),
                  }))}
                className="w-full h-2 border border-[var(--border-subtle)] bg-[var(--bg-input)] rounded-lg appearance-none cursor-pointer accent-[var(--accent-primary)]"
              />
              <span className="font-mono text-xs text-[var(--text-primary)]">
                {form.hitl_confidence_threshold.toFixed(2)}
              </span>
            </div>
            <p className="mt-1 text-[10px] text-[var(--text-muted)]">
              Parsed orders below this confidence require mandatory human-in-the-loop review.
            </p>
          </div>
        </div>
        </div>

        {/* Intent Routing */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-4 space-y-4">
          <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-3">
            <Zap className="h-4 w-4 text-[var(--accent-primary)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Lyric Intent Routing Overrides
            </h3>
          </div>
          <p className="text-[10px] text-[var(--text-muted)] mb-3">
            Optional per-intent provider/model overrides. Keys are core_ai intent
            names; values are JSON objects with provider and model fields. Leave
            blank to use the default provider above.
          </p>
          <textarea
            rows={4}
            value={form.intent_routing}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, intent_routing: e.target.value }))}
            placeholder='{ "medication_order_parse": { "provider": "openai", "model": "gpt-4o" } }'
            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
          />
          <p className="mt-1 text-[10px] text-[var(--text-muted)]">
            Valid JSON required. Invalid JSON will be ignored on save.
          </p>
        </div>

        {/* Live Backend PHI Shield Preview (POST /api/v1/agentic/privacy-shield/preview) */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Live HIPAA Privacy Shield Preview
              </h3>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setSampleText(
                    'Resident Jane Doe (SYNTH-0001, age 93) in Room AL-204 had BP 154/88 on 2026-12-12; hold Metoprolol 25mg if SBP < 100.'
                  )
                }
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Load Synthetic Sample
              </button>
              <button
                type="button"
                disabled={previewingShield || !sampleText.trim()}
                onClick={() => void handleRunShieldPreview()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-3 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50 cursor-pointer"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {previewingShield ? 'Validating…' : 'Preview Shield & Route'}
              </button>
            </div>
          </div>

          <p className="text-[11px] text-[var(--text-secondary)]">
            Runs the live backend Safe Harbor redaction &amp; HIPAA route check without calling any
            external LLM. Paste synthetic text below to inspect redaction counts and route decision.
          </p>

          <textarea
            rows={3}
            value={sampleText}
            onChange={(e) => setSampleText(e.target.value)}
            placeholder="Paste sample synthetic clinical text…"
            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
          />

          {shieldPreview ? (
            <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] font-semibold ${
                      shieldPreview.route_decision.startsWith('allow')
                        ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                        : 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                    }`}
                  >
                    Route: {shieldPreview.route_decision}
                  </span>
                  <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                    BAA: {shieldPreview.baa_signed ? 'Verified' : 'Unverified'}
                  </span>
                  <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                    ZDR: {shieldPreview.zdr_enabled ? 'Confirmed' : 'Unconfirmed'}
                  </span>
                </div>
                <span className="text-[11px] text-[var(--text-secondary)]">
                  {shieldPreview.reason}
                </span>
              </div>

              {Object.keys(shieldPreview.redacted_counts ?? {}).length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {Object.entries(shieldPreview.redacted_counts).map(([k, count]) => (
                    <span
                      key={k}
                      className="rounded-md border border-indigo-400/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] text-indigo-200"
                    >
                      {k}: {count}
                    </span>
                  ))}
                </div>
              )}

              <div>
                <div className="text-[10.5px] font-semibold text-[var(--text-muted)] mb-1">
                  Safe Harbor Minimized Payload
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5 font-mono text-xs text-[var(--text-primary)] whitespace-pre-wrap break-words">
                  {shieldPreview.sanitized_instruction ?? maskFallbackPrompt(sampleText)}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-input)]/60 p-3 font-mono text-[11px] text-[var(--text-muted)]">
              Local preview: {maskFallbackPrompt(sampleText)} — click{' '}
              <span className="text-emerald-300">Preview Shield &amp; Route</span> to run full
              Safe Harbor &amp; HIPAA Strict Mode verification.
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-4 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={handleTest}
            disabled={testing || !hasKey}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition disabled:opacity-45 cursor-pointer"
          >
            <Zap className="h-3.5 w-3.5" />
            {testing ? 'Testing…' : 'Test Connection'}
          </button>
          <button
            type="submit"
            disabled={saving}
            style={{ backgroundColor: 'var(--accent-primary)' }}
            className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-45 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? t.common.loading ?? 'Saving…' : 'Save Changes'}
          </button>
        </div>
      </form>

      {testResult && (
        <div className={`rounded-xl border p-3 space-y-2 ${
          testResult.success
            ? 'border-emerald-500/30 bg-emerald-500/10'
            : 'border-rose-500/30 bg-rose-500/10'
        }`}>
          <div className="flex items-center gap-2">
            {testResult.success ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
            )}
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              {testResult.success ? 'Connection Test Passed' : 'Connection Test Failed'}
            </span>
          </div>
          <p className="text-[10px] text-[var(--text-secondary)]">
            {testResult.error ?? `Provider responded in ~${testResult.latency_ms ?? 0}ms`}
          </p>
        </div>
      )}

      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-2">
          Current Configuration
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-[10.5px]">
          <div>
            <span className="text-[var(--text-muted)]">Provider:</span>{' '}
            <span className="font-mono text-[var(--text-primary)]">{settings.provider}</span>
          </div>
          <div>
            <span className="text-[var(--text-muted)]">Model:</span>{' '}
            <span className="font-mono text-[var(--text-primary)]">
              {settings.model || '—'}
            </span>
          </div>
          <div>
            <span className="text-[var(--text-muted)]">Base URL:</span>{' '}
            <span className="font-mono text-[var(--text-primary)]">
              {settings.base_url || 'default'}
            </span>
          </div>
          <div>
            <span className="text-[var(--text-muted)]">API Key:</span>{' '}
            <span className="font-mono text-[var(--text-primary)]">
              {hasKey ? 'Configured (' + maskedKey + ')' : 'Not set'}
            </span>
          </div>
          <div>
            <span className="text-[var(--text-muted)]">Trust Tier:</span>{' '}
            <span className="font-mono text-[var(--text-primary)]">
              {settings.compliance_trust_tier}
            </span>
          </div>
          <div>
            <span className="text-[var(--text-muted)]">Reasoning Effort:</span>{' '}
            <span className="font-mono text-[var(--text-primary)]">
              {settings.reasoning_effort}
            </span>
          </div>
          <div>
            <span className="text-[var(--text-muted)]">HITL Threshold:</span>{' '}
            <span className="font-mono text-[var(--text-primary)]">
              {settings.hitl_confidence_threshold?.toFixed(2) ?? '0.85'}
            </span>
          </div>
          <div>
            <span className="text-[var(--text-muted)]">Status:</span>{' '}
            <span
              className={`font-mono font-semibold ${
                settings.is_enabled ? 'text-emerald-400' : 'text-[var(--text-secondary)]'
              }`}
            >
              {settings.is_enabled ? 'Enabled' : 'Disabled'}
            </span>
          </div>
        </div>
      </div>

      </>
      )}

      {/* Safe Per-Community AI Feature Toggles (always editable per FAC ID without altering BAA credentials) */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Per-Community AI Feature Toggles · {activeProperty?.name ?? (liveOrgId ? activeOrgName : activeCommunity.name)}
            </h3>
            <p className="text-xs text-[var(--text-secondary)]">
              Toggle individual AI workflows for this facility without changing Corporate BAA credentials.
            </p>
          </div>
          {savingToggles && (
            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">Saving…</span>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {FEATURE_TOGGLE_DEFS.filter(
            (def) => !def.clinicalOnly || (settings.clinical_enabled ?? isActivePropertyClinical)
          ).map((def) => {
            const enabled = Boolean(featureToggles[def.key]);
            return (
              <label
                key={def.key}
                className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 cursor-pointer"
              >
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">{def.label}</div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">{def.desc}</div>
                </div>
                <input
                  type="checkbox"
                  checked={enabled}
                  disabled={savingToggles}
                  onChange={(e) => void handleToggleFeature(def.key, e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[var(--accent-primary)]"
                />
              </label>
            );
          })}
        </div>
      </section>

      {/* Recent Privacy Shield Events (GET /api/v1/agentic/privacy-shield/events — counts only, never raw PHI) */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              Recent Privacy Shield Events
            </h3>
            <p className="text-xs text-[var(--text-secondary)]">
              Live route decisions and Safe Harbor redaction entity counts from{' '}
              <span className="font-mono">core_ai.phi_shield_events</span> — zero raw PHI logged.
            </p>
          </div>
          <button
            type="button"
            disabled={loadingShieldEvents}
            onClick={() => void refreshShieldEvents()}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <RefreshCw className={`h-3 w-3 ${loadingShieldEvents ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {shieldEvents.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-4 py-3 text-xs text-[var(--text-muted)]">
            No Privacy Shield events recorded yet for this organization.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
                <tr>
                  <th className="px-3 py-2">Timestamp</th>
                  <th className="px-3 py-2">Provider / Model</th>
                  <th className="px-3 py-2">Route Decision</th>
                  <th className="px-3 py-2">Redacted Entity Counts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {shieldEvents.slice(0, 15).map((ev) => {
                  const isAllowed = ev.route_decision.startsWith('allow');
                  const counts = Object.entries(ev.redacted_entity_counts ?? {});
                  return (
                    <tr key={ev.id}>
                      <td className="px-3 py-2 font-mono text-[11px] text-[var(--text-secondary)] whitespace-nowrap">
                        {new Date(ev.created_at).toLocaleString()}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-[var(--text-primary)]">
                        {ev.provider}
                        {ev.model_id ? ` · ${ev.model_id}` : ''}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                            isAllowed
                              ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                              : 'border-rose-400/35 bg-rose-500/10 text-rose-300'
                          }`}
                        >
                          {ev.route_decision}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        {counts.length === 0 ? (
                          <span className="text-[11px] text-[var(--text-muted)]">None</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {counts.map(([entity, n]) => (
                              <span
                                key={entity}
                                className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
                              >
                                {entity}: {n}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Per-Property AI Usage & Cost Attribution (30-day rollup) */}
      {usageSummary && (
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <BarChart3 className="h-4 w-4 text-[var(--accent-primary)]" />
                Per-Property AI Usage &amp; Cost Attribution (Last {usageSummary.days}d)
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Attributed by FAC ID in <span className="font-mono">core_ai.usage_ledger</span> for
                HIPAA § 164.312(b) auditability and property chargebacks.
              </p>
            </div>
            <div className="flex items-center gap-3 font-mono text-xs text-[var(--text-primary)]">
              <span>{usageSummary.total_calls} calls</span>
              <span>{usageSummary.total_tokens.toLocaleString()} tok</span>
              <span className="text-emerald-400">
                ${usageSummary.total_estimated_cost_usd.toFixed(4)}
              </span>
            </div>
          </div>

          {usageSummary.rows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-4 py-3 text-xs text-[var(--text-muted)]">
              No AI inference calls recorded in the last {usageSummary.days} days.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
                  <tr>
                    <th className="px-3 py-2">FAC ID / Property</th>
                    <th className="px-3 py-2">Model</th>
                    <th className="px-3 py-2">Feature</th>
                    <th className="px-3 py-2 text-right">Calls</th>
                    <th className="px-3 py-2 text-right">Tokens</th>
                    <th className="px-3 py-2 text-right">Est. Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {usageSummary.rows.map((r, idx) => (
                    <tr key={`${r.facility_id ?? 'corp'}-${r.model}-${r.feature_key}-${idx}`}>
                      <td className="px-3 py-2 font-medium text-[var(--text-primary)]">
                        {r.facility_name || 'Corporate / Org-Wide'}
                        {r.fac_code && (
                          <span className="ml-1.5 font-mono text-[10px] text-emerald-300">
                            {r.fac_code}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-[var(--text-secondary)]">
                        {r.model || 'local'}
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-[var(--text-secondary)]">
                        {r.feature_key}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{r.call_count}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {r.total_tokens.toLocaleString()}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-400">
                        ${r.estimated_cost_usd.toFixed(4)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {!isRestrictedChildCommunity && (advancedGovernanceEnabled ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Enterprise Module Flags
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Dormant sleep-mode modules. Flip a switch to turn the module on live for enterprise demos.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label
              className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 cursor-pointer"
            >
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  MCP 2026-07-28 Console
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  RFC 9728 resource server, CIMD clients &amp; resource-bound tokens.
                </div>
              </div>
              <input
                type="checkbox"
                checked={Boolean(settings.enable_mcp_console)}
                onChange={(e) =>
                  void handleToggleModuleFlag('enable_mcp_console', e.target.checked)
                }
                className="mt-0.5 h-4 w-4 accent-[var(--accent-primary)]"
              />
            </label>
            <label
              className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 cursor-pointer"
            >
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  Skill Certifications
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                  Verifiable SHA-256 skill certifications &amp; nurse continual-learning gates.
                </div>
              </div>
              <input
                type="checkbox"
                checked={Boolean(settings.enable_skill_certifications)}
                onChange={(e) =>
                  void handleToggleModuleFlag(
                    'enable_skill_certifications',
                    e.target.checked
                  )
                }
                className="mt-0.5 h-4 w-4 accent-[var(--accent-primary)]"
              />
            </label>
          </div>
          <p className="text-[11px] text-[var(--text-secondary)]">
            Use the single <span className="font-semibold">Enterprise Governance Mode</span> switch
            at the top of this page to return to Essentials Mode.
          </p>
        </div>
      ) : (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="inline-flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider text-[var(--accent-primary)]">
                <Sparkles className="h-3.5 w-3.5" />
                {isPlatformDefaultScope
                  ? 'Platform Default AI · Symphony Orchestrator'
                  : 'Lyric AI · HIPAA Managed BAA'}
              </div>
              <h2 className="mt-0.5 font-serif text-2xl text-[var(--text-primary)]">
                {isPlatformDefaultScope
                  ? 'Platform Default AI (Symphony Managed BAA — inherited by all communities unless overridden)'
                  : `Lyric AI · ${aiEnabled ? 'Active' : 'Disabled'} (HIPAA Managed BAA)`}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                {isPlatformDefaultScope
                  ? 'Save Symphony’s managed BAA provider, model (e.g. NVIDIA NIM / Nemotron), and encrypted API key here. Every community inherits this gateway automatically unless overridden.'
                  : 'Calm default experience for small and independent communities. One switch governs Lyric AI for this community; upgrade unlocks Enterprise Cockpit governance.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!isPlatformDefaultScope && settings.source === 'platform_default' && (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  Inherited · Symphony Managed BAA
                </span>
              )}
              <span
                style={{
                  backgroundColor: aiEnabled
                    ? 'var(--accent-success-soft)'
                    : 'var(--accent-warm-soft)',
                  color: aiEnabled ? 'var(--accent-success)' : 'var(--accent-warm)',
                }}
                className={`rounded-full border border-[var(--border-subtle)] px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                  hasLiveKey
                    ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-400/35 bg-amber-500/10 text-amber-300'
                }`}
              >
                {offlinePill}
              </span>
            </div>
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {isPlatformDefaultScope ? (
            <form onSubmit={handleSave} className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                    Platform Default Provider
                  </label>
                  <select
                    value={form.provider}
                    onChange={(e) => {
                      const newProvider = e.target.value;
                      const firstModel = (MODEL_OPTIONS[newProvider] ?? MODEL_OPTIONS.local)[0]?.value ?? '';
                      setForm((prev) => ({
                        ...prev,
                        provider: newProvider,
                        model: firstModel,
                        base_url:
                          newProvider === 'nvidia-nim'
                            ? prev.base_url || 'https://integrate.api.nvidia.com/v1'
                            : BASE_URL_PROVIDERS.has(newProvider)
                              ? prev.base_url
                              : '',
                      }));
                    }}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  >
                    {PROVIDER_OPTIONS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                    Model ID <span className="font-normal text-[var(--text-muted)]">(Preset or Custom)</span>
                  </label>
                  <input
                    type="text"
                    list={`platform-ai-model-presets-${form.provider}`}
                    value={isCustomModel ? customModelValue : form.model}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCustomModelValue(val);
                      setForm((prev) => ({ ...prev, model: val }));
                    }}
                    placeholder="e.g. nvidia/nemotron-3.5-lightning-30b-a3b"
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                  <datalist id={`platform-ai-model-presets-${form.provider}`}>
                    {providerModelOptions
                      .filter((m) => m.value !== 'custom')
                      .map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                  </datalist>
                </div>

                {isBaseUrlProvider && (
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                      API Base URL {form.provider === 'nvidia-nim' ? '(NVIDIA NIM)' : '(OpenAI-compatible)'}
                    </label>
                    <input
                      type="url"
                      value={form.base_url}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, base_url: e.target.value }))
                      }
                      placeholder={
                        form.provider === 'nvidia-nim'
                          ? 'https://integrate.api.nvidia.com/v1'
                          : 'https://api.openai.com/v1'
                      }
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  </div>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="block text-[11px] font-semibold text-[var(--text-secondary)]">
                    Platform Managed BAA API Key
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowKey(!showKey)}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {showKey ? 'Hide' : 'Show'}
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showKey ? 'text' : 'password'}
                    value={form.api_key}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, api_key: e.target.value }))
                    }
                    placeholder={
                      hasKey
                        ? '•••••••• (key stored — leave blank to keep)'
                        : 'nvapi-… or provider API key'
                    }
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                  {hasKey && (
                    <span className="absolute right-3 top-2.5 text-[10px] text-[var(--text-muted)]">
                      Stored: {maskedKey}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  Lyric AI is currently{' '}
                  <span className="font-semibold text-[var(--text-primary)]">
                    {aiEnabled ? 'ENABLED' : 'DISABLED'}
                  </span>{' '}
                  — use the master switch in the Effective AI Route banner above.
                </span>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleTest}
                    disabled={testing || (!hasKey && !form.api_key.trim())}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition disabled:opacity-45 cursor-pointer"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    {testing ? 'Testing…' : 'Test Connection'}
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                    className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-45 cursor-pointer"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {saving ? t.common.loading ?? 'Saving…' : 'Save Platform Default'}
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 text-[11px] text-[var(--text-secondary)]">
              Lyric AI is{' '}
              <span className="font-semibold text-[var(--text-primary)]">
                {aiEnabled ? 'ENABLED' : 'DISABLED'}
              </span>{' '}
              for this community. Use the single master switch in the{' '}
              <span className="font-semibold">Effective AI Route</span> banner above to change
              this state.
            </div>
          )}

          {aiEnabled && !hasLiveKey && (
            <div className="rounded-xl border border-amber-400/25 bg-amber-500/[0.05] p-3 text-xs text-amber-200">
              No live LLM key configured. Deterministic offline fallbacks are active; no provider will receive PHI
              until a Platform Default key or Enterprise BYO-AI key is connected.
            </div>
          )}
          <p className="border-t border-[var(--border-subtle)] pt-4 text-[11px] text-[var(--text-secondary)]">
            Need BYO-AI endpoints, API keys, or BAA/ZDR attestations? Use the single{' '}
            <span className="font-semibold">Enterprise Governance Mode</span> switch at the top of
            this page, then select Enterprise BYO-AI Mode.
          </p>
        </div>
      ))}
    </div>
  );
};