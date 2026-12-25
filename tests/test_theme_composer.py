# tests/test_theme_composer.py
# Baton C.5 — AI Adaptive Theme Composer: deterministic + WCAG 2.2 clamper tests.
#
# Exercises the server-side theme composition engine without any external LLM
# keys configured (deterministic fallback path), asserting that every returned
# token pair strictly satisfies WCAG 2.2 contrast requirements at both AA and
# AAA levels.

from __future__ import annotations

import colorsys
import pytest
from backend.app.services.theme_composer import (
    clamp_for_contrast,
    compose_theme,
    contrast_ratio,
    relative_luminance,
    _hex_to_rgb,
)

# ---------------------------------------------------------------------------
# Color math unit tests
# ---------------------------------------------------------------------------


def test_relative_luminance_bounds():
    assert relative_luminance("#000000") == 0.0
    assert relative_luminance("#FFFFFF") == 1.0
    assert 0.0 < relative_luminance("#1C1917") < 0.1
    assert 0.8 < relative_luminance("#F4F0E8") < 1.0


def test_contrast_ratio_identity_and_extremes():
    assert contrast_ratio("#000000", "#000000") == 1.0
    assert contrast_ratio("#FFFFFF", "#FFFFFF") == 1.0
    # Black on white = 21:1 (the maximum)
    assert abs(contrast_ratio("#000000", "#FFFFFF") - 21.0) < 0.01


def test_clamp_for_contrast_already_passing():
    # Deep ink on washi canvas already passes AAA; should be unchanged.
    result = clamp_for_contrast("#1C1917", "#F4F0E8", 7.0)
    assert result == "#1C1917"


def test_clamp_for_contrast_fixes_low_contrast():
    # Pale yellow on white fails AA; clamper must darken until it passes.
    result = clamp_for_contrast("#F0E68C", "#FFFFFF", 4.5)
    assert contrast_ratio(result, "#FFFFFF") >= 4.5, f"{result} on white should pass AA"


def test_clamp_for_contrast_fixes_aaa():
    result = clamp_for_contrast("#F0E68C", "#FFFFFF", 7.0)
    assert contrast_ratio(result, "#FFFFFF") >= 7.0, f"{result} on white should pass AAA"


def test_clamp_for_contrast_dark_bg_lightens_foreground():
    # White text on black already passes; gray on black may need lightening.
    result = clamp_for_contrast("#777777", "#000000", 7.0)
    assert contrast_ratio(result, "#000000") >= 7.0


# ---------------------------------------------------------------------------
# End-to-end compose_theme tests (deterministic fallback, no LLM keys)
# ---------------------------------------------------------------------------


def _all_tokens_valid_hex(tokens: dict[str, str]) -> bool:
    import re

    hex_re = re.compile(r"^#[0-9a-fA-F]{6}$")
    # Core color tokens must be valid hex; soft tints (accent*Soft, bg*Tint in
    # dark mode) are intentionally rgba and excluded here.
    hex_keys = {
        "bgCanvas", "bgElevated", "bgCard", "bgSubtle", "bgInput",
        "borderSubtle", "borderStrong", "borderEmerald", "borderAmber",
        "borderRose", "textPrimary", "textSecondary", "textMuted",
        "accentPrimary", "accentPrimaryHover", "accentWarm", "accentSuccess",
        "accentDanger", "bgAvatarCircle", "textAvatarBadge",
    }
    return all(bool(hex_re.match(tokens[k])) for k in hex_keys if k in tokens)


def _report_passes(report: dict, level: str) -> bool:
    text_target = 7.0 if level == "aaa" else 4.5
    checks = [
        report["body_ratio"] >= text_target,
        report["muted_ratio"] >= text_target,
        report["accent_ratio"] >= text_target,
        report["amber_ratio"] >= text_target,
        report["rose_ratio"] >= text_target,
        report["emerald_ratio"] >= text_target,
        report["border_ratio"] >= 3.0,
    ]
    return all(checks) and bool(report["all_passed"])


