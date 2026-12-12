# backend/app/config.py
# Symphony (care-platform) - Configuration via pydantic-settings

from typing import Literal
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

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

    # Channel restrictions - HIPAA compliance
    TELEGRAM_PHI_ALLOWED: bool = Field(
        default=False,
        description="Whether PHI is allowed through Telegram channel (hardcoded False per AGENTS.md)",
    )

    # Feature flags (tenant capabilities)
    ENABLE_EMAR: bool = Field(default=False, description="Enable eMAR module")
    ENABLE_PHARMACY: bool = Field(default=False, description="Enable Pharmacy module")
    ENABLE_PROPERTY: bool = Field(default=False, description="Enable Property/Maintenance module")
    ENABLE_TICKETING: bool = Field(default=False, description="Enable Ticketing module")

    @property
    def active_features(self) -> dict[str, bool]:
        """Return dict of active feature flags for health endpoint."""
        return {
            "emar": self.ENABLE_EMAR,
            "pharmacy": self.ENABLE_PHARMACY,
            "property": self.ENABLE_PROPERTY,
            "ticketing": self.ENABLE_TICKETING,
        }


# Global settings instance
settings = Settings()