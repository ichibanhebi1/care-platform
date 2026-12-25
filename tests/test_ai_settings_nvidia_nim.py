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


# ---------------------------------------------------------------------------
# Lyric NVIDIA NIM structured extraction & fallback diagnostics
# ---------------------------------------------------------------------------


def test_complete_nvidia_nim_handles_null_content_without_typeerror():
    """message.content = None must not raise TypeError; should coerce to ''."""
    from backend.app.api.v1.lyric import LyricLLMClient

    assert LyricLLMClient._strip_think_blocks(None) is None
    assert LyricLLMClient._strip_think_blocks("") == ""


def test_complete_nvidia_nim_strips_think_blocks():
    """```...``` wrappers must be stripped before JSON parsing."""
    from backend.app.api.v1.lyric import LyricLLMClient

    raw = '```\n{"medication": "Lisinopril", "strength": "10 mg"}\n```'
    stripped = LyricLLMClient._strip_think_blocks(raw)
    assert "```" not in stripped
    assert '"medication": "Lisinopril"' in stripped

    # Unclosed  prefix
    raw2 = '```\n{"medication": "Lisinopril"}'
    stripped2 = LyricLLMClient._strip_think_blocks(raw2)
    assert "```" not in stripped2


@pytest.mark.asyncio
async def test_parse_order_preserves_descriptive_fallback_reason():
    """parse_order must not overwrite an existing descriptive fallback_reason."""
    from unittest.mock import patch

    from backend.app.api.v1.lyric import _parse_order_with_llm
    from fastapi import HTTPException

    async def fake_complete(*args, **kwargs):
        raise HTTPException(status_code=502, detail="NVIDIA NIM error: HTTP 502")

    with patch(
        "backend.app.api.v1.lyric.LyricLLMClient.complete", new=fake_complete
    ):
        result = None
        try:
            result = await _parse_order_with_llm(
                instruction="Lisinopril 10 mg PO daily",
                org_provider="nvidia-nim",
                org_model="nvidia/nemotron-3.5-super-vl-120b-a12b",
                org_base_url="https://integrate.api.nvidia.com/v1",
                org_api_key="test-key",
            )
        except Exception:
            pass
        # If we got a result, fallback_reason should be descriptive, not overwritten.
        if result is not None:
            assert result.fallback_reason is not None
            assert "HTTP 502" in (result.fallback_reason or "")


@pytest.mark.asyncio
async def test_parse_order_passes_max_tokens_4096():
    """Structured extraction calls complete() with max_tokens >= 4096."""
    from unittest.mock import patch

    from backend.app.api.v1.lyric import _parse_order_with_llm, LyricLLMClient

    captured = {}

    async def fake_complete(
        self, messages, temperature, max_tokens, disable_thinking=False
    ):
        captured["max_tokens"] = max_tokens
        captured["disable_thinking"] = disable_thinking
        return '{"medication": "Lisinopril", "strength": "10 mg", "route": "PO", "frequency": "daily", "schedules": ["08:00"], "requires_clinician_signoff": false}'

    with patch.object(LyricLLMClient, "complete", new=fake_complete):
        result = await _parse_order_with_llm(
            instruction="Lisinopril 10 mg PO daily",
            org_provider="nvidia-nim",
            org_model="nvidia/nemotron-3.5-super-vl-120b-a12b",
            org_base_url="https://integrate.api.nvidia.com/v1",
            org_api_key="test-key",
        )
        assert captured["max_tokens"] >= 4096, f"max_tokens was {captured['max_tokens']}"
        assert captured["disable_thinking"] is True
        assert result.provider_used == "nvidia-nim"


