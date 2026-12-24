# backend/app/core/shifts_and_cooldowns.py
# Priority 2: Custom Facility Shifts, Pass Windows, Midnight Rollover &
# Server-Authoritative Medication Cooldown Calculation

from __future__ import annotations

import re
from datetime import datetime, time as dt_time, timedelta, timezone
from typing import Any, Optional, Sequence
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

DEFAULT_SHIFTS: list[dict[str, Any]] = [
    {
        "name": "Day",
        "code": "DAY",
        "start_time": "06:00",
        "end_time": "14:00",
        "crosses_midnight": False,
        "display_order": 1,
    },
    {
        "name": "Evening",
        "code": "EVENING",
        "start_time": "14:00",
        "end_time": "22:00",
        "crosses_midnight": False,
        "display_order": 2,
    },
    {
        "name": "Night",
        "code": "NIGHT",
        "start_time": "22:00",
        "end_time": "06:00",
        "crosses_midnight": True,
        "display_order": 3,
    },
]

DEFAULT_FREQUENCY_TIMES: dict[str, list[str]] = {
    "QD": ["08:00"],
    "BID": ["08:00", "20:00"],
    "TID": ["08:00", "14:00", "20:00"],
    "QID": ["08:00", "12:00", "17:00", "21:00"],
    "QHS": ["21:00"],
}


def format_hhmm(val: Any) -> str:
    """Normalize a datetime.time or HH:MM(:SS) string to 'HH:MM'."""
    if isinstance(val, dt_time):
        return f"{val.hour:02d}:{val.minute:02d}"
    s = str(val or "").strip()
    parts = s.split(":")
    if len(parts) >= 2:
        try:
            h = int(parts[0])
            m = int(parts[1])
            if 0 <= h <= 23 and 0 <= m <= 59:
                return f"{h:02d}:{m:02d}"
        except ValueError:
            pass
    return s


def hhmm_to_minutes(hhmm: Any) -> Optional[int]:
    """Convert 'HH:MM' or datetime.time to minutes since midnight (0..1439)."""
    if isinstance(hhmm, dt_time):
        return hhmm.hour * 60 + hhmm.minute
    try:
        parts = str(hhmm).strip().split(":")
        h, m = int(parts[0]), int(parts[1])
        if 0 <= h <= 23 and 0 <= m <= 59:
            return h * 60 + m
    except Exception:
        pass
    return None


def compute_crosses_midnight(start_time: Any, end_time: Any) -> bool:
    """Return True when end_time <= start_time (overnight shift crossing 00:00)."""
    s_min = hhmm_to_minutes(start_time)
    e_min = hhmm_to_minutes(end_time)
    if s_min is None or e_min is None:
        return False
    return e_min <= s_min


def is_slot_in_shift(
    slot_hhmm: Any,
    start_time: Any,
    end_time: Any,
    crosses_midnight: Optional[bool] = None,
) -> bool:
    """Determine whether an HH:MM medication slot falls inside [start_time, end_time).

    Handles overnight shifts (e.g., 22:00 -> 06:00) cleanly across midnight without
    dropping 00:00-05:59 doses or double-counting the boundary at end_time.
    """
    slot_min = hhmm_to_minutes(slot_hhmm)
    start_min = hhmm_to_minutes(start_time)
    end_min = hhmm_to_minutes(end_time)
    if slot_min is None or start_min is None or end_min is None:
        return False

    overnight = crosses_midnight if crosses_midnight is not None else (end_min <= start_min)
    if overnight:
        if start_min == end_min:
            return True  # 24-hour shift
        return slot_min >= start_min or slot_min < end_min
    return start_min <= slot_min < end_min


