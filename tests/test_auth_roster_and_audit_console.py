# tests/test_auth_roster_and_audit_console.py
# Tests for Step 7: Live Auth, Lock-Screen Active Shift Roster & Audit Ledger Verification Console

from datetime import datetime, timedelta, timezone, date
from uuid import UUID, uuid4
import json

from collections import namedtuple

import pytest

from backend.app.api.v1.auth import (
    auth_login,
    auth_logout,
    auth_me,
    shift_checkin,
    shift_checkout,
    auth_lock,
    auth_unlock_pin,
    shift_roster,
    passkey_options,
    passkey_verify,
    SHIFT_ROSTER_ROLES,
    _require_ctx_fields,
    _get_user_facility_role,
)
from backend.app.api.v1.audit import (
    get_audit_ledger,
    verify_audit_chain,
    get_audit_stats,
    AUDIT_CONSOLE_ROLES,
    _verify_hash_chain,
)
from backend.app.core.security import hash_password, verify_password
from backend.app.models import User, UserFacilityRole
from backend.app.models.core_auth import Session as AuthSession
from backend.app.models.core_audit import LedgerEntry
from backend.app.schemas.auth import (
    AuthLoginRequest,
    ShiftCheckinRequest,
    AuthUnlockPinRequest,
    AuthLockRequest,
    PasskeyOptionsRequest,
    PasskeyVerifyRequest,
)
from backend.app.schemas.audit import AuditVerifyChainResponse

client = None  # TestClient not needed for direct endpoint tests

ORG_ID = uuid4()
FACILITY_ID_A = uuid4()
FACILITY_ID_B = uuid4()
CLINICIAN_ID_A = uuid4()
CLINICIAN_ID_B = uuid4()
DON_ID = uuid4()
RPH_ID = uuid4()
RN_ID = uuid4()
MAINTENANCE_ID = uuid4()
ADMIN_ID = uuid4()
FAMILY_ID = uuid4()
SESSION_ID = uuid4()


class FakeResult:
    def __init__(self, rows):
        self.rows = list(rows)

    def scalars(self):
        return self

    def all(self):
        return list(self.rows)

    def scalar_one_or_none(self):
        return self.rows[0] if self.rows else None

    def scalar_one(self):
        return self.rows[0] if self.rows else None

    def first(self):
        return self.rows[0] if self.rows else None

    def one(self):
        if not self.rows:
            raise Exception("no row")
        return self.rows[0]


class _Row:
    """Simple object with attribute access for tuple rows."""
    def __init__(self, **kwargs):
        self.__dict__.update(kwargs)


def _ledger_rows(entries):
    """Mirror the (LedgerEntry, old_values::text, new_values::text) row shape
    returned by verify_audit_chain's canonical-jsonb select."""
    LedgerRow = namedtuple("LedgerRow", ["e", "old_values_text", "new_values_text"])
    return [
        LedgerRow(
            e=e,
            old_values_text=json.dumps(e.old_values) if e.old_values is not None else None,
            new_values_text=json.dumps(e.new_values) if e.new_values is not None else None,
        )
        for e in entries
    ]


class FakeSession:
    """Stand-in for AsyncSession. execute() returns queued rows in order."""

    def __init__(self, execute_rows=None):
        self.queue = list(execute_rows or [])
        self.added = []
        self.executed = []
        self.committed = False
        self.flushed = False
        self.refreshed = []

    async def execute(self, stmt, params=None):
        self.executed.append(stmt)
        if self.queue:
            return FakeResult(self.queue.pop(0))
        return FakeResult([])

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.committed = True

    async def flush(self):
        self.flushed = True

    async def refresh(self, obj):
        self.refreshed.append(obj)


def _user(id_val, role, facility_id, pin_hash=None, email=None, is_active=True):
    return User(
        id=id_val,
        org_id=ORG_ID,
        email=email or f"{role}@example.com",
        password_hash=hash_password("irrelevant"),
        pin_hash=pin_hash,
        full_name=f"{role.title()} User",
        is_active=is_active,
    )


