"""Database engine + session. SQLite by default; set DATABASE_URL to a postgresql+psycopg URL to swap."""
from __future__ import annotations

import os
from collections.abc import Iterator

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import get_settings

settings = get_settings()

# For a local SQLite file, make sure the parent dir exists and allow cross-thread use
# (the background job runner touches the DB from worker threads).
_is_sqlite = settings.database_url.startswith("sqlite")
connect_args: dict = {}
if _is_sqlite:
    path = settings.database_url.split("///", 1)[-1]
    if path and path not in (":memory:",):
        os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    connect_args = {"check_same_thread": False}

engine = create_engine(settings.database_url, connect_args=connect_args, pool_pre_ping=True, future=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)

if _is_sqlite:
    @event.listens_for(engine, "connect")
    def _sqlite_pragmas(dbapi_conn, _record):  # WAL + busy_timeout so concurrent runners don't collide
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA busy_timeout=30000")
        cur.execute("PRAGMA journal_mode=WAL")
        cur.close()


class Base(DeclarativeBase):
    pass


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db() -> None:
    # Import models so they register on Base.metadata before create_all.
    from . import models  # noqa: F401

    Base.metadata.create_all(bind=engine)
    _ensure_additive_schema()


def _ensure_additive_schema() -> None:
    """create_all() creates missing TABLES but never ALTERs an existing one, so a column added to a model
    after first deploy needs an explicit additive migration. Idempotent: each column/index is added only
    when absent. Kept minimal (no Alembic) — matches how this service is deployed."""
    from sqlalchemy import inspect, text

    inspector = inspect(engine)
    # table -> [(column, DDL type)]
    additive_columns = {
        "runs": [("idempotency_key", "VARCHAR(80)")],
    }
    # A unique index makes retries race-safe: two concurrent identical POST /runs cannot both insert a run
    # for the same (subscriber, key). NULL keys don't conflict (each NULL is distinct in SQLite & Postgres).
    additive_indexes = [
        ("ix_runs_subscriber_idempotency", "CREATE UNIQUE INDEX IF NOT EXISTS ix_runs_subscriber_idempotency ON runs (subscriber_id, idempotency_key)"),
    ]
    with engine.begin() as conn:
        for table, columns in additive_columns.items():
            if not inspector.has_table(table):
                continue
            existing = {c["name"] for c in inspector.get_columns(table)}
            for name, ddl in columns:
                if name not in existing:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))
        for _name, ddl in additive_indexes:
            if inspector.has_table("runs"):
                conn.execute(text(ddl))
