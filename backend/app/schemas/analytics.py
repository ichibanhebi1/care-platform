# backend/app/schemas/analytics.py
# Symphony (care-platform) - Diversion Analytics Schemas

from datetime import date, datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints


class DiversionSummaryRead(BaseModel):
    """Facility-scoped diversion KPI rollup."""
    facility_id: UUID
    days: int
    total_c2_administrations: int = 0
    total_override_elevated_administrations: int = 0
    after_hours_c2_count: int = 0
    total_waste_events: int = 0
    total_wasted_quantity: float = 0.0
    unresolved_shift_discrepancies: int = 0
    cumulative_discrepancy_delta: float = 0.0
    active_controlled_overrides: int = 0
    open_diversion_alerts: int = 0
    investigating_diversion_alerts: int = 0

    model_config = ConfigDict(from_attributes=True)


class DiversionTrendEntry(BaseModel):
    """Daily bucket for diversion trend charts."""
    date: date
    c2_administrations: int = 0
    waste_events: int = 0
    discrepancies_flagged: int = 0
    after_hours_c2: int = 0


class DiversionTrendsRead(BaseModel):
    """Chronological daily diversion trend buckets."""
    facility_id: UUID
    days: int
    buckets: list[DiversionTrendEntry]

    model_config = ConfigDict(from_attributes=True)


class DiversionAnomalyFlag(BaseModel):
    """Deterministic, explainable anomaly flag for a clinician/medication."""
    clinician_id: UUID | None = None
    clinician_name: str | None = None
    medication_rxcui: str | None = None
    medication_name: str | None = None
    anomaly_type: str
    description: str
    metric_value: float
    threshold: float
    evidence: dict[str, Any]


class DiversionAnomaliesRead(BaseModel):
    """Deterministic anomaly detection results."""
    facility_id: UUID
    days: int
    flags: list[DiversionAnomalyFlag]

    model_config = ConfigDict(from_attributes=True)


class DiversionAlertRead(BaseModel):
    """Diversion alert read response."""
    id: UUID
    facility_id: UUID
    alert_type: str
    severity: str
    subject_clinician_id: UUID | None = None
    medication_rxcui: str | None = None
    metric_payload_jsonb: dict
    status: str
    reviewed_by: UUID | None = None
    reviewed_at: str | None = None
    review_notes: str | None = None
    created_at: str
    updated_at: str

    model_config = ConfigDict(from_attributes=True)


class DiversionAlertScanRequest(BaseModel):
    """Alert scan request."""
    days: int = Field(default=30, ge=1, le=365)


class DiversionAlertScanResponse(BaseModel):
    """Alert scan result."""
    facility_id: UUID
    days: int
    alerts_created: int
    alerts_skipped_duplicate: int

    model_config = ConfigDict(from_attributes=True)


class DiversionAlertReviewRequest(BaseModel):
    """Alert review request."""
    status: str = Field(
        ...,
        description="New status: investigating | dismissed | escalated_dea",
    )
    review_notes: str | None = Field(None, description="Review notes")


class DiversionAlertReviewResponse(BaseModel):
    """Alert review result."""
    alert_id: UUID
    status: str
    reviewed_by: UUID
    reviewed_at: str
    review_notes: str | None = None

    model_config = ConfigDict(from_attributes=True)


class DiversionAlertsListRead(BaseModel):
    """Facility-scoped diversion alerts list."""
    facility_id: UUID
    alerts: list[DiversionAlertRead]

    model_config = ConfigDict(from_attributes=True)
