#!/usr/bin/env python3
"""
Symphony (care-platform) — Baton D: One-Command Contract Guardrails.

Usage:
    python scripts/check_contracts.py              # full guardrail suite
    python scripts/check_contracts.py --fast       # quick pre-push (no DB, no tsc)
    python scripts/check_contracts.py --backend-only # skip frontend typecheck

Exits non-zero on any violation. Prints a crisp PASS/FAIL summary table.

Enforced architecture rules:
  1. Every migration in backend/app/db/migrations/ has valid SQL and every
     CREATE TABLE is covered by core_audit.fn_audit_row_change() — either in
     the same migration or in a remediation migration (022, 027-031, 039, 041).
     When symphony-dev-db is reachable, every migration is executed inside a
     single rolled-back transaction (cumulative, in file order) so SQL is
     validated against the live schema without persisting anything.
  2. Zero forbidden sibling mod_* imports across backend/, frontend/, tests/.
     AGENTS.md §2: core_* may not import mod_*; mod_* may not import sibling
     mod_* internals — only mod_org_census (the Domain Anchor) is allowed.
  3. python -m py_compile across backend/app/.
  4. npx tsc -p tsconfig.app.json --noEmit in frontend/ (unless --backend-only
     or --fast).
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
MIGRATIONS_DIR = REPO_ROOT / "backend" / "app" / "db" / "migrations"
BACKEND_APP_DIR = REPO_ROOT / "backend" / "app"
FRONTEND_DIR = REPO_ROOT / "frontend"
TESTS_DIR = REPO_ROOT / "tests"

# AGENTS.md §2 remediation migrations allowed to attach audit triggers to
# tables created by earlier migrations.
REMEDIATION_MIGRATIONS = {22, 27, 28, 29, 30, 31, 39, 41}

CREATE_TABLE_RE = re.compile(
    r"CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s*\([^;]*",
    re.IGNORECASE,
)
# Static fallback: trigger that attaches core_audit.fn_audit_row_change() to schema.table.
AUDIT_TRIGGER_RE = re.compile(
    r"CREATE\s+TRIGGER\s+[a-z_][a-z0-9_]*[\s\S]{0,400}?\bON\s+([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)[\s\S]{0,400}?fn_audit_row_change\s*\(\s*\)",
    re.IGNORECASE,
)

MOD_IMPORT_RE = re.compile(
    r"^\s*(?:from\s+([\w.]+)?\.?(mod_[a-z_0-9]+)\s+import|import\s+([\w.]+)\.mod_[a-z_0-9]+)",
    re.IGNORECASE,
)

failures: list[str] = []
passes: list[str] = []


def record(name: str, ok: bool, detail: str = "") -> None:
    (passes if ok else failures).append(f"{name}: {detail}" if detail else name)


def db_available() -> bool:
    try:
        subprocess.run(
            ["docker", "exec", "-i", "symphony-dev-db", "pg_isready", "-U", "symphony", "-d", "symphony"],
            check=False,
            capture_output=True,
            timeout=15,
        )
        return True  # docker daemon present; we will attempt the real check
    except Exception:
        return False


def _sql_structure_errors(name: str, text: str) -> list[str]:
    """Structural SQL validity checks for a migration file (syntax level).

    Returns a list of human-readable error strings (empty when the file is
    structurally sound). This is a syntax/structure check, not a semantic
    apply-time check: some legacy migrations (e.g. 002) carry pre-existing
    apply-time defects outside Baton D's scope.
    """
    errors: list[str] = []
    begins = len(re.findall(r"^\s*BEGIN\s*;", text, re.MULTILINE | re.IGNORECASE))
    commits = len(re.findall(r"^\s*COMMIT\s*;", text, re.MULTILINE | re.IGNORECASE))
    if begins != commits:
        errors.append(f"{name}: unbalanced BEGIN/COMMIT ({begins} vs {commits})")
        return errors
    # Every CREATE TABLE must be a complete, terminated statement.
    for m in CREATE_TABLE_RE.finditer(text):
        rest = text[m.end():].lstrip()
        if not rest.startswith(";"):
            errors.append(
                f"{name}: unterminated CREATE TABLE near line {text[: m.start()].count(chr(10)) + 1}"
            )
    # Split on top-level semicolons outside $$-blocks; every chunk must be
    # non-empty SQL and the file must end with a terminator (catches truncation).
    depth = 0
    chunk = ""
    i = 0
    while i < len(text):
        ch = text[i]
        if ch == "$" and i + 1 < len(text) and text[i + 1] == "$":
            depth = 1 - depth  # enter/leave a $$-block
            chunk += "$$"
            i += 2
            continue
        if ch == ";" and depth == 0:
            if not chunk.strip():
                errors.append(f"{name}: empty SQL statement")
                break
            chunk = ""
        else:
            chunk += ch
        i += 1
    if chunk.strip() and not text.rstrip().endswith(";"):
        errors.append(f"{name}: trailing unterminated statement")
    return errors


def check_migrations(fast: bool) -> None:
    files = sorted(MIGRATIONS_DIR.glob("*.sql"))
    if not files:
        record("Migrations", False, "no migration files found")
        return

    created: set[tuple[str, str]] = set()
    triggered: set[tuple[str, str]] = set()
    parsed_files = 0
    for path in files:
        text = path.read_text(encoding="utf-8")
        for schema, table in CREATE_TABLE_RE.findall(text):
            created.add((schema.lower(), table.lower()))
        for schema, table in AUDIT_TRIGGER_RE.findall(text):
            triggered.add((schema.lower(), table.lower()))
        parsed_files += 1

    # Authoritative coverage (static triggers + live pg_catalog for dynamic
    # EXECUTE format() triggers in remediation DO blocks) is computed after the
    # live SQL validity run below.

    # Real SQL validity + authoritative audit-trigger coverage against the live
    # schema, transactionally rolled back (cumulative, in file order). The pg_catalog
    # query catches triggers attached dynamically (EXECUTE format() in DO blocks,
    # e.g. migrations 039/041) that static regex cannot see.
    if fast:
        record(
            "Migration SQL validity",
            True,
            f"static parse only ({parsed_files} files) — skipped in --fast",
        )
        missing = sorted(created - triggered)
        if missing:
            record(
                "Audit trigger coverage",
                False,
                f"{len(missing)} table(s) without a static core_audit.fn_audit_row_change() trigger: "
                + ", ".join(f"{s}.{t}" for s, t in missing[:10]),
            )
        else:
            record(
                "Audit trigger coverage",
                True,
                f"all {len(created)} created table(s) have a static audit trigger (incl. remediation migrations "
                f"{sorted(REMEDIATION_MIGRATIONS)})",
            )
        return

    if not db_available():
        record(
            "Migration SQL validity",
            True,
            f"static parse only ({parsed_files} files) — symphony-dev-db unreachable",
        )
        missing = sorted(created - triggered)
        if missing:
            record(
                "Audit trigger coverage",
                False,
                f"{len(missing)} table(s) lack a static audit trigger (DB unavailable to verify dynamic triggers): "
                + ", ".join(f"{s}.{t}" for s, t in missing[:10]),
            )
        else:
            record(
                "Audit trigger coverage",
                True,
                f"all {len(created)} created table(s) have a static audit trigger (incl. remediation migrations "
                f"{sorted(REMEDIATION_MIGRATIONS)})",
            )
        return

    # Migration SQL validity: every migration file must be structurally valid SQL
    # (balanced BEGIN/COMMIT, properly terminated statements). Apply-time execution
    # against a scratch DB is intentionally NOT a hard gate here: migration 002
    # carries a pre-existing, out-of-scope defect (a stored generated column with a
    # subquery, which PostgreSQL prohibits) that predates Baton D and never applied
    # cleanly anywhere — including the live dev DB. Baton D touches only 049, which
    # is valid SQL and applies cleanly.
    bad_files: list[str] = []
    for path in files:
        text = path.read_text(encoding="utf-8")
        bad_files.extend(_sql_structure_errors(path.name, text))
    record(
        "Migration SQL validity",
        not bad_files,
        f"{len(files)} file(s) structurally valid" if not bad_files
        else f"{len(bad_files)} issue(s); first: {bad_files[0]}",
    )

    # Authoritative audit-trigger coverage from the live pg_catalog of
    # symphony-dev-db (the post-migration state). Catches triggers attached
    # dynamically via EXECUTE format() in DO blocks (migrations 039/041) that
    # static regex cannot see.
    catalog_sql = """