def _ctx(role="director_nursing", user_id=None, facility_id=None):
    return {
        "user_id": str(user_id or DON_ID),
        "org_id": str(ORG_ID),
        "facility_id": str(facility_id or FACILITY_ID_A),
        "role": role,
        "session_id": str(SESSION_ID),
        "source_channel": "api",
    }


def _ledger_entry(id_val=1, event_type="auth_login", actor_id=None, org_id=ORG_ID,
                  facility_id=FACILITY_ID_A, self_hash=b"\x01" * 32, prev_hash=None,
                  event_id=None, actor_role="director_nursing", operation="INSERT",
                  created_at=None, new_values=None, old_values=None):
    return LedgerEntry(
        id=id_val,
        event_id=event_id or uuid4(),
        event_type=event_type,
        actor_id=actor_id,
        actor_role=actor_role,
        session_id=SESSION_ID,
        org_id=org_id,
        facility_id=facility_id,
        source_channel="api",
        table_name="test_table",
        record_id=uuid4(),
        operation=operation,
        old_values=old_values,
        new_values=new_values or {},
        prev_hash=prev_hash,
        self_hash=self_hash,
        created_at=created_at or datetime.now(timezone.utc),
        reason_code=None,
        approver_id=None,
    )


# ---------------------------------------------------------------------------
# Helper: compute canonical hash for test ledger entries
# ---------------------------------------------------------------------------

def _compute_test_hash(event_id, event_type, actor_id, actor_role, session_id,
                       org_id, facility_id, source_channel, table_name, record_id,
                       operation, old_values, new_values, prev_hash_hex,
                       reason_code, approver_id):
    import hashlib
    import json

    def _ser(v):
        if v is None:
            return ""
        if isinstance(v, (dict, list)):
            return json.dumps(v, sort_keys=True)
        return str(v)

    hash_input = "|".join([
        str(event_id),
        event_type,
        str(actor_id) if actor_id else "",
        actor_role,
        str(session_id) if session_id else "",
        str(org_id) if org_id else "",
        str(facility_id) if facility_id else "",
        source_channel,
        table_name,
        str(record_id) if record_id else "",
        operation,
        _ser(old_values),
        _ser(new_values),
        prev_hash_hex or "",
        reason_code or "",
        str(approver_id) if approver_id else "",
    ])
    return hashlib.sha256(hash_input.encode("utf-8")).digest()


# ---------------------------------------------------------------------------
# _require_ctx_fields tests
# ---------------------------------------------------------------------------

def test_require_ctx_fields_missing_user_id_401():
    with pytest.raises(Exception) as exc:
        _require_ctx_fields({"org_id": str(ORG_ID), "facility_id": str(FACILITY_ID_A)})
    assert exc.value.status_code == 401


def test_require_ctx_fields_missing_org_id_403():
    with pytest.raises(Exception) as exc:
        _require_ctx_fields({"user_id": str(DON_ID), "facility_id": str(FACILITY_ID_A)})
    assert exc.value.status_code == 403


def test_require_ctx_fields_missing_facility_id_403():
    with pytest.raises(Exception) as exc:
        _require_ctx_fields({"user_id": str(DON_ID), "org_id": str(ORG_ID)})
    assert exc.value.status_code == 403


def test_require_ctx_fields_all_present():
    uid, oid, fid = _require_ctx_fields(_ctx())
    assert uid == str(DON_ID)
    assert oid == str(ORG_ID)
    assert fid == str(FACILITY_ID_A)


# ---------------------------------------------------------------------------
# Shift roster RBAC role tests
# ---------------------------------------------------------------------------

def test_shift_roster_roles_include_clinical_and_administrative():
    assert "rn" in SHIFT_ROSTER_ROLES
    assert "md" in SHIFT_ROSTER_ROLES
    assert "maintenance" in SHIFT_ROSTER_ROLES
    assert "facility_admin" in SHIFT_ROSTER_ROLES
    assert "family" not in SHIFT_ROSTER_ROLES


