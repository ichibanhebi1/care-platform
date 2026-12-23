# backend/app/services/theme_composer.py
# Symphony (care-platform) - AI Adaptive Theme Composer service layer (Track 2.5 / Baton C.5)
#
# Deterministic + optional-LLM hybrid engine that composes WCAG 2.2 compliant
# UI theme tokens from a natural-language prompt. Zero PHI ever leaves the app
# — the prompt is a pure styling description and the composer only emits color
# tokens, never resident or clinical data.
#
# Public entry point: compose_theme() -> { theme_name, mode, description,
# tokens, contrast_report, source }

from __future__ import annotations

import colorsys
import json
import logging
import math
import random
from typing import Any, Optional, Tuple

import httpx

from backend.app.config import settings

logger = logging.getLogger("theme_composer")

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

WCAG_AA_TEXT = 4.5   # minimum contrast ratio for text (AA)
WCAG_AAA_TEXT = 7.0  # minimum contrast ratio for text (AAA)
WCAG_UI = 3.0        # minimum contrast ratio for UI controls / borders

# sRGB linearization threshold
_SRGB_LINEAR_THRESHOLD = 0.03928

# Deterministic seed so the same prompt yields the same palette (no external
# RNG dependence). Derived per-prompt inside compose_theme().
_DEFAULT_SEED = 2166136261  # FNV offset basis

# Mood / temperature -> base hue (degrees 0-360) and lightness bias.
# Hue families used by the deterministic synthesizer.
MOOD_HUES: dict[str, float] = {
    "washi": 42.0,          # warm parchment / cream
    "parchment": 42.0,
    "paper": 42.0,
    "sakura": 330.0,        # soft plum
    "blossom": 330.0,
    "rose": 340.0,
    "plum": 280.0,
    "lavender": 260.0,
    "violet": 270.0,
    "amber": 38.0,
    "ochre": 40.0,
    "autumn": 30.0,
    "maple": 30.0,
    "terracotta": 15.0,
    "emerald": 155.0,       # forest emerald
    "botanical": 145.0,     # green
    "forest": 140.0,
    "cedar": 130.0,
    "moss": 135.0,
    "indigo": 250.0,        # deep indigo
    "cobalt": 220.0,
    "night": 240.0,
    "navy": 225.0,
    "ocean": 200.0,
    "glacier": 190.0,
    "ice": 185.0,
    "nordic": 195.0,
    "slate": 210.0,
    "midnight": 235.0,
    "wisteria": 275.0,
    "clinical": 250.0,      # indigo clinical primary
    "warm": 40.0,
    "cool": 200.0,
    "neutral": 200.0,
    # Basic color words for prompts like "brown brown brown red".
    # Hue families (degrees 0-360); black/white/gray map to None (mode signals,
    # handled separately in deterministic_synthesize).
    "red": 350.0,
    "crimson": 340.0,
    "scarlet": 10.0,
    "brown": 30.0,
    "espresso": 25.0,
    "chocolate": 25.0,
    "mahogany": 15.0,
    "walnut": 30.0,
    "tan": 40.0,
    "beige": 42.0,
    "sand": 40.0,
    "gold": 45.0,
    "orange": 40.0,
    "yellow": 50.0,
    "green": 130.0,
    "teal": 180.0,
    "cyan": 190.0,
    "blue": 220.0,
    "purple": 275.0,
    "pink": 330.0,
    "black": None,
    "white": None,
    "gray": None,
}

# Circadian hint -> temperature shift and preferred mode bias.
CIRCADIAN: dict[str, dict[str, Any]] = {
    "morning": {"temp": "warm", "mode": "light", "lightness_bias": 0.55},
    "afternoon": {"temp": "neutral", "mode": "light", "lightness_bias": 0.5},
    "evening": {"temp": "warm", "mode": "dark", "lightness_bias": 0.3},
    "night_shift": {"temp": "warm", "mode": "dark", "lightness_bias": 0.18},
}

# ---------------------------------------------------------------------------
# Color math helpers
# ---------------------------------------------------------------------------

def _color_to_rgb(color: str) -> Tuple[int, int, int]:
    """Convert '#RRGGBB', '#RGB', or 'rgba(r, g, b, a)' to (r, g, b) 0-255.

    For rgba() the alpha is ignored (color treated as solid) which is a
    conservative approximation for contrast clamping.
    """
    c = color.strip()
    if c.startswith("rgba") or c.startswith("rgb"):
        inner = c[c.find("(") + 1 : c.rfind(")")]
        parts = [p.strip() for p in inner.split(",")]
        return int(parts[0]), int(parts[1]), int(parts[2])
    h = c.lstrip("#")
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def _hex_to_rgb(hex_color: str) -> Tuple[int, int, int]:
    """Convert '#RRGGBB' (or '#RGB') to (r, g, b) 0-255."""
    return _color_to_rgb(hex_color)