@pytest.mark.asyncio
async def test_compose_light_returns_valid_tokens_and_passes_aa():
    result = await compose_theme(
        prompt="Warm Japanese Washi studio with deep sumi ink for bright morning med passes",
        base_mode="light",
        accessibility_target="aa",
        circadian_hint=None,
        db=None,
        org_id=None,
        facility_id=None,
    )
    assert result["source"] == "deterministic"
    assert result["mode"] == "light"
    assert result["theme_name"]
    assert result["description"]
    tokens = result["tokens"]
    assert _all_tokens_valid_hex(tokens)
    # Required token keys present
    for key in (
        "bgCanvas", "bgCard", "textPrimary", "textSecondary", "textMuted",
        "accentPrimary", "accentSuccess", "accentWarm", "accentDanger",
        "borderSubtle",
    ):
        assert key in tokens
    report = result["contrast_report"]
    assert _report_passes(report, "aa")
    assert report["all_passed"] is True


@pytest.mark.asyncio
async def test_compose_light_derives_visible_hairlines_dividers_and_dark_dot_grid():
    """Custom light themes must carry crisp, WCAG-visible hairlines/dividers and
    a dark-tinted background dot grid instead of invisible white-on-white tokens."""
    result = await compose_theme(
        prompt="Sakura pastel light studio with soft blush paper",
        base_mode="light",
        accessibility_target="aa",
        circadian_hint=None,
        db=None,
        org_id=None,
        facility_id=None,
    )
    assert result["mode"] == "light"
    tokens = result["tokens"]
    card = tokens["bgCard"]

    # Hairline borders clear the WCAG 3:1 UI threshold against the card surface.
    assert contrast_ratio(tokens["borderSubtle"], card) >= 3.0
    assert contrast_ratio(tokens["borderStrong"], card) >= 3.0
    # Row dividers are present and visible (>= 1.5:1) but softer than borders.
    assert "divider" in tokens
    assert contrast_ratio(tokens["divider"], card) >= 1.5
    assert contrast_ratio(tokens["divider"], card) <= contrast_ratio(
        tokens["borderSubtle"], card
    )
    # Dot grid is a dark-tinted ink at >= 8% alpha (never white on a light canvas).
    dot = tokens["grainDot"]
    assert dot.startswith("rgba(")
    rgb_part, alpha_part = dot.removeprefix("rgba(").removesuffix(")").rsplit(",", 1)
    r, g, b = [int(float(x)) for x in rgb_part.split(",")]
    alpha = float(alpha_part)
    assert alpha >= 0.08
    assert 0.2126 * r + 0.7152 * g + 0.0722 * b < 128  # dark ink dots


@pytest.mark.asyncio
async def test_compose_dark_returns_valid_tokens_and_passes_aa():
    result = await compose_theme(
        prompt="Low-glare warm amber 2 AM night shift",
        base_mode="dark",
        accessibility_target="aa",
        circadian_hint="night_shift",
        db=None,
        org_id=None,
        facility_id=None,
    )
    assert result["source"] == "deterministic"
    assert result["mode"] == "dark"
    tokens = result["tokens"]
    assert _all_tokens_valid_hex(tokens)
    report = result["contrast_report"]
    assert _report_passes(report, "aa")
    assert report["all_passed"] is True


@pytest.mark.asyncio
async def test_compose_aaa_stricter_than_aa():
    light = await compose_theme(
        prompt="High-contrast botanical clinical light",
        base_mode="light",
        accessibility_target="aaa",
        db=None,
        org_id=None,
        facility_id=None,
    )
    assert _report_passes(light["contrast_report"], "aaa")
    assert light["contrast_report"]["all_passed"] is True

    # AAA text target (7.0) is stricter than AA (4.5): body ratio for aaa
    # should be >= body ratio for aa on a comparable light prompt.
    aa = await compose_theme(
        prompt="High-contrast botanical clinical light",
        base_mode="light",
        accessibility_target="aa",
        db=None,
        org_id=None,
        facility_id=None,
    )
    assert light["contrast_report"]["body_ratio"] >= aa["contrast_report"]["body_ratio"]


@pytest.mark.asyncio
async def test_compose_low_contrast_prompt_still_passes_wcag():
    # Even a prompt explicitly asking for low-contrast colors must be clamped
    # up to satisfy the requested accessibility floor.
    for level in ("aa", "aaa"):
        result = await compose_theme(
            prompt="pale yellow text on white",
            base_mode="light",
            accessibility_target=level,
            db=None,
            org_id=None,
            facility_id=None,
        )
        assert result["source"] == "deterministic"
        report = result["contrast_report"]
        assert _report_passes(report, level), f"{level} failed: {report}"
        assert report["all_passed"] is True


