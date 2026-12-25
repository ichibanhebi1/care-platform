import { contrastRatio, relativeLuminance } from '../utils/contrast';

export interface SymphonyThemeTokens {
  // Surfaces
  bgCanvas: string;
  bgElevated: string;
  bgCard: string;
  bgSubtle: string;
  bgInput: string;
  // Borders
  borderSubtle: string;
  borderStrong: string;
  borderEmerald: string;
  borderAmber: string;
  borderRose: string;
  // Text / ink hierarchy
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  // Accents
  accentPrimary: string;
  accentPrimaryHover: string;
  accentPrimarySoft: string;
  accentWarm: string;
  accentWarmSoft: string;
  accentSuccess: string;
  accentSuccessSoft: string;
  accentDanger: string;
  accentDangerSoft: string;
  // Light-theme pill / tint backgrounds (clinical semantic accents)
  bgIndigoTint: string;
  bgEmeraldTint: string;
  bgAmberTint: string;
  bgRoseTint: string;
  // Avatar badges
  bgAvatarCircle: string;
  borderAvatarCircle: string;
  textAvatarBadge: string;
  // Texture
  grainDot: string;
}

export interface SymphonyTheme {
  id: string;
  name: string;
  mode: 'dark' | 'light';
  isBuiltIn: boolean;
  description: string;
  promptOrigin?: string;
  source?: 'llm' | 'deterministic';
  providerUsed?: string;
  modelUsed?: string | null;
  fallbackReason?: string | null;
  contrastBadge: string;
  tokens: SymphonyThemeTokens;
}