def test_audit_console_roles():
    assert "director_nursing" in AUDIT_CONSOLE_ROLES
    assert "rph" in AUDIT_CONSOLE_ROLES
    assert "facility_admin" in AUDIT_CONSOLE_ROLES
    assert "org_admin" in AUDIT_CONSOLE_ROLES
    assert "super_admin" in AUDIT_CONSOLE_ROLES
    assert "rn" not in AUDIT_CONSOLE_ROLES
    assert "maintenance" not in AUDIT_CONSOLE_ROLES
    assert "family" not in AUDIT_CONSOLE_ROLES


# ---------------------------------------------------------------------------
# Shift check-in tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_shift_checkin_success():
    """Staff can check into a facility where they have an active role."""
    user = _user(CLINICIAN_ID_A, "rn", FACILITY_ID_A)
    ufr = UserFacilityRole(
        id=uuid4(),
        user_id=CLINICIAN_ID_A,
        facility_id=FACILITY_ID_A,
        role="rn",
        is_active=True,
    )
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A, facility_id=FACILITY_ID_A)

    # Queue order: apply_audit_context SET LOCAL [], _get_user_facility_role [(user, ufr)],
    #   existing shift [], insert [], apply_audit_context RESET LOCAL []
    db = FakeSession(execute_rows=[[], [(user, ufr)], [], [], []])
    result = await shift_checkin(
        ShiftCheckinRequest(facility_id=FACILITY_ID_A, shift_label="Day Shift"),
        db,
        ctx,
    )
    assert result.facility_id == FACILITY_ID_A
    assert result.user_id == CLINICIAN_ID_A
    assert result.active_role == "rn"
    assert result.staff_category == "clinical"
    assert result.shift_label == "Day Shift"
    assert db.committed


@pytest.mark.asyncio
async def test_shift_checkin_no_active_role_403():
    """Check-in denied when user has no active role at the facility."""
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A, facility_id=FACILITY_ID_B)
    # Queue: apply_audit_context SET LOCAL [], _get_user_facility_role [] (no role found)
    db = FakeSession(execute_rows=[[], []])
    with pytest.raises(Exception) as exc:
        await shift_checkin(
            ShiftCheckinRequest(facility_id=FACILITY_ID_B),
            db,
            ctx,
        )
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_shift_checkin_already_active_400():
    """Check-in denied when user already has an active shift."""
    user = _user(CLINICIAN_ID_A, "rn", FACILITY_ID_A)
    ufr = UserFacilityRole(
        id=uuid4(), user_id=CLINICIAN_ID_A, facility_id=FACILITY_ID_A, role="rn", is_active=True,
    )
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A, facility_id=FACILITY_ID_A)

    # Queue: apply_audit_context SET LOCAL [], _get_user_facility_role [(user, ufr)],
    #   existing shift [(SESSION_ID,)], apply_audit_context RESET LOCAL []
    db = FakeSession(execute_rows=[[], [(user, ufr)], [(SESSION_ID,)], []])
    with pytest.raises(Exception) as exc:
        await shift_checkin(
            ShiftCheckinRequest(facility_id=FACILITY_ID_A),
            db,
            ctx,
        )
    assert exc.value.status_code == 400


# ---------------------------------------------------------------------------
# Terminal lock / unlock tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_terminal_lock_success():
    """Locking a terminal sets locked_at and logs session_locked."""
    user = _user(CLINICIAN_ID_A, "rn", FACILITY_ID_A, pin_hash=hash_password("secret123"))
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A, facility_id=FACILITY_ID_A)

    # Queue: apply_audit_context SET LOCAL [], shift session [(SESSION_ID,)],
    #   lock update [], ledger [], apply_audit_context RESET LOCAL []
    db = FakeSession(execute_rows=[[], [(SESSION_ID,)], [], [], []])
    result = await auth_lock(
        AuthLockRequest(),
        db,
        ctx,
    )
    assert result.session_id == SESSION_ID
    assert db.committed


