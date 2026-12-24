# backend/app/config.py
# Symphony (care-platform) - Configuration via pydantic-settings

from typing import Literal
from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    @model_validator(mode="after")
    def _reject_dev_session_secret_in_production(self) -> "Settings":
        if self.APP_ENV == "production" and self.SESSION_SECRET_KEY in (
            "",
            "dev-secret-change-in-production",
        ):
            raise ValueError(
                "SESSION_SECRET_KEY must be set to a strong non-default value when "
                "APP_ENV=production (refusing to start with the development fallback)."
            )
        return self

    # Application
    APP_ENV: Literal["development", "staging", "production"] = "development"
    GIT_COMMIT_SHA: str = "unknown"

    # Database
    DATABASE_URL: str = Field(
        default="postgresql+asyncpg://postgres:postgres@localhost:5432/symphony",
        description="PostgreSQL async connection string",
    )

    # Session / Auth
    SESSION_SECRET_KEY: str = Field(
        default="dev-secret-change-in-production",
        description="Secret key for session token signing",
    )
    SESSION_IDLE_TIMEOUT_MINUTES: int = Field(
        default=15,
        description="Session idle timeout in minutes",
    )

    # Development seeded persona passwords (gitignored dev config only — never commit real values).
    # Empty by default; local dev must set DEV_PLATFORM_ADMIN_PASSWORD / DEV_DON_PASSWORD /
    # DEV_RPH_PASSWORD / DEV_RN_PASSWORD via .env or container environment for seeded persona login.
    DEV_PLATFORM_ADMIN_PASSWORD: str = Field(
        default="",
        description="Dev login password for peter@symphony.io / peter@symphony.ai (development only)",
    )
    DEV_DON_PASSWORD: str = Field(
        default="",
        description="Dev login password for don@willowbrook.test (development only)",
    )
    DEV_RPH_PASSWORD: str = Field(
        default="",
        description="Dev login password for rph@willowbrook.test (development only)",
    )
    DEV_RN_PASSWORD: str = Field(
        default="",
        description="Dev login password for rn@willowbrook.test (development only)",
    )

    # NVIDIA NIM (AI Gateway)
    NVIDIA_NIM_BASE_URL: str | None = Field(
        default=None,
        description="Base URL for NVIDIA NIM API (e.g., https://integrate.api.nvidia.com/v1)",
    )
    NVIDIA_NIM_API_KEY: str | None = Field(
        default=None,
        description="API key for NVIDIA NIM",
    )
    NVIDIA_NIM_MODEL: str | None = Field(
        default=None,
        description="Model name for NVIDIA NIM (e.g., meta/llama-3.1-70b-instruct)",
    )

    # MCP OAuth 2.1 / RFC 8707 / RFC 9207 issuer & resource (env-configurable).
    # Used by the stateless Symphony MCP server for Identify & Permit validation.
    MCP_ISSUER: str = Field(
        default="https://auth.symphony.care/mcp",
        description="RFC 9207 issuer (iss) for Symphony MCP access tokens.",
    )
    MCP_RESOURCE_URL: str = Field(
        default="https://mcp.symphony.care",
        description="RFC 8707 resource indicator / JWT audience for Symphony MCP.",
    )

    # LLM Provider API keys (provider-agnostic Lyric support)
    ANTHROPIC_API_KEY: str | None = Field(
        default=None,
        description="API key for Anthropic Claude",
    )
    GOOGLE_API_KEY: str | None = Field(
        default=None,
        description="API key for Google Gemini",
    )
    OPENAI_API_KEY: str | None = Field(
        default=None,
        description="API key for OpenAI",
    )

    # Lyric model routing
    LYRIC_PROVIDER: str = Field(
        default="local",
        description="Lyric LLM provider: local, anthropic, google, openai, nvidia-nim",
    )
    LYRIC_MODEL: str | None = Field(
        default=None,
        description="Lyric model name (provider-specific)",
    )
    LYRIC_REASONING_EFFORT: str = Field(
        default="medium",
        description="Lyric reasoning effort: low, medium, high",
    )

    # Channel restrictions - HIPAA compliance
    TELEGRAM_PHI_ALLOWED: bool = Field(
        default=False,
        description="Whether PHI is allowed through Telegram channel (hardcoded False per AGENTS.md)",
    )

    # Feature flags (tenant capabilities) — v1 Symphony capability set
    ENABLE_EHR: bool = Field(default=True, description="Enable EHR clinical workspace")
    ENABLE_EMAR: bool = Field(default=True, description="Enable eMAR medication administration inside EHR")
    ENABLE_PHARMACY: bool = Field(default=True, description="Enable pharmacy dispensing and intake workflows")
    ENABLE_PROPERTY: bool = Field(default=True, description="Enable property and unit maintenance operations")
    ENABLE_BILLING: bool = Field(default=True, description="Enable resident billing and rate management")
    ENABLE_TICKETING: bool = Field(default=True, description="Enable universal cross-module ticketing")
    ENABLE_TIME_TRACKING: bool = Field(default=True, description="Enable ambient workforce time tracking")
    ENABLE_FHIR_API: bool = Field(default=True, description="Enable FHIR R4 and SMART on FHIR endpoints")
    ENABLE_WEBHOOKS: bool = Field(default=True, description="Enable versioned outbound event webhooks")

    # Security feature flags — Post-Quantum & Zero-Trust (core_crypto)
    ENABLE_PQC_SIGNING: bool = Field(default=True, description="Enable hybrid ML-DSA post-quantum signing for audit exports and webhooks")
    REQUIRE_WEBAUTHN_MFA: bool = Field(default=True, description="Require phishing-resistant Passkey/WebAuthn MFA for clinical and admin roles")

    # Default care setting and jurisdiction
    DEFAULT_CARE_SETTING: str = Field(default="AL", description="Default care setting preset: IL, AL, MC, or SNF")
    DEFAULT_JURISDICTION: str = Field(default="US-ID", description="Default state or provincial compliance profile")

    @property
    def active_features(self) -> dict[str, bool]:
        """Return dict of active feature flags for health endpoint."""
        return {
            "ehr": self.ENABLE_EHR,
            "emar": self.ENABLE_EMAR,
            "pharmacy": self.ENABLE_PHARMACY,
            "property": self.ENABLE_PROPERTY,
            "billing": self.ENABLE_BILLING,
            "ticketing": self.ENABLE_TICKETING,
            "time_tracking": self.ENABLE_TIME_TRACKING,
            "fhir_api": self.ENABLE_FHIR_API,
            "webhooks": self.ENABLE_WEBHOOKS,
            "pqc_signing": self.ENABLE_PQC_SIGNING,
            "webauthn_mfa": self.REQUIRE_WEBAUTHN_MFA,
        }


# Global settings instance
settings = Settings()