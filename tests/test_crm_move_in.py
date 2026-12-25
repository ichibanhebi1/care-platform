# tests/test_crm_move_in.py
# Track 3 Backend (Pass 1): Symphony CRM & Move-In Pipeline (Migration 048)
#
# Runs against symphony-dev-db via TEST_DATABASE_URL, seeds its own
# org/facility/users/beds, and cleans them up. Exercises the service layer
# directly (RLS + GUCs set per call, mirroring request handling).

import json
import os

from datetime import date, datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from backend.app.services.crm import (
    convert_prospect_to_resident,
    create_prospect,
    create_referral_source,
    get_pipeline_summary,
    get_prospect_detail,
    list_prospects,
    list_referral_sources,
    log_activity,
    place_unit_hold,
    release_unit_hold,
    schedule_tour,
    start_or_get_crm_pairing_session,
    update_checklist_item,
    update_prospect,
    update_referral_source,
)

DEFAULT_DATABASE_URL = "postgresql+asyncpg://symphony:symphony_dev@postgres:5432/symphony"
DATABASE_URL = os.environ.get("TEST_DATABASE_URL", DEFAULT_DATABASE_URL)

REAL_ORG_IDS = (
    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",  # Willowbrook Community
    "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",  # Riverstone Residential Group
    "dddddddd-dddd-dddd-dddd-dddddddddddd",  # Riverstone Flats LLC
)
REAL_FACILITY_IDS = (
    "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",  # Willowbrook Main Campus
    "cccccccc-cccc-cccc-cccc-cccccccccccc",  # Riverstone Flats
)

async def set_session_gucs(db, *, org_id, facility_id=None, user_id=None, role="org_admin"):
    pairs = [
        ("app.tenant_id", str(org_id)),
        ("app.org_id", str(org_id)),
        ("app.facility_id", str(facility_id) if facility_id else ""),
        ("app.actor_id", str(user_id) if user_id else ""),
        ("app.actor_role", role),
        ("app.session_id", str(uuid4())),
        ("app.source_channel", "crm"),
        ("app.acting_agent_id", ""),
        ("app.delegating_user_id", str(user_id) if user_id else ""),
        ("app.agent_trace_id", ""),
    ]
    sql = "SELECT " + ", ".join(
        f"set_config('{k}', '{v.replace(chr(39), chr(39)+chr(39))}', true)" for k, v in pairs
    )
    await db.execute(text(sql))


class _Scratch:
    def __init__(self):
        self.orgs = set()
        self.facilities = set()
        self.users = set()
        self.beds = set()


@pytest.fixture
async def db():
    engine = create_async_engine(DATABASE_URL)
    async with AsyncSession(engine) as session:
        yield session
        try:
            await session.rollback()
        except Exception:
            pass
    await engine.dispose()


