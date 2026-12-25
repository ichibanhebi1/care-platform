# backend/app/main.py
# Symphony (care-platform) - FastAPI application entry point

from contextlib import asynccontextmanager

from fastapi import FastAPI, Depends, Response, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.config import settings
from backend.app.db.session import get_db, engine
from backend.app.api.v1.auth import router as auth_router
from backend.app.api.v1.admin import router as admin_router
from backend.app.api.v1.residents import router as residents_router
from backend.app.api.v1.emar import router as emar_router
from backend.app.api.v1.search import router as search_router
from backend.app.api.v1.audit import router as audit_router
from backend.app.api.v1.regulatory import router as regulatory_router
from backend.app.api.v1.inventory import router as inventory_router
from backend.app.api.v1.narcotics import router as narcotics_router
from backend.app.api.v1.interfaces import router as interfaces_router
from backend.app.api.v1.analytics import router as analytics_router
from backend.app.api.v1.census import router as census_router
from backend.app.api.v1.adt import router as adt_router
from backend.app.api.v1.platform import router as platform_router
from backend.app.api.v1.compliance import router as compliance_router
from backend.app.api.v1.lyric import router as lyric_router
from backend.app.api.v1.medication_library import router as medication_library_router
from backend.app.api.v1.settings import router as settings_router
from backend.app.api.v1.reports import router as reports_router
from backend.app.api.v1.hierarchy import router as hierarchy_router
from backend.app.api.v1.controlled_vault import router as controlled_vault_router
from backend.app.api.v1.clinical_libraries import router as clinical_libraries_router
from backend.app.api.v1.agentic import router as agentic_router
from backend.app.api.v1.mcp import mcp_admin_router, mcp_root_router
from backend.app.api.v1.pairing import router as pairing_router
from backend.app.api.v1.crm import router as crm_router
from backend.app.api.v1.tickets import router as tickets_router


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

app.include_router(auth_router)
app.include_router(admin_router)
app.include_router(residents_router)
app.include_router(emar_router)
app.include_router(search_router)
app.include_router(audit_router)
app.include_router(regulatory_router)
app.include_router(inventory_router)
app.include_router(narcotics_router)
app.include_router(interfaces_router)
app.include_router(analytics_router)
app.include_router(census_router)
app.include_router(adt_router)
app.include_router(platform_router)
app.include_router(compliance_router)
app.include_router(lyric_router)
app.include_router(medication_library_router)
app.include_router(settings_router)
app.include_router(reports_router)
app.include_router(hierarchy_router)
app.include_router(controlled_vault_router)
app.include_router(clinical_libraries_router)
app.include_router(agentic_router)
app.include_router(mcp_root_router)
app.include_router(mcp_admin_router)
app.include_router(pairing_router)
app.include_router(crm_router)
app.include_router(tickets_router)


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