def _rgb_to_hex(r: int, g: int, b: int) -> str:
    return f"#{r:02x}{g:02x}{b:02x}"


def _srgb_linear(channel: int) -> float:
    c = channel / 255.0
    if c <= _SRGB_LINEAR_THRESHOLD:
        return c / 12.92
    return ((c + 0.055) / 1.055) ** 2.4


def relative_luminance(hex_color: str) -> float:
    """sRGB relative luminance of a color (0.0 = black, 1.0 = white)."""
    r, g, b = _hex_to_rgb(hex_color)
    return 0.2126 * _srgb_linear(r) + 0.7152 * _srgb_linear(g) + 0.0722 * _srgb_linear(b)


def contrast_ratio(color1: str, color2: str) -> float:
    """WCAG contrast ratio between two colors (always >= 1.0)."""
    l1 = relative_luminance(color1)
    l2 = relative_luminance(color2)
    lighter = max(l1, l2)
    darker = min(l1, l2)
    return (lighter + 0.05) / (darker + 0.05)


def _composite_rgba_over(rgba_color: str, backdrop_hex: str) -> str:
    """Composite an rgba() color over a backdrop hex, returning the resulting hex.

    Uses standard alpha compositing: out = alpha*fg + (1-alpha)*bg per channel.
    If the color is already a hex, it is returned unchanged.
    """
    c = rgba_color.strip()
    if not (c.startswith("rgba") or c.startswith("rgb")):
        return c
    inner = c[c.find("(") + 1 : c.rfind(")")]
    parts = [p.strip() for p in inner.split(",")]
    r, g, b = int(parts[0]), int(parts[1]), int(parts[2])
    a = float(parts[3]) if len(parts) > 3 else 1.0
    a = _clamp(a, 0.0, 1.0)
    br, bg, bb = _hex_to_rgb(backdrop_hex)
    cr = int(a * r + (1 - a) * br)
    cg = int(a * g + (1 - a) * bg)
    cb = int(a * b + (1 - a) * bb)
    return _rgb_to_hex(cr, cg, cb)


def _resolve_bg(tint_value: str, canvas_hex: str) -> str:
    """Resolve a tint background to an effective hex for contrast math.

    Hex values pass through; rgba() values are composited over the canvas so
    the effective (dimmed) background is measured rather than the solid hue.
    """
    return _composite_rgba_over(tint_value, canvas_hex)


def _clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def _shift_lightness(hex_color: str, factor: float) -> str:
    """Multiply lightness in HSL by `factor` (>1 lighter, <1 darker), keep hue/sat."""
    r, g, b = _hex_to_rgb(hex_color)
    h, l, s = colorsys.rgb_to_hls(r / 255.0, g / 255.0, b / 255.0)
    l = _clamp(l * factor, 0.0, 1.0)
    nr, ng, nb = colorsys.hls_to_rgb(h, l, s)
    return _rgb_to_hex(int(nr * 255), int(ng * 255), int(nb * 255))


def _toward_white(hex_color: str, step: float = 0.06) -> str:
    """Lighten a color toward white by `step` in lightness."""
    r, g, b = _hex_to_rgb(hex_color)
    h, l, s = colorsys.rgb_to_hls(r / 255.0, g / 255.0, b / 255.0)
    l = _clamp(l + step, 0.0, 1.0)
    nr, ng, nb = colorsys.hls_to_rgb(h, l, s)
    return _rgb_to_hex(int(nr * 255), int(ng * 255), int(nb * 255))


def _toward_black(hex_color: str, step: float = 0.06) -> str:
    """Darken a color toward black by `step` in lightness."""
    r, g, b = _hex_to_rgb(hex_color)
    h, l, s = colorsys.rgb_to_hls(r / 255.0, g / 255.0, b / 255.0)
    l = _clamp(l - step, 0.0, 1.0)
    nr, ng, nb = colorsys.hls_to_rgb(h, l, s)
    return _rgb_to_hex(int(nr * 255), int(ng * 255), int(nb * 255))


# ---------------------------------------------------------------------------
# WCAG clamper
# ---------------------------------------------------------------------------

def clamp_for_contrast(
    foreground: str,
    background: str,
    min_ratio: float,
    *,
    max_iterations: int = 40,
    step: float = 0.05,
) -> str:
    """
    Adjust `foreground` (darken if light background, lighten if dark background)
    iteratively until contrast against `background` >= min_ratio.

    Never returns a color that fails the ratio. If the foreground is already
    passing, it is returned unchanged.
    """
    if contrast_ratio(foreground, background) >= min_ratio:
        return foreground

    fg_lum = relative_luminance(foreground)
    bg_lum = relative_luminance(background)
    # If background is light, darken foreground; if background is dark, lighten it.
    darken = bg_lum > 0.5

    current = foreground
    for _ in range(max_iterations):
        current = _toward_black(current, step) if darken else _toward_white(current, step)
        if contrast_ratio(current, background) >= min_ratio:
            return current

    # Fallback: force to black (light bg) or white (dark bg) which always passes
    # any reasonable ratio against the opposite background.
    return "#000000" if darken else "#FFFFFF"