@pytest.fixture
async def scratch(db):
    """Seed scratch state for a test, then delete it in FK-safe order.

    Cleanup deletes child rows first, then facilities, then organizations (an
    org cannot be deleted while one of its facilities still exists), and rolls
    back + re-raises on any failure so teardown errors are never hidden or
    left in an aborted transaction.
    """
    s = _Scratch()
    yield s
    try:
        await db.rollback()
    except Exception:
        try:
            await db.execute(text("ROLLBACK"))
        except Exception:
            pass

    await db.execute(text("SET row_security = off;"))
    try:
        for org_id in list(s.orgs):
            # Child rows that reference users/facilities/prospects/pairing.
            for table in (
                "core_crm.prospect_activities",
                "core_crm.unit_holds",
                "core_crm.move_in_checklists",
                "core_crm.prospects",
                "core_crm.referral_sources",
                "core_ai.pairing_events",
                "core_ai.pairing_sessions",
                "core_ai.agent_identities",
            ):
                await db.execute(text(f"DELETE FROM {table} WHERE org_id = :o"), {"o": org_id})
            await db.execute(
                text(
                    "DELETE FROM core_auth.user_facility_roles "
                    "WHERE user_id IN (SELECT id FROM core_auth.users WHERE org_id = :o)"
                ),
                {"o": org_id},
            )
            await db.execute(
                text("DELETE FROM core_auth.active_shift_sessions WHERE org_id = :o"),
                {"o": org_id},
            )
            await db.execute(
                text(
                    "DELETE FROM core_auth.sessions "
                    "WHERE user_id IN (SELECT id FROM core_auth.users WHERE org_id = :o)"
                ),
                {"o": org_id},
            )
            await db.execute(
                text("DELETE FROM core_census.residents WHERE org_id = :o"), {"o": org_id}
            )
            await db.execute(text("DELETE FROM core_auth.users WHERE org_id = :o"), {"o": org_id})

        for fid in list(s.facilities):
            # Beds reference wings, so delete beds first; then facilities.
            await db.execute(
                text("DELETE FROM core_census.beds WHERE facility_id = :f"), {"f": fid}
            )
            await db.execute(
                text("DELETE FROM core_census.wings WHERE facility_id = :f"), {"f": fid}
            )
            await db.execute(
                text("DELETE FROM core_org.nursing_stations WHERE facility_id = :f"), {"f": fid}
            )
            await db.execute(
                text("DELETE FROM core_org.med_carts WHERE facility_id = :f"), {"f": fid}
            )
            await db.execute(
                text("DELETE FROM core_auth.user_facility_roles WHERE facility_id = :f"), {"f": fid}
            )
            await db.execute(text("DELETE FROM core_org.facilities WHERE id = :f"), {"f": fid})

        # Organizations last: all dependent facilities/children are gone.
        for org_id in list(s.orgs):
            await db.execute(
                text("DELETE FROM core_org.organizations WHERE id = :o"), {"o": org_id}
            )

        await db.commit()
    except Exception:
        await db.rollback()
        raise


async def seed_org(scratch, db, name="Crm Test Org"):
    org_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_org.organizations (id, name, org_type, is_corporation, created_at, updated_at) "
            "VALUES (:id, :name, 'senior_living', FALSE, now(), now())"
        ),
        {"id": org_id, "name": name},
    )
    scratch.orgs.add(org_id)
    return org_id


async def seed_facility(scratch, db, org_id, fac_code=None):
    fac_id = uuid4()
    if fac_code is None:
        fac_code = f"FAC-{uuid4().hex[:8]}"
    await db.execute(
        text(
            "INSERT INTO core_org.facilities (id, org_id, fac_code, name, clinical_enabled, created_at, updated_at) "
            "VALUES (:id, :org, :code, 'Crm Test Facility', TRUE, now(), now())"
        ),
        {"id": fac_id, "org": org_id, "code": fac_code},
    )
    scratch.facilities.add(fac_id)
    return fac_id


async def seed_user(scratch, db, org_id, role="org_admin"):
    user_id = uuid4()
    email = f"crm+{uuid4().hex[:8]}@test.org"
    await db.execute(
        text(
            "INSERT INTO core_auth.users (id, org_id, email, password_hash, full_name, is_active, is_platform_staff, created_at, updated_at) "
            "VALUES (:id, :org, :email, '$2a$10$dummy', :name, TRUE, FALSE, now(), now())"
        ),
        {"id": user_id, "org": org_id, "email": email, "name": "Crm Test User"},
    )
    scratch.users.add(user_id)
    return user_id


async def seed_bed(scratch, db, org_id, facility_id, room="101", status="available"):
    bed_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO core_census.beds (id, org_id, facility_id, room_number, bed_label, unit_type, "
            "monthly_base_rate_cents, status, turn_status, precautions, created_at, updated_at) "
            "VALUES (:id, :org, :fac, :room, 'A', 'private', 450000, :status, 'ready', '{}', now(), now())"
        ),
        {"id": bed_id, "org": org_id, "fac": facility_id, "room": room, "status": status},
    )
    scratch.beds.add(bed_id)
    return bed_id


