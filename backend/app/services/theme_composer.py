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

import asyncio
import colorsys
import json
import logging
import math
import random
import re
from typing import Any, Literal, Optional, Tuple
from uuid import UUID

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from backend.app.config import settings

logger = logging.getLogger("theme_composer")

# Bounded timeout for theme synthesis LLM calls (kept shorter than clinical
# order parsing so the composer falls back quickly to the deterministic engine).
THEME_LLM_TIMEOUT_SECONDS = 25.0
# Tokens supported by the client/theme schema. LLM output must validate the
# strict schema below before it can be attributed as source="llm".
_THEME_HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_THEME_RGBA_RE = re.compile(
    r"^rgba?\(\s*(?:\d{1,3}%?|0?\.\d+)\s*,\s*(?:\d{1,3}%?|0?\.\d+)\s*,\s*"
    r"(?:\d{1,3}%?|0?\.\d+)(?:\s*,\s*(?:0?\.\d+|1(?:\.0+)?))?\s*\)$"
)
_THEME_REQUIRED_HEX_TOKENS = (
    "bgCanvas", "bgElevated", "bgCard", "bgSubtle", "bgInput",
    "borderSubtle", "borderStrong",
    "textPrimary", "textSecondary", "textMuted",
    "accentPrimary", "accentPrimaryHover", "accentWarm",
    "accentSuccess", "accentDanger",
)
_THEME_SUPPORTED_PROVIDERS = frozenset({"anthropic", "google", "openai", "nvidia-nim"})