def build_contrast_report(
    tokens: dict[str, str],
    mode: str,
    wcag_level: str,
    bg_canvas: str | None = None,
) -> dict[str, Any]:
    """Compute the contrast report for a token set."""
    bg_canvas = bg_canvas or tokens["bgCanvas"]
    bg_surface = tokens["bgCard"]  # primary card/surface
    text_primary = tokens["textPrimary"]
    text_secondary = tokens["textSecondary"]
    text_muted = tokens["textMuted"]
    accent_primary = tokens["accentPrimary"]
    border_subtle = tokens["borderSubtle"]

    # Pill / tint backgrounds (rgba tints composited over canvas for contrast)
    tint_map = {
        "indigo": _resolve_bg(
            tokens.get("bgIndigoTint", tokens.get("accentPrimarySoft", "#EEF2FF")),
            bg_canvas,
        ),
        "emerald": _resolve_bg(
            tokens.get("bgEmeraldTint", tokens.get("accentSuccessSoft", "#ECFDF5")),
            bg_canvas,
        ),
        "amber": _resolve_bg(
            tokens.get("bgAmberTint", tokens.get("accentWarmSoft", "#FEF3C7")),
            bg_canvas,
        ),
        "rose": _resolve_bg(
            tokens.get("bgRoseTint", tokens.get("accentDangerSoft", "#FFE4E6")),
            bg_canvas,
        ),
    }

    text_target = WCAG_AAA_TEXT if wcag_level == "aaa" else WCAG_AA_TEXT

    # Text on canvas
    body_ratio = contrast_ratio(text_primary, bg_canvas)
    muted_ratio = contrast_ratio(text_muted, bg_canvas)
    secondary_ratio = contrast_ratio(text_secondary, bg_canvas)

    # Accent / status on their tinted pill background (or canvas if no tint)
    def accent_on(name: str, tint_key: str) -> float:
        tint = tint_map[tint_key]
        return contrast_ratio(name, tint)

    accent_ratio = accent_on(accent_primary, "indigo")
    emerald_ratio = accent_on(tokens["accentSuccess"], "emerald")
    amber_ratio = accent_on(tokens["accentWarm"], "amber")
    rose_ratio = accent_on(tokens["accentDanger"], "rose")

    # Border on surface
    border_ratio = contrast_ratio(border_subtle, bg_surface)

    all_passed = (
        body_ratio >= text_target
        and muted_ratio >= text_target
        and secondary_ratio >= text_target
        and accent_ratio >= text_target
        and emerald_ratio >= text_target
        and amber_ratio >= text_target
        and rose_ratio >= text_target
        and border_ratio >= WCAG_UI
    )

    return {
        "body_ratio": round(body_ratio, 1),
        "muted_ratio": round(muted_ratio, 1),
        "accent_ratio": round(accent_ratio, 1),
        "amber_ratio": round(amber_ratio, 1),
        "rose_ratio": round(rose_ratio, 1),
        "emerald_ratio": round(emerald_ratio, 1),
        "border_ratio": round(border_ratio, 1),
        "wcag_level": wcag_level,
        "all_passed": bool(all_passed),
    }


# ---------------------------------------------------------------------------
# Deterministic mood / palette synthesizer
# ---------------------------------------------------------------------------

def _prompt_seed(prompt: str) -> int:
    h = _DEFAULT_SEED
    for ch in prompt:
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return h


def _rng(seed: int):
    """Simple deterministic LCG returning a float in [0, 1)."""
    state = [seed]

    def next_float() -> float:
        state[0] = (state[0] * 1664525 + 1013904223) & 0xFFFFFFFF
        return state[0] / 0x100000000

    return next_float


def _pick_hue(q: str) -> float:
    """Detect dominant mood hue from the prompt, defaulting to neutral indigo."""
    detected = 250.0  # default indigo
    best_score = 0
    for keyword, hue in MOOD_HUES.items():
        if keyword in q:
            # Longer, more specific keywords win.
            score = len(keyword)
            if score > best_score:
                best_score = score
                detected = hue
    return detected