async def seed_agent(scratch, db, org_id, facility_id):
    agent_id = uuid4()
    tools = json.dumps(["residents.read", "stage_chart_draft"])
    await db.execute(
        text(
            "INSERT INTO core_ai.agent_identities (id, org_id, facility_id, agent_key, display_name, role_domain, "
            "owner_user_id, allowed_tools, hard_denied_actions, certification_tier, is_active, created_at, updated_at) "
            "VALUES (:id, :org, :fac, 'chart-pairing', 'Chart Pairing', 'chart_pairing', NULL, "
            ":tools, '[]'::jsonb, 1, TRUE, now(), now())"
        ),
        {"id": agent_id, "org": org_id, "fac": facility_id, "tools": tools},
    )
    return agent_id


# ---------------------------------------------------------------------------
# Referral source + prospect creation (auto-seeded 6-item checklist)
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_referral_source_and_prospect_creation(db, scratch):
    org_id = await seed_org(scratch, db, "CRM Willowbrook")
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    source = await create_referral_source(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        data={"name": "St. Luke's Hospital", "source_type": "hospital_discharge",
              "contact_name": "Jane Doe", "contact_phone": "(208) 555-0100"},
    )
    assert source["name"] == "St. Luke's Hospital"
    assert source["is_active"] is True

    prospect = await create_prospect(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        data={"first_name": "Eleanor", "last_name": "Vance",
              "care_level_interest": "AL", "priority": "hot",
              "referral_source_id": source["id"], "assigned_user_id": user_id},
    )
    assert prospect["stage"] == "inquiry"
    assert prospect["priority"] == "hot"
    assert UUID(str(prospect["referral_source_id"])) == UUID(str(source["id"]))

    # Auto-seeded default 6-item move-in checklist.
    detail = await get_prospect_detail(db, org_id=org_id, prospect_id=UUID(str(prospect["id"])))
    checklist = {c["item_key"]: c for c in detail["checklist"]}
    assert len(checklist) == 6
    assert checklist["residency_agreement"]["label"] == "Residency Agreement Signed"
    assert checklist["physicians_report_tb_screen"]["label"] == "Physician's Report & TB Screen"
    assert checklist["emergency_contacts_poa"]["is_required"] is True
    assert all(c["status"] == "pending" for c in detail["checklist"])

    # inquiry_logged activity.
    act_types = [a["activity_type"] for a in detail["activities"]]
    assert "inquiry_logged" in act_types

    # List sees the prospect (tenant scoped).
    listed = await list_prospects(db, org_id=org_id, facility_id=facility_id)
    assert len(listed) == 1


# ---------------------------------------------------------------------------
# Tour scheduling + stage progression + pipeline summary KPIs
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_tour_scheduling_and_pipeline_summary(db, scratch):
    org_id = await seed_org(scratch, db, "CRM Tours Org")
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    source = await create_referral_source(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        data={"name": "Family Referral", "source_type": "family_referral"},
    )
    prospect = await create_prospect(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        data={"first_name": "Robert", "last_name": "Chen", "care_level_interest": "MC",
              "referral_source_id": source["id"]},
    )
    pid = UUID(str(prospect["id"]))

    # Schedule tour: inquiry -> tour_scheduled.
    when = datetime.now(timezone.utc) + timedelta(days=2)
    activity = await schedule_tour(
        db, org_id=org_id, facility_id=facility_id, prospect_id=pid,
        user_id=user_id, scheduled_at=when, notes="Initial tour",
    )
    assert activity["activity_type"] == "tour_scheduled"
    detail = await get_prospect_detail(db, org_id=org_id, prospect_id=pid)
    assert detail["stage"] == "tour_scheduled"
    stage_change = [a for a in detail["activities"] if a["activity_type"] == "stage_change"]
    assert len(stage_change) == 1
    assert "inquiry -> tour_scheduled" in stage_change[0]["title"]

    # Complete the tour and advance to toured.
    await log_activity(
        db, org_id=org_id, facility_id=facility_id, prospect_id=pid, user_id=user_id,
        activity_type="tour_completed", title="Tour completed", outcome="positive",
    )
    await update_prospect(
        db, org_id=org_id, prospect_id=pid, data={"stage": "toured"}, user_id=user_id,
    )
    detail = await get_prospect_detail(db, org_id=org_id, prospect_id=pid)
    assert detail["stage"] == "toured"

    summary = await get_pipeline_summary(db, org_id=org_id, facility_id=facility_id)
    assert summary["total_prospects"] == 1
    assert summary["counts_by_stage"]["toured"] == 1
    assert summary["upcoming_scheduled_tours"] == 1
    assert summary["move_in_ready_count"] == 0
    assert summary["conversion_rate_percent"] == 0.0


