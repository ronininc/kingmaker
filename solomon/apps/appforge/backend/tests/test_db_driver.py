"""Hermetic test — no network, no DB.

The README's Deploy notes and db.py advertise a SQLite -> Postgres switch via a
``postgresql+psycopg://`` DATABASE_URL. SQLAlchemy imports the DBAPI driver eagerly at
create_engine() time, so if no psycopg driver is declared/installed that switch dies with
ModuleNotFoundError. This proves the driver the advertised dialect needs is DECLARED and
PINNED in requirements.txt (a real Postgres boot needs a live server + network, out of scope
for a hermetic test).

Run:  cd apps/appforge/backend && pytest -q
"""
from __future__ import annotations

import re
from pathlib import Path

# tests/ -> backend/ -> appforge/
APP_ROOT = Path(__file__).resolve().parents[2]
REQUIREMENTS = APP_ROOT / "requirements.txt"
DB_PY = APP_ROOT / "backend" / "app" / "db.py"

# psycopg v3 requirement line, optionally with an extra like [binary], pinned with ==.
_PSYCOPG_V3_PINNED = re.compile(
    r"^\s*psycopg(?:\[[^\]]+\])?\s*==\s*3\.", re.IGNORECASE | re.MULTILINE
)


def _requirement_lines() -> list[str]:
    text = REQUIREMENTS.read_text(encoding="utf-8")
    # strip inline comments so a "# psycopg ..." note never counts as a real pin
    return [ln.split("#", 1)[0].strip() for ln in text.splitlines()]


def test_readme_dialect_and_db_py_use_psycopg_v3():
    # Guards the premise: db.py advertises the postgresql+psycopg (v3) dialect this driver serves.
    assert "postgresql+psycopg" in DB_PY.read_text(encoding="utf-8")


def test_requirements_pin_psycopg_v3_driver():
    text = REQUIREMENTS.read_text(encoding="utf-8")
    assert _PSYCOPG_V3_PINNED.search(text), (
        "requirements.txt must pin a psycopg v3 driver (e.g. psycopg[binary]==3.x) so the "
        "advertised postgresql+psycopg:// DATABASE_URL switch can create its engine"
    )


def test_pinned_driver_is_an_actual_requirement_not_a_comment():
    assert any(_PSYCOPG_V3_PINNED.match(line) for line in _requirement_lines())