def _detect_color_words(q: str) -> tuple[Optional[float], Optional[float]]:
    """Detect dominant + accent hue from color-word counts in the prompt.

    Returns (dominant_hue, accent_hue). When a single color word dominates
    (e.g. "brown brown brown"), accent_hue is None. When multiple distinct
    color words appear (e.g. "brown brown brown red"), dominant is the most
    frequent (brown → warm espresso/walnut base) and accent is the next most
    frequent (red → crimson accent). Words mapping to None (black/white/gray)
    are treated as mode signals, not hues, and are ignored here.
    """
    counts: dict[str, int] = {}
    for word in MOOD_HUES:
        if word in q:
            c = q.count(word)
            if c > 0:
                counts[word] = c
    if not counts:
        return None, None

    # Sort by count desc, then keyword length desc (longer/more specific wins ties).
    ordered = sorted(counts.items(), key=lambda kv: (kv[1], len(kv[0])), reverse=True)
    dominant_word = ordered[0][0]
    dominant_hue = MOOD_HUES[dominant_word]

    accent_hue: Optional[float] = None
    if len(ordered) > 1:
        accent_word = ordered[1][0]
        accent_hue = MOOD_HUES[accent_word]

    return dominant_hue, accent_hue


def _surface(hue_deg: float, saturation: float, lightness: float) -> str:
    """Solid sRGB color from the prompt hue; keeps every surface tied to the
    chosen tone while staying distinct from its siblings."""
    h = _clamp(hue_deg, 0.0, 360.0) / 360.0
    r, g, b = colorsys.hsv_to_rgb(h, saturation, lightness)
    return _rgb_to_hex(int(r * 255), int(g * 255), int(b * 255))


def _base_tokens_for_mode(
    mode: str, hue: float, seed_rng, accent_hue: Optional[float] = None
) -> dict[str, str]:
    """Build a full token dict for a given mode + hue using deterministic values."""
    rnd = seed_rng
    if mode == "light":
        # Surfaces tinted by the prompt hue so every deterministic theme is
        # visibly distinct instead of repeating the same washi base.
        canvas = _surface(hue, 0.16, 0.97)   # tinted paper base
        surface = _surface(hue, 0.19, 0.94)  # elevated sheet
        subtle = _surface(hue, 0.25, 0.85)   # hover regions
        input_bg = _surface(hue, 0.17, 0.93) # input fields
        border = _surface(hue, 0.45, 0.55)   # visible but soft
        text_primary = "#1C1917"
        text_secondary = "#3F3A34"
        text_muted = "#57534E"
    else:
        canvas = _surface(hue, 0.45, 0.06)   # deep tinted void
        surface = _surface(hue, 0.40, 0.10)  # elevated sheet
        subtle = _surface(hue, 0.40, 0.19)   # hover regions
        input_bg = _surface(hue, 0.40, 0.09) # input fields
        border = _surface(hue, 0.50, 0.28)   # visible but soft
        text_primary = "#F8FAFC"
        text_secondary = "#94A3B8"
        text_muted = "#64748B"

    # Derive accent from hue, ensure it's a saturated clinical color.
    accent_hue = hue / 360.0
    acc_r, acc_g, acc_b = colorsys.hsv_to_rgb(accent_hue, 0.75, 0.55 if mode == "light" else 0.75)
    accent_primary = _rgb_to_hex(int(acc_r * 255), int(acc_g * 255), int(acc_b * 255))

    # Tints: soft versions of the accent
    def soft_tint(base_hex: str, alpha: float = 0.10) -> str:
        # Represent as rgba string
        r, g, b = _hex_to_rgb(base_hex)
        return f"rgba({r}, {g}, {b}, {alpha})"

    accent_primary_soft = soft_tint(accent_primary, 0.10 if mode == "light" else 0.16)

    # Status colors from hue family
    # Emerald (success) - fixed clinical green
    accent_success = "#047857" if mode == "light" else "#34D399"
    # Amber (warning)
    accent_warm = "#92400E" if mode == "light" else "#F59E0B"
    # Rose (danger/allergy)
    accent_danger = "#9F1239" if mode == "light" else "#F43F5E"

    # Honor a distinct secondary color word as the accent/status tint.
    # "brown brown brown red" → warm espresso/walnut base (accent_primary from
    # dominant brown hue) with crimson red accent (accent_danger from red hue).
    if accent_hue is not None:
        acc_r, acc_g, acc_b = colorsys.hsv_to_rgb(
            accent_hue / 360.0, 0.70, 0.50 if mode == "light" else 0.70
        )
        derived = _rgb_to_hex(int(acc_r * 255), int(acc_g * 255), int(acc_b * 255))
        # Red/pink family → danger accent; warm family → warm accent.
        ah = accent_hue % 360.0
        if 330 <= ah or ah < 25:
            accent_danger = derived
        elif 15 <= ah <= 70:
            accent_warm = derived


    # Pill tints
    bg_indigo_tint = "#EEF2FF" if mode == "light" else "rgba(99, 102, 241, 0.16)"
    bg_emerald_tint = "#ECFDF5" if mode == "light" else "rgba(52, 211, 153, 0.16)"
    bg_amber_tint = "#FEF3C7" if mode == "light" else "rgba(245, 158, 11, 0.15)"
    bg_rose_tint = "#FFE4E6" if mode == "light" else "rgba(244, 63, 94, 0.16)"

    # Borders for statuses
    border_emerald = "#6EE7B7"
    border_amber = "#D97706"
    border_rose = "#FDA4AF"

    # Avatar badges
    if mode == "light":
        bg_avatar = "#E0E7FF"
        border_avatar = "#A5B4FC"
        text_avatar = "#3730A3"
    else:
        bg_avatar = "#1E293B"
        border_avatar = "#334155"
        text_avatar = "#F8FAFC"

    grain_dot = "rgba(28, 25, 23, 0.03)" if mode == "light" else "rgba(248, 250, 252, 0.035)"

    return {
        "bgCanvas": canvas,
        "bgElevated": surface,
        "bgCard": surface,
        "bgSubtle": subtle,
        "bgInput": input_bg,
        "borderSubtle": border,
        "borderStrong": "#AFA391" if mode == "light" else "#384B6E",
        "borderEmerald": border_emerald,
        "borderAmber": border_amber,
        "borderRose": border_rose,
        "textPrimary": text_primary,
        "textSecondary": text_secondary,
        "textMuted": text_muted,
        "accentPrimary": accent_primary,
        "accentPrimaryHover": _toward_black(accent_primary, 0.12),
        "accentPrimarySoft": accent_primary_soft,
        "accentWarm": accent_warm,
        "accentWarmSoft": soft_tint(accent_warm, 0.10 if mode == "light" else 0.15),
        "accentSuccess": accent_success,
        "accentSuccessSoft": soft_tint(accent_success, 0.10 if mode == "light" else 0.15),
        "accentDanger": accent_danger,
        "accentDangerSoft": soft_tint(accent_danger, 0.10 if mode == "light" else 0.16),
        "bgIndigoTint": bg_indigo_tint,
        "bgEmeraldTint": bg_emerald_tint,
        "bgAmberTint": bg_amber_tint,
        "bgRoseTint": bg_rose_tint,
        "bgAvatarCircle": bg_avatar,
        "borderAvatarCircle": border_avatar,
        "textAvatarBadge": text_avatar,
        "grainDot": grain_dot,
    }