@pytest.mark.asyncio
async def test_compose_circadian_hints_return_valid_themes():
    for hint in ("morning", "afternoon", "evening", "night_shift"):
        result = await compose_theme(
            prompt="shift-appropriate clinical lighting",
            base_mode="auto",
            accessibility_target="aa",
            circadian_hint=hint,  # type: ignore[arg-type]
            db=None,
            org_id=None,
            facility_id=None,
        )
        assert result["mode"] in ("light", "dark")
        assert _all_tokens_valid_hex(result["tokens"])
        assert result["contrast_report"]["all_passed"] is True


@pytest.mark.asyncio
async def test_compose_response_shape():
    result = await compose_theme(
        prompt="Washi morning ink",
        base_mode="light",
        accessibility_target="aa",
        db=None,
        org_id=None,
        facility_id=None,
    )
    assert set(result.keys()) == {
        "theme_name", "mode", "description", "tokens", "contrast_report", "source"
    }
    assert result["source"] in ("llm", "deterministic")
    report = result["contrast_report"]
    assert set(report.keys()) >= {
        "body_ratio", "muted_ratio", "accent_ratio", "amber_ratio",
        "rose_ratio", "emerald_ratio", "border_ratio", "wcag_level", "all_passed",
    }


@pytest.mark.asyncio
async def test_compose_multi_color_prompt_produces_warm_red_palette():
    # "brown brown brown red" -> warm espresso/walnut base (brown dominant) with
    # crimson red accent, NOT the default dark-blue theme.
    result = await compose_theme(
        prompt="brown brown brown red",
        base_mode="light",
        accessibility_target="aa",
        db=None,
        org_id=None,
        facility_id=None,
    )
    assert result["source"] == "deterministic"
    assert result["mode"] == "light"
    tokens = result["tokens"]
    assert _all_tokens_valid_hex(tokens)
    report = result["contrast_report"]
    assert _report_passes(report, "aa")
    assert report["all_passed"] is True

    # Accent primary should be a warm brown/orange hue (dominant brown), not
    # the default indigo (~250 deg).
    acc_r, acc_g, acc_b = _hex_to_rgb(tokens["accentPrimary"])
    h, _, _ = colorsys.rgb_to_hls(acc_r / 255.0, acc_g / 255.0, acc_b / 255.0)
    acc_hue = h * 360.0
    # Brown/orange family sits roughly between 15 deg and 70 deg.
    assert 15 <= acc_hue <= 70, f"expected warm brown base, got hue {acc_hue}"

    # Accent danger should be a crimson/red hue (secondary "red" word), roughly
    # between 330 deg and 360 deg or 0 deg and 25 deg.
    dr, dg, db_ = _hex_to_rgb(tokens["accentDanger"])
    dh, _, _ = colorsys.rgb_to_hls(dr / 255.0, dg / 255.0, db_ / 255.0)
    danger_hue = dh * 360.0
    assert (330 <= danger_hue <= 360) or (0 <= danger_hue < 25), (
        f"expected crimson/red accent, got hue {danger_hue}"
    )


# ---------------------------------------------------------------------------
# Org-AI-backed theme synthesis: governance, strict JSON schema, timeout
# ---------------------------------------------------------------------------

import asyncio
import copy
import json
from types import SimpleNamespace
from uuid import uuid4

from fastapi import HTTPException


def _valid_theme_llm_payload(mode: str = "dark") -> dict:
    return {
        "mood_name": "Live Test Theme",
        "mode": mode,
        "description": "Synthesized from org AI settings.",
        "tokens": {
            "bgCanvas": "#0B1120",
            "bgElevated": "#0F172A",
            "bgCard": "#131C31",
            "bgSubtle": "#1A2642",
            "bgInput": "#0F172A",
            "borderSubtle": "#27354F",
            "borderStrong": "#384B6E",
            "textPrimary": "#F8FAFC",
            "textSecondary": "#A8B4C8",
            "textMuted": "#8896AE",
            "accentPrimary": "#818CF8",
            "accentPrimaryHover": "#A5B4FC",
            "accentWarm": "#FBBF24",
            "accentSuccess": "#34D399",
            "accentDanger": "#FB7185",
        },
    }


