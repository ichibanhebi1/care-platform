# tests/test_ai_settings_nvidia_nim.py
# Verifies NVIDIA NIM custom model IDs and base_url preservation in settings.py & lyric.py

from types import SimpleNamespace

import pytest

from backend.app.api.v1.settings import _apply_ai_update_to_row
from backend.app.schemas.ai_settings import OrgAISettingsUpdate


def test_nvidia_nim_preserves_custom_model_and_base_url():
    row = SimpleNamespace(
        provider="google",
        model="gemini-flash-latest",
        base_url=None,
        api_key_encrypted=None,
        api_key_masked=None,
        is_enabled=True,
        compliance_trust_tier="tier_c_standard",
        reasoning_effort="medium",
        hitl_confidence_threshold=0.8,
        intent_routing={},
        baa_verified=False,
        allowed_region=None,
        feature_toggles={},
        allow_facility_ai_override=False,
    )
    update = OrgAISettingsUpdate(
        provider="nvidia-nim",
        model="nvidia/nemotron-3.5-super-vl-120b-a12b",
        base_url="https://integrate.api.nvidia.com/v1",
    )
    changed = _apply_ai_update_to_row(row, update)
    assert row.provider == "nvidia-nim"
    assert row.model == "nvidia/nemotron-3.5-super-vl-120b-a12b"
    assert row.base_url == "https://integrate.api.nvidia.com/v1"
    assert "provider" in changed
    assert "model" in changed
    assert "base_url" in changed


def test_switching_to_google_clears_stale_openai_compatible_base_url():
    row = SimpleNamespace(
        provider="nvidia-nim",
        model="nvidia/nemotron-3.5-lightning-30b-a3b",
        base_url="https://integrate.api.nvidia.com/v1",
        api_key_encrypted=None,
        api_key_masked=None,
        is_enabled=True,
        compliance_trust_tier="tier_c_standard",
        reasoning_effort="medium",
        hitl_confidence_threshold=0.8,
        intent_routing={},
        baa_verified=False,
        allowed_region=None,
        feature_toggles={},
        allow_facility_ai_override=False,
    )
    update = OrgAISettingsUpdate(provider="google", model="gemini-flash-latest")
    changed = _apply_ai_update_to_row(row, update)
    assert row.provider == "google"
    assert row.base_url is None
    assert "base_url" in changed
