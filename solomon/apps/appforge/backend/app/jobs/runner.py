"""Threaded background build runner. Each build runs in a worker thread and updates its DB row so
GET /builds/{id} reflects live progress. Failures mark the row 'error' — a build never hangs.
"""
from __future__ import annotations

import datetime as dt
import os
import shutil
import threading
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

from ..db import SessionLocal
from ..forge.orchestrator import run_build
from ..models import Build

_EXECUTOR = ThreadPoolExecutor(max_workers=2, thread_name_prefix="forgebuild")
DATA_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "data", "builds"))

# Storage cap / eviction for completed+failed build artifacts (mirrors the Titan media eviction
# pattern). Every accepted build writes a per-build UUID dir + ZIP into the PERSISTENT appforge-data
# volume; the pending counters bound concurrency, not disk, so an active subscriber can serially
# produce builds until the volume is exhausted. After each build finishes we retain only the newest N
# finished builds per subscriber (and globally) and evict the rest OLDEST-FIRST by finished_at:
# delete the on-disk artifact dir and mark the DB row artifact-evicted (null zip/preview paths, stage
# "evicted") so a later poll/download reports a clear "gone" instead of a dangling path. Env-tunable.
_MAX_COMPLETED_BUILDS_PER_SUBSCRIBER = int(os.getenv("APPFORGE_MAX_COMPLETED_BUILDS_PER_SUBSCRIBER", "20"))
_MAX_COMPLETED_BUILDS_TOTAL = int(os.getenv("APPFORGE_MAX_COMPLETED_BUILDS_TOTAL", "200"))

# Bounded queue: with only 2 workers and ~600s Aider builds, an unbounded backlog lets one subscriber
# flood /builds and accumulate futures/model-calls/rows/artifacts without limit. Cap the pending work
# globally and per-subscriber; a rejected submit surfaces as HTTP 429 at the /builds route.
_MAX_PENDING_TOTAL = int(os.getenv("APPFORGE_MAX_PENDING_BUILDS", "16"))
_MAX_PENDING_PER_SUBSCRIBER = int(os.getenv("APPFORGE_MAX_PENDING_BUILDS_PER_SUBSCRIBER", "3"))

_pending_lock = threading.Lock()
_pending_total = 0
_pending_by_subscriber: dict[str, int] = defaultdict(int)


class PendingBuildLimitError(Exception):
    """The global or per-subscriber pending-build cap is reached; the caller should reject with 429."""


def _reserve_slot(subscriber_id: str) -> None:
    global _pending_total
    with _pending_lock:
        if _pending_total >= _MAX_PENDING_TOTAL:
            raise PendingBuildLimitError("global pending-build limit reached")
        if _pending_by_subscriber[subscriber_id] >= _MAX_PENDING_PER_SUBSCRIBER:
            raise PendingBuildLimitError("per-subscriber pending-build limit reached")
        _pending_total += 1
        _pending_by_subscriber[subscriber_id] += 1


def _release_slot(subscriber_id: str) -> None:
    global _pending_total
    with _pending_lock:
        _pending_total = max(0, _pending_total - 1)
        remaining = _pending_by_subscriber.get(subscriber_id, 0) - 1
        if remaining > 0:
            _pending_by_subscriber[subscriber_id] = remaining
        else:
            _pending_by_subscriber.pop(subscriber_id, None)


def submit_build(build_id: str, subscriber_id: str) -> None:
    _reserve_slot(subscriber_id)  # raises PendingBuildLimitError when the cap is hit
    try:
        _EXECUTOR.submit(_execute, build_id, subscriber_id)
    except BaseException:
        _release_slot(subscriber_id)
        raise


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _evict_build_artifacts(build: Build) -> None:
    """Delete a finished build's on-disk artifact dir and mark the row artifact-evicted.

    The DB row is KEPT (build history stays honest) but its artifact paths are nulled and the stage
    is set to "evicted", so GET /builds/{id} reports download_ready=False and the download route
    returns a clear "not ready / gone" instead of a 500 on a dangling path. Idempotent: rmtree is
    best-effort and re-nulling already-null paths is a no-op.
    """
    build_dir = os.path.join(DATA_DIR, build.id)
    shutil.rmtree(build_dir, ignore_errors=True)
    build.zip_path = None
    build.preview_path = None
    build.stage = "evicted"
    build.message = "Artifact evicted (storage cap reached); rebuild to regenerate."