def _theme_cfg(**overrides) -> dict:
    cfg = {
        "is_enabled": True,
        "has_live_llm_key": True,
        "provider": "openai",
        "model": "gpt-4o-mini",
        "base_url": None,
        "api_key_encrypted": "encrypted-test-key",
        "ai_deployment_mode": "managed_baa",
        "hipaa_strict_mode": True,
        "phi_minimization_enabled": True,
        "zdr_attestation_confirmed": False,
        "baa_provider_attestations": {},
        "allow_synthetic_sandbox_keys": False,
        "reasoning_effort": "medium",
        "source": "org_default",
    }
    cfg.update(overrides)
    return cfg


def _patch_theme_governance(monkeypatch, cfg: dict, *, route_blocked: bool = False):
    import backend.app.core.ai_crypto as ai_crypto
    import backend.app.core.ai_governance as ai_governance
    import backend.app.services.phi_shield as phi_shield
    import backend.app.services.llm_client as llm_client

    async def fake_resolve(db, org_id, facility_id=None):
        return cfg

    async def fake_enforce(db, **kwargs):
        if route_blocked:
            raise HTTPException(status_code=403, detail="HIPAA route blocked")
        return {"decision": "allowed_baa_zdr", "provider": kwargs.get("provider")}

    monkeypatch.setattr(ai_governance, "resolve_facility_ai_config", fake_resolve)
    monkeypatch.setattr(ai_crypto, "decrypt_api_key", lambda value: "sk-test-key")
    monkeypatch.setattr(phi_shield, "enforce_hipaa_route", fake_enforce)
    return llm_client


def test_strict_theme_json_parser_and_schema():
    from backend.app.services.theme_composer import (
        _parse_theme_llm_json,
        _validate_theme_llm_payload,
    )

    payload = _valid_theme_llm_payload()
    assert _parse_theme_llm_json("Here is the theme: " + json.dumps(payload)) is None
    fenced = "```json\n" + json.dumps(payload) + "\n```"
    assert _parse_theme_llm_json(fenced) == payload
    assert _validate_theme_llm_payload(payload) is not None

    bad_hex = copy.deepcopy(payload)
    bad_hex["tokens"]["bgCanvas"] = "dark-blue"
    assert _validate_theme_llm_payload(bad_hex) is None

    missing = copy.deepcopy(payload)
    del missing["tokens"]["borderStrong"]
    assert _validate_theme_llm_payload(missing) is None

    extra = copy.deepcopy(payload)
    extra["tokens"]["unexpectedToken"] = "#112233"
    assert _validate_theme_llm_payload(extra) is None

    top_extra = copy.deepcopy(payload)
    top_extra["debug"] = True
    assert _validate_theme_llm_payload(top_extra) is None

    bad_mode = copy.deepcopy(payload)
    bad_mode["mode"] = "sepia"
    assert _validate_theme_llm_payload(bad_mode) is None

    bad_soft = copy.deepcopy(payload)
    bad_soft["tokens"]["accentPrimarySoft"] = "not-a-color"
    assert _validate_theme_llm_payload(bad_soft) is None


@pytest.mark.asyncio
async def test_compose_detailed_uses_org_ai_settings_and_shared_llm_client(monkeypatch):
    from backend.app.services import theme_composer
    from backend.app.services.theme_composer import compose_theme_detailed

    llm_client = _patch_theme_governance(monkeypatch, _theme_cfg())
    calls: list[dict] = []

    async def fake_complete(self, messages, temperature=0.1, max_tokens=1000, disable_thinking=False):
        calls.append({"provider": self.provider, "model": self.model, "api_key": self.api_key})
        assert "theme designer" in messages[0]["content"]
        return json.dumps(_valid_theme_llm_payload())

    monkeypatch.setattr(llm_client.LyricLLMClient, "complete", fake_complete)
    result = await compose_theme_detailed(
        prompt="Warm Kyoto autumn maple",
        base_mode="auto",
        accessibility_target="aa",
        db=object(),
        org_id=uuid4(),
        facility_id=None,
    )
    assert result["source"] == "llm"
    assert result["provider_used"] == "openai"
    assert result["model_used"] == "gpt-4o-mini"
    assert result["fallback_reason"] is None
    assert result["theme_name"] == "Live Test Theme"
    assert result["mode"] == "dark"
    assert result["contrast_report"]["all_passed"] is True
    assert _all_tokens_valid_hex(result["tokens"])
    assert calls and calls[0]["provider"] == "openai"
    assert calls[0]["model"] == "gpt-4o-mini"