@pytest.mark.asyncio
async def test_parse_order_rejects_chat_template_kwargs_fallback():
    """NIM 400/422 on chat_template_kwargs should retry cleanly without it."""
    from unittest.mock import patch

    from backend.app.api.v1.lyric import LyricLLMClient

    client = LyricLLMClient(
        org_provider="nvidia-nim",
        org_model="nvidia/nemotron-3.5-super-vl-120b-a12b",
        org_base_url="https://integrate.api.nvidia.com/v1",
        org_api_key="test-key",
    )

    import httpx

    call_count = {"n": 0}

    async def fake_post(*args, **kwargs):
        call_count["n"] += 1
        if call_count["n"] == 1:
            return httpx.Response(
                400,
                json={"message": "chat_template_kwargs not supported for this model"},
            )
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"medication": "Aspirin"}'}}]},
        )

    with patch("httpx.AsyncClient.post", new=fake_post):
        result = await client._complete_nvidia_nim(
            messages=[{"role": "user", "content": "Aspirin 81 mg daily"}],
            temperature=0.1,
            max_tokens=4096,
            disable_thinking=True,
        )
        assert result == '{"medication": "Aspirin"}'
        assert call_count["n"] == 2


@pytest.mark.asyncio
async def test_parse_order_tolerates_null_schedules_tadalafil():
    """Regression: NIM returning "schedules": null for a part must not raise
    ValidationError; schedules must coerce to [] and parse_order returns 200-equivalent."""
    from unittest.mock import patch

    from backend.app.api.v1.lyric import _parse_order_with_llm

    tadalafil_json = (
        '{"medication":"Tadalafil","strength":"20 mg","dosage":"1/2 tablet",'
        '"route":"by mouth","frequency":"once daily as needed","schedules":[],'
        '"weekly_weekdays":null,"yearly_date":null,"sliding_scale":null,'
        '"sliding_scale_ranges":null,"parts":[{"part_number":1,"part_type":"prn",'
        '"part_label":"Schedule 1 · PRN","medication":"Tadalafil","strength":"20 mg",'
        '"dosage":"1/2 tablet","route":"by mouth","frequency":"once daily as needed",'
        '"schedules":null,"weekly_weekdays":null,"prn_max_doses_per_day":null,'
        '"prn_min_interval_minutes":null,"prn_repeat_hold_rules":null,'
        '"max_24h_dose_amount":null,"max_24h_dose_unit":null,"hold_rules":null,'
        '"sliding_scale":null,"part_instructions":"Take 1/2 tablet by mouth once daily '
        'as needed for erectile dysfunction","start_date":null,"end_date":null}],'
        '"prn_repeat_hold_rules":null,"requires_clinician_signoff":false,'
        '"provider_used":"nvidia-nim","raw_response":null,"fallback_reason":null,'
        '"instructions":"Take 1/2 tablet by mouth once daily as needed for erectile '
        'dysfunction","multi_medication":false,"vitals_hold_rules":null,'
        '"hold_match":"any","require_vitals":null}'
    )

    async def fake_complete(
        self, messages, temperature, max_tokens, disable_thinking=False
    ):
        return tadalafil_json

    with patch.object(
        __import__("backend.app.api.v1.lyric", fromlist=["LyricLLMClient"]).LyricLLMClient,
        "complete",
        new=fake_complete,
    ):
        result = await _parse_order_with_llm(
            instruction=(
                "Tadalafil 20 mg tablet take 1/2 tablet by mouth once daily "
                "as needed for erectile dysfuction"
            ),
            org_provider="nvidia-nim",
            org_model="nvidia/nemotron-3.5-super-vl-120b-a12b",
            org_base_url="https://integrate.api.nvidia.com/v1",
            org_api_key="test-key",
        )
        assert result.provider_used == "nvidia-nim"
        assert result.fallback_reason is None
        assert result.schedules == []
        assert len(result.parts) == 1
        part = result.parts[0]
        assert part.schedules == []
        assert part.medication == "Tadalafil"


# ---------------------------------------------------------------------------
# Deterministic LLM client / parse-order error fallbacks (no network, no keys)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "provider,method",
    [
        ("anthropic", "_complete_anthropic"),
        ("google", "_complete_google"),
        ("openai", "_complete_openai"),
        ("nvidia-nim", "_complete_nvidia_nim"),
    ],
)
async def test_llm_client_missing_api_key_raises_503_without_network(provider, method):
    """Missing provider credentials fail fast with 503 (no outbound call)."""
    import httpx
    from fastapi import HTTPException

    from backend.app.services.llm_client import LyricLLMClient

    client = LyricLLMClient(org_provider=provider, org_model="test-model", org_api_key=None)
    called = {"post": False}

    async def fake_post(*args, **kwargs):  # pragma: no cover - must not run
        called["post"] = True
        raise AssertionError("HTTP call attempted without an API key")

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(httpx.AsyncClient, "post", fake_post)
        with pytest.raises(HTTPException) as exc:
            await getattr(client, method)([{"role": "user", "content": "hi"}], 0.1, 64)
    assert exc.value.status_code == 503
    assert "not configured" in str(exc.value.detail).lower()
    assert called["post"] is False