def _evict_finished_builds() -> None:
    """Retention sweep run after each build finishes; bounds the persistent appforge-data volume.

    Candidates are finished (done|error) builds not already evicted. Keep the newest
    _MAX_COMPLETED_BUILDS_PER_SUBSCRIBER per subscriber AND the newest _MAX_COMPLETED_BUILDS_TOTAL
    globally; evict everything else oldest-first by finished_at. Best-effort and fully isolated on its
    own session so a failure here never affects the build it followed.
    """
    db = SessionLocal()
    try:
        rows = (
            db.query(Build)
            .filter(Build.finished_at.isnot(None), Build.stage != "evicted")
            .order_by(Build.finished_at.desc())  # newest first; slice tail = oldest
            .all()
        )
        to_evict: set[str] = set()
        # Global cap: everything past the newest N overall.
        if _MAX_COMPLETED_BUILDS_TOTAL >= 0:
            for row in rows[_MAX_COMPLETED_BUILDS_TOTAL:]:
                to_evict.add(row.id)
        # Per-subscriber cap: within each subscriber, everything past the newest N.
        if _MAX_COMPLETED_BUILDS_PER_SUBSCRIBER >= 0:
            seen: dict[str, int] = defaultdict(int)
            for row in rows:  # already newest-first
                seen[row.subscriber_id] += 1
                if seen[row.subscriber_id] > _MAX_COMPLETED_BUILDS_PER_SUBSCRIBER:
                    to_evict.add(row.id)
        if not to_evict:
            return
        for row in rows:
            if row.id in to_evict:
                _evict_build_artifacts(row)
        db.commit()
    except Exception:  # noqa: BLE001 — retention is best-effort; never break the build path
        try:
            db.rollback()
        except Exception:
            pass
    finally:
        db.close()


def _execute(build_id: str, subscriber_id: str) -> None:
    db = SessionLocal()
    try:
        build = db.get(Build, build_id)
        if build is None:
            return
        build.status, build.stage, build.progress, build.message = "running", "starting", 1, "Starting…"
        db.commit()

        def progress(stage: str, pct: int, msg: str) -> None:
            row = db.get(Build, build_id)
            if row is not None:
                row.stage, row.progress, row.message = stage, pct, msg
                db.commit()

        result = run_build(
            prompt=build.prompt,
            out_dir=os.path.join(DATA_DIR, build_id, "app"),
            build_id=build_id,
            progress=progress,
        )

        build = db.get(Build, build_id)
        build.app_name = result.app_name
        build.spec = result.spec
        build.plan_source = result.plan_source
        build.baas = result.baas
        build.codegen_engine = result.codegen_engine
        build.steps = result.steps
        build.zip_path = result.zip_path
        build.preview_path = result.preview_path
        build.public_url = result.public_url
        build.status, build.stage, build.progress = "done", "done", 100
        build.message = f"Built {result.app_name}"
        build.finished_at = _now()
        db.commit()

    except Exception as exc:  # noqa: BLE001 — never leave a build hung
        try:
            # A failing commit above leaves the session in a needs-rollback state; without this
            # rollback the recovery db.get()/commit() would raise PendingRollbackError (swallowed
            # below), stranding the build at its old status instead of marking it 'error'.
            db.rollback()
            row = db.get(Build, build_id)
            if row is not None:
                row.status, row.stage, row.progress = "error", "error", 100
                row.message = f"Build failed: {exc}"
                row.finished_at = _now()
                db.commit()
        except Exception:
            pass
    finally:
        _release_slot(subscriber_id)
        db.close()
        # Retention sweep AFTER the row/session is closed: bound the persistent appforge-data volume
        # by evicting old finished-build artifacts beyond the per-subscriber/global cap. Best-effort.
        _evict_finished_builds()
