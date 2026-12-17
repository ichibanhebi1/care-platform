# Multi-stage Dockerfile for Symphony (care-platform)
# Python 3.12, non-root UID 1000, single image with backend-dev and runtime targets

# =============================================================================
# Base stage: common dependencies
# =============================================================================
FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PATH="/usr/local/bin:${PATH}"

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd -g 1000 appuser && useradd -u 1000 -g appuser -m -s /bin/bash appuser

WORKDIR /app

# =============================================================================
# Builder stage: install dependencies
# =============================================================================
FROM base AS builder

COPY pyproject.toml ./
RUN pip install --no-cache-dir --prefix=/install \
    fastapi \
    "uvicorn[standard]" \
    "sqlalchemy[asyncio]" \
    asyncpg \
    pydantic \
    "pydantic-settings" \
    argon2-cffi \
    pyotp \
    openai \
    pyjwt \
    cryptography \
    python-multipart \
    && pip install --no-cache-dir --prefix=/install \
    pytest \
    pytest-asyncio \
    httpx \
    ruff \
    mypy

# =============================================================================
# backend-dev target: for local development with hot-reload
# =============================================================================
FROM base AS backend-dev

COPY --from=builder /install /usr/local
COPY --chown=appuser:appuser pyproject.toml ./
COPY --chown=appuser:appuser backend ./backend
COPY --chown=appuser:appuser tests ./tests

USER appuser
EXPOSE 8000

CMD ["python", "-m", "uvicorn", "backend.app.main:app", "--host", "0.0.0.0", "--port", "8000", "--reload"]

# =============================================================================
# Runtime stage: slim production image
# =============================================================================
FROM python:3.12-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PATH="/usr/local/bin:${PATH}"

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd -g 1000 appuser && useradd -u 1000 -g appuser -m -s /bin/bash appuser

WORKDIR /app

COPY --from=builder /usr/local /usr/local
COPY --chown=appuser:appuser backend ./backend

# Label with git commit SHA (set at build time via --build-arg)
ARG GIT_COMMIT_SHA=unknown
LABEL org.opencontainers.image.revision="${GIT_COMMIT_SHA}"
ENV GIT_COMMIT_SHA="${GIT_COMMIT_SHA}"

USER appuser
EXPOSE 8000

# Healthcheck queries the FastAPI health endpoint
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8000/api/v1/healthz | grep -q '"status":"healthy"' || exit 1

CMD ["python", "-m", "uvicorn", "backend.app.main:app", "--host", "0.0.0.0", "--port", "8000"]