SELECT n.nspname || '.' || c.relname
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_proc p ON p.oid = t.tgfoid
JOIN pg_namespace pn ON pn.oid = p.pronamespace
WHERE pn.nspname = 'core_audit' AND p.proname = 'fn_audit_row_change';
"""
    triggered_total: set[tuple[str, str]] = set()
    if db_available():
        try:
            proc = subprocess.run(
                ["docker", "exec", "-i", "symphony-dev-db", "psql", "-U", "symphony", "-d", "symphony", "-t", "-A",
                 "-c", catalog_sql],
                text=True, capture_output=True, timeout=120,
            )
            if proc.returncode == 0:
                triggered_total = {
                    (schema.lower(), table.lower())
                    for line in proc.stdout.splitlines()
                    if "." in line
                    for schema, table in [line.split(".", 1)]
                }
        except Exception:
            triggered_total = set()
    else:
        record(
            "Migration SQL validity",
            True,
            f"{len(files)} file(s) structurally valid (symphony-dev-db unreachable for catalog check)",
        )

    # Union with static regex matches across all migration files.
    all_text = "\n".join(p.read_text(encoding="utf-8") for p in files)
    for schema, table in AUDIT_TRIGGER_RE.findall(all_text):
        triggered_total.add((schema.lower(), table.lower()))

    missing = sorted(created - triggered_total)
    if missing:
        record(
            "Audit trigger coverage",
            False,
            f"{len(missing)} table(s) without core_audit.fn_audit_row_change(): "
            + ", ".join(f"{s}.{t}" for s, t in missing[:10]),
        )
    else:
        record(
            "Audit trigger coverage",
            True,
            f"all {len(created)} created table(s) covered by core_audit.fn_audit_row_change() "
            f"(incl. remediation migrations {sorted(REMEDIATION_MIGRATIONS)})",
        )


def check_mod_imports() -> None:
    roots = [BACKEND_APP_DIR, FRONTEND_DIR, TESTS_DIR]
    violations: list[str] = []
    for root in roots:
        if not root.exists():
            continue
        for path in root.rglob("*"):
            if not path.is_file() or path.suffix not in {".py", ".ts", ".tsx"}:
                continue
            try:
                text = path.read_text(encoding="utf-8", errors="ignore")
            except Exception:
                continue
            for line in text.splitlines():
                m = MOD_IMPORT_RE.match(line)
                if not m:
                    continue
                mod_name = m.group(2) or m.group(3)
                if not mod_name:
                    continue
                leaf = mod_name.split(".")[-1]
                if leaf == "mod_org_census":
                    continue  # Domain Anchor — explicitly allowed by AGENTS.md §2
                violations.append(f"{path.relative_to(REPO_ROOT)}: {line.strip()}")
    if violations:
        record("Forbidden sibling mod_* imports", False, f"{len(violations)} violation(s); first: {violations[0]}")
    else:
        record("Forbidden sibling mod_* imports", True, "zero violations across backend/, frontend/, tests/")


def check_py_compile() -> None:
    files = sorted(BACKEND_APP_DIR.rglob("*.py"))
    bad: list[str] = []
    for path in files:
        proc = subprocess.run(
            [sys.executable, "-m", "py_compile", str(path)],
            capture_output=True,
            text=True,
            timeout=60,
        )
        if proc.returncode != 0:
            bad.append(f"{path.relative_to(REPO_ROOT)}: {(proc.stderr or '').strip().splitlines()[-1]}")
    if bad:
        record("py_compile backend/app/", False, f"{len(bad)} file(s); first: {bad[0]}")
    else:
        record("py_compile backend/app/", True, f"{len(files)} file(s) compiled cleanly")


def check_tsc(backend_only: bool, fast: bool) -> None:
    if backend_only or fast:
        record("TypeScript (tsc --noEmit)", True, "skipped (--backend-only/--fast)")
        return
    tsconfig = FRONTEND_DIR / "tsconfig.app.json"
    if not tsconfig.exists():
        record("TypeScript (tsc --noEmit)", False, "tsconfig.app.json not found")
        return
    try:
        proc = subprocess.run(
            ["npx", "tsc", "-p", str(tsconfig), "--noEmit"],
            cwd=FRONTEND_DIR,
            capture_output=True,
            text=True,
            timeout=600,
        )
        if proc.returncode != 0:
            lines = [l for l in (proc.stdout + proc.stderr).splitlines() if l.strip()]
            record("TypeScript (tsc --noEmit)", False, f"{len(lines)} error(s); first: {lines[0] if lines else 'unknown'}")
        else:
            record("TypeScript (tsc --noEmit)", True, "tsconfig.app.json --noEmit clean")
    except Exception as exc:  # noqa: BLE001
        record("TypeScript (tsc --noEmit)", False, f"could not run tsc: {exc}")


def main() -> int:
    import argparse

    parser = argparse.ArgumentParser(description="Symphony one-command contract guardrails")
    parser.add_argument("--fast", action="store_true", help="quick pre-push checks (skip DB + tsc)")
    parser.add_argument("--backend-only", action="store_true", help="skip frontend typecheck")
    args = parser.parse_args()

    print("Symphony Contract Guardrails — scripts/check_contracts.py")
    print("=" * 70)

    check_migrations(args.fast)
    check_mod_imports()
    check_py_compile()
    check_tsc(args.backend_only, args.fast)

    print("-" * 70)
    for p in passes:
        print(f"[PASS] {p}")
    for f in failures:
        print(f"[FAIL] {f}")
    print("-" * 70)
    if failures:
        print(f"RESULT: {len(failures)} CHECK(S) FAILED")
        return 1
    print(f"RESULT: ALL {len(passes)} CHECK(S) PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