# ---------------------------------------------------------------------------
# Unit hold placement, double-hold conflict (409), release
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_unit_hold_double_hold_conflict_and_release(db, scratch):
    org_id = await seed_org(scratch, db, "CRM Holds Org")
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    bed1 = await seed_bed(scratch, db, org_id, facility_id, room="101")
    bed2 = await seed_bed(scratch, db, org_id, facility_id, room="102")
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    prospect1 = await create_prospect(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        data={"first_name": "Hold", "last_name": "One", "care_level_interest": "IL"},
    )
    prospect2 = await create_prospect(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        data={"first_name": "Hold", "last_name": "Two", "care_level_interest": "IL"},
    )
    pid1 = UUID(str(prospect1["id"]))
    pid2 = UUID(str(prospect2["id"]))

    hold1 = await place_unit_hold(
        db, org_id=org_id, facility_id=facility_id, prospect_id=pid1, user_id=user_id,
        bed_id=bed1, hold_type="deposit_hard", deposit_amount_cents=50000,
        expires_at=datetime.now(timezone.utc) + timedelta(days=7),
    )
    assert hold1["status"] == "active"
    assert hold1["deposit_amount_cents"] == 50000
    d1 = await get_prospect_detail(db, org_id=org_id, prospect_id=pid1)
    assert d1["stage"] == "deposit_hold"
    assert d1["active_hold"] is not None

    # Double-hold the same bed: 409.
    with pytest.raises(HTTPException) as exc:
        await place_unit_hold(
            db, org_id=org_id, facility_id=facility_id, prospect_id=pid2, user_id=user_id,
            bed_id=bed1, hold_type="soft",
        )
    assert exc.value.status_code == 409

    # Occupied bed: 409.
    bed_occ = await seed_bed(scratch, db, org_id, facility_id, room="103", status="occupied")
    with pytest.raises(HTTPException) as exc:
        await place_unit_hold(
            db, org_id=org_id, facility_id=facility_id, prospect_id=pid2, user_id=user_id,
            bed_id=bed_occ, hold_type="soft",
        )
    assert exc.value.status_code == 409

    # Release hold1 -> bed1 free again -> prospect2 can hold it.
    released = await release_unit_hold(db, org_id=org_id, hold_id=UUID(str(hold1["id"])), user_id=user_id)
    assert released["status"] == "released"
    assert released["released_at"] is not None
    d1 = await get_prospect_detail(db, org_id=org_id, prospect_id=pid1)
    assert d1["active_hold"] is None

    hold2 = await place_unit_hold(
        db, org_id=org_id, facility_id=facility_id, prospect_id=pid2, user_id=user_id,
        bed_id=bed1, hold_type="soft",
    )
    assert hold2["status"] == "active"
    assert str(hold2["bed_id"]) == str(bed1)