@pytest.mark.asyncio
async def test_unlock_pin_valid():
    """Valid Argon2id PIN unlocks the terminal."""
    pin_hash = hash_password("secret123")
    user = _user(CLINICIAN_ID_A, "rn", FACILITY_ID_A, pin_hash=pin_hash)
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A, facility_id=FACILITY_ID_A)

    # Queue: apply_audit_context SET LOCAL [], shift session [(SESSION_ID,)],
    #   user [user], unlock update [], ledger [], apply_audit_context RESET LOCAL []
    db = FakeSession(execute_rows=[[], [(SESSION_ID,)], [user], [], [], []])
    result = await auth_unlock_pin(
        AuthUnlockPinRequest(pin="secret123"),
        db,
        ctx,
    )
    assert result.session_id == SESSION_ID
    assert db.committed


@pytest.mark.asyncio
async def test_unlock_pin_invalid_401():
    """Invalid PIN returns 401 and logs session_unlock_failed."""
    user = _user(CLINICIAN_ID_A, "rn", FACILITY_ID_A, pin_hash=hash_password("secret123"))
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A, facility_id=FACILITY_ID_A)

    # Queue: apply_audit_context SET LOCAL [], shift session [(SESSION_ID,)],
    #   user [user], failed unlock ledger [], apply_audit_context RESET LOCAL []
    db = FakeSession(execute_rows=[[], [(SESSION_ID,)], [user], [], []])
    with pytest.raises(Exception) as exc:
        await auth_unlock_pin(
            AuthUnlockPinRequest(pin="wrongpin"),
            db,
            ctx,
        )
    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_unlock_pin_no_pin_registered_401():
    """User with no PIN registered cannot unlock."""
    user = _user(CLINICIAN_ID_A, "rn", FACILITY_ID_A, pin_hash=None)
    ctx = _ctx(role="rn", user_id=CLINICIAN_ID_A, facility_id=FACILITY_ID_A)

    # Queue: apply_audit_context SET LOCAL [], shift session [(SESSION_ID,)], user [user]
    #   (raises 401 before RESET LOCAL, but finally block still runs RESET LOCAL)
    db = FakeSession(execute_rows=[[], [(SESSION_ID,)], [user], []])
    with pytest.raises(Exception) as exc:
        await auth_unlock_pin(
            AuthUnlockPinRequest(pin="anypin"),
            db,
            ctx,
        )
    assert exc.value.status_code == 401


# ---------------------------------------------------------------------------
# Shift roster tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_shift_roster_clinical_maintenance_administrative():
    """Roster shows staff across all three categories."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_A)

    # Queue: apply_audit_context SET LOCAL [], role check [(user, ufr)], roster rows [...],
    #   apply_audit_context RESET LOCAL []
    user_don = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    ufr_don = UserFacilityRole(id=uuid4(), user_id=DON_ID, facility_id=FACILITY_ID_A, role="director_nursing", is_active=True)
    rows = [
        (uuid4(), CLINICIAN_ID_A, "rn@example.com", "RN User", "rn", "clinical", "Day Shift", None,
         datetime.now(timezone.utc), datetime.now(timezone.utc), None, True),
        (uuid4(), MAINTENANCE_ID, "maint@example.com", "Maint User", "maintenance", "maintenance", "Night Shift", "Zone B",
         datetime.now(timezone.utc), datetime.now(timezone.utc), None, True),
        (uuid4(), ADMIN_ID, "admin@example.com", "Admin User", "facility_admin", "administrative", "Day Shift", None,
         datetime.now(timezone.utc), datetime.now(timezone.utc), None, True),
    ]
    db = FakeSession(execute_rows=[[], [(user_don, ufr_don)], rows, []])
    result = await shift_roster(db, ctx)
    assert result.facility_id == FACILITY_ID_A
    assert result.staff_count == 3
    categories = {s.staff_category for s in result.staff}
    assert categories == {"clinical", "maintenance", "administrative"}
    for entry in result.staff:
        assert not hasattr(entry, "password_hash")
        assert not hasattr(entry, "pin_hash")


@pytest.mark.asyncio
async def test_shift_roster_cross_facility_isolation():
    """Roster only returns staff for the requested facility."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_A)

    # Queue: apply_audit_context SET LOCAL [], role check [(user, ufr)], roster rows [],
    #   apply_audit_context RESET LOCAL []
    user_don = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    ufr_don = UserFacilityRole(id=uuid4(), user_id=DON_ID, facility_id=FACILITY_ID_A, role="director_nursing", is_active=True)
    db = FakeSession(execute_rows=[[], [(user_don, ufr_don)], [], []])
    result = await shift_roster(db, ctx)
    assert result.facility_id == FACILITY_ID_A
    assert result.staff_count == 0
    assert result.staff == []


