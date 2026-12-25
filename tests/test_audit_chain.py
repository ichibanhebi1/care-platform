# tests/test_audit_chain.py
# Audit ledger hash-chain verification tests.
#
# Exercises backend.app.api.v1.audit._verify_hash_chain deterministically:
# canonical SHA-256 hash input matching core_audit.fn_compute_ledger_hash()
# (concat_ws('|', ...) semantics), genesis + multi-entry continuity, tampered
# payload detection, broken prev_hash linkage detection, and PostgreSQL
# jsonb::TEXT numeric rendering (e.g. `0.000000`) without Python float drift.

import hashlib
import json
from uuid import UUID, uuid4

from backend.app.api.v1.audit import _verify_hash_chain

ORG_ID = UUID("63495f4a-476f-4187-9656-1b8cc86189d7")
FACILITY_ID = UUID("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")


def _hash_input(
    *,
    event_id,
    event_type="phi_write",
    actor_id=None,
    actor_role="rn",
    session_id=None,
    org_id=None,
    facility_id=None,
    source_channel="api",
    table_name="core_emar.medication_orders",
    record_id=None,
    operation="INSERT",
    old_values=None,
    new_values=None,
    prev_hash=None,
    reason_code=None,
    approver_id=None,
) -> str:
    """Canonical hash input matching core_audit.fn_compute_ledger_hash()."""

    def _json_or_text(value) -> str:
        if value is None:
            return ""
        if isinstance(value, (dict, list)):
            return json.dumps(value, ensure_ascii=False)
        if isinstance(value, bytes):
            return value.hex()
        return str(value)

    if isinstance(prev_hash, bytes):
        prev_hex = prev_hash.hex()
    else:
        prev_hex = prev_hash or ""

    return "|".join(
        [
            str(event_id),
            event_type or "",
            "" if actor_id is None else str(actor_id),
            actor_role or "",
            "" if session_id is None else str(session_id),
            "" if org_id is None else str(org_id),
            "" if facility_id is None else str(facility_id),
            source_channel or "",
            table_name or "",
            "" if record_id is None else str(record_id),
            operation or "",
            _json_or_text(old_values),
            _json_or_text(new_values),
            prev_hex,
            reason_code or "",
            "" if approver_id is None else str(approver_id),
        ]
    )


def _make_entry(
    *,
    id: int,
    prev_hash=None,
    new_values=None,
    event_id=None,
    **overrides,
) -> dict:
    """Build a ledger entry dict whose self_hash matches the DB trigger."""
    fields = dict(
        event_id=event_id or uuid4(),
        event_type="phi_write",
        actor_id=None,
        actor_role="rn",
        session_id=None,
        org_id=ORG_ID,
        facility_id=FACILITY_ID,
        source_channel="api",
        table_name="core_emar.medication_orders",
        record_id=None,
        operation="INSERT",
        old_values=None,
        new_values=new_values,
        prev_hash=prev_hash,
        reason_code=None,
        approver_id=None,
    )
    fields.update(overrides)
    digest = hashlib.sha256(_hash_input(**fields).encode("utf-8")).digest()
    entry = dict(fields)
    entry["id"] = id
    entry["self_hash"] = digest
    return entry


def _chain(*specs: dict) -> list[dict]:
    """Build a contiguous chain where each prev_hash links to the prior self_hash."""
    entries: list[dict] = []
    prev_hash = None
    for idx, spec in enumerate(specs, start=1):
        entry = _make_entry(id=idx, prev_hash=prev_hash, **spec)
        entries.append(entry)
        prev_hash = entry["self_hash"]
    return entries


def test_verify_chain_empty():
    """Verify chain with no entries."""
    assert _verify_hash_chain([]) == (True, 0, None, None, None)


def test_verify_chain_single_entry():
    """Verify chain with a single (genesis) entry.

    A genesis entry has NULL prev_hash; its self_hash must validate.
    """
    entry = _make_entry(id=1, prev_hash=None, new_values={"action": "login"})

    valid, checked, first_event_id, broken_event_id, reason = _verify_hash_chain([entry])
    assert valid is True
    assert checked == 1
    assert first_event_id == entry["event_id"]
    assert broken_event_id is None
    assert reason is None

    # First entry of a paginated/offset slice carries a non-null prev_hash
    # pointing at a row outside the slice; it must still verify.
    offset_entry = _make_entry(id=42, prev_hash=b"\xab" * 32, new_values={"action": "login"})
    valid, checked, first_event_id, broken_event_id, reason = _verify_hash_chain([offset_entry])
    assert valid is True
    assert checked == 1
    assert broken_event_id is None