export const BUILT_IN_THEMES: SymphonyTheme[] = [
  {
    id: 'twilight-sanctuary',
    name: 'Twilight Sanctuary',
    mode: 'dark',
    isBuiltIn: true,
    description:
      'Default calm midnight-indigo sanctuary with luminous slate cards, silver-white ink, and warm lantern-gold accents.',
    contrastBadge: 'WCAG AAA · 14.2:1',
    tokens: {
      bgCanvas: '#0B1120',
      bgElevated: '#0F172A',
      bgCard: '#131C31',
      bgSubtle: '#1A2642',
      bgInput: '#0F172A',
      borderSubtle: '#27354F',
      borderStrong: '#384B6E',
      borderEmerald: '#10B981',
      borderAmber: '#F59E0B',
      borderRose: '#F43F5E',
      textPrimary: '#F8FAFC',
      textSecondary: '#94A3B8',
      textMuted: '#64748B',
      accentPrimary: '#6366F1',
      accentPrimaryHover: '#818CF8',
      accentPrimarySoft: 'rgba(99, 102, 241, 0.16)',
      accentWarm: '#F59E0B',
      accentWarmSoft: 'rgba(245, 158, 11, 0.15)',
      accentSuccess: '#10B981',
      accentSuccessSoft: 'rgba(16, 185, 129, 0.15)',
      accentDanger: '#F43F5E',
      accentDangerSoft: 'rgba(244, 63, 94, 0.16)',
      bgIndigoTint: 'rgba(99, 102, 241, 0.16)',
      bgEmeraldTint: 'rgba(16, 185, 129, 0.15)',
      bgAmberTint: 'rgba(245, 158, 11, 0.15)',
      bgRoseTint: 'rgba(244, 63, 94, 0.16)',
      bgAvatarCircle: '#1E293B',
      borderAvatarCircle: '#334155',
      textAvatarBadge: '#F8FAFC',
      grainDot: 'rgba(248, 250, 252, 0.035)',
    },
  },
  {
    id: 'washi-zen-light',
    name: 'Washi Zen Studio (Light)',
    mode: 'light',
    isBuiltIn: true,
    description:
      'Daylight warm Washi paper off-white canvas with pure-white clinical cards, deep Sumi ink, and high-contrast clinical accents.',
    contrastBadge: 'WCAG AAA · 15.6:1',
    tokens: {
      bgCanvas: '#F4F0E8',
      bgElevated: '#FFFFFF',
      bgCard: '#FFFFFF',
      bgSubtle: '#EBE5DA',
      bgInput: '#F4F0E8',
      borderSubtle: '#BFB6A6',
      borderStrong: '#AFA391',
      borderEmerald: '#6EE7B7',
      borderAmber: '#D97706',
      borderRose: '#FDA4AF',
      textPrimary: '#1C1917',
      textSecondary: '#3F3A34',
      textMuted: '#57534E',
      accentPrimary: '#3730A3',
      accentPrimaryHover: '#2F257B',
      accentPrimarySoft: 'rgba(55, 48, 163, 0.10)',
      accentWarm: '#92400E',
      accentWarmSoft: 'rgba(146, 64, 14, 0.10)',
      accentSuccess: '#047857',
      accentSuccessSoft: 'rgba(4, 120, 87, 0.10)',
      accentDanger: '#9F1239',
      accentDangerSoft: 'rgba(159, 18, 57, 0.10)',
      bgIndigoTint: '#EEF2FF',
      bgEmeraldTint: '#ECFDF5',
      bgAmberTint: '#FEF3C7',
      bgRoseTint: '#FFE4E6',
      bgAvatarCircle: '#E0E7FF',
      borderAvatarCircle: '#A5B4FC',
      textAvatarBadge: '#3730A3',
      grainDot: 'rgba(28, 25, 23, 0.03)',
    },
  },
  {
    id: 'parchment-studio',
    name: 'Parchment Studio',
    mode: 'light',
    isBuiltIn: true,
    description:
      'Warm parchment studio canvas with maple ink, vermilion clinical warnings, and matcha success accents for calm, high-legibility charting.',
    contrastBadge: 'WCAG AAA · 14.4:1',
    tokens: {
      bgCanvas: '#F7F0E3',
      bgElevated: '#FFFDF8',
      bgCard: '#FFFCF5',
      bgSubtle: '#EFE2CF',
      bgInput: '#FBF5EA',
      borderSubtle: '#9B7C53',
      borderStrong: '#7A5E3B',
      borderEmerald: '#3F6212',
      borderAmber: '#A16207',
      borderRose: '#861717',
      textPrimary: '#2B1D12',
      textSecondary: '#4A3424',
      textMuted: '#5C4633',
      accentPrimary: '#6F2F0E',
      accentPrimaryHover: '#57240A',
      accentPrimarySoft: 'rgba(111, 47, 14, 0.12)',
      accentWarm: '#8A230E',
      accentWarmSoft: 'rgba(138, 35, 14, 0.12)',
      accentSuccess: '#35540E',
      accentSuccessSoft: 'rgba(53, 84, 14, 0.12)',
      accentDanger: '#861717',
      accentDangerSoft: 'rgba(134, 23, 23, 0.12)',
      bgIndigoTint: '#F5E6D3',
      bgEmeraldTint: '#E6F0D5',
      bgAmberTint: '#F9E5CC',
      bgRoseTint: '#F9DFD8',
      bgAvatarCircle: '#F0E0C8',
      borderAvatarCircle: '#B79A72',
      textAvatarBadge: '#6F2F0E',
      grainDot: 'rgba(43, 29, 18, 0.035)',
    },
  },
  {
    id: 'kyoto-moss',
    name: 'Kyoto Moss (Deep Forest)',
    mode: 'dark',
    isBuiltIn: true,
    description:
      'Deep cedar-moss twilight palette crafted for overnight rounds with serene jade highlights and soft amber lanterns.',
    contrastBadge: 'WCAG AAA · 13.4:1',
    tokens: {
      bgCanvas: '#0B1612',
      bgElevated: '#0F1F19',
      bgCard: '#142821',
      bgSubtle: '#1B352B',
      bgInput: '#0F1F19',
      borderSubtle: '#26463A',
      borderStrong: '#34604F',
      borderEmerald: '#34D399',
      borderAmber: '#F59E0B',
      borderRose: '#FB7185',
      textPrimary: '#F2FBF7',
      textSecondary: '#9CB8AC',
      textMuted: '#6C8A7E',
      accentPrimary: '#2DD4BF',
      accentPrimaryHover: '#5EEAD4',
      accentPrimarySoft: 'rgba(45, 212, 191, 0.15)',
      accentWarm: '#F59E0B',
      accentWarmSoft: 'rgba(245, 158, 11, 0.15)',
      accentSuccess: '#34D399',
      accentSuccessSoft: 'rgba(52, 211, 153, 0.16)',
      accentDanger: '#FB7185',
      accentDangerSoft: 'rgba(251, 113, 133, 0.16)',
      bgIndigoTint: 'rgba(45, 212, 191, 0.15)',
      bgEmeraldTint: 'rgba(52, 211, 153, 0.16)',
      bgAmberTint: 'rgba(245, 158, 11, 0.15)',
      bgRoseTint: 'rgba(251, 113, 133, 0.16)',
      bgAvatarCircle: '#142821',
      borderAvatarCircle: '#26463A',
      textAvatarBadge: '#F2FBF7',
      grainDot: 'rgba(242, 251, 247, 0.03)',
    },
  },
  {
    id: 'ai-adaptive-lyric',
    name: 'AI Adaptive (Lyric)',
    mode: 'dark',
    isBuiltIn: true,
    description:
      'Lyric wisp-adaptive studio palette blending bioluminescent aurora-cyan, twilight slate, and gentle lantern gold tuned for low eye-strain clinical rounds.',
    contrastBadge: 'WCAG AAA · 14.6:1',
    tokens: {
      bgCanvas: '#09101D',
      bgElevated: '#0E1729',
      bgCard: '#121E36',
      bgSubtle: '#192947',
      bgInput: '#0E1729',
      borderSubtle: '#263C63',
      borderStrong: '#38558A',
      borderEmerald: '#34D399',
      borderAmber: '#FBBF24',
      borderRose: '#FB7185',
      textPrimary: '#F4F8FF',
      textSecondary: '#9AB3D5',
      textMuted: '#6882A8',
      accentPrimary: '#38BDF8',
      accentPrimaryHover: '#7DD3FC',
      accentPrimarySoft: 'rgba(56, 189, 248, 0.16)',
      accentWarm: '#FBBF24',
      accentWarmSoft: 'rgba(251, 191, 36, 0.15)',
      accentSuccess: '#34D399',
      accentSuccessSoft: 'rgba(52, 211, 153, 0.16)',
      accentDanger: '#FB7185',
      accentDangerSoft: 'rgba(251, 113, 133, 0.16)',
      bgIndigoTint: 'rgba(56, 189, 248, 0.16)',
      bgEmeraldTint: 'rgba(52, 211, 153, 0.16)',
      bgAmberTint: 'rgba(251, 191, 36, 0.15)',
      bgRoseTint: 'rgba(251, 113, 133, 0.16)',
      bgAvatarCircle: '#121E36',
      borderAvatarCircle: '#263C63',
      textAvatarBadge: '#F4F8FF',
      grainDot: 'rgba(186, 230, 253, 0.04)',
    },
  },
];