@pytest.mark.asyncio
async def test_compose_detailed_disabled_org_never_calls_llm(monkeypatch):
    from backend.app.services.theme_composer import compose_theme_detailed

    llm_client = _patch_theme_governance(monkeypatch, _theme_cfg(is_enabled=False))
    called = {"complete": False}

    async def fake_complete(self, *args, **kwargs):
        called["complete"] = True
        return json.dumps(_valid_theme_llm_payload())

    monkeypatch.setattr(llm_client.LyricLLMClient, "complete", fake_complete)
    result = await compose_theme_detailed(
        prompt="Warm Washi studio", db=object(), org_id=uuid4()
    )
    assert result["source"] == "deterministic"
    assert result["provider_used"] == "local"
    assert "disabled" in (result["fallback_reason"] or "").lower()
    assert called["complete"] is False


@pytest.mark.asyncio
async def test_compose_detailed_requires_has_live_llm_key(monkeypatch):
    from backend.app.services.theme_composer import compose_theme_detailed

    llm_client = _patch_theme_governance(monkeypatch, _theme_cfg(has_live_llm_key=False))
    called = {"complete": False}

    async def fake_complete(self, *args, **kwargs):
        called["complete"] = True
        return json.dumps(_valid_theme_llm_payload())

    monkeypatch.setattr(llm_client.LyricLLMClient, "complete", fake_complete)
    result = await compose_theme_detailed(
        prompt="Warm Washi studio", db=object(), org_id=uuid4()
    )
    assert result["source"] == "deterministic"
    assert "has_live_llm_key" in (result["fallback_reason"] or "")
    assert called["complete"] is False


@pytest.mark.asyncio
async def test_compose_detailed_hipaa_route_blocked_falls_back(monkeypatch):
    from backend.app.services.theme_composer import compose_theme_detailed

    llm_client = _patch_theme_governance(monkeypatch, _theme_cfg(), route_blocked=True)
    called = {"complete": False}

    async def fake_complete(self, *args, **kwargs):
        called["complete"] = True
        return json.dumps(_valid_theme_llm_payload())

    monkeypatch.setattr(llm_client.LyricLLMClient, "complete", fake_complete)
    result = await compose_theme_detailed(
        prompt="Warm Washi studio", db=object(), org_id=uuid4()
    )
    assert result["source"] == "deterministic"
    assert "HIPAA/BAA" in (result["fallback_reason"] or "")
    assert called["complete"] is False


@pytest.mark.asyncio
async def test_compose_detailed_rejects_invalid_schema_from_llm(monkeypatch):
    from backend.app.services.theme_composer import compose_theme_detailed

    llm_client = _patch_theme_governance(monkeypatch, _theme_cfg())

    async def fake_complete(self, *args, **kwargs):
        return json.dumps({"mood_name": "Bad", "mode": "dark", "description": "x", "tokens": {"bgCanvas": "#000000"}})

    monkeypatch.setattr(llm_client.LyricLLMClient, "complete", fake_complete)
    result = await compose_theme_detailed(
        prompt="Warm Washi studio", db=object(), org_id=uuid4()
    )
    assert result["source"] == "deterministic"
    assert "strict schema" in (result["fallback_reason"] or "")


@pytest.mark.asyncio
async def test_compose_detailed_llm_timeout_falls_back(monkeypatch):
    from backend.app.services import theme_composer
    from backend.app.services.theme_composer import compose_theme_detailed

    llm_client = _patch_theme_governance(monkeypatch, _theme_cfg())
    monkeypatch.setattr(theme_composer, "THEME_LLM_TIMEOUT_SECONDS", 0.01)

    async def fake_complete(self, *args, **kwargs):
        await asyncio.sleep(1.0)
        return json.dumps(_valid_theme_llm_payload())

    monkeypatch.setattr(llm_client.LyricLLMClient, "complete", fake_complete)
    result = await compose_theme_detailed(
        prompt="Warm Washi studio", db=object(), org_id=uuid4()
    )
    assert result["source"] == "deterministic"
    assert "timed out" in (result["fallback_reason"] or "").lower()
