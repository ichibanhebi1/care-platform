# backend/app/services/llm_client.py
# Symphony (care-platform) - Shared provider-agnostic LLM client.
#
# Extracted from api.v1.lyric so services (Lyric API, AI Theme Composer,
# agentic workflows) share one governed provider dispatch implementation.

from __future__ import annotations

import logging
from typing import Optional

import httpx
from fastapi import HTTPException, status

from backend.app.config import settings

logger = logging.getLogger("llm_client")


class LyricLLMClient:
    """Provider-agnostic LLM client for Lyric. Supports local, anthropic, google, openai, nvidia-nim.

    Resolution order for provider/model/base_url/api_key:
      1) Per-instance org settings (passed at construction from org DB row)
      2) .env settings (LYRIC_PROVIDER / LYRIC_MODEL / NVIDIA_NIM_* / provider API keys)
      3) local regex fallback (no provider)
    """

    def __init__(
        self,
        org_provider: Optional[str] = None,
        org_model: Optional[str] = None,
        org_base_url: Optional[str] = None,
        org_api_key: Optional[str] = None,
        org_reasoning_effort: Optional[str] = None,
    ):
        # Org DB settings take precedence
        self.org_provider = org_provider or settings.LYRIC_PROVIDER or "local"
        self.org_model = org_model or settings.LYRIC_MODEL
        self.org_base_url = org_base_url or settings.NVIDIA_NIM_BASE_URL
        self.org_api_key = org_api_key
        self.org_reasoning_effort = org_reasoning_effort or getattr(settings, "LYRIC_REASONING_EFFORT", "medium") or "medium"

    @property
    def provider(self) -> str:
        return self.org_provider

    @property
    def model(self) -> Optional[str]:
        return self.org_model

    @property
    def base_url(self) -> Optional[str]:
        return self.org_base_url

    @property
    def api_key(self) -> Optional[str]:
        return self.org_api_key

    @property
    def reasoning_effort(self) -> str:
        return self.org_reasoning_effort

    async def complete(
        self,
        messages: list[dict[str, str]],
        temperature: float = 0.1,
        max_tokens: int = 1000,
        disable_thinking: bool = False,
    ) -> str:
        """Complete a chat message using the configured provider."""
        if self.provider == "anthropic":
            return await self._complete_anthropic(messages, temperature, max_tokens)
        if self.provider == "google":
            return await self._complete_google(messages, temperature, max_tokens)
        if self.provider == "openai":
            return await self._complete_openai(messages, temperature, max_tokens)
        if self.provider == "nvidia-nim":
            return await self._complete_nvidia_nim(messages, temperature, max_tokens, disable_thinking=disable_thinking)
        # local: regex-based fallback (no LLM call)
        return ""

    async def _complete_anthropic(
        self, messages: list[dict[str, str]], temperature: float, max_tokens: int
    ) -> str:
        if not self.api_key:
            raise HTTPException(
                status_code=503, detail="Anthropic API key not configured"
            )
        url = "https://api.anthropic.com/v1/messages"
        system = ""
        user_msgs = []
        for m in messages:
            if m["role"] == "system":
                system = m["content"]
            else:
                user_msgs.append(m)
        payload = {
            "model": self.model or "claude-3-haiku-20240307",
            "max_tokens": max_tokens,
            "temperature": temperature,
            "system": system,
            "messages": user_msgs,
        }
        # Claude 3.7+ supports thinking mode
        if self.reasoning_effort == "high":
            payload["thinking"] = {"type": "enabled", "budget_tokens": 1024}
        elif self.reasoning_effort == "low":
            payload["thinking"] = {"type": "disabled"}
        async with httpx.AsyncClient(timeout=httpx.Timeout(65.0, connect=10.0)) as client:
            resp = await client.post(
                url,
                json=payload,
                headers={
                    "x-api-key": self.api_key,
                    "anthropic-version": "2023-06-01",
                    "content-type": "application/json",
                },
            )
            if resp.status_code != 200:
                raise HTTPException(
                    status_code=502, detail=f"Anthropic error: HTTP {resp.status_code}"
                )
            data = resp.json()
            return "".join(
                b.get("text", "")
                for b in data.get("content", [])
                if b.get("type") == "text"
            )

    async def _complete_google(
        self, messages: list[dict[str, str]], temperature: float, max_tokens: int
    ) -> str:
        if not self.api_key:
            raise HTTPException(
                status_code=503, detail="Google API key not configured"
            )
        model = self.model or "gemini-flash-latest"
        # Redact the full model name in logs (show first/last few chars only)
        model_log = model[:4] + "…" + model[-4:] if len(model) > 8 else "***"

        # Try v1beta first, fall back to v1 on 404 (some newer models are v1-only)
        api_versions = ["v1beta", "v1"]
        last_err = None

        for api_version in api_versions:
            url = f"https://generativelanguage.googleapis.com/{api_version}/models/{model}:generateContent"
            logger.debug(
                "[LYRIC GOOGLE] url=https://generativelanguage.googleapis.com/%s/models/%s:generateContent (redacted)",
                api_version,
                model_log,
            )
            contents = []
            for m in messages:
                role = "user" if m["role"] != "model" else "model"
                contents.append({"role": role, "parts": [{"text": m["content"]}]})
            payload = {
                "contents": contents,
                "generationConfig": {
                    "temperature": temperature,
                    "maxOutputTokens": max_tokens,
                },
            }
            # Gemini 2.5+ supports thinking budget
            effort_map = {"low": 0, "medium": 512, "high": 2048}
            payload["generationConfig"]["thinkingConfig"] = {
                "thinkingBudget": effort_map.get(self.reasoning_effort, 512)
            }
            # Retry up to 2 times on 429 / 503 / timeout with exponential backoff
            for attempt in range(3):
                try:
                    async with httpx.AsyncClient(timeout=httpx.Timeout(65.0, connect=10.0)) as client:
                        resp = await client.post(
                            url,
                            json=payload,
                            params={"key": self.api_key},
                        )
                        if resp.status_code == 200:
                            data = resp.json()
                            return data.get("candidates", [{}])[0].get("content", {}).get(
                                "parts", [{}]
                            )[0].get(
                                "text", ""
                            )
                        if resp.status_code == 404:
                            # Try next API version
                            last_err = f"Google API returned HTTP 404 (model '{model}' not found at {api_version})"
                            break
                        if resp.status_code in (429, 503):
                            last_err = f"Google API returned HTTP {resp.status_code} (temporary outage / rate limit)"
                            if attempt < 2:
                                import asyncio

                                await asyncio.sleep(1.5 * (2 ** attempt))
                                continue
                            raise HTTPException(
                                status_code=502, detail=last_err
                            )
                        raise HTTPException(
                            status_code=502, detail=f"Google error: HTTP {resp.status_code}"
                        )
                except httpx.TimeoutException:
                    last_err = "Google API request timed out"
                    if attempt < 2:
                        import asyncio

                        await asyncio.sleep(1.5 * (2 ** attempt))
                        continue
                    raise HTTPException(status_code=504, detail=last_err)
                except HTTPException:
                    raise
        if last_err:
            raise HTTPException(status_code=502, detail=last_err)
        raise HTTPException(status_code=502, detail="Google error: unknown")

    async def _complete_openai(
        self, messages: list[dict[str, str]], temperature: float, max_tokens: int
    ) -> str:
        if not self.api_key:
            raise HTTPException(
                status_code=503, detail="OpenAI API key not configured"
            )
        url = (
            self.base_url.rstrip("/") + "/v1/chat/completions"
            if self.base_url
            else "https://api.openai.com/v1/chat/completions"
        )
        payload = {
            "model": self.model or "gpt-4o-mini",
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        # OpenAI o-series models support reasoning_effort
        if self.reasoning_effort in ("low", "medium", "high"):
            payload["reasoning_effort"] = self.reasoning_effort
        for attempt in range(3):
            try:
                async with httpx.AsyncClient(timeout=httpx.Timeout(65.0, connect=10.0)) as client:
                    resp = await client.post(
                        url,
                        json=payload,
                        headers={
                            "Authorization": f"Bearer {self.api_key}",
                            "content-type": "application/json",
                        },
                    )
                    if resp.status_code in (429, 503) and attempt < 2:
                        import asyncio

                        await asyncio.sleep(1.5 * (2 ** attempt))
                        continue
                    if resp.status_code != 200:
                        raise HTTPException(
                            status_code=502, detail=f"OpenAI error: HTTP {resp.status_code}"
                        )
                    data = resp.json()
                    return data.get("choices", [{}])[0].get("message", {}).get("content", "")
            except httpx.TimeoutException:
                if attempt < 2:
                    import asyncio

                    await asyncio.sleep(1.5 * (2 ** attempt))
                    continue
                raise HTTPException(status_code=504, detail="OpenAI API request timed out")

    async def _complete_nvidia_nim(
        self, messages: list[dict[str, str]], temperature: float, max_tokens: int,
        disable_thinking: bool = False,
    ) -> str:
        if not self.api_key:
            raise HTTPException(
                status_code=503,
                detail="NVIDIA NIM API key not configured",
            )
        clean_base = (self.base_url or "https://integrate.api.nvidia.com/v1").strip().rstrip("/")
        url = f"{clean_base}/chat/completions" if clean_base.endswith("/v1") else f"{clean_base}/v1/chat/completions"
        payload = {
            "model": self.model or "nvidia/nemotron-3.5-lightning-30b-a3b",
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        # NVIDIA NIM supports reasoning_effort as an extra body field
        if self.reasoning_effort in ("low", "medium", "high"):
            payload["reasoning_effort"] = self.reasoning_effort
        # For structured-extraction (parse-order) on reasoning-capable NIM models,
        # disable thinking so the model emits raw JSON instead of a <think> block.
        use_chat_template_kwargs = disable_thinking
        chat_template_kwargs_payload = None
        if use_chat_template_kwargs:
            chat_template_kwargs_payload = {"chat_template_kwargs": {"enable_thinking": False}}

        for attempt in range(3):
            try:
                # Build a fresh payload each attempt so we can strip chat_template_kwargs on retry.
                attempt_payload = dict(payload)
                if chat_template_kwargs_payload is not None:
                    attempt_payload.update(chat_template_kwargs_payload)
                async with httpx.AsyncClient(timeout=httpx.Timeout(65.0, connect=10.0)) as client:
                    resp = await client.post(
                        url,
                        json=attempt_payload,
                        headers={
                            "Authorization": f"Bearer {self.api_key}",
                            "content-type": "application/json",
                        },
                    )
                    # If NIM rejects chat_template_kwargs for this model, retry once without it.
                    if resp.status_code in (400, 422) and chat_template_kwargs_payload is not None and attempt < 2:
                        try:
                            err_detail = resp.json().get("message", "") or ""
                        except Exception:
                            err_detail = ""
                        if "chat_template_kwargs" in err_detail or "enable_thinking" in err_detail:
                            logger.warning(
                                "NIM rejected chat_template_kwargs (HTTP %s): %s — retrying without thinking control",
                                resp.status_code,
                                err_detail,
                            )
                            chat_template_kwargs_payload = None
                            continue
                    if resp.status_code in (429, 503) and attempt < 2:
                        import asyncio

                        await asyncio.sleep(1.5 * (2 ** attempt))
                        continue
                    if resp.status_code != 200:
                        raise HTTPException(
                            status_code=502, detail=f"NVIDIA NIM error: HTTP {resp.status_code}"
                        )
                    data = resp.json()
                    choice = data.get("choices", [{}])[0]
                    message = choice.get("message", {}) or {}
                    # Coerce content safely: never return None when JSON content is null.
                    content = message.get("content") or ""
                    content = content.strip()
                    # If content is empty but reasoning_content was emitted, the model spent its
                    # budget reasoning and never produced JSON — surface a diagnostic.
                    reasoning_content = message.get("reasoning_content") or ""
                    if not content and reasoning_content:
                        logger.warning(
                            "NIM returned empty content with non-empty reasoning_content; model likely exhausted token budget before emitting JSON"
                        )
                    # Strip <think>...</think> blocks (and any unclosed <think>... prefix)
                    # before returning or parsing JSON downstream.
                    content = self._strip_think_blocks(content)
                    return content
            except httpx.TimeoutException:
                if attempt < 2:
                    import asyncio

                    await asyncio.sleep(1.5 * (2 ** attempt))
                    continue
                raise HTTPException(status_code=504, detail="NVIDIA NIM API request timed out")

    @staticmethod
    def _strip_think_blocks(text: str) -> str:
        """Strip think tags (```...```) from LLM output.

        Removes only the ``` fenced-code block markers (and optional language
        hint), preserving the JSON/content between them.
        """
        if not text:
            return text
        import re as _re

        # Remove opening ``` marker (optionally with a language hint like ```json)
        text = _re.sub(r"^```[a-zA-Z]*\s*$", "", text, flags=_re.MULTILINE)
        # Remove closing ``` marker
        text = _re.sub(r"^```\s*$", "", text, flags=_re.MULTILINE)
        # Remove any unclosed ``` prefix (everything from ``` to end of string)
        text = _re.sub(r"```\s*$", "", text, flags=_re.DOTALL)
        return text.strip()