def deterministic_synthesize(
    prompt: str,
    base_mode: str,
    circadian_hint: Optional[str],
) -> dict[str, Any]:
    """
    Pure deterministic mood/palette synthesizer. No external API keys needed.
    Returns {tokens, mood_name, description, source='deterministic'}.
    """
    q = prompt.lower()
    seed = _prompt_seed(prompt)
    rnd = _rng(seed)

    # Color-word detection: dominant hue drives the base palette; a distinct
    # secondary color word (e.g. "red" in "brown brown brown red") drives the
    # accent/status tint. Falls back to mood-keyword detection when no color
    # words are present.
    dominant_hue, accent_hue = _detect_color_words(q)
    hue = dominant_hue if dominant_hue is not None else _pick_hue(q)

    # Resolve mode. Color words black/white act as mode signals.
    wants_light = any(k in q for k in (
        "light", "parchment", "paper", "washi", "sakura", "morning", "daylight",
        "ivory", "cream", "snow", "white", "亮", "白", "clair",
    ))
    wants_dark = any(k in q for k in (
        "dark", "night", "midnight", "obsidian", "shadow", "dim", "black", "夜", "nuit",
    ))

    circadian = CIRCADIAN.get(circadian_hint) if circadian_hint else None

    if base_mode == "light":
        mode = "light"
    elif base_mode == "dark":
        mode = "dark"
    elif circadian and circadian.get("mode"):
        mode = circadian["mode"]
    elif wants_light and not wants_dark:
        mode = "light"
    elif wants_dark and not wants_light:
        mode = "dark"
    elif circadian:
        mode = circadian["mode"]
    else:
        mode = "light" if rnd() < 0.5 else "dark"

    # Apply circadian lightness bias by nudging the canvas
    tokens = _base_tokens_for_mode(mode, hue, rnd, accent_hue)
    if circadian and mode == "light" and circadian["lightness_bias"] < 0.5:
        # Slightly deeper canvas for evening/night hints even in light mode
        tokens["bgCanvas"] = _toward_black(tokens["bgCanvas"], 0.08)
        tokens["bgInput"] = tokens["bgCanvas"]

    # Mood name
    mood_keywords = [k for k in MOOD_HUES if k in q]
    mood_name = (mood_keywords[0].title() if mood_keywords else "Adaptive") + " Studio"

    if mode == "light":
        description = f"AI-composed daylight palette for '{prompt[:60]}' with crisp clinical contrast."
    else:
        description = f"AI-composed low-glare night palette for '{prompt[:60]}' tuned for {circadian_hint or 'low-light'} rounds."

    return {
        "tokens": tokens,
        "mood_name": mood_name,
        "description": description,
        "mode": mode,
        "source": "deterministic",
    }


# ---------------------------------------------------------------------------
# Optional LLM composition
# ---------------------------------------------------------------------------