async def resolve_facility_shift_config(
    db: AsyncSession,
    org_id: UUID,
    facility_id: Optional[UUID] = None,
) -> dict[str, Any]:
    """Resolve effective shifts and pass-window settings for a facility.

    Lookup order:
      1. Facility-level override (facility_id = :fid)
      2. Org-level default (org_id = :oid AND facility_id IS NULL)
      3. Built-in clinical defaults (Day/Evening/Night, +/-60 min grace)
    """
    is_corporation = True
    try:
        org_res = await db.execute(
            text("SELECT is_corporation FROM core_org.organizations WHERE id = :oid"),
            {"oid": org_id},
        )
        org_row = org_res.first()
        if org_row is not None and org_row[0] is not None:
            is_corporation = bool(org_row[0])
    except Exception:
        is_corporation = True

    shifts: list[dict[str, Any]] = []
    source = "org_default"

    if facility_id is not None:
        try:
            fac_s_res = await db.execute(
                text(
                    """
                    SELECT id, name, code, start_time, end_time, crosses_midnight, display_order
                    FROM core_org.shift_templates
                    WHERE facility_id = :fid
                      AND is_active = TRUE
                    ORDER BY display_order ASC, start_time ASC
                    """
                ),
                {"fid": facility_id},
            )
            fac_s_rows = fac_s_res.all()
            if fac_s_rows:
                source = "facility_override"
                shifts = [
                    {
                        "id": str(r[0]) if r[0] is not None else None,
                        "name": str(r[1]),
                        "code": str(r[2]),
                        "start_time": format_hhmm(r[3]),
                        "end_time": format_hhmm(r[4]),
                        "crosses_midnight": bool(r[5]),
                        "display_order": int(r[6] or 0),
                    }
                    for r in fac_s_rows
                ]
        except Exception:
            shifts = []

    if not shifts:
        try:
            org_s_res = await db.execute(
                text(
                    """
                    SELECT id, name, code, start_time, end_time, crosses_midnight, display_order
                    FROM core_org.shift_templates
                    WHERE org_id = :oid
                      AND facility_id IS NULL
                      AND is_active = TRUE
                    ORDER BY display_order ASC, start_time ASC
                    """
                ),
                {"oid": org_id},
            )
            org_s_rows = org_s_res.all()
            if org_s_rows:
                shifts = [
                    {
                        "id": str(r[0]) if r[0] is not None else None,
                        "name": str(r[1]),
                        "code": str(r[2]),
                        "start_time": format_hhmm(r[3]),
                        "end_time": format_hhmm(r[4]),
                        "crosses_midnight": bool(r[5]),
                        "display_order": int(r[6] or 0),
                    }
                    for r in org_s_rows
                ]
        except Exception:
            shifts = []

    if not shifts:
        shifts = [dict(s) for s in DEFAULT_SHIFTS]

    early_grace = 60
    late_grace = 60
    freq_times = {k: list(v) for k, v in DEFAULT_FREQUENCY_TIMES.items()}
    pw_found = False

    if facility_id is not None:
        try:
            fac_pw_res = await db.execute(
                text(
                    """
                    SELECT early_grace_minutes, late_grace_minutes, default_frequency_times
                    FROM core_org.pass_window_settings
                    WHERE facility_id = :fid
                    LIMIT 1
                    """
                ),
                {"fid": facility_id},
            )
            pw_row = fac_pw_res.first()
            if pw_row is not None:
                source = "facility_override"
                early_grace = int(pw_row[0]) if pw_row[0] is not None else 60
                late_grace = int(pw_row[1]) if pw_row[1] is not None else 60
                if isinstance(pw_row[2], dict) and pw_row[2]:
                    freq_times = {str(k).upper(): list(v) for k, v in pw_row[2].items() if isinstance(v, list)}
                pw_found = True
        except Exception:
            pw_found = False

    if not pw_found:
        try:
            org_pw_res = await db.execute(
                text(
                    """
                    SELECT early_grace_minutes, late_grace_minutes, default_frequency_times
                    FROM core_org.pass_window_settings
                    WHERE org_id = :oid
                      AND facility_id IS NULL
                    LIMIT 1
                    """
                ),
                {"oid": org_id},
            )
            pw_row = org_pw_res.first()
            if pw_row is not None:
                early_grace = int(pw_row[0]) if pw_row[0] is not None else 60
                late_grace = int(pw_row[1]) if pw_row[1] is not None else 60
                if isinstance(pw_row[2], dict) and pw_row[2]:
                    freq_times = {str(k).upper(): list(v) for k, v in pw_row[2].items() if isinstance(v, list)}
        except Exception:
            pass

    return {
        "org_id": org_id,
        "facility_id": facility_id,
        "source": source,
        "is_corporation": is_corporation,
        "shifts": shifts,
        "early_grace_minutes": early_grace,
        "late_grace_minutes": late_grace,
        "default_frequency_times": freq_times,
    }


# ---------------------------------------------------------------------------
# Medication Interval Parser & Cooldown Calculation
# ---------------------------------------------------------------------------
_RE_MIN_Q = re.compile(r"\bq\s*(\d+)(?:\s*-\s*\d+)?\s*(?:min|mins|minute|minutes|m)\b", re.IGNORECASE)
_RE_MIN_EVERY = re.compile(r"\bevery\s+(\d+)(?:\s*-\s*\d+)?\s*(?:min|mins|minute|minutes)\b", re.IGNORECASE)
_RE_HR_Q = re.compile(r"\bq\s*(\d+)(?:\s*-\s*\d+)?\s*(?:h|hr|hrs|hour|hours)\b", re.IGNORECASE)
_RE_HR_EVERY = re.compile(r"\bevery\s+(\d+)(?:\s*-\s*\d+)?\s*(?:h|hr|hrs|hour|hours)\b", re.IGNORECASE)


