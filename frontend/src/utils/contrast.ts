// frontend/src/utils/contrast.ts
// Symphony (care-platform) - Client-side WCAG 2.2 luminance / contrast verifier.
//
// Used by the AI Adaptive Theme Composer for instant local verification of
// composed theme tokens before they are applied. Mirrors the server-side
// clamper in backend/app/services/theme_composer.py so the preview scorecard
// matches what the API guarantees.

export interface ContrastResult {
  ratio: number;
  wcag: 'AA' | 'AAA' | 'FAIL';
  passed: boolean;
}

/** Convert '#RRGGBB' (or '#RGB') to (r, g, b) 0-255. */
function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace(/^#/, '');
  const shorthand = h.length === 3;
  const full = shorthand ? h.split('').map((c) => c + c).join('') : h;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

/** sRGB linearization of a single 0-255 channel. */
function srgbLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Relative luminance of a color (0 = black, 1 = white). */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * srgbLinear(r) + 0.7152 * srgbLinear(g) + 0.0722 * srgbLinear(b);
}

/** WCAG contrast ratio between two colors (always >= 1). */
export function contrastRatio(color1: string, color2: string): number {
  const l1 = relativeLuminance(color1);
  const l2 = relativeLuminance(color2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Verify a foreground/background pair against a WCAG target.
 * level 'aa' => 4.5:1 text / 3:1 UI ; 'aaa' => 7.0:1 text / 3:1 UI.
 * isUi controls whether the 3:1 UI threshold applies instead of text.
 */
export function verifyContrast(
  foreground: string,
  background: string,
  level: 'aa' | 'aaa' = 'aa',
  isUi: boolean = false,
): ContrastResult {
  const ratio = contrastRatio(foreground, background);
  const textTarget = level === 'aaa' ? 7.0 : 4.5;
  const target = isUi ? 3.0 : textTarget;
  const passed = ratio >= target;
  return {
    ratio: Math.round(ratio * 10) / 10,
    wcag: (passed ? level.toUpperCase() : 'FAIL') as 'AA' | 'AAA' | 'FAIL',
    passed,
  };
}

/** Verify all semantic token pairs of a composed theme against WCAG. */
export function verifyThemeContrast(
  tokens: Record<string, string>,
  level: 'aa' | 'aaa' = 'aa',
): {
  body: ContrastResult;
  secondary: ContrastResult;
  muted: ContrastResult;
  accent: ContrastResult;
  emerald: ContrastResult;
  amber: ContrastResult;
  rose: ContrastResult;
  border: ContrastResult;
  allPassed: boolean;
} {
  const canvas = tokens.bgCanvas ?? '#FFFFFF';
  const surface = tokens.bgCard ?? '#FFFFFF';
  const tgt = level;

  const tint = (key: string) => {
    const map: Record<string, string> = {
      bgIndigoTint: tokens.bgIndigoTint ?? '#EEF2FF',
      bgEmeraldTint: tokens.bgEmeraldTint ?? '#ECFDF5',
      bgAmberTint: tokens.bgAmberTint ?? '#FEF3C7',
      bgRoseTint: tokens.bgRoseTint ?? '#FFE4E6',
    };
    return map[key] ?? canvas;
  };

  const body = verifyContrast(tokens.textPrimary ?? '#1C1917', canvas, tgt);
  const secondary = verifyContrast(tokens.textSecondary ?? '#3F3A34', canvas, tgt);
  const muted = verifyContrast(tokens.textMuted ?? '#57534E', canvas, tgt);
  const accent = verifyContrast(tokens.accentPrimary ?? '#3730A3', tint('bgIndigoTint'), tgt);
  const emerald = verifyContrast(
    tokens.accentSuccess ?? '#047857',
    tint('bgEmeraldTint'),
    tgt,
  );
  const amber = verifyContrast(tokens.accentWarm ?? '#92400E', tint('bgAmberTint'), tgt);
  const rose = verifyContrast(tokens.accentDanger ?? '#9F1239', tint('bgRoseTint'), tgt);
  const border = verifyContrast(tokens.borderSubtle ?? '#BFB6A6', surface, tgt, true);

  return {
    body,
    secondary,
    muted,
    accent,
    emerald,
    amber,
    rose,
    border,
    allPassed:
      body.passed &&
      secondary.passed &&
      muted.passed &&
      accent.passed &&
      emerald.passed &&
      amber.passed &&
      rose.passed &&
      border.passed,
  };
}

/** Format a ratio for the scorecard UI (e.g. '15.2:1 AAA'). */
export function formatRatio(result: ContrastResult): string {
  return `${result.ratio.toFixed(1)}:1 ${result.wcag}`;
}