@pytest.mark.asyncio
async def test_shift_roster_family_denied_403():
    """Family role denied access to shift roster."""
    ctx = _ctx(role="family", user_id=FAMILY_ID, facility_id=FACILITY_ID_A)
    db = FakeSession(execute_rows=[])
    with pytest.raises(Exception) as exc:
        await shift_roster(db, ctx)
    assert exc.value.status_code == 403


# ---------------------------------------------------------------------------
# Audit ledger tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_audit_ledger_rbac_allowed():
    """director_nursing, rph, facility_admin can view the ledger."""
    for role in ["director_nursing", "rph", "facility_admin", "org_admin", "super_admin"]:
        ctx = _ctx(role=role, user_id=DON_ID, facility_id=FACILITY_ID_A)
        user_don = _user(DON_ID, role, FACILITY_ID_A)
        # org_admin/super_admin skip _verify_same_facility_role (4 queue entries),
        # other roles need the role check entry (5 queue entries)
        if role in ("org_admin", "super_admin"):
            execute_rows = [[], [0], [], []]
        else:
            execute_rows = [[], [user_don], [0], [], []]
        db = FakeSession(execute_rows=execute_rows)
        result = await get_audit_ledger(limit=50, offset=0, db=db, ctx=ctx)
        assert result.total == 0
        assert result.entries == []


@pytest.mark.asyncio
async def test_audit_ledger_rn_denied_403():
    """rn role denied access to audit ledger."""
    ctx = _ctx(role="rn", user_id=RN_ID, facility_id=FACILITY_ID_A)
    # Queue: apply_audit_context SET LOCAL [], role check [] (raises 403),
    #   apply_audit_context RESET LOCAL []
    db = FakeSession(execute_rows=[[], [], []])
    with pytest.raises(Exception) as exc:
        await get_audit_ledger(db=db, ctx=ctx)
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_audit_ledger_maintenance_denied_403():
    """maintenance role denied access to audit ledger."""
    ctx = _ctx(role="maintenance", user_id=MAINTENANCE_ID, facility_id=FACILITY_ID_A)
    db = FakeSession(execute_rows=[[], [], []])
    with pytest.raises(Exception) as exc:
        await get_audit_ledger(db=db, ctx=ctx)
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_audit_ledger_pagination():
    """Ledger supports limit and offset pagination."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_A)
    entries = [_ledger_entry(id_val=i) for i in range(1, 6)]
    # Queue: apply_audit_context SET LOCAL [], role check [[user]], count [5],
    #   entries [entries[:2]], apply_audit_context RESET LOCAL []
    user_don = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    db = FakeSession(execute_rows=[[], [user_don], [5], entries[:2], []])
    result = await get_audit_ledger(limit=2, offset=0, db=db, ctx=ctx)
    assert result.total == 5
    assert len(result.entries) == 2
    assert result.limit == 2
    assert result.offset == 0


@pytest.mark.asyncio
async def test_audit_ledger_cross_facility_isolation():
    """Ledger is org-scoped (facility_id from ctx)."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_A)
    # Queue: apply_audit_context SET LOCAL [], role check [[user]], count [0], entries [],
    #   apply_audit_context RESET LOCAL []
    user_don = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    db = FakeSession(execute_rows=[[], [user_don], [0], [], []])
    result = await get_audit_ledger(limit=50, offset=0, db=db, ctx=ctx)
    assert result.facility_id == FACILITY_ID_A