# Platform-level (env) LLM key fallbacks, checked only when no facility/org
# org_ai_settings row supplies a usable key. Order is intentional: prefer the
# org-configured provider/model, then fall back to whatever env key is present.
_PLATFORM_LLM_FALLBACKS: list[tuple[str, str, str | None, str | None]] = [
    (
        "openai",
        settings.OPENAI_API_KEY,
        "gpt-4o-mini",
        "https://api.openai.com/v1",
    ),
    (
        "anthropic",
        settings.ANTHROPIC_API_KEY,
        "claude-3-haiku-20240307",
        None,
    ),
    (
        "google",
        settings.GOOGLE_API_KEY,
        "gemini-flash-latest",
        None,
    ),
    (
        "nvidia-nim",
        settings.NVIDIA_NIM_API_KEY,
        settings.NVIDIA_NIM_MODEL or "",
        settings.NVIDIA_NIM_BASE_URL or None,
    ),
]


def _resolve_platform_llm_key() -> Optional[tuple[str, str, str | None, str | None]]:
    """Return (provider, model, base_url, api_key) from the first configured env LLM key.

    None when no platform-level LLM key is configured.
    """
    for provider, api_key, model, base_url in _PLATFORM_LLM_FALLBACKS:
        if api_key:
            return provider, model, base_url, api_key
    return None

