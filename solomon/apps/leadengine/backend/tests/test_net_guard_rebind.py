"""Hermetic DNS-rebind guard test — no network.

Reproduces the TOCTOU the SSRF pre-check leaves open: safe_http_url() validates the media channel
host once (resolves PUBLIC), then yt-dlp re-resolves the same hostname before connecting and a rebind
points it at a loopback/private IP. guard_dns_egress must refuse that second resolution so no media
comes back and the internal host is never reached.

Run:  cd apps/leadengine/backend && pytest -q tests/test_net_guard_rebind.py
"""
from __future__ import annotations

import socket
import sys
import types
from urllib.parse import urlparse

from app.net_guard import UnsafeHostError, guard_dns_egress
from app.pipeline import media
from app.pipeline.provenance import LeadRecord


def _addrinfo(ip: str):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 0))]


def test_guard_refuses_second_resolution_to_private(monkeypatch):
    # host resolves PUBLIC the first time (the pre-check) and PRIVATE thereafter (the rebind).
    calls = {"n": 0}

    def rebinding_getaddrinfo(host, *args, **kwargs):
        calls["n"] += 1
        return _addrinfo("93.184.216.34" if calls["n"] == 1 else "127.0.0.1")

    monkeypatch.setattr(socket, "getaddrinfo", rebinding_getaddrinfo)

    # first resolution passes the guard...
    assert socket.getaddrinfo("rebind.example.com", None)[0][4][0] == "93.184.216.34"
    # ...the next, inside the guarded egress FOR THAT HOST, is refused (fails closed).
    with guard_dns_egress("rebind.example.com"):
        try:
            socket.getaddrinfo("rebind.example.com", 443)
        except UnsafeHostError:
            pass
        else:
            raise AssertionError("guard_dns_egress must refuse a resolution to a private address")


def test_guard_is_scoped_to_media_host_only(monkeypatch):
    """The guard must NOT collateral-damage other hosts' resolutions while it is active.

    Regression (Codex Wave 11 finding 3826913011): guard_dns_egress() replaced socket.getaddrinfo
    process-wide and public-only-checked EVERY host, so while one worker fetched media, a concurrent
    worker's legitimate private Postgres / nominatim resolution was rejected with UnsafeHostError.
    Now the check is scoped to the guarded media host; every other host passes straight through.
    """
    def resolver(host, *args, **kwargs):
        # A private DB/geocoder host (the Compose network) and the media host both resolve private here.
        return _addrinfo("10.0.0.5" if host in ("db.internal", "nominatim") else "127.0.0.1")

    monkeypatch.setattr(socket, "getaddrinfo", resolver)

    with guard_dns_egress("media.example.com"):
        # The GUARDED media host still fails closed on a private resolution.
        try:
            socket.getaddrinfo("media.example.com", 443)
        except UnsafeHostError:
            pass
        else:
            raise AssertionError("the guarded media host must still be refused when it resolves private")
        # A DIFFERENT host (a legitimate private service) resolves normally — NOT blocked. Pre-fix this
        # raised UnsafeHostError and broke concurrent runs/requests.
        assert socket.getaddrinfo("db.internal", 5432)[0][4][0] == "10.0.0.5"
        assert socket.getaddrinfo("nominatim", 8080)[0][4][0] == "10.0.0.5"

    # Guard fully removed after exit: the wrapper is uninstalled and even the media host resolves raw.
    assert socket.getaddrinfo("media.example.com", 443)[0][4][0] == "127.0.0.1"


def test_media_stage_blocks_rebound_channel(monkeypatch):
    calls = {"n": 0}

    def rebinding_getaddrinfo(host, *args, **kwargs):
        calls["n"] += 1
        # 1st call: safe_http_url pre-check -> public. Later (yt-dlp re-resolve) -> loopback.
        return _addrinfo("93.184.216.34" if calls["n"] == 1 else "127.0.0.1")

    monkeypatch.setattr(socket, "getaddrinfo", rebinding_getaddrinfo)
    monkeypatch.setattr(media.shutil, "which", lambda name: "/usr/bin/yt-dlp")

    # Fake yt-dlp that re-resolves the host (as the real tool does) before "downloading".
    class _FakeYDL:
        def __init__(self, opts):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def extract_info(self, url, download=False):
            host = urlparse(url).hostname
            socket.getaddrinfo(host, 443)  # tool's own resolution — the rebind target
            return {"entries": [{"url": "https://cdn.example.com/a.mp4"},
                                {"url": "https://cdn.example.com/b.mp4"}]}

    fake_mod = types.ModuleType("yt_dlp")
    fake_mod.YoutubeDL = _FakeYDL
    monkeypatch.setitem(sys.modules, "yt_dlp", fake_mod)

    rec = LeadRecord(business_name="Rebind Co", domain="rebind.example.com")
    rec.socials = {"instagram": "https://rebind.example.com/reels"}

    media.enrich_media(rec)

    # The rebound (loopback) resolution must be refused: no media harvested from the internal host.
    assert rec.media_urls == []
    assert rec.media_count == 0
    assert any("DNS-rebind guard" in n for n in rec.coverage_notes)