def test_verify_chain_breaks_detected():
    """Verify that chain breaks are detected.

    Detects (a) a tampered payload whose stored self_hash is stale, (b) a
    broken prev_hash linkage whose stored self_hash is stale, and (c) a forged
    self_hash that does not match the canonical payload.
    """
    chain = _chain(
        {"new_values": {"k": "v1"}},
        {"new_values": {"k": "v2"}},
        {"new_values": {"k": "v3"}},
    )
    assert _verify_hash_chain(chain)[0] is True

    # (a) Tampered payload at entry 2 — stored self_hash no longer matches.
    tampered = [dict(e) for e in chain]
    tampered[1]["new_values"] = {"k": "tampered"}
    valid, checked, first_event_id, broken_event_id, reason = _verify_hash_chain(tampered)
    assert valid is False
    assert checked == 2
    assert broken_event_id == 2
    assert first_event_id == chain[0]["event_id"]
    assert "Hash mismatch" in reason
    assert "id=2" in reason

    # (b) Broken prev_hash link at entry 3 (prev_hash altered, self_hash stale).
    broken_link = [dict(e) for e in chain]
    broken_link[2]["prev_hash"] = b"\x00" * 32
    valid, checked, first_event_id, broken_event_id, reason = _verify_hash_chain(broken_link)
    assert valid is False
    assert checked == 3
    assert broken_event_id == 3
    assert "Hash mismatch" in reason
    assert "id=3" in reason

    # (c) Forged self_hash on the genesis entry.
    forged = [dict(e) for e in chain]
    forged[0]["self_hash"] = b"\x11" * 32
    valid, checked, first_event_id, broken_event_id, reason = _verify_hash_chain(forged)
    assert valid is False
    assert checked == 1
    assert broken_event_id == 1
    assert "id=1" in reason


def test_verify_chain_all_valid():
    """Verify that a fully valid chain passes integrity check.

    When all prev_hash → self_hash links are correct, the chain passes.
    """
    chain = _chain({}, {}, {})
    assert len(chain) == 3
    for prev_entry, cur_entry in zip(chain, chain[1:]):
        assert cur_entry["prev_hash"] == prev_entry["self_hash"]

    valid, checked, first_event_id, broken_event_id, reason = _verify_hash_chain(chain)
    assert valid is True
    assert checked == 3
    assert first_event_id == chain[0]["event_id"]
    assert broken_event_id is None
    assert reason is None

    # Hex-string hashes (the JSON/API representation) verify identically.
    hex_chain = []
    for entry in chain:
        copy = dict(entry)
        copy["prev_hash"] = entry["prev_hash"].hex() if entry["prev_hash"] else None
        copy["self_hash"] = entry["self_hash"].hex()
        hex_chain.append(copy)
    assert _verify_hash_chain(hex_chain) == (True, 3, chain[0]["event_id"], None, None)


def test_verify_chain_postgres_numeric_jsonb_serialization_no_drift():
    """Postgres jsonb::TEXT numeric rendering (e.g. 0.000000) must match without drift.

    _verify_hash_chain receives old_values/new_values as Postgres-canonical
    jsonb text (as the endpoint selects with cast(... AS TEXT)); hashing that
    text verbatim reproduces fn_compute_ledger_hash(). If a JSONB value is
    passed as a Python dict instead, float 0.0 serializes as `0.0`, surfacing
    the drift mismatch.
    """
    pg_jsonb_text = (
        '{"estimated_cost_usd": 0.000000, "prompt_tokens": 11, "completion_tokens": 16}'
    )
    entry = _make_entry(id=7, prev_hash=None, new_values=pg_jsonb_text)
    assert _verify_hash_chain([entry]) == (True, 1, entry["event_id"], None, None)

    # Passing the same row as a Python dict drifts (0.0 vs 0.000000) and is caught.
    drifted = dict(entry)
    drifted["new_values"] = {
        "estimated_cost_usd": 0.0,
        "prompt_tokens": 11,
        "completion_tokens": 16,
    }
    valid, checked, first_event_id, broken_event_id, reason = _verify_hash_chain([drifted])
    assert valid is False
    assert checked == 1
    assert broken_event_id == 7
    assert "Hash mismatch" in reason

    # NULL old_values/new_values serialize as empty strings (concat_ws semantics).
    null_json = _make_entry(
        id=8, prev_hash=None, old_values=None, new_values=None, operation="READ"
    )
    assert _verify_hash_chain([null_json])[0] is True
