# tests/test_passkey_login_environment_gate.py
# Passkey dev sign-in must fail closed outside APP_ENV=development.

import pytest
from fastapi import HTTPException

from backend.app.api.v1.auth import passkey_login
from backend.app.config import settings


@pytest.mark.asyncio
@pytest.mark.parametrize("app_env", ["production", "staging"])
async def test_passkey_login_rejected_outside_development(monkeypatch, app_env):
    monkeypatch.setattr(settings, "APP_ENV", app_env)

    with pytest.raises(HTTPException) as exc:
        await passkey_login(body={"email": "admin@willowbrook.test"}, db=None)

    assert exc.value.status_code == 403
    assert "development preview" in exc.value.detail.lower()


@pytest.mark.asyncio
async def test_passkey_login_development_still_validates_body(monkeypatch):
    monkeypatch.setattr(settings, "APP_ENV", "development")

    with pytest.raises(HTTPException) as exc:
        await passkey_login(body={}, db=None)

    # Gate passes in development; missing email is the next validation error.
    assert exc.value.status_code == 400
