# backend/app/db/session.py
# Symphony (care-platform) - Async SQLAlchemy engine/session factory and audit context helper

from contextlib import asynccontextmanager
from typing import AsyncGenerator

from sqlalchemy import text

from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from backend.app.config import settings


# Create async engine
engine: AsyncEngine = create_async_engine(
    settings.DATABASE_URL,
    echo=settings.APP_ENV == "development",
    pool_pre_ping=True,
    pool_size=10,
    max_overflow=20,
)

# Session factory
async_session_factory = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI dependency for database sessions."""
    async with async_session_factory() as session:
        try:
            yield session
        finally:
            await session.close()


@asynccontextmanager
async def apply_audit_context(
    session: AsyncSession,
    *,
    actor_id: str | None = None,
    actor_role: str | None = None,
    session_id: str | None = None,
    org_id: str | None = None,
    facility_id: str | None = None,
    source_channel: str | None = None,
) -> AsyncGenerator[AsyncSession, None]:
    """
    Set PostgreSQL session GUCs (app.*) for audit trail context.
    These GUCs are read by core_audit.fn_audit_row_change() trigger function.

    Usage:
        async with apply_audit_context(db, actor_id="...", ...) as session:
            await session.execute(...)

    GUCs set:
        - app.actor_id
        - app.actor_role
        - app.session_id
        - app.tenant_id   (mirrors app.org_id for RLS current_tenant_id())
        - app.org_id
        - app.facility_id
        - app.source_channel
    """
    gucs = [
        ("app.actor_id", actor_id or ""),
        ("app.actor_role", actor_role or ""),
        ("app.session_id", session_id or ""),
        ("app.tenant_id", org_id or ""),
        ("app.org_id", org_id or ""),
        ("app.facility_id", facility_id or ""),
        ("app.source_channel", source_channel or ""),
    ]

    def _set_config_sql(pairs):
        # A single SELECT with one set_config() call per GUC: valid SQL that
        # asyncpg can prepare/execute in one call, transaction-scoped (is_local=true),
        # matching the original apply_audit_context call count (1 set + 1 reset)
        # so FakeSession-based tests keep their queued rows.
        return "SELECT " + ", ".join(
            f"set_config('{k}', '{v.replace(chr(39), chr(39)+chr(39))}', true)"
            for k, v in pairs
        )

    # Set GUCs transaction-scoped in a single execute() call.
    await session.execute(text(_set_config_sql(gucs)))

    try:
        yield session
    finally:
        # Reset GUCs to empty (is_local=true auto-resets at transaction end, but
        # explicit reset mirrors the original behavior and keeps call count stable).
        # Wrap in try/except so a reset failure in an aborted transaction doesn't
        # mask the original exception that caused the abort.
        try:
            await session.execute(text(_set_config_sql([(k, "") for k, _ in gucs])))
        except Exception:
            pass