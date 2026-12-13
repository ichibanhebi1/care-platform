# backend/app/main.py
# Symphony (care-platform) - FastAPI application entry point

from contextlib import asynccontextmanager

from fastapi import FastAPI, Depends, Response, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.config import settings
from backend.app.db.session import get_db, engine


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan - startup/shutdown."""
    # Startup
    yield
    # Shutdown
    await engine.dispose()


app = FastAPI(
    title="Symphony (care-platform)",
    description="AI-native, pharmacy-agnostic eMAR/EHR and senior living operations modular monolith",
    version="0.1.0",
    lifespan=lifespan,
)


@app.get("/api/v1/healthz", tags=["health"])
async def healthz(response: Response, db: AsyncSession = Depends(get_db)):
    """
    Health check endpoint.
    Returns status, database connectivity, git commit SHA, and active feature flags.
    Returns HTTP 503 if database is not connected, HTTP 200 if healthy.
    """
    db_connected = False
    try:
        await db.execute(text("SELECT 1"))
        db_connected = True
    except Exception:
        db_connected = False

    if not db_connected:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE

    return {
        "status": "healthy" if db_connected else "degraded",
        "db_connected": db_connected,
        "git_commit_sha": settings.GIT_COMMIT_SHA,
        "features": settings.active_features,
    }