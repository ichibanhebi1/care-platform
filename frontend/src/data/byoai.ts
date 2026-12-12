export type ComplianceTrustTier = 'tier-a' | 'tier-b' | 'tier-c';

export interface ByoaiProviderConfig {
  id: string;
  vendor:
    | 'Google Gemini / Vertex AI'
    | 'Anthropic Claude'
    | 'OpenAI'
    | 'xAI Grok'
    | 'NVIDIA NIM'
    | 'Local / Self-Hosted (Ollama / vLLM)';
  model: string;
  endpoint: string;
  trustTier: ComplianceTrustTier;
  enabled: boolean;
  isActivePrimary: boolean;
  baaSigned: boolean;
  zeroDataRetention: boolean;
  supportedIntents: Array<'vision-ocr' | 'fast-extract' | 'deep-reasoning'>;
}

export const TRUST_TIER_META: Record<
  ComplianceTrustTier,
  {
    code: string;
    label: string;
    shortBadge: string;
    policySummary: string;
    requiresAirlockScrub: boolean;
  }
> = {
  'tier-a': {
    code: 'Tier A',
    label: 'Tier A: Local / Air-Gapped',
    shortBadge: 'Tier A · Air-Gapped',
    policySummary: 'Zero external egress. On-premise GPU inference; raw clinical payloads stay inside facility VLAN.',
    requiresAirlockScrub: false,
  },
  'tier-b': {
    code: 'Tier B',
    label: 'Tier B: BAA + Zero Data Retention',
    shortBadge: 'Tier B · BAA + ZDR',
    policySummary: 'Signed HIPAA Business Associate Agreement with contractual Zero Data Retention & TLS 1.3 X25519MLKEM768.',
    requiresAirlockScrub: false,
  },
  'tier-c': {
    code: 'Tier C',
    label: 'Tier C: Standard API — Strict Pre-Flight De-Identification Only',
    shortBadge: 'Tier C · Airlock Scrub',
    policySummary: 'Mandatory pre-flight HIPAA/SOX tokenization strips all names, rooms, IDs, and dollar amounts before egress.',
    requiresAirlockScrub: true,
  },
};

export const INITIAL_BYOAI_PROVIDERS: ByoaiProviderConfig[] = [
  {
    id: 'prov-local-vllm',
    vendor: 'Local / Self-Hosted (Ollama / vLLM)',
    model: 'qwen2.5-vl-32b-instruct (On-Prem)',
    endpoint: 'https://edge-gpu.willowbrook.internal:8443/v1',
    trustTier: 'tier-a',
    enabled: true,
    isActivePrimary: true,
    baaSigned: true,
    zeroDataRetention: true,
    supportedIntents: ['vision-ocr', 'fast-extract'],
  },
  {
    id: 'prov-gemini-vertex',
    vendor: 'Google Gemini / Vertex AI',
    model: 'gemini-2.5-pro (Vertex Private BAA)',
    endpoint: 'https://us-central1-aiplatform.googleapis.com/v1',
    trustTier: 'tier-b',
    enabled: true,
    isActivePrimary: false,
    baaSigned: true,
    zeroDataRetention: true,
    supportedIntents: ['vision-ocr', 'fast-extract', 'deep-reasoning'],
  },
  {
    id: 'prov-anthropic',
    vendor: 'Anthropic Claude',
    model: 'claude-3.7-sonnet (AWS Bedrock BAA)',
    endpoint: 'https://bedrock-runtime.us-west-2.amazonaws.com',
    trustTier: 'tier-b',
    enabled: true,
    isActivePrimary: false,
    baaSigned: true,
    zeroDataRetention: true,
    supportedIntents: ['fast-extract', 'deep-reasoning'],
  },
  {
    id: 'prov-nvidia-nim',
    vendor: 'NVIDIA NIM',
    model: 'meta/llama-3.3-70b-instruct-nim',
    endpoint: 'https://nim-cluster.willowbrook.internal/v1',
    trustTier: 'tier-a',
    enabled: true,
    isActivePrimary: false,
    baaSigned: true,
    zeroDataRetention: true,
    supportedIntents: ['fast-extract', 'deep-reasoning'],
  },
  {
    id: 'prov-openai',
    vendor: 'OpenAI',
    model: 'gpt-4o (Standard API · Airlock Scrubbed)',
    endpoint: 'https://api.openai.com/v1',
    trustTier: 'tier-c',
    enabled: true,
    isActivePrimary: false,
    baaSigned: false,
    zeroDataRetention: false,
    supportedIntents: ['fast-extract', 'deep-reasoning'],
  },
  {
    id: 'prov-xai-grok',
    vendor: 'xAI Grok',
    model: 'grok-3 (Standard API · Airlock Scrubbed)',
    endpoint: 'https://api.x.ai/v1',
    trustTier: 'tier-c',
    enabled: false,
    isActivePrimary: false,
    baaSigned: false,
    zeroDataRetention: false,
    supportedIntents: ['deep-reasoning'],
  },
];

export interface TokenizationPreviewResult {
  scrubbedText: string;
  replacements: Array<{ token: string; original: string; category: 'PHI' | 'SOX' | 'LOC' }>;
}

/**
 * Deterministic pre-flight HIPAA/SOX privacy airlock tokenizer preview.
 */
export function runPrivacyAirlockPreview(rawInput: string): TokenizationPreviewResult {
  const replacements: TokenizationPreviewResult['replacements'] = [];
  let text = rawInput;

  const replacePattern = (
    regex: RegExp,
    prefix: string,
    category: 'PHI' | 'SOX' | 'LOC',
    letterMode = false
  ) => {
    let idx = 0;
    text = text.replace(regex, (match) => {
      const token = letterMode
        ? `[${prefix}_${String.fromCharCode(65 + (idx % 26))}]`
        : `[${prefix}_${idx + 1}]`;
      idx += 1;
      replacements.push({ token, original: match, category });
      return token;
    });
  };

  replacePattern(/SYNTH-\d{4}(?:\s*\([^)]+\))?/g, 'RESIDENT', 'PHI', true);
  replacePattern(/\b(?:AL|IL|MC|SNF)-\d{3}\b/g, 'UNIT', 'LOC');
  replacePattern(/\$[\d,]+(?:\.\d{2})?/g, 'AMOUNT', 'SOX');
  replacePattern(/Dr\.\s+[A-Z]\.\s+[A-Za-z]+(?:,\s*(?:MD|DO|NP))?/g, 'PROVIDER', 'PHI');
  replacePattern(/\b\d{4}-\d{2}-\d{2}\b/g, 'DATE', 'PHI');

  return { scrubbedText: text, replacements };
}
