# backend/app/api/v1/medication_library.py
# Symphony (care-platform) - Free Government Medication Library (RxNorm + openFDA)
# Public drug name/strength/route normalization using RxNorm and openFDA NDC Directory.
# No paid commercial databases (Medispan/First Databank) required.

from __future__ import annotations

import time
import logging
from typing import Any, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, status

from backend.app.core.rbac import get_current_context

logger = logging.getLogger("medication_library")

router = APIRouter(
    prefix="/api/v1/medication-library",
    tags=["medication-library"],
    dependencies=[Depends(get_current_context)],
)

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

RXNAV_BASE = "https://rxnav.nlm.nih.gov/REST"
OPENFDA_BASE = "https://api.fda.gov/drug/ndc.json"

# Local cache TTL: 12-24 hours (default 16h). Entries expire after this.
_CACHE_TTL_SECONDS = 16 * 60 * 60  # 16 hours
_cache: dict[str, tuple[float, Any]] = {}


def _cache_get(key: str) -> Optional[Any]:
    entry = _cache.get(key)
    if entry is None:
        return None
    ts, value = entry
    if time.monotonic() - ts > _CACHE_TTL_SECONDS:
        _cache.pop(key, None)
        return None
    return value


def _cache_set(key: str, value: Any) -> None:
    _cache[key] = (time.monotonic(), value)


def _cache_clear() -> None:
    _cache.clear()


# ---------------------------------------------------------------------------
# NDC Normalization
# ---------------------------------------------------------------------------

def normalize_ndc(ndc: Optional[str]) -> Optional[str]:
    """Normalize an NDC to the 11-digit standard format (5-4-2 segments).

    Strips dashes and zero-pads each segment:
      - Labeler code: 5 digits
      - Product code: 4 digits
      - Package code: 2 digits

    Returns None if the input cannot be normalized to 11 digits.
    """
    if not ndc:
        return None
    # Remove all non-digit characters
    digits = "".join(ch for ch in ndc if ch.isdigit())
    if not digits:
        return None
    # NDC can be in various segment lengths; try to fit to 5-4-2 = 11 digits
    # Common input formats: 5-4-1, 5-4-2, 4-4-2, 5-3-2, etc.
    n = len(digits)
    if n == 11:
        return digits
    if n == 10:
        # Could be 5-4-1 or 4-4-2; pad the last segment to 2
        # Try 5-4-1 -> pad last to 2
        if digits[:5] and digits[5:9] and digits[9:]:
            return digits[:5] + digits[5:9] + digits[9:].zfill(2)
        # Try 4-4-2 (missing leading digit on labeler)
        return "0" + digits[:4] + digits[4:8] + digits[8:]
    if n == 9:
        # Could be 5-3-1 or 4-4-1; pad to 5-4-2
        if digits[:5] and digits[5:8] and digits[8:]:
            return digits[:5] + digits[5:8].zfill(4) + digits[8:].zfill(2)
        return digits[:4].zfill(5) + digits[4:8] + digits[8:].zfill(2)
    if n < 11:
        # Left-pad the whole thing to 11 digits (best effort)
        return digits.zfill(11)
    # More than 11 digits — take last 11
    return digits[-11:]


# ---------------------------------------------------------------------------
# HTTP helpers with caching
# ---------------------------------------------------------------------------

async def _rxnorm_get(path: str, params: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    cache_key = f"rxnorm:{path}:{str(sorted((params or {}).items()))}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached
    url = f"{RXNAV_BASE}{path}"
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(url, params=params)
        if resp.status_code != 200:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"RxNorm lookup failed: HTTP {resp.status_code}",
            )
        data = resp.json()
        _cache_set(cache_key, data)
        return data


async def _openfda_get(params: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    cache_key = f"openfda:ndc:{str(sorted((params or {}).items()))}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(OPENFDA_BASE, params=params)
        if resp.status_code != 200:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"openFDA lookup failed: HTTP {resp.status_code}",
            )
        data = resp.json()
        _cache_set(cache_key, data)
        return data


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


@router.get("/rxnorm/search", status_code=status.HTTP_200_OK)
async def rxnorm_search(
    q: str = Query(..., description="Drug name to search (e.g., 'lisinopril', 'atorvastatin')"),
    limit: int = Query(10, ge=1, le=50, description="Maximum results to return"),
):
    """Search RxNorm by drug name. Returns RxCUIs and normalized names."""
    data = await _rxnorm_get("/rxcui.json", {"name": q, "search": "2"})
    id_group = data.get("idGroup", {})
    rxcuis = id_group.get("rxui", [])[:limit]

    if not rxcuis:
        return {"query": q, "results": []}

    results = []
    for rxcui in rxcuis:
        try:
            props = await _rxnorm_get(f"/rxcui/{rxcui}/properties.json")
            prop = props.get("properties", {})
            results.append(
                {
                    "rxcui": rxcui,
                    "name": prop.get("name", ""),
                    "synonym": prop.get("synonym", ""),
                    "tty": prop.get("tty", ""),
                    "language": prop.get("language", ""),
                    "suppress": prop.get("suppress", ""),
                    "umlscui": prop.get("umlscui", ""),
                }
            )
        except Exception:
            continue

    return {"query": q, "results": results}