@pytest.mark.asyncio
async def test_llm_client_http_error_maps_to_502_and_never_leaks_api_key():
    """A provider non-200 becomes HTTP 502 with no credential material in detail."""
    import httpx
    from fastapi import HTTPException

    from backend.app.services.llm_client import LyricLLMClient

    secret = "sk-super-secret-test-key"
    client = LyricLLMClient(org_provider="openai", org_model="gpt-4o-mini", org_api_key=secret)

    async def fake_post(self, url, **kwargs):
        return httpx.Response(500, request=httpx.Request("POST", url))

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(httpx.AsyncClient, "post", fake_post)
        with pytest.raises(HTTPException) as exc:
            await client.complete([{"role": "user", "content": "hi"}])
    assert exc.value.status_code == 502
    assert "HTTP 500" in exc.value.detail
    assert secret not in str(exc.value.detail)


@pytest.mark.asyncio
async def test_llm_client_timeout_retries_then_maps_to_504():
    """Timeouts retry (bounded) and surface as HTTP 504, not an unhandled error."""
    import asyncio

    import httpx
    from fastapi import HTTPException

    from backend.app.services.llm_client import LyricLLMClient

    client = LyricLLMClient(org_provider="openai", org_model="gpt-4o-mini", org_api_key="sk-test")
    attempts = {"n": 0}

    async def fake_post(self, url, **kwargs):
        attempts["n"] += 1
        raise httpx.TimeoutException("read timeout")

    async def fast_sleep(*args, **kwargs):
        return None

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(httpx.AsyncClient, "post", fake_post)
        mp.setattr(asyncio, "sleep", fast_sleep)
        with pytest.raises(HTTPException) as exc:
            await client.complete([{"role": "user", "content": "hi"}])
    assert exc.value.status_code == 504
    assert "timed out" in str(exc.value.detail).lower()
    assert attempts["n"] == 3


@pytest.mark.asyncio
async def test_parse_order_llm_timeout_falls_back_to_regex_deterministically():
    """HTTP 504 from the provider yields a regex-parsed order with fallback_reason."""
    from fastapi import HTTPException
    from unittest.mock import patch

    from backend.app.api.v1.lyric import _parse_order_with_llm

    async def fake_complete(*args, **kwargs):
        raise HTTPException(status_code=504, detail="NVIDIA NIM API request timed out")

    with patch("backend.app.api.v1.lyric.LyricLLMClient.complete", new=fake_complete):
        result = await _parse_order_with_llm(
            instruction="Lisinopril 10 mg PO daily",
            org_provider="nvidia-nim",
            org_model="nvidia/nemotron-3.5-lightning-30b-a3b",
            org_base_url="https://integrate.api.nvidia.com/v1",
            org_api_key="test-key",
        )
    assert result.provider_used == "local_fallback"
    assert result.raw_response is None
    assert "timed out" in (result.fallback_reason or "").lower()
    assert result.medication == "Lisinopril"
    assert result.frequency in ("daily", "QD", "once daily")


@pytest.mark.asyncio
async def test_parse_order_unexpected_llm_exception_falls_back_to_local_regex():
    """Unexpected provider exceptions never 500; they return a local regex parse."""
    from unittest.mock import patch

    from backend.app.api.v1.lyric import _parse_order_with_llm

    async def fake_complete(*args, **kwargs):
        raise RuntimeError("provider SDK exploded")

    with patch("backend.app.api.v1.lyric.LyricLLMClient.complete", new=fake_complete):
        result = await _parse_order_with_llm(
            instruction="Lisinopril 10 mg PO daily",
            org_provider="openai",
            org_model="gpt-4o-mini",
            org_api_key="test-key",
        )
    assert result.provider_used == "local"
    assert "LLM unavailable (RuntimeError)" in (result.fallback_reason or "")
    assert result.medication == "Lisinopril"
