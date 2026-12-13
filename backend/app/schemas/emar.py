# backend/app/schemas/emar.py
# Symphony (care-platform) - eMAR schemas

from datetime import datetime
from uuid import UUID
from typing import Optional, List, Dict, Any

from pydantic import BaseModel, Field


class AdministerMedication(BaseModel):
    """Administer medication payload."""
    medication_order_id: UUID = Field(..., description="Medication order UUID to administer")
    dose_given: str = Field(..., min_length=1, description="Dose administered (e.g., '10mg', '1 tablet')")
    site: Optional[str] = Field(None, max_length=64, description="Injection/ administration site")
    systolic_bp: Optional[int] = Field(None, ge=0, le=300, description="Systolic BP at administration")
    diastolic_bp: Optional[int] = Field(None, ge=0, le=200, description="Diastolic BP at administration")
    heart_rate: Optional[int] = Field(None, ge=20, le=250, description="Heart rate at administration")
    temperature: Optional[float] = Field(None, ge=35.0, le=42.0, description="Temperature in Celsius")
    oxygen_saturation: Optional[int] = Field(None, ge=70, le=100, description="SpO2 percentage")
    pain_scale: Optional[int] = Field(None, ge=0, le=10, description="Pain scale 0-10")
    notes: Optional[str] = Field(None, description="Free-text notes")
    was_refused: bool = Field(False, description="Whether the resident refused the dose")


class AdministerC2(BaseModel):
    """C-II controlled substance administration with witness."""
    medication_order_id: UUID = Field(..., description="Medication order UUID (must be C-II)")
    dose_given: str = Field(..., min_length=1, description="Dose administered")
    witness_id: UUID = Field(..., description="UUID of witnessing user (RN, RPh, MD, DO, NP, PA)")
    site: Optional[str] = Field(None, max_length=64, description="Administration site")
    systolic_bp: Optional[int] = Field(None, ge=0, le=300, description="Systolic BP")
    diastolic_bp: Optional[int] = Field(None, ge=0, le=200, description="Diastolic BP")
    heart_rate: Optional[int] = Field(None, ge=20, le=250, description="Heart rate")
    temperature: Optional[float] = Field(None, ge=35.0, le=42.0, description="Temperature Celsius")
    oxygen_saturation: Optional[int] = Field(None, ge=70, le=100, description="SpO2 percentage")
    pain_scale: Optional[int] = Field(None, ge=0, le=10, description="Pain scale 0-10")
    notes: Optional[str] = Field(None, description="Free-text notes")


class VitalSignsRead(BaseModel):
    """Vital signs read response."""
    id: UUID
    systolic_bp: Optional[int]
    diastolic_bp: Optional[int]
    heart_rate: Optional[int]
    temperature: Optional[float]
    oxygen_saturation: Optional[int]
    respiratory_rate: Optional[int]
    pain_scale: Optional[int]
    recorded_at: datetime
    notes: Optional[str]