# ---------------------------------------------------------------------------
# crm_move_in Shared-Canvas AI Pairing session linkage
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_crm_pairing_session_linkage(db, scratch):
    org_id = await seed_org(scratch, db, "CRM Pairing Org")
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id)
    await seed_agent(scratch, db, org_id, facility_id)
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    prospect = await create_prospect(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        data={"first_name": "Pair", "last_name": "Test", "care_level_interest": "AL",
              "intake_summary_json": {"notes": "prefers first-floor room"}},
    )
    pid = UUID(str(prospect["id"]))

    session1 = await start_or_get_crm_pairing_session(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id, prospect_id=pid,
    )
    assert session1["entity_type"] == "crm_move_in"
    assert UUID(str(session1["entity_id"])) == pid
    assert session1["status"] == "active"
    canvas = session1["canvas_state"]
    assert canvas["intake_summary"]["notes"] == "prefers first-floor room"
    assert canvas["prospect_id"] == str(pid)

    # Idempotent: same session returned.
    session2 = await start_or_get_crm_pairing_session(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id, prospect_id=pid,
    )
    assert UUID(str(session2["id"])) == UUID(str(session1["id"]))


# ---------------------------------------------------------------------------
# Conversion: blocked when checklist incomplete, then atomic success
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_conversion_blocked_then_success(db, scratch):
    org_id = await seed_org(scratch, db, "CRM Convert Org")
    facility_id = await seed_facility(scratch, db, org_id)
    user_id = await seed_user(scratch, db, org_id, role="org_admin")
    bed = await seed_bed(scratch, db, org_id, facility_id, room="201")
    await set_session_gucs(db, org_id=org_id, facility_id=facility_id, user_id=user_id)

    prospect = await create_prospect(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        data={"first_name": "Convert", "last_name": "Me", "care_level_interest": "AL"},
    )
    pid = UUID(str(prospect["id"]))

    hold = await place_unit_hold(
        db, org_id=org_id, facility_id=facility_id, prospect_id=pid, user_id=user_id,
        bed_id=bed, hold_type="deposit_hard", deposit_amount_cents=50000,
    )
    hid = UUID(str(hold["id"]))

    # Blocked: required checklist items incomplete.
    with pytest.raises(HTTPException) as exc:
        await convert_prospect_to_resident(
            db, org_id=org_id, facility_id=facility_id, user_id=user_id,
            actor_role="org_admin", prospect_id=pid,
            resident_overrides={"date_of_birth": date(1948, 3, 12)},
        )
    assert exc.value.status_code == 400

    # Non-admin override: 403.
    with pytest.raises(HTTPException) as exc:
        await convert_prospect_to_resident(
            db, org_id=org_id, facility_id=facility_id, user_id=user_id,
            actor_role="caregiver", prospect_id=pid,
            override_incomplete_checklist=True,
            resident_overrides={"date_of_birth": date(1948, 3, 12)},
        )
    assert exc.value.status_code == 403

    # Complete all 6 required checklist items.
    detail = await get_prospect_detail(db, org_id=org_id, prospect_id=pid)
    for item in detail["checklist"]:
        await update_checklist_item(
            db, org_id=org_id, item_id=UUID(str(item["id"])), user_id=user_id,
            status="completed", notes="done",
        )

    # Atomic conversion succeeds.
    result = await convert_prospect_to_resident(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        actor_role="org_admin", prospect_id=pid,
        resident_overrides={"date_of_birth": date(1948, 3, 12), "gender": "F"},
    )
    assert result["stage"] == "moved_in"
    assert str(result["bed_id"]) == str(bed)
    assert str(result["hold_id"]) == str(hid)
    resident_id = UUID(str(result["resident_id"]))
    assert result["mrn"].startswith("MRN-")

    # Resident row exists in core_census with the held bed assigned.
    res = await db.execute(
        text(
            "SELECT id, mrn, first_name, last_name, status, current_bed_id, admitted_at "
            "FROM core_census.residents WHERE id = :rid AND org_id = :org"
        ),
        {"rid": resident_id, "org": org_id},
    )
    resident = res.mappings().first()
    assert resident is not None
    assert resident["mrn"] == result["mrn"]
    assert resident["first_name"] == "Convert"
    assert resident["status"] == "active"
    assert str(resident["current_bed_id"]) == str(bed)
    assert resident["admitted_at"] is not None

    # Hold converted, prospect flipped, conversion activity logged.
    hold_row = await db.execute(
        text("SELECT status, released_at FROM core_crm.unit_holds WHERE id = :hid"),
        {"hid": hid},
    )
    assert hold_row.mappings().first()["status"] == "converted"

    prospect_row = await db.execute(
        text("SELECT stage, converted_resident_id, converted_at FROM core_crm.prospects WHERE id = :pid"),
        {"pid": pid},
    )
    prow = prospect_row.mappings().first()
    assert prow["stage"] == "moved_in"
    assert str(prow["converted_resident_id"]) == str(resident_id)
    assert prow["converted_at"] is not None

    conv = await db.execute(
        text("SELECT count(*) FROM core_crm.prospect_activities WHERE prospect_id = :pid AND activity_type = 'converted'"),
        {"pid": pid},
    )
    assert int(conv.scalar()) == 1

    # Duplicate conversion blocked.
    with pytest.raises(HTTPException) as exc:
        await convert_prospect_to_resident(
            db, org_id=org_id, facility_id=facility_id, user_id=user_id,
            actor_role="org_admin", prospect_id=pid,
            resident_overrides={"date_of_birth": date(1948, 3, 12)},
        )
    assert exc.value.status_code == 409

    # Bed is occupied now: a second prospect cannot hold it.
    prospect2 = await create_prospect(
        db, org_id=org_id, facility_id=facility_id, user_id=user_id,
        data={"first_name": "Blocked", "last_name": "Prospect", "care_level_interest": "AL"},
    )
    with pytest.raises(HTTPException) as exc:
        await place_unit_hold(
            db, org_id=org_id, facility_id=facility_id, prospect_id=UUID(str(prospect2["id"])),
            user_id=user_id, bed_id=bed, hold_type="soft",
        )
    assert exc.value.status_code == 409