async def _llm_compose_palette(
    prompt: str,
    base_mode: str,
    accessibility_target: str,
    circadian_hint: Optional[str],
    db=None,
    org_id=None,
    facility_id=None,
) -> Optional[dict[str, Any]]:
    """
    Ask the org's configured LLM (System 1) for a structured palette, if a
    non-local provider is configured. Returns None when no LLM is available
    or the call fails — caller falls back to deterministic synthesis.

    The prompt sent to the LLM contains zero PHI.
    """
    try:
        from backend.app.core.ai_governance import (
            load_platform_default_ai_row,
            resolve_facility_ai_config,
        )
        from backend.app.core.ai_crypto import decrypt_api_key
    except Exception:
        logger.debug("theme_composer: ai_governance not importable; skipping LLM")
        return None

    # Resolution chain:
    # 1. Facility-level override (org_ai_settings)
    # 2. Org-level default (org_ai_settings)
    # 3. Platform Default (Symphony Orchestrator row with non-local provider + key)
    # 4. Platform env key fallback (NVIDIA_NIM_API_KEY, etc.)
    provider: str = "local"
    model = ""
    base_url: str | None = None
    api_key: str | None = None
    resolution_source = "none"
    fallback_reason: str | None = None

    if org_id is not None and db is not None:
        try:
            resolved = await resolve_facility_ai_config(db, org_id, facility_id)
        except Exception as exc:
            logger.debug("theme_composer: could not resolve AI config: %s", exc)
            resolved = None

        if resolved:
            provider = resolved.get("provider") or "local"
            model = resolved.get("model") or ""
            base_url = resolved.get("base_url")
            api_key_encrypted = resolved.get("api_key_encrypted")
            if provider != "local" and resolved.get("has_api_key") and api_key_encrypted:
                resolution_source = resolved.get("source", "org_default")
                try:
                    api_key = decrypt_api_key(api_key_encrypted)
                except Exception:
                    logger.debug("theme_composer: could not decrypt API key")
                    api_key = None
            else:
                fallback_reason = (
                    f"no usable facility/org/platform LLM key (provider={provider}, "
                    f"has_api_key={resolved.get('has_api_key')})"
                )
    elif db is not None:
        # No org_id provided: still check Symphony Orchestrator Platform Default row before env vars.
        try:
            plat_row = await load_platform_default_ai_row(db)
            if plat_row is not None and getattr(plat_row, "api_key_encrypted", None):
                provider = str(getattr(plat_row, "provider", "local") or "local")
                model = str(getattr(plat_row, "model", "") or "")
                base_url = getattr(plat_row, "base_url", None)
                api_key = decrypt_api_key(plat_row.api_key_encrypted)
                resolution_source = "platform_default"
        except Exception as exc:
            logger.debug("theme_composer: could not resolve platform default AI row: %s", exc)
            fallback_reason = "no org_id provided; checking platform env LLM keys"
    else:
        fallback_reason = "no org_id provided; checking platform env LLM keys"

    # Platform-level env key fallback (only when facility/org row yielded nothing usable).
    if not api_key:
        platform_key = _resolve_platform_llm_key()
        if platform_key:
            provider, model, base_url, api_key = platform_key
            resolution_source = "platform_env"
            fallback_reason = None
        elif not fallback_reason:
            fallback_reason = "no platform env LLM key configured"

    if not api_key:
        logger.debug(
            "theme_composer: LLM unavailable, falling back to deterministic — %s",
            fallback_reason or "no key",
        )
        return None

    system_prompt = (
        "You are a UI theme composer for a clinical care platform. "
        "Given a short styling prompt, return ONLY a JSON object with these keys:\n"
        "  mood_name (string), mode ('light'|'dark'), description (string),\n"
        "  bgCanvas, bgElevated, bgCard, bgSubtle, bgInput (hex),\n"
        "  borderSubtle, borderStrong (hex),\n"
        "  textPrimary, textSecondary, textMuted (hex),\n"
        "  accentPrimary, accentPrimaryHover, accentWarm, accentSuccess, accentDanger (hex)\n"
        "Design the FULL palette yourself — every token is an independent color "
        "decision, not a shade derived from a single hue. Pick a distinct, "
        "deliberate hex for each token so the theme feels tailored to the prompt:\n"
        "  * bgCanvas / bgElevated / bgCard / bgSubtle / bgInput form a layered "
        "    surface hierarchy (canvas base, elevated sheet, card surface, subtle "
        "    hover regions, input fields).\n"
        "  * borderSubtle and borderStrong must sit visibly between surfaces.\n"
        "  * textPrimary / textSecondary / textMuted must each be legible on "
        "    bgCanvas at the target WCAG level.\n"
        "  * accentPrimary, accentWarm, accentSuccess, accentDanger are saturated, "
        "    clearly different from each other and from the surface tokens.\n"
        "All colors must be hex strings (#RRGGBB). Choose high-contrast clinical "
        "colors suitable for a light or dark medical UI. No prose, no markdown fences."
    )
    user_prompt = (
        f"Prompt: {prompt}\n"
        f"Base mode: {base_mode}\n"
        f"Accessibility target: {accessibility_target}\n"
        f"Circadian hint: {circadian_hint or 'none'}\n"
        "Return only the JSON object."
    )

    # Build provider-specific request
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(12.0, connect=5.0)) as client:
            if provider == "openai" or provider == "nvidia-nim":
                clean_base = (base_url or "https://api.openai.com/v1").strip().rstrip("/")
                url = f"{clean_base}/chat/completions"
                payload = {
                    "model": model or "gpt-4o-mini",
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    "temperature": 0.2,
                    "max_tokens": 600,
                }
                headers = {
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                }
                resp = await client.post(url, json=payload, headers=headers)
                if resp.status_code != 200:
                    logger.debug("theme_composer LLM HTTP %s", resp.status_code)
                    return None
                data = resp.json()
                content = data.get("choices", [{}])[0].get("message", {}).get("content", "")
            elif provider == "anthropic":
                url = "https://api.anthropic.com/v1/messages"
                payload = {
                    "model": model or "claude-3-haiku-20240307",
                    "max_tokens": 600,
                    "temperature": 0.2,
                    "system": system_prompt,
                    "messages": [{"role": "user", "content": user_prompt}],
                }
                headers = {
                    "x-api-key": api_key,
                    "anthropic-version": "2023-06-01",
                    "content-type": "application/json",
                }
                resp = await client.post(url, json=payload, headers=headers)
                if resp.status_code != 200:
                    logger.debug("theme_composer LLM HTTP %s", resp.status_code)
                    return None
                data = resp.json()
                content = "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text")
            elif provider == "google":
                model_name = model or "gemini-flash-latest"
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={api_key}"
                payload = {
                    "contents": [{"role": "user", "parts": [{"text": system_prompt + "\n\n" + user_prompt}]}],
                    "generationConfig": {"temperature": 0.2, "maxOutputTokens": 600},
                }
                resp = await client.post(url, json=payload)
                if resp.status_code != 200:
                    logger.debug("theme_composer LLM HTTP %s", resp.status_code)
                    return None
                data = resp.json()
                content = data.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "")
            else:
                return None
    except httpx.TimeoutException:
        logger.debug("theme_composer: LLM request timed out")
        return None
    except Exception as exc:
        logger.debug("theme_composer: LLM request failed: %s", exc)
        return None

    # Parse JSON from content
    extracted = _extract_json(content)
    if not extracted:
        return None

    # Normalize into our token schema
    try:
        tokens: dict[str, str] = {}
        for key in (
            "bgCanvas", "bgElevated", "bgCard", "bgSubtle", "bgInput",
            "borderSubtle", "borderStrong", "textPrimary", "textSecondary",
            "textMuted", "accentPrimary", "accentPrimaryHover", "accentWarm",
            "accentSuccess", "accentDanger",
        ):
            val = extracted.get(key)
            if isinstance(val, str) and val.startswith("#"):
                tokens[key] = val
        if len(tokens) < 12:
            # Not enough valid tokens -> fall back
            return None

        # Fill remaining tokens with deterministic defaults
        mode = extracted.get("mode", base_mode if base_mode != "auto" else "light")
        defaults = _base_tokens_for_mode(mode, _pick_hue(prompt.lower()), _rng(_prompt_seed(prompt)))
        for k, v in defaults.items():
            tokens.setdefault(k, v)

        return {
            "tokens": tokens,
            "mood_name": extracted.get("mood_name", "AI Composed"),
            "description": extracted.get("description", "LLM-composed theme."),
            "source": "llm",
        }
    except Exception as exc:
        logger.debug("theme_composer: could not normalize LLM tokens: %s", exc)
        return None