def _validate_theme_hex(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("must be a #RRGGBB hex string")
    v = value.strip()
    if not _THEME_HEX_RE.match(v):
        raise ValueError("must be a #RRGGBB hex string")
    return v


def _validate_theme_tint(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("must be a hex or rgba() color string")
    v = value.strip()
    if not (_THEME_HEX_RE.match(v) or _THEME_RGBA_RE.match(v)):
        raise ValueError("must be a hex or rgba() color string")
    return v


class ThemeLLMTokens(BaseModel):
    """Strict schema for LLM-produced theme tokens (no extra keys accepted)."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    bgCanvas: str
    bgElevated: str
    bgCard: str
    bgSubtle: str
    bgInput: str
    borderSubtle: str
    borderStrong: str
    textPrimary: str
    textSecondary: str
    textMuted: str
    accentPrimary: str
    accentPrimaryHover: str
    accentWarm: str
    accentSuccess: str
    accentDanger: str
    accentPrimarySoft: Optional[str] = None
    accentWarmSoft: Optional[str] = None
    accentSuccessSoft: Optional[str] = None
    accentDangerSoft: Optional[str] = None

    @field_validator(*_THEME_REQUIRED_HEX_TOKENS, mode="before")
    @classmethod
    def _check_hex_tokens(cls, value: Any) -> str:
        return _validate_theme_hex(value)

    @field_validator(
        "accentPrimarySoft", "accentWarmSoft", "accentSuccessSoft", "accentDangerSoft",
        mode="before",
    )
    @classmethod
    def _check_tint_tokens(cls, value: Any) -> Optional[str]:
        if value is None:
            return None
        return _validate_theme_tint(value)


class ThemeLLMPayload(BaseModel):
    """Strict JSON schema required from the org LLM for theme synthesis."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    mood_name: str = Field(min_length=1, max_length=80)
    mode: Literal["light", "dark"]
    description: str = Field(min_length=1, max_length=400)
    tokens: ThemeLLMTokens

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


def _mix_hex(base: str, toward: str, amount: float) -> str:
    """Blend `amount` of `toward` into `base` (0 = base, 1 = toward)."""
    br, bg, bb = _hex_to_rgb(base)
    tr, tg, tb = _hex_to_rgb(toward)
    a = _clamp(amount, 0.0, 1.0)
    return _rgb_to_hex(
        int(round(br + (tr - br) * a)),
        int(round(bg + (tg - bg) * a)),
        int(round(bb + (tb - bb) * a)),
    )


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

    grain_dot = "rgba(28, 25, 23, 0.10)" if mode == "light" else "rgba(248, 250, 252, 0.035)"

    return {
        "bgCanvas": canvas,
        "bgElevated": surface,
        "bgCard": surface,
        "bgSubtle": subtle,
        "bgInput": input_bg,
        "borderSubtle": border,
        "borderStrong": _toward_black(border, 0.16) if mode == "light" else "#384B6E",
        "divider": _mix_hex(surface, text_primary, 0.16) if mode == "light" else _mix_hex(surface, "#F8FAFC", 0.14),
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

def _parse_theme_llm_json(raw: str) -> Optional[dict[str, Any]]:
    """Strictly parse LLM output as a single JSON object.

    Accepts raw JSON or a single ```json fenced block; rejects prose, trailing
    data, or non-object payloads so malformed output never becomes source="llm".
    """
    if not isinstance(raw, str):
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    fenced = re.fullmatch(
        r"```(?:json)?\s*\n?(.*?)\n?```", cleaned, flags=re.DOTALL | re.IGNORECASE
    )
    if fenced:
        cleaned = fenced.group(1).strip()
    try:
        parsed = json.loads(cleaned)
    except Exception:
        return None
    return parsed if isinstance(parsed, dict) else None


def _validate_theme_llm_payload(obj: dict[str, Any]) -> Optional[ThemeLLMPayload]:
    try:
        return ThemeLLMPayload.model_validate(obj)
    except ValidationError as exc:
        logger.debug("theme_composer: LLM payload failed strict schema: %s", exc)
        return None


async def _llm_compose_palette_result(
    prompt: str,
    base_mode: str,
    accessibility_target: str,
    circadian_hint: Optional[str],
    db=None,
    org_id=None,
    facility_id=None,
) -> tuple[Optional[dict[str, Any]], Optional[str]]:
    """Resolve the org's governed LLM route and return (palette_result, reason).

    Governance chain (all via existing org AI settings):
      1. ``resolve_facility_ai_config`` (facility override -> org/corp default ->
         platform default credentials) provides is_enabled, provider/model,
         encrypted key, has_live_llm_key, HIPAA/BAA policy + attestations.
      2. The org AI enable switch (is_enabled) and has_live_llm_key are hard gates:
         disabled / key-less orgs never call an LLM provider (no env-key bypass).
      3. ``enforce_hipaa_route`` must permit the provider/BAA/ZDR route; blocked
         routes fall back deterministically with an explicit reason.
      4. The shared ``LyricLLMClient`` performs provider dispatch under a bounded
         ``THEME_LLM_TIMEOUT_SECONDS`` timeout and strict JSON-schema validation.

    Returns (None, fallback_reason) whenever deterministic synthesis should run.
    The prompt is a pure styling description and contains zero PHI.
    """
    if db is None or org_id is None:
        return None, "no organization AI settings context — deterministic theme synthesis"

    try:
        from backend.app.core.ai_governance import resolve_facility_ai_config
        from backend.app.core.ai_crypto import decrypt_api_key
    except Exception:
        logger.debug("theme_composer: ai_governance not importable; skipping LLM")
        return None, "AI governance module unavailable — deterministic theme synthesis"

    try:
        org_uuid = org_id if isinstance(org_id, UUID) else UUID(str(org_id))
        fac_uuid = (
            facility_id
            if isinstance(facility_id, UUID)
            else UUID(str(facility_id))
            if facility_id is not None
            else None
        )
    except Exception:
        return None, "invalid organization/facility scope — deterministic theme synthesis"

    try:
        cfg = await resolve_facility_ai_config(db, org_uuid, fac_uuid)
    except Exception as exc:
        logger.debug("theme_composer: could not resolve org AI config: %s", exc)
        return None, "organization AI settings could not be resolved — deterministic theme synthesis"
    if not isinstance(cfg, dict) or not cfg:
        return None, "organization AI settings unavailable — deterministic theme synthesis"

    if not bool(cfg.get("is_enabled")):
        return None, "AI disabled for this organization — deterministic theme synthesis"
    if not bool(cfg.get("has_live_llm_key")):
        return (
            None,
            "no live LLM key configured (has_live_llm_key=false) — deterministic theme synthesis",
        )

    provider = str(cfg.get("provider") or "local")
    if provider not in _THEME_SUPPORTED_PROVIDERS:
        return (
            None,
            f"provider '{provider}' is not supported for theme synthesis — deterministic fallback",
        )
    model = str(cfg.get("model") or "")
    base_url = cfg.get("base_url")
    encrypted_key = cfg.get("api_key_encrypted")
    if not encrypted_key:
        return (
            None,
            "no encrypted org AI key available for the live provider — deterministic theme synthesis",
        )
    try:
        api_key = decrypt_api_key(encrypted_key)
    except Exception:
        logger.debug("theme_composer: could not decrypt API key")
        return None, "could not decrypt organization AI key — deterministic theme synthesis"
    if not api_key:
        return None, "organization AI key unavailable — deterministic theme synthesis"

    # HIPAA / BAA route lock: respect org Privacy Shield policy + attestations
    # before any outbound provider call (falls back deterministically if blocked).
    try:
        from backend.app.services.phi_shield import enforce_hipaa_route

        await enforce_hipaa_route(
            db,
            org_id=org_uuid,
            facility_id=fac_uuid,
            provider=provider,
            model_id=model or None,
            ai_deployment_mode=str(cfg.get("ai_deployment_mode") or "managed_baa"),
            hipaa_strict_mode=bool(cfg.get("hipaa_strict_mode", True)),
            phi_minimization_enabled=bool(cfg.get("phi_minimization_enabled", True)),
            zdr_attestation_confirmed=bool(cfg.get("zdr_attestation_confirmed", False)),
            baa_provider_attestations=cfg.get("baa_provider_attestations") or {},
            allow_synthetic_sandbox_keys=bool(cfg.get("allow_synthetic_sandbox_keys", False)),
            redacted_entity_counts={},
        )
    except Exception as exc:
        status_code = getattr(exc, "status_code", None)
        if status_code == 403:
            logger.info(
                "theme_composer: HIPAA/BAA route blocked for provider=%s; deterministic fallback",
                provider,
            )
            return (
                None,
                f"HIPAA/BAA route not permitted for provider '{provider}' — deterministic theme synthesis",
            )
        logger.debug("theme_composer: HIPAA/BAA route enforcement failed: %s", exc)
        return None, "HIPAA/BAA route enforcement unavailable — deterministic theme synthesis"

    system_prompt = (
        "You are a UI/UX theme designer for a clinical care platform. "
        "Given a short styling prompt, return ONLY a single JSON object (no prose, "
        "no markdown fences) that exactly matches this schema:\n"
        "{\n"
        "  \"mood_name\": string (1-80 chars),\n"
        "  \"mode\": \"light\" | \"dark\",\n"
        "  \"description\": string (1-400 chars),\n"
        "  \"tokens\": {\n"
        "    \"bgCanvas\", \"bgElevated\", \"bgCard\", \"bgSubtle\", \"bgInput\",\n"
        "    \"borderSubtle\", \"borderStrong\",\n"
        "    \"textPrimary\", \"textSecondary\", \"textMuted\",\n"
        "    \"accentPrimary\", \"accentPrimaryHover\", \"accentWarm\",\n"
        "    \"accentSuccess\", \"accentDanger\": all required #RRGGBB hex strings,\n"
        "    \"accentPrimarySoft\", \"accentWarmSoft\", \"accentSuccessSoft\",\n"
        "    \"accentDangerSoft\": optional rgba(...) or #RRGGBB strings\n"
        "  }\n"
        "}\n"
        "No extra keys are allowed. Design the FULL palette yourself — every token "
        "is an independent color decision, not a shade derived from a single hue:\n"
        "  * bgCanvas / bgElevated / bgCard / bgSubtle / bgInput form a layered "
        "surface hierarchy.\n"
        "  * borderSubtle and borderStrong must sit visibly between surfaces.\n"
        "  * textPrimary / textSecondary / textMuted must each be legible on "
        "bgCanvas at the target WCAG level.\n"
        "  * accentPrimary, accentWarm, accentSuccess, accentDanger are saturated, "
        "clearly different from each other and from the surface tokens.\n"
        "Choose high-contrast clinical colors suitable for a light or dark medical UI."
    )
    user_prompt = (
        f"Prompt: {prompt}\n"
        f"Base mode: {base_mode}\n"
        f"Accessibility target: {accessibility_target}\n"
        f"Circadian hint: {circadian_hint or 'none'}\n"
        "Return only the JSON object."
    )

    try:
        from backend.app.services.llm_client import LyricLLMClient

        client = LyricLLMClient(
            org_provider=provider,
            org_model=model,
            org_base_url=base_url,
            org_api_key=api_key,
            org_reasoning_effort=cfg.get("reasoning_effort"),
        )
    except Exception:
        return None, "LLM client unavailable — deterministic theme synthesis"

    try:
        raw = await asyncio.wait_for(
            client.complete(
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                temperature=0.2,
                max_tokens=1400,
            ),
            timeout=THEME_LLM_TIMEOUT_SECONDS,
        )
    except asyncio.TimeoutError:
        logger.info(
            "theme_composer: LLM request timed out after %.0fs; deterministic fallback",
            THEME_LLM_TIMEOUT_SECONDS,
        )
        return (
            None,
            f"LLM request timed out after {int(THEME_LLM_TIMEOUT_SECONDS)}s — deterministic theme synthesis",
        )
    except Exception as exc:
        logger.info(
            "theme_composer: LLM request failed (%s); deterministic fallback",
            type(exc).__name__,
        )
        return None, "LLM provider request failed — deterministic theme synthesis"

    parsed = _parse_theme_llm_json(raw)
    if parsed is None:
        return None, "LLM returned invalid/non-JSON theme output — deterministic theme synthesis"
    payload = _validate_theme_llm_payload(parsed)
    if payload is None:
        return None, "LLM theme JSON failed strict schema validation — deterministic theme synthesis"

    defaults = _base_tokens_for_mode(
        payload.mode, _pick_hue(prompt.lower()), _rng(_prompt_seed(prompt))
    )
    tokens: dict[str, str] = dict(defaults)
    tokens.update(payload.tokens.model_dump(exclude_none=True))

    return {
        "tokens": tokens,
        "mood_name": payload.mood_name,
        "mode": payload.mode,
        "description": payload.description,
        "source": "llm",
        "provider_used": provider,
        "model_used": model or _default_model_for_provider(provider),
        "fallback_reason": None,
    }, None


def _default_model_for_provider(provider: str) -> str:
    return {
        "anthropic": "claude-3-haiku-20240307",
        "openai": "gpt-4o-mini",
        "google": "gemini-flash-latest",
        "nvidia-nim": "nvidia/nemotron-3.5-lightning-30b-a3b",
    }.get(provider, "unknown")


async def _llm_compose_palette(
    prompt: str,
    base_mode: str,
    accessibility_target: str,
    circadian_hint: Optional[str],
    db=None,
    org_id=None,
    facility_id=None,
) -> Optional[dict[str, Any]]:
    """Backwards-compatible wrapper returning only the palette result."""
    result, _reason = await _llm_compose_palette_result(
        prompt=prompt,
        base_mode=base_mode,
        accessibility_target=accessibility_target,
        circadian_hint=circadian_hint,
        db=db,
        org_id=org_id,
        facility_id=facility_id,
    )
    return result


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

async def compose_theme_detailed(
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
    Compose a WCAG 2.2 compliant theme from a natural-language prompt, returning
    full attribution metadata (provider_used, model_used, fallback_reason).

    Flow:
      1. Resolve org AI settings + HIPAA/BAA route, then ask the org's configured
         LLM (via the shared LyricLLMClient) for a strictly-validated JSON palette.
      2. Fall back automatically to the deterministic mood/palette synthesizer
         (with an explicit fallback_reason) when governance blocks or the LLM
         is unavailable / times out / returns invalid schema.
      3. Run the mandatory server-side WCAG clamper on every token pair.
      4. Return theme tokens, contrast report, and accurate source attribution.
    """
    accessibility_target = (accessibility_target or "aa").lower()
    wcag_level = "aaa" if accessibility_target == "aaa" else "aa"

    llm_result, llm_reason = await _llm_compose_palette_result(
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
        provider_used = str(llm_result.get("provider_used") or "local")
        model_used = llm_result.get("model_used")
        fallback_reason = None
    else:
        source = "deterministic"
        det = deterministic_synthesize(prompt, base_mode, circadian_hint)
        tokens = det["tokens"]
        mode = det["mode"]
        theme_name = det["mood_name"]
        description = det["description"]
        provider_used = "local"
        model_used = None
        fallback_reason = llm_reason or "deterministic WCAG synthesis fallback"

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
    tokens["borderStrong"] = clamp_for_contrast(
        tokens.get("borderStrong") or _toward_black(tokens["borderSubtle"], 0.16),
        bg_surface,
        WCAG_UI,
    )

    # Light themes must never inherit invisible dark-mode hairlines or a
    # white-on-white dot grid: derive crisp dividers and a dark-tinted grain
    # dot from the card surface + ink so custom light themes stay legible.
    ink = tokens.get("textPrimary", "#1C1917")
    if mode == "light":
        r, g, b = _hex_to_rgb(ink)
        tokens["grainDot"] = f"rgba({r}, {g}, {b}, 0.10)"
        tokens["divider"] = clamp_for_contrast(
            tokens.get("divider") or _mix_hex(bg_surface, ink, 0.16),
            bg_surface,
            1.5,
        )
    else:
        if not tokens.get("divider"):
            tokens["divider"] = _mix_hex(bg_surface, "#F8FAFC", 0.14)

    # Rebuild contrast report after clamping (pass canvas for tint resolution)
    report = build_contrast_report(tokens, mode, wcag_level, bg_canvas=bg_canvas)

    # Defensive: if anything still failed (shouldn't), force black/white text.
    if not report["all_passed"]:
        tokens["textPrimary"] = "#000000" if relative_luminance(bg_canvas) > 0.5 else "#FFFFFF"
        tokens["textMuted"] = "#000000" if relative_luminance(bg_canvas) > 0.5 else "#FFFFFF"
        report = build_contrast_report(tokens, mode, wcag_level)

    theme_name = theme_name or "AI Composed Theme"

    return {
        "theme_name": theme_name,
        "mode": mode,
        "description": description,
        "tokens": tokens,
        "contrast_report": report,
        "source": source,
        "provider_used": provider_used,
        "model_used": model_used,
        "fallback_reason": fallback_reason,
    }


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
    """Public composer entry point (stable 6-key response contract)."""
    detailed = await compose_theme_detailed(
        prompt=prompt,
        base_mode=base_mode,
        accessibility_target=accessibility_target,
        circadian_hint=circadian_hint,
        db=db,
        org_id=org_id,
        facility_id=facility_id,
    )
    return {
        "theme_name": detailed["theme_name"],
        "mode": detailed["mode"],
        "description": detailed["description"],
        "tokens": detailed["tokens"],
        "contrast_report": detailed["contrast_report"],
        "source": detailed["source"],
    }
