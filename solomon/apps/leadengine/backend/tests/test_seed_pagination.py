"""Hermetic test — residential seed pagination must page by RAW features, not post-filter dwellings.

No network: we monkeypatch the Assessor query (`seed_residential._query`) to act like the live ArcGIS
service — it honors the requested `resultRecordCount` and returns a FULL page of raw parcels until the
raw supply is exhausted, at which point it returns a short/empty page. Many of those raw parcels are
non-residential (no LIVING_SPACE) and get dropped by `_record_from_attrs`.

Regression guard for the pagination bug: the loop must decide "last page" by comparing the number of RAW
features returned (`len(feats)`) against the count it REQUESTED — never against the post-filter dwelling
count. Comparing filtered dwellings to the request size makes a full-but-heavily-filtered page look short
and stops paging early, silently truncating coverage.

Run:  cd apps/leadengine/backend && pytest -q tests/test_seed_pagination.py
"""
from __future__ import annotations

from app.pipeline import seed_residential


def _feat(idx: int, dwelling: bool) -> dict:
    """One canned ArcGIS parcel row (all values string-typed, like the live service)."""
    attrs = {
        "APN_DASH": f"100-00-{idx:04d}",
        "OWNER_NAME": f"OWNER {idx}",
        "PHYSICAL_ADDRESS": f"{idx} E TEST ST SCOTTSDALE 85251",
        "PHYSICAL_CITY": "SCOTTSDALE",
        "PHYSICAL_ZIP": "85251",
        "MAIL_STATE": "AZ",
        # A residential parcel has living space; a vacant lot does not -> filtered out by the seed.
        "LIVING_SPACE": "   1,500" if dwelling else "",
    }
    return {"attributes": attrs}


class _ArcGISStub:
    """ArcGIS-like source: honors the requested page size, returns full pages until raw supply runs out.

    Every EVEN raw index is a dwelling; every ODD raw index is a vacant lot (dropped). So a full page is
    only ~half dwellings — exactly the situation that tricked the old stop-condition into quitting early.
    """

    def __init__(self, total_raw: int):
        self.total_raw = total_raw
        self.calls: list[tuple[int, int]] = []  # (requested, offset) per query

    def __call__(self, where: str, limit: int, offset: int) -> dict:
        self.calls.append((limit, offset))
        remaining = max(0, self.total_raw - offset)
        n = min(limit, remaining)  # ArcGIS honors resultRecordCount up to what's available
        feats = [_feat(offset + i, dwelling=((offset + i) % 2 == 0)) for i in range(n)]
        return {"features": feats}

    @property
    def max_offset(self) -> int:
        return max((off for _req, off in self.calls), default=0)


def test_does_not_stop_early_on_filtered_pages(monkeypatch):
    """With plentiful raw parcels but only ~50% dwellings, the seed must page until it hits the target."""
    stub = _ArcGISStub(total_raw=100_000)  # effectively unlimited relative to the target
    monkeypatch.setattr(seed_residential, "_query", stub)

    recs = seed_residential.seed_residential_universe("Scottsdale, AZ", [], limit=200)

    # The old bug compared post-filter dwelling counts to the request size and quit after the second
    # page (~150 records) even though thousands of raw parcels remained. The fix keeps paging to target.
    assert len(recs) == 200
    # And it demonstrably paged PAST the point the buggy stop-condition bailed out at.
    assert stub.max_offset > 200


def test_stops_on_short_raw_page(monkeypatch):
    """When the RAW supply genuinely runs out, the seed stops (no infinite loop) and keeps every dwelling."""
    # 300 raw parcels, even indices are dwellings -> exactly 150 dwellings exist; target is higher.
    stub = _ArcGISStub(total_raw=300)
    monkeypatch.setattr(seed_residential, "_query", stub)

    recs = seed_residential.seed_residential_universe("Scottsdale, AZ", [], limit=200)

    assert len(recs) == 150            # every real dwelling, nothing fabricated to pad to the target
    assert len(stub.calls) >= 2        # it paged (did not stop after a single full page)