def _extract_json(text: str) -> Optional[dict[str, Any]]:
    """Extract the first JSON object from LLM text."""
    if not text:
        return None
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end == -1 or end <= start:
        return None
    snippet = text[start : end + 1]
    try:
        return json.loads(snippet)
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------

async def compose_theme(
    *,
    prompt: str,
    base_mode: str = "auto",
    accessibility_target: str = "aa",
    circadian_hint: Optional[str] = None,
    db=None,
    org_id=None,
    facility_id=None,
) -> dict[str, Any]:
    """
    Compose a WCAG 2.2 compliant theme from a natural-language prompt.

    Flow:
      1. Optionally ask the org's configured LLM for a structured palette (zero PHI).
      2. Fall back to the deterministic mood/palette synthesizer.
      3. Run the mandatory server-side WCAG clamper on every token pair.
      4. Return { theme_name, mode, description, tokens, contrast_report, source }.
    """
    accessibility_target = (accessibility_target or "aa").lower()
    wcag_level = "aaa" if accessibility_target == "aaa" else "aa"

    # Try LLM first (only if a non-local provider is configured).
    llm_result = await _llm_compose_palette(
        prompt=prompt,
        base_mode=base_mode,
        accessibility_target=accessibility_target,
        circadian_hint=circadian_hint,
        db=db,
        org_id=org_id,
        facility_id=facility_id,
    )

    if llm_result is not None:
        source = "llm"
        tokens = dict(llm_result["tokens"])
        mode = llm_result.get("mode", base_mode if base_mode != "auto" else "light")
        theme_name = llm_result.get("mood_name", "AI Composed Theme")
        description = llm_result.get("description", "AI-composed adaptive theme.")
    else:
        source = "deterministic"
        det = deterministic_synthesize(prompt, base_mode, circadian_hint)
        tokens = det["tokens"]
        mode = det["mode"]
        theme_name = det["mood_name"]
        description = det["description"]

    # Ensure mode field on tokens isn't needed; mode is separate.

    # ------------------------------------------------------------------
    # Mandatory server-side WCAG clamper: fix any failing token pair.
    # ------------------------------------------------------------------
    bg_canvas = tokens["bgCanvas"]
    bg_surface = tokens["bgCard"]
    text_target = WCAG_AAA_TEXT if wcag_level == "aaa" else WCAG_AA_TEXT

    # Text tokens on canvas
    tokens["textPrimary"] = clamp_for_contrast(tokens["textPrimary"], bg_canvas, text_target)
    tokens["textSecondary"] = clamp_for_contrast(tokens["textSecondary"], bg_canvas, text_target)
    tokens["textMuted"] = clamp_for_contrast(tokens["textMuted"], bg_canvas, text_target)

    # Accent / status tokens on their tinted pill backgrounds (or canvas).
    # rgba tints are composited over the canvas so contrast is measured against
    # the effective (dimmed) background, not the solid hue.
    tint_map = {
        "accentPrimary": _resolve_bg(
            tokens.get("bgIndigoTint", "#EEF2FF"), bg_canvas
        ),
        "accentSuccess": _resolve_bg(
            tokens.get("bgEmeraldTint", "#ECFDF5"), bg_canvas
        ),
        "accentWarm": _resolve_bg(
            tokens.get("bgAmberTint", "#FEF3C7"), bg_canvas
        ),
        "accentDanger": _resolve_bg(
            tokens.get("bgRoseTint", "#FFE4E6"), bg_canvas
        ),
    }
    for token_key, tint_bg in tint_map.items():
        tokens[token_key] = clamp_for_contrast(tokens[token_key], tint_bg, text_target)

    # Border on surface
    tokens["borderSubtle"] = clamp_for_contrast(tokens["borderSubtle"], bg_surface, WCAG_UI)

    # Rebuild contrast report after clamping (pass canvas for tint resolution)
    report = build_contrast_report(tokens, mode, wcag_level, bg_canvas=bg_canvas)

    # Defensive: if anything still failed (shouldn't), force black/white text.
    if not report["all_passed"]:
        tokens["textPrimary"] = "#000000" if relative_luminance(bg_canvas) > 0.5 else "#FFFFFF"
        tokens["textMuted"] = "#000000" if relative_luminance(bg_canvas) > 0.5 else "#FFFFFF"
        report = build_contrast_report(tokens, mode, wcag_level)

    theme_name = theme_name or "AI Composed Theme"
    if base_mode != "auto":
        # Respect explicit base_mode in the displayed name when not overridden
        pass

    return {
        "theme_name": theme_name,
        "mode": mode,
        "description": description,
        "tokens": tokens,
        "contrast_report": report,
        "source": source,
    }