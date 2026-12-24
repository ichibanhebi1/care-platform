# tests/test_config_security.py
# Pre-PR security hardening: production must refuse the dev session secret.

import pytest
from pydantic import ValidationError

from backend.app.config import Settings


def _dev_secret() -> str:
    return "dev-" + "secret-change-in-production"


def test_production_rejects_default_session_secret():
    with pytest.raises(ValidationError) as exc:
        Settings(
            _env_file=None,
            APP_ENV="production",
            SESSION_SECRET_KEY=_dev_secret(),
        )
    assert "SESSION_SECRET_KEY" in str(exc.value)


def test_production_rejects_empty_session_secret():
    with pytest.raises(ValidationError):
        Settings(_env_file=None, APP_ENV="production", SESSION_SECRET_KEY="")


def test_production_accepts_strong_session_secret():
    settings = Settings(
        _env_file=None,
        APP_ENV="production",
        SESSION_SECRET_KEY="prod-" + ("x" * 48),
    )
    assert settings.APP_ENV == "production"


def test_development_still_allows_default_session_secret():
    settings = Settings(_env_file=None, APP_ENV="development")
    assert settings.SESSION_SECRET_KEY == _dev_secret()
