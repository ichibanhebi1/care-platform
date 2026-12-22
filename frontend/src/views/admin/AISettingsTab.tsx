import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Building2,
  CheckCircle2,
  Lock,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  deleteAIFacilityOverride,
  fetchAISettings,
  fetchAIUsageAttribution,
  testAISettingsConnection,
  updateAIFacilityOverride,
  updateAIOrgDefaults,
  updateAISettings,
  type AITestRequest,
  type AITestResponse,
  type AIUsageSummaryRead,
  type OrgAISettingsRead,
  type OrgAISettingsUpdate,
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
    label: 'eMAR Copilot & Clinical Guards',
    desc: 'RxNorm/openFDA grounding, duplicate therapy checks, and hold-rule suggestions.',
    clinicalOnly: true,
  },
];

export const AISettingsTab: React.FC = () => {
  const {
    activeCommunity,
    activeProperty,
    activePropertyId,
    isActiveOrgCorporation,
    isActivePropertyClinical,
    platformOrganizations,
    getApiClientContext,
    pushToast,
    t,
  } = useSymphony();
  const { orgId: liveOrgId, enteredOrgName } = useLiveAuth();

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
  const [reverting, setReverting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<AITestResponse | null>(null);
  const [sampleText, setSampleText] = useState('');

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

    return () => {
      cancelled = true;
    };
  }, [getApiClientContext, resolvedFacilityId]);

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
      };
      const isCorp = settings?.is_corporation ?? isActiveOrgCorporation;
      const ctx = getApiClientContext();
      const res =
        isCorp && editScope === 'org_default'
          ? await updateAIOrgDefaults(payload, ctx)
          : resolvedFacilityId
            ? await updateAIFacilityOverride(payload, ctx, resolvedFacilityId)
            : await updateAISettings(payload, ctx);
      setSettings(res.data);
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
      pushToast({
        title: 'Community AI feature updated',
        detail: `${key.replace(/_/g, ' ')} ${nextVal ? 'enabled' : 'disabled'} for ${activeProperty?.name ?? activeCommunity.name}`,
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

  if (!settings) return null;

  const maskedKey = settings.api_key_masked || null;
  const hasKey = settings.has_api_key;

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-wider text-[var(--accent-primary)]">
              <Sparkles className="h-3.5 w-3.5" />
              {settings.is_corporation ?? isActiveOrgCorporation
                ? 'Corporate AI Defaults & BAA Governance'
                : 'BYO-Model Configuration'}
            </div>
            <h2 className="mt-0.5 font-serif text-2xl text-[var(--text-primary)]">
              {t.adminHub.aiSettingsTitle ?? 'AI / Lyric Model Settings'}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              {settings.is_corporation ?? isActiveOrgCorporation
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
            {activeProperty !== null && settings.allow_facility_ai_override ? (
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
                    ? `Using Corporate AI Settings · Enforced by ${activeOrgName}`
                    : `Corporate AI Defaults · ${activeOrgName}`}
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              {settings.can_edit_corp_defaults && editScope === 'org_default' && (
                <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.allow_facility_ai_override}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        allow_facility_ai_override: e.target.checked,
                      }))
                    }
                    className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                  />
                  Allow per-community AI model/key overrides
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
                  Use Corporate AI Settings
                </button>
              )}
            </div>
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
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-4 space-y-4">
          <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-3">
            <Lock className="h-4 w-4 text-[var(--accent-primary)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Provider & Credentials
            </h3>
          </div>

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

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.is_enabled}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, is_enabled: e.target.checked }))}
              className="rounded border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--accent-primary)] focus:ring-[var(--accent-primary)]"
            />
            <label className="text-[11px] font-semibold text-[var(--text-secondary)] cursor-pointer select-none">
              Enable Lyric AI provider for this organization
            </label>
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
                className="w-full h-2 bg-[var(--bg-input)] rounded-lg appearance-none cursor-pointer accent-[var(--accent-primary)]"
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

        {/* Live HIPAA / SOX Pre-Flight Tokenization Airlock Preview (Tier C scrubbing) */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-4 space-y-4">
          <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-3">
            <ShieldAlert className="h-4 w-4 text-[var(--accent-primary)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Tokenization Airlock Preview (Tier C)
            </h3>
          </div>
          <p className="text-[10px] text-[var(--text-muted)] mb-3">
            Test how PHI/PII is scrubbed before reaching the LLM. Enter sample
            text with resident names, room numbers, or unit identifiers to see
            the pre-flight de-identification in action.
          </p>
          <div className="space-y-3">
            <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
              Sample Text (with PHI)
            </label>
            <textarea
              rows={3}
              value={sampleText}
              onChange={(e) =>
                setSampleText(e.target.value)}
              placeholder="e.g., Peter Abbott in Unit 102 needs Insulin lispro 10 units AC & HS"
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
            <div className="flex items-start gap-3">
              <div className="flex-1">
                <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1.5">
                  Scrubbed Output (Tier C)
                </label>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[#0B0F17] p-3 font-mono text-xs text-[var(--text-secondary)] break-words whitespace-pre-wrap">
                  {maskFallbackPrompt(sampleText)}
                </div>
              </div>
              <div className="flex-none">
                <button
                  type="button"
                  onClick={() => setSampleText('Peter Abbott in Unit 102 needs Insulin lispro 10 units AC & HS')}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition cursor-pointer"
                >
                  Load Sample
                </button>
              </div>
            </div>
          </div>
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

      {/* Safe Per-Community AI Feature Toggles (always editable per FAC ID without altering BAA credentials) */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Per-Community AI Feature Toggles · {activeProperty?.name ?? activeCommunity.name}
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
    </div>
  );
};