def parse_interval_minutes(text_val: Optional[str]) -> Optional[int]:
    """Parse a sig or frequency string into minimum interval minutes.

    Examples:
      - 'q4h PRN' -> 240
      - 'q6-8h' -> 360
      - 'every 30 min' -> 30
      - 'q5min' -> 5
    """
    if not text_val:
        return None
    s = str(text_val).strip()
    if not s:
        return None

    for rx in (_RE_MIN_Q, _RE_MIN_EVERY):
        m = rx.search(s)
        if m:
            val = int(m.group(1))
            if val > 0:
                return val

    for rx in (_RE_HR_Q, _RE_HR_EVERY):
        m = rx.search(s)
        if m:
            val = int(m.group(1))
            if val > 0:
                return val * 60

    return None


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def compute_order_cooldown(
    *,
    min_interval_minutes: Optional[int],
    max_doses_per_24h: Optional[int],
    recent_given_admins: Sequence[Any],
    now: Optional[datetime] = None,
) -> dict[str, Any]:
    """Compute server-authoritative medication cooldown metadata from recent 'given' administrations.

    Each element in recent_given_admins may be an ORM object or dict with
    `administered_at`, optional `administered_by_name`, and optional `status`.
    """
    now_utc = _ensure_utc(now or datetime.now(timezone.utc))
    cutoff_24h = now_utc - timedelta(hours=24)

    given_records: list[tuple[datetime, Optional[str]]] = []
    for a in recent_given_admins:
        if isinstance(a, dict):
            st = str(a.get("status", "given")).lower()
            adm_at = a.get("administered_at")
            adm_by = a.get("administered_by_name")
        else:
            st = str(getattr(a, "status", "given")).lower()
            adm_at = getattr(a, "administered_at", None)
            adm_by = getattr(a, "administered_by_name", None)
        if st != "given" or adm_at is None:
            continue
        given_records.append((_ensure_utc(adm_at), str(adm_by) if adm_by else None))

    # Sort newest first
    given_records.sort(key=lambda x: x[0], reverse=True)

    last_given_at = given_records[0][0] if given_records else None
    last_given_by = given_records[0][1] if given_records else None

    in_24h = [dt for dt, _ in given_records if dt > cutoff_24h]
    doses_given_24h = len(in_24h)

    interval_eligible: Optional[datetime] = None
    interval_total_sec = 0
    if min_interval_minutes and min_interval_minutes > 0 and last_given_at is not None:
        interval_total_sec = int(min_interval_minutes) * 60
        candidate = last_given_at + timedelta(minutes=int(min_interval_minutes))
        if candidate > now_utc:
            interval_eligible = candidate

    cap_eligible: Optional[datetime] = None
    cap_total_sec = 0
    if max_doses_per_24h and max_doses_per_24h > 0 and doses_given_24h >= int(max_doses_per_24h):
        # The oldest dose within the active max_doses_per_24h window determines when a slot frees up
        oldest_in_cap = in_24h[int(max_doses_per_24h) - 1]
        candidate = oldest_in_cap + timedelta(hours=24)
        if candidate > now_utc:
            cap_eligible = candidate
            cap_total_sec = 24 * 3600

    next_eligible_at: Optional[datetime] = None
    cooldown_reason: Optional[str] = None
    cooldown_total_seconds = 0

    if cap_eligible is not None and (interval_eligible is None or cap_eligible >= interval_eligible):
        next_eligible_at = cap_eligible
        cooldown_reason = "max_24h_reached"
        cooldown_total_seconds = cap_total_sec
    elif interval_eligible is not None:
        next_eligible_at = interval_eligible
        cooldown_reason = "min_interval"
        cooldown_total_seconds = interval_total_sec

    cooldown_active = next_eligible_at is not None and next_eligible_at > now_utc
    cooldown_remaining_seconds = (
        max(0, int((next_eligible_at - now_utc).total_seconds()))
        if cooldown_active and next_eligible_at is not None
        else 0
    )

    return {
        "min_interval_minutes": int(min_interval_minutes) if min_interval_minutes else None,
        "max_doses_per_24h": int(max_doses_per_24h) if max_doses_per_24h else None,
        "last_given_at": last_given_at,
        "last_given_by": last_given_by,
        "next_eligible_at": next_eligible_at if cooldown_active else None,
        "cooldown_total_seconds": cooldown_total_seconds if cooldown_active else 0,
        "cooldown_remaining_seconds": cooldown_remaining_seconds,
        "cooldown_active": cooldown_active,
        "doses_given_24h": doses_given_24h,
        "cooldown_reason": cooldown_reason if cooldown_active else None,
    }