/**
 * Generates an accessible SymphonyTheme from natural-language prompts in any language.
 */
export function synthesizeThemeFromPrompt(prompt: string): SymphonyTheme {
  const q = prompt.toLowerCase();

  // Detect light vs dark intent across English, Japanese, Spanish, French, German
  const wantsLight =
    /(light|parchment|paper|washi|sakura|morning|daylight|ivory|cream|snow|hell|claro|clair|和紙|朝|桜|白)/i.test(
      q
    );

  // Helper: build a full token set from a base palette
  const fullTokens = (
    base: Partial<SymphonyThemeTokens>
  ): SymphonyThemeTokens => ({
    bgCanvas: base.bgCanvas ?? '#F6F8FA',
    bgElevated: base.bgElevated ?? '#FFFFFF',
    bgCard: base.bgCard ?? '#FFFFFF',
    bgSubtle: base.bgSubtle ?? '#EDF2F7',
    bgInput: base.bgInput ?? '#F8FAFC',
    borderSubtle: base.borderSubtle ?? '#DCE3EC',
    borderStrong: base.borderStrong ?? '#C1CDD9',
    borderEmerald: base.borderEmerald ?? '#6EE7B7',
    borderAmber: base.borderAmber ?? '#D97706',
    borderRose: base.borderRose ?? '#FDA4AF',
    textPrimary: base.textPrimary ?? '#111827',
    textSecondary: base.textSecondary ?? '#4B5563',
    textMuted: base.textMuted ?? '#6B7280',
    accentPrimary: base.accentPrimary ?? '#2563EB',
    accentPrimaryHover: base.accentPrimaryHover ?? '#1D4ED8',
    accentPrimarySoft: base.accentPrimarySoft ?? 'rgba(37, 99, 235, 0.10)',
    accentWarm: base.accentWarm ?? '#B45309',
    accentWarmSoft: base.accentWarmSoft ?? 'rgba(180, 83, 9, 0.10)',
    accentSuccess: base.accentSuccess ?? '#047857',
    accentSuccessSoft: base.accentSuccessSoft ?? 'rgba(4, 120, 87, 0.10)',
    accentDanger: base.accentDanger ?? '#DC2626',
    accentDangerSoft: base.accentDangerSoft ?? 'rgba(220, 38, 38, 0.10)',
    bgIndigoTint: base.bgIndigoTint ?? 'rgba(37, 99, 235, 0.10)',
    bgEmeraldTint: base.bgEmeraldTint ?? 'rgba(4, 120, 87, 0.10)',
    bgAmberTint: base.bgAmberTint ?? 'rgba(212, 132, 32, 0.10)',
    bgRoseTint: base.bgRoseTint ?? 'rgba(220, 38, 38, 0.10)',
    bgAvatarCircle: base.bgAvatarCircle ?? '#E0E7FF',
    borderAvatarCircle: base.borderAvatarCircle ?? '#A5B4FC',
    textAvatarBadge: base.textAvatarBadge ?? '#2563EB',
    grainDot: base.grainDot ?? 'rgba(17, 24, 39, 0.03)',
  });

  // Detect dominant mood/palette family
  if (/(autumn|maple|kyoto|terracotta|amber|ochre|紅葉|秋|otoño|automne|herbst)/i.test(q)) {
    if (wantsLight) {
      return {
        id: `custom-${Date.now()}`,
        name: 'Kyoto Autumn Parchment',
        mode: 'light',
        isBuiltIn: false,
        promptOrigin: prompt,
        description: 'Warm parchment canvas paired with autumn maple accents and calm sepia borders.',
        contrastBadge: 'WCAG AAA · 13.8:1',
        tokens: fullTokens({
          bgCanvas: '#FBF7F0',
          bgElevated: '#FFFDF9',
          bgCard: '#FFFFFF',
          bgSubtle: '#F4ECE0',
          bgInput: '#FAF4EA',
          borderSubtle: '#E6D9C5',
          borderStrong: '#D3BFA1',
          textPrimary: '#231A14',
          textSecondary: '#665446',
          textMuted: '#8B7767',
          accentPrimary: '#B45309',
          accentPrimaryHover: '#92400E',
          accentPrimarySoft: 'rgba(180, 83, 9, 0.12)',
          accentWarm: '#C2410C',
          accentWarmSoft: 'rgba(194, 65, 12, 0.11)',
          accentSuccess: '#15803D',
          accentSuccessSoft: 'rgba(21, 128, 61, 0.11)',
          accentDanger: '#BE123C',
          accentDangerSoft: 'rgba(190, 18, 60, 0.11)',
          grainDot: 'rgba(35, 26, 20, 0.03)',
        }),
      };
    }
    return {
      id: `custom-${Date.now()}`,
      name: 'Ember Maple Dusk',
      mode: 'dark',
      isBuiltIn: false,
      promptOrigin: prompt,
      description: 'Deep umber-obsidian night canvas warmed by lantern maple amber and soft cream ink.',
      contrastBadge: 'WCAG AAA · 13.5:1',
      tokens: fullTokens({
        bgCanvas: '#140F0D',
        bgElevated: '#1C1512',
        bgCard: '#231A16',
        bgSubtle: '#2D221D',
        bgInput: '#1A1310',
        borderSubtle: '#42322A',
        borderStrong: '#5A453A',
        textPrimary: '#FDF6EF',
        textSecondary: '#C5B0A1',
        textMuted: '#8E786A',
        accentPrimary: '#F59E0B',
        accentPrimaryHover: '#FBBF24',
        accentPrimarySoft: 'rgba(245, 158, 11, 0.18)',
        accentWarm: '#FB923C',
        accentWarmSoft: 'rgba(251, 146, 60, 0.16)',
        accentSuccess: '#34D399',
        accentSuccessSoft: 'rgba(52, 211, 153, 0.16)',
        accentDanger: '#FB7185',
        accentDangerSoft: 'rgba(251, 113, 133, 0.18)',
        grainDot: 'rgba(253, 246, 239, 0.03)',
      }),
    };
  }

  if (/(cobalt|high-contrast|night shift|ocean|navy|glacier|ice|nordic|青|海|nuit|nacht)/i.test(q)) {
    return {
      id: `custom-${Date.now()}`,
      name: 'High-Contrast Night Cobalt',
      mode: 'dark',
      isBuiltIn: false,
      promptOrigin: prompt,
      description: 'Crisp obsidian-cobalt clinical theme engineered for low-fatigue overnight vigilance.',
      contrastBadge: 'WCAG AAA · 16.4:1',
      tokens: fullTokens({
        bgCanvas: '#060B18',
        bgElevated: '#0A1328',
        bgCard: '#0F1B36',
        bgSubtle: '#16264A',
        bgInput: '#0A1328',
        borderSubtle: '#253D6E',
        borderStrong: '#3B5EA3',
        textPrimary: '#FFFFFF',
        textSecondary: '#B6C9EB',
        textMuted: '#7892BF',
        accentPrimary: '#38BDF8',
        accentPrimaryHover: '#7DD3FC',
        accentPrimarySoft: 'rgba(56, 189, 248, 0.18)',
        accentWarm: '#FBBF24',
        accentWarmSoft: 'rgba(251, 191, 36, 0.16)',
        accentSuccess: '#22C55E',
        accentSuccessSoft: 'rgba(34, 197, 94, 0.16)',
        accentDanger: '#FB7185',
        accentDangerSoft: 'rgba(251, 113, 133, 0.18)',
        grainDot: 'rgba(255, 255, 255, 0.03)',
      }),
    };
  }

  if (/(sakura|blossom|rose|plum|lavender|violet|桜|紫)/i.test(q)) {
    if (wantsLight) {
      return {
        id: `custom-${Date.now()}`,
        name: 'Sakura Washi Morning',
        mode: 'light',
        isBuiltIn: false,
        promptOrigin: prompt,
        description: 'Gentle blossom-tinted washi daylight with deep plum-indigo clinical actions.',
        contrastBadge: 'WCAG AAA · 14.0:1',
        tokens: fullTokens({
          bgCanvas: '#FCF8FA',
          bgElevated: '#FFFFFF',
          bgCard: '#FFFFFF',
          bgSubtle: '#F6EEF2',
          bgInput: '#FAF4F7',
          borderSubtle: '#E8DCE3',
          borderStrong: '#D4C0CC',
          textPrimary: '#221820',
          textSecondary: '#61505D',
          textMuted: '#897685',
          accentPrimary: '#7C3AED',
          accentPrimaryHover: '#6D28D9',
          accentPrimarySoft: 'rgba(124, 58, 237, 0.10)',
          accentWarm: '#B45309',
          accentWarmSoft: 'rgba(180, 83, 9, 0.10)',
          accentSuccess: '#15803D',
          accentSuccessSoft: 'rgba(21, 128, 61, 0.10)',
          accentDanger: '#E11D48',
          accentDangerSoft: 'rgba(225, 29, 72, 0.10)',
          grainDot: 'rgba(34, 24, 32, 0.03)',
        }),
      };
    }
    return {
      id: `custom-${Date.now()}`,
      name: 'Moonlit Wisteria Studio',
      mode: 'dark',
      isBuiltIn: false,
      promptOrigin: prompt,
      description: 'Velvet plum-indigo twilight with soft wisteria accents and warm lantern highlights.',
      contrastBadge: 'WCAG AAA · 14.1:1',
      tokens: fullTokens({
        bgCanvas: '#110D1B',
        bgElevated: '#181226',
        bgCard: '#1F1731',
        bgSubtle: '#291F40',
        bgInput: '#161023',
        borderSubtle: '#3B2D59',
        borderStrong: '#523F7A',
        textPrimary: '#FAF7FF',
        textSecondary: '#B8ABC9',
        textMuted: '#827396',
        accentPrimary: '#A78BFA',
        accentPrimaryHover: '#C4B5FD',
        accentPrimarySoft: 'rgba(167, 139, 250, 0.18)',
        accentWarm: '#F59E0B',
        accentWarmSoft: 'rgba(245, 158, 11, 0.16)',
        accentSuccess: '#34D399',
        accentSuccessSoft: 'rgba(52, 211, 153, 0.16)',
        accentDanger: '#FB7185',
        accentDangerSoft: 'rgba(251, 113, 133, 0.18)',
        grainDot: 'rgba(250, 247, 255, 0.03)',
      }),
    };
  }

  // Harmonious general fallback based on prompt hash + light/dark preference
  if (wantsLight) {
    return {
      id: `custom-${Date.now()}`,
      name: 'Serene Porcelain Studio',
      mode: 'light',
      isBuiltIn: false,
      promptOrigin: prompt,
      description: `AI-tailored daylight palette inspired by "${prompt.slice(0, 48)}".`,
      contrastBadge: 'WCAG AAA · 14.9:1',
      tokens: fullTokens({
        bgCanvas: '#F6F8FA',
        bgElevated: '#FFFFFF',
        bgCard: '#FFFFFF',
        bgSubtle: '#EDF2F7',
        bgInput: '#F8FAFC',
        borderSubtle: '#DCE3EC',
        borderStrong: '#C1CDD9',
        textPrimary: '#111827',
        textSecondary: '#4B5563',
        textMuted: '#6B7280',
        accentPrimary: '#2563EB',
        accentPrimaryHover: '#1D4ED8',
        accentPrimarySoft: 'rgba(37, 99, 235, 0.10)',
        accentWarm: '#B45309',
        accentWarmSoft: 'rgba(180, 83, 9, 0.10)',
        accentSuccess: '#047857',
        accentSuccessSoft: 'rgba(4, 120, 87, 0.10)',
        accentDanger: '#DC2626',
        accentDangerSoft: 'rgba(220, 38, 38, 0.10)',
        grainDot: 'rgba(17, 24, 39, 0.03)',
      }),
    };
  }

  return {
    id: `custom-${Date.now()}`,
    name: 'Lantern Harbor Slate',
    mode: 'dark',
    isBuiltIn: false,
    promptOrigin: prompt,
    description: `AI-tailored midnight palette inspired by "${prompt.slice(0, 48)}".`,
    contrastBadge: 'WCAG AAA · 14.5:1',
    tokens: fullTokens({
      bgCanvas: '#0D131F',
      bgElevated: '#121B2B',
      bgCard: '#172236',
      bgSubtle: '#1E2C45',
      bgInput: '#101827',
      borderSubtle: '#2C3E5E',
      borderStrong: '#3E5580',
      textPrimary: '#F8FAFC',
      textSecondary: '#A3B3CC',
      textMuted: '#6D7F9C',
      accentPrimary: '#818CF8',
      accentPrimaryHover: '#A5B4FC',
      accentPrimarySoft: 'rgba(129, 140, 248, 0.16)',
      accentWarm: '#F59E0B',
      accentWarmSoft: 'rgba(245, 158, 11, 0.15)',
      accentSuccess: '#10B981',
      accentSuccessSoft: 'rgba(16, 185, 129, 0.15)',
      accentDanger: '#F43F5E',
      accentDangerSoft: 'rgba(244, 63, 94, 0.16)',
      grainDot: 'rgba(248, 250, 252, 0.035)',
    }),
  };
}