# ---------------------------------------------------------------------------
# Cross-tenant RLS isolation between two orgs
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_cross_tenant_rls_isolation(db, scratch):
    org_a = await seed_org(scratch, db, "Org A")
    fac_a = await seed_facility(scratch, db, org_a)
    user_a = await seed_user(scratch, db, org_a)

    org_b = await seed_org(scratch, db, "Org B")
    fac_b = await seed_facility(scratch, db, org_b)
    user_b = await seed_user(scratch, db, org_b)

    await set_session_gucs(db, org_id=org_a, facility_id=fac_a, user_id=user_a)
    source = await create_referral_source(
        db, org_id=org_a, facility_id=fac_a, user_id=user_a,
        data={"name": "Org A Referral", "source_type": "physician"},
    )
    prospect_a = await create_prospect(
        db, org_id=org_a, facility_id=fac_a, user_id=user_a,
        data={"first_name": "Org", "last_name": "A", "care_level_interest": "SNF",
              "referral_source_id": source["id"]},
    )
    pid_a = UUID(str(prospect_a["id"]))

    # Org B sees nothing of Org A.
    await set_session_gucs(db, org_id=org_b, facility_id=fac_b, user_id=user_b)
    listed_b = await list_prospects(db, org_id=org_b, facility_id=fac_b)
    assert listed_b == []

    summary_b = await get_pipeline_summary(db, org_id=org_b, facility_id=fac_b)
    assert summary_b["total_prospects"] == 0
    assert summary_b["active_unit_holds"] == 0

    with pytest.raises(HTTPException) as exc:
        await get_prospect_detail(db, org_id=org_b, prospect_id=pid_a)
    assert exc.value.status_code == 404

    # Org A still sees its own data.
    await set_session_gucs(db, org_id=org_a, facility_id=fac_a, user_id=user_a)
    listed_a = await list_prospects(db, org_id=org_a, facility_id=fac_a)
    assert len(listed_a) == 1
    assert listed_a[0]["id"] == pid_a
    assert str(listed_a[0]["referral_source_id"]) == str(source["id"])