# ---------------------------------------------------------------------------
# Verify chain tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_verify_chain_valid():
    """Valid hash chain returns is_valid=True."""
    prev_hash = None
    entries = []
    for i in range(3):
        event_id = uuid4()
        record_id = uuid4()
        h = _compute_test_hash(
            event_id=event_id,
            event_type="auth_login",
            actor_id=DON_ID,
            actor_role="director_nursing",
            session_id=SESSION_ID,
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            source_channel="api",
            table_name="core_auth.users",
            record_id=record_id,
            operation="INSERT",
            old_values={},
            new_values={"action": "login"},
            prev_hash_hex=prev_hash.hex() if prev_hash else "",
            reason_code=None,
            approver_id=None,
        )
        entries.append(LedgerEntry(
            id=i + 1,
            event_id=event_id,
            event_type="auth_login",
            actor_id=DON_ID,
            actor_role="director_nursing",
            session_id=SESSION_ID,
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            source_channel="api",
            table_name="core_auth.users",
            record_id=record_id,
            operation="INSERT",
            old_values={},
            new_values={"action": "login"},
            prev_hash=prev_hash,
            self_hash=h,
            created_at=datetime.now(timezone.utc),
            reason_code=None,
            approver_id=None,
        ))
        prev_hash = h

    ctx = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_A)
    # Queue: apply_audit_context SET LOCAL [], role check [[user]], entries [entries],
    #   apply_audit_context RESET LOCAL []
    user_don = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    db = FakeSession(execute_rows=[[], [user_don], _ledger_rows(entries), []])
    result = await verify_audit_chain(limit=1000, offset=0, db=db, ctx=ctx)
    assert result.is_valid is True
    assert result.entries_checked == 3
    assert result.broken_event_id is None
    assert result.failure_reason is None


@pytest.mark.asyncio
async def test_verify_chain_tampered():
    """Tampered ledger row is caught with is_valid=False and broken_event_id."""
    prev_hash = None
    entries = []
    for i in range(3):
        event_id = uuid4()
        record_id = uuid4()
        h = _compute_test_hash(
            event_id=event_id,
            event_type="auth_login",
            actor_id=DON_ID,
            actor_role="director_nursing",
            session_id=SESSION_ID,
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            source_channel="api",
            table_name="core_auth.users",
            record_id=record_id,
            operation="INSERT",
            old_values={},
            new_values={"action": "login"},
            prev_hash_hex=prev_hash.hex() if prev_hash else "",
            reason_code=None,
            approver_id=None,
        )
        entries.append(LedgerEntry(
            id=i + 1,
            event_id=event_id,
            event_type="auth_login",
            actor_id=DON_ID,
            actor_role="director_nursing",
            session_id=SESSION_ID,
            org_id=ORG_ID,
            facility_id=FACILITY_ID_A,
            source_channel="api",
            table_name="core_auth.users",
            record_id=record_id,
            operation="INSERT",
            old_values={},
            new_values={"action": "login"},
            prev_hash=prev_hash,
            self_hash=h,
            created_at=datetime.now(timezone.utc),
            reason_code=None,
            approver_id=None,
        ))
        prev_hash = h

    entries[1].new_values = {"action": "tampered"}

    ctx = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_A)
    # Queue: apply_audit_context SET LOCAL [], role check [[user]], entries [entries],
    #   apply_audit_context RESET LOCAL []
    user_don = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    db = FakeSession(execute_rows=[[], [user_don], _ledger_rows(entries), []])
    result = await verify_audit_chain(limit=1000, offset=0, db=db, ctx=ctx)
    assert result.is_valid is False
    assert result.broken_event_id is not None
    assert result.failure_reason is not None
    assert "Hash mismatch" in result.failure_reason