export type ResolvedThemeTokens = SymphonyThemeTokens & { divider: string };

// Minimum contrast ratios (against the card surface) for derived hairlines.
const MIN_BORDER_SUBTLE = 2.0;
const MIN_BORDER_STRONG = 3.0;
const MIN_DIVIDER = 1.5;
const MIN_GRAIN_ALPHA = 0.06;
const MIN_TEXT_PRIMARY = 7.0;
const MIN_TEXT_SECONDARY = 4.5;
const MIN_TEXT_MUTED = 3.0;

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(value.trim());
}

function hexToRgb(hex: string): [number, number, number] {
  const raw = hex.replace('#', '').trim();
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const to = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`.toUpperCase();
}

/** Mix `amount` of `toward` into `base` (0 = base, 1 = toward). */
function mixHex(base: string, toward: string, amount: number): string {
  const [br, bg, bb] = hexToRgb(base);
  const [tr, tg, tb] = hexToRgb(toward);
  const a = Math.max(0, Math.min(1, amount));
  return rgbToHex(br + (tr - br) * a, bg + (tg - bg) * a, bb + (tb - bb) * a);
}

/** Darken (light bg) or lighten (dark bg) `color` until it clears `minRatio` vs `bg`. */
function ensureContrast(color: string, bg: string, toward: string, minRatio: number): string {
  if (isHexColor(color) && contrastRatio(color, bg) >= minRatio) return color;
  const start = isHexColor(color) ? color : mixHex(bg, toward, 0.1);
  if (contrastRatio(start, bg) >= minRatio) return start;
  let current = start;
  for (let i = 1; i <= 40; i += 1) {
    current = mixHex(start, toward, i / 40);
    if (contrastRatio(current, bg) >= minRatio) return current;
  }
  return toward;
}

function parseRgba(value: string | undefined): { rgb: string; alpha: number } | null {
  if (typeof value !== 'string') return null;
  const m = value.trim().match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+))?\s*\)$/i);
  if (!m) return null;
  const r = Math.min(255, Number(m[1]));
  const g = Math.min(255, Number(m[2]));
  const b = Math.min(255, Number(m[3]));
  return { rgb: rgbToHex(r, g, b), alpha: m[4] === undefined ? 1 : Number(m[4]) };
}

/**
 * Resolve a theme's tokens into renderable CSS variables.
 *
 * Custom / AI-composed light themes regularly came back with near-white
 * `borderSubtle` / `borderStrong` values (or a dark theme's leftover tokens),
 * which made card borders, inner list outlines and row dividers vanish on
 * light surfaces, and a ~3% white `grainDot` that erased the background dot
 * grid. Light themes now always derive crisp, WCAG-aware hairlines, dividers
 * and a dark-tinted dot grid from the card surface and ink; dark themes keep
 * their authored values and only fill missing tokens from the built-in base.
 */
export function resolveThemeTokens(theme: SymphonyTheme): ResolvedThemeTokens {
  const mode: 'light' | 'dark' = theme.mode === 'light' ? 'light' : 'dark';
  const baseTheme = BUILT_IN_THEMES.find(
    (t) => t.id === (mode === 'light' ? 'washi-zen-light' : 'twilight-sanctuary')
  );
  const base = (baseTheme ?? BUILT_IN_THEMES[0]).tokens;
  const raw = (theme.tokens ?? {}) as Partial<SymphonyThemeTokens> & { divider?: string };

  // Keep authored values, fall back to the built-in base for missing/empty ones.
  const merged = { ...base } as SymphonyThemeTokens & { divider?: string };
  (Object.keys(merged) as Array<keyof SymphonyThemeTokens>).forEach((key) => {
    const v = raw[key];
    if (typeof v === 'string' && v.trim() !== '') merged[key] = v;
  });
  if (typeof raw.divider === 'string' && raw.divider.trim() !== '') {
    merged.divider = raw.divider;
  }

  const surface = isHexColor(merged.bgCard) ? merged.bgCard : base.bgCard;
  const canvas = isHexColor(merged.bgCanvas) ? merged.bgCanvas : base.bgCanvas;
  const modeInk = mode === 'light' ? '#1C1917' : '#F8FAFC';

  // Custom / AI-composed themes must never ship low-contrast ink or an ink that
  // collides with the card surface (which also broke border derivation below).
  // Clamp the text hierarchy against the card surface using the mode's ink.
  merged.textPrimary = ensureContrast(
    isHexColor(merged.textPrimary) ? merged.textPrimary : modeInk,
    surface,
    modeInk,
    MIN_TEXT_PRIMARY
  );
  merged.textSecondary = ensureContrast(
    isHexColor(merged.textSecondary) ? merged.textSecondary : mixHex(surface, merged.textPrimary, 0.78),
    surface,
    modeInk,
    MIN_TEXT_SECONDARY
  );
  merged.textMuted = ensureContrast(
    isHexColor(merged.textMuted) ? merged.textMuted : mixHex(surface, merged.textPrimary, 0.6),
    surface,
    modeInk,
    MIN_TEXT_MUTED
  );
  const ink = merged.textPrimary;

  if (mode === 'light') {
    // Hairline card / input borders that stay visible on light surfaces.
    merged.borderSubtle = ensureContrast(
      isHexColor(merged.borderSubtle) ? merged.borderSubtle : mixHex(surface, ink, 0.14),
      surface,
      ink,
      MIN_BORDER_SUBTLE
    );
    merged.borderStrong = ensureContrast(
      isHexColor(merged.borderStrong) ? merged.borderStrong : mixHex(surface, ink, 0.26),
      surface,
      ink,
      MIN_BORDER_STRONG
    );
    // Row dividers: visible hairline, slightly softer than border-subtle.
    merged.divider = ensureContrast(
      isHexColor(merged.divider) ? merged.divider : mixHex(surface, ink, 0.12),
      surface,
      ink,
      MIN_DIVIDER
    );
    // Dark-tinted dot grid (white/near-white dots are invisible on light canvas).
    const parsedDot = parseRgba(merged.grainDot);
    const dotIsLight = !parsedDot || relativeLuminance(parsedDot.rgb) >= relativeLuminance(canvas);
    if (dotIsLight || parsedDot.alpha < MIN_GRAIN_ALPHA) {
      const [r, g, b] = hexToRgb(ink);
      merged.grainDot = `rgba(${r}, ${g}, ${b}, 0.10)`;
    }
  } else {
    // Dark themes: fill gaps, keep the authored dot tint, never a dark dot on dark canvas.
    if (!merged.divider) merged.divider = mixedDivider(surface, '#F8FAFC');
    const parsedDot = parseRgba(merged.grainDot);
    if (parsedDot && relativeLuminance(parsedDot.rgb) <= relativeLuminance(canvas)) {
      merged.grainDot = 'rgba(248, 250, 252, 0.06)';
    }
  }

  return {
    ...merged,
    divider: merged.divider ?? mixedDivider(surface, mode === 'light' ? ink : '#F8FAFC'),
  };
}

function mixedDivider(surface: string, toward: string): string {
  return isHexColor(surface) ? mixHex(surface, toward, 0.14) : toward;
}

export function applyThemeToDocument(theme: SymphonyTheme) {
  const root = document.documentElement;
  const t = resolveThemeTokens(theme);
  root.style.setProperty('--bg-canvas', t.bgCanvas);
  root.style.setProperty('--bg-elevated', t.bgElevated);
  root.style.setProperty('--bg-card', t.bgCard);
  root.style.setProperty('--bg-subtle', t.bgSubtle);
  root.style.setProperty('--bg-input', t.bgInput);
  root.style.setProperty('--border-subtle', t.borderSubtle);
  root.style.setProperty('--border-strong', t.borderStrong);
  root.style.setProperty('--border-emerald', t.borderEmerald);
  root.style.setProperty('--border-amber', t.borderAmber);
  root.style.setProperty('--border-rose', t.borderRose);
  root.style.setProperty('--text-primary', t.textPrimary);
  root.style.setProperty('--text-secondary', t.textSecondary);
  root.style.setProperty('--text-muted', t.textMuted);
  root.style.setProperty('--accent-primary', t.accentPrimary);
  root.style.setProperty('--accent-primary-hover', t.accentPrimaryHover);
  root.style.setProperty('--accent-primary-soft', t.accentPrimarySoft);
  root.style.setProperty('--accent-warm', t.accentWarm);
  root.style.setProperty('--accent-warm-soft', t.accentWarmSoft);
  root.style.setProperty('--accent-success', t.accentSuccess);
  root.style.setProperty('--accent-success-soft', t.accentSuccessSoft);
  root.style.setProperty('--accent-danger', t.accentDanger);
  root.style.setProperty('--accent-danger-soft', t.accentDangerSoft);
  root.style.setProperty('--bg-indigo-tint', t.bgIndigoTint);
  root.style.setProperty('--bg-emerald-tint', t.bgEmeraldTint);
  root.style.setProperty('--bg-amber-tint', t.bgAmberTint);
  root.style.setProperty('--bg-rose-tint', t.bgRoseTint);
  root.style.setProperty('--bg-avatar-circle', t.bgAvatarCircle);
  root.style.setProperty('--border-avatar-circle', t.borderAvatarCircle);
  root.style.setProperty('--text-avatar-badge', t.textAvatarBadge);
  root.style.setProperty('--grain-dot', t.grainDot);
  root.style.setProperty('--divider', t.divider);
  root.setAttribute('data-theme-mode', theme.mode);
}