@router.get("/rxnorm/{rxcui}/properties", status_code=status.HTTP_200_OK)
async def rxnorm_properties(rxcui: str):
    """Get detailed RxNorm properties for a specific RxCUI."""
    data = await _rxnorm_get(f"/rxcui/{rxcui}/properties.json")
    prop = data.get("properties", {})
    if not prop:
        raise HTTPException(status_code=404, detail=f"RxCUI {rxcui} not found")
    return prop


@router.get("/rxnorm/{rxcui}/related", status_code=status.HTTP_200_OK)
async def rxnorm_related(
    rxcui: str,
    rel: str = Query("all", description="Relationship type: all, has_ingredient, dose_form, etc."),
):
    """Get related RxNorm concepts (e.g., ingredients, dose forms) for a drug."""
    data = await _rxnorm_get(f"/rxcui/{rxcui}/allrelated.json", {"rela": rel})
    return data.get("allRelatedGroup", {})


@router.get("/openfda/search", status_code=status.HTTP_200_OK)
async def openfda_search(
    q: str = Query(..., description="NDC search query (drug name, NDC code, etc.)"),
    limit: int = Query(10, ge=1, le=50, description="Maximum results to return"),
):
    """Search openFDA NDC Directory for drug products."""
    search_query = f'openfda.generic_name:"{q}"* OR openfda.brand_name:"{q}"*'
    data = await _openfda_get(
        {
            "search": search_query,
            "limit": limit,
        }
    )
    results = []
    for item in data.get("results", []):
        openfda = item.get("openfda", {})
        raw_ndc = item.get("product_ndc", "")
        results.append(
            {
                "ndc": raw_ndc,
                "ndc_normalized": normalize_ndc(raw_ndc),
                "brand_name": openfda.get("brand_name", []),
                "generic_name": openfda.get("generic_name", []),
                "manufacturer": openfda.get("manufacturer_name", []),
                "dosage_form": openfda.get("dosage_form", []),
                "route": openfda.get("route", []),
                "strength": openfda.get("strength", []),
                "pharm_class": openfda.get("pharm_class", []),
                "dea_schedule": openfda.get("dea_schedule", []),
                "product_type": openfda.get("product_type", []),
            }
        )
    return {"query": q, "results": results}


@router.get("/normalize", status_code=status.HTTP_200_OK)
async def normalize_drug(
    q: str = Query(..., description="Drug name or NDC to normalize"),
):
    """Normalize a drug name or NDC: search RxNorm, return best match with properties."""
    # First try RxNorm exact-ish search
    rx_data = await _rxnorm_get("/rxcui.json", {"name": q, "search": "1"})
    id_group = rx_data.get("idGroup", {})
    rxcuis = id_group.get("rxui", [])

    if rxcuis:
        rxcui = rxcuis[0]
        props = await _rxnorm_get(f"/rxcui/{rxcui}/properties.json")
        prop = props.get("properties", {})
        return {
            "normalized_name": prop.get("name", q),
            "rxcui": rxcui,
            "tty": prop.get("tty", ""),
            "source": "rxnorm",
        }

    # Fallback: try openFDA
    fda_data = await _openfda_get(
        {"search": f'openfda.generic_name:"{q}"* OR openfda.brand_name:"{q}"*', "limit": 1}
    )
    results = fda_data.get("results", [])
    if results:
        item = results[0]
        openfda = item.get("openfda", {})
        raw_ndc = item.get("product_ndc", "")
        return {
            "normalized_name": (openfda.get("generic_name") or [""])[0],
            "brand_name": (openfda.get("brand_name") or [""])[0],
            "ndc": raw_ndc,
            "ndc_normalized": normalize_ndc(raw_ndc),
            "strength": (openfda.get("strength") or [""])[0],
            "dosage_form": (openfda.get("dosage_form") or [""])[0],
            "route": (openfda.get("route") or [""])[0],
            "dea_schedule": (openfda.get("dea_schedule") or [""])[0],
            "source": "openfda",
        }

    return {"normalized_name": q, "source": "none", "message": "No match found"}


@router.get("/ndc/normalize", status_code=status.HTTP_200_OK)
async def ndc_normalize(
    ndc: str = Query(..., description="NDC to normalize to 11-digit format"),
):
    """Normalize an NDC string to the 11-digit standard format."""
    normalized = normalize_ndc(ndc)
    if normalized is None:
        raise HTTPException(status_code=400, detail=f"Cannot normalize NDC: {ndc}")
    return {"ndc": ndc, "ndc_normalized": normalized}


@router.get("/cache/stats", status_code=status.HTTP_200_OK)
async def cache_stats():
    """Return medication library cache statistics (for debugging)."""
    return {
        "entries": len(_cache),
        "ttl_seconds": _CACHE_TTL_SECONDS,
        "keys": list(_cache.keys())[:20],
    }


@router.delete("/cache", status_code=status.HTTP_200_OK)
async def cache_clear():
    """Clear the medication library lookup cache."""
    _cache_clear()
    return {"status": "cleared"}