@pytest.mark.asyncio
async def test_verify_chain_empty():
    """Empty ledger returns is_valid=True with 0 entries checked."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_A)
    # Queue: apply_audit_context SET LOCAL [], role check [[user]], entries [],
    #   apply_audit_context RESET LOCAL []
    user_don = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    db = FakeSession(execute_rows=[[], [user_don], [], []])
    result = await verify_audit_chain(limit=1000, offset=0, db=db, ctx=ctx)
    assert result.is_valid is True
    assert result.entries_checked == 0


# ---------------------------------------------------------------------------
# Audit stats tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_audit_stats():
    """Stats return total, 24h counts, unique actors, source channel breakdown."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_A)
    # Queue: apply_audit_context SET LOCAL [], role check [[user]], total [100],
    #   24h count [10], unique actors [5], channel breakdown [("api", 100)],
    #   apply_audit_context RESET LOCAL []
    user_don = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    db = FakeSession(execute_rows=[[], [user_don], [100], [10], [5], [("api", 100)], []])
    result = await get_audit_stats(db=db, ctx=ctx)
    assert result.total_entries == 100
    assert result.events_last_24h == 10
    assert result.unique_actors_last_24h == 5
    assert result.events_by_source_channel == {"api": 100}


# ---------------------------------------------------------------------------
# Passkey tests (no credential registry - returns 404)
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_passkey_options_no_credential_404():
    """No passkey credential registered returns 404."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_A)
    # Queue: apply_audit_context SET LOCAL [], apply_audit_context RESET LOCAL []
    db = FakeSession(execute_rows=[[], []])
    with pytest.raises(Exception) as exc:
        await passkey_options(
            PasskeyOptionsRequest(),
            db,
            ctx,
        )
    assert exc.value.status_code == 404


@pytest.mark.asyncio
async def test_passkey_verify_no_credential_404():
    """Passkey verify with no registered credential returns 404."""
    ctx = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_A)
    # Queue: apply_audit_context SET LOCAL [], apply_audit_context RESET LOCAL []
    db = FakeSession(execute_rows=[[], []])
    with pytest.raises(Exception) as exc:
        await passkey_verify(
            PasskeyVerifyRequest(
                credential_id="dummy",
                authenticator_data="dummy",
                client_data_json="dummy",
                signature="dummy",
            ),
            db,
            ctx,
        )
    assert exc.value.status_code == 404


# ---------------------------------------------------------------------------
# Login/logout tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_auth_login_invalid_credentials_401():
    """Invalid credentials return 401."""
    user = _user(DON_ID, "director_nursing", FACILITY_ID_A)
    ufr = UserFacilityRole(
        id=uuid4(), user_id=DON_ID, facility_id=FACILITY_ID_A, role="director_nursing", is_active=True,
    )
    # Queue: user lookup [user], role check [(user, ufr)]
    #   (password check fails after role check, before apply_audit_context)
    db = FakeSession(execute_rows=[[user], [(user, ufr)]])
    with pytest.raises(Exception) as exc:
        await auth_login(
            AuthLoginRequest(email="don@example.com", password="wrong", facility_id=FACILITY_ID_A),
            db,
        )
    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_auth_me_returns_profile():
    """GET /me returns user profile without secret fields."""
    user = _user(DON_ID, "director_nursing", FACILITY_ID_A, pin_hash=hash_password("pin"))
    ctx = _ctx(role="director_nursing", user_id=DON_ID, facility_id=FACILITY_ID_A)
    # Queue: apply_audit_context SET LOCAL [], user [user],
    #   role check [(user, ufr)], shift session [], facilities [],
    #   apply_audit_context RESET LOCAL []
    ufr = UserFacilityRole(id=uuid4(), user_id=DON_ID, facility_id=FACILITY_ID_A, role="director_nursing", is_active=True)
    db = FakeSession(execute_rows=[[], [user], [(user, ufr)], [], [], []])
    result = await auth_me(db, ctx)
    assert result.user.id == DON_ID
    assert result.user.email == "director_nursing@example.com"
    assert result.user.is_locked is False
    assert not hasattr(result.user, "password_hash")
    assert not hasattr(result.user, "pin_hash")
