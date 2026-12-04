"""Hermetic Photon DNS-rebind / IP-pin test — no network, no real subprocess.

The Photon crawler spawns its own process and re-resolves the OSM-supplied hostname before
connecting, so the in-process ``safe_bare_domain`` preflight (and ``guard_dns_egress``, which only
patches this process's resolver) cannot constrain where the subprocess connects. A DNS rebind landing
between the preflight and Photon's own lookup could point the crawl at a loopback/private service.

The fix resolves the host once in ``_pinned_public_ip`` and hands Photon the literal *validated public
IP* — the subprocess has no hostname left to re-resolve. These tests prove:
  1. a host whose second resolution rebinds to loopback is refused (Photon never spawned), and
  2. a public host causes Photon to be invoked against the PINNED IP, not the rebindable hostname.

Run:  cd apps/leadengine/backend && pytest -q tests/test_photon_dns_pin.py
"""
from __future__ import annotations

import socket

from app.pipeline import email_discovery
from app.pipeline.provenance import LeadRecord


def _addrinfo(ip: str):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 0))]


def _only_photon(name):
    # theHarvester absent so the test isolates the Photon branch.
    return "/usr/bin/photon" if name == "photon" else None


def test_photon_skipped_when_second_resolution_rebinds_to_loopback(monkeypatch):
    calls = {"n": 0}

    def rebinding_getaddrinfo(host, *args, **kwargs):
        calls["n"] += 1
        # 1st call: safe_bare_domain preflight -> PUBLIC (passes). 2nd: the pin resolution -> loopback.
        return _addrinfo("93.184.216.34" if calls["n"] == 1 else "127.0.0.1")

    monkeypatch.setattr(email_discovery.socket, "getaddrinfo", rebinding_getaddrinfo)
    monkeypatch.setattr(email_discovery.shutil, "which", _only_photon)

    ran = {"photon": False}

    def fake_run(cmd, *args, **kwargs):
        if cmd and cmd[0] == "photon":
            ran["photon"] = True
        raise AssertionError("Photon must not be spawned against a rebinding host")

    monkeypatch.setattr(email_discovery.subprocess, "run", fake_run)

    rec = LeadRecord(business_name="Rebind Co", domain="rebind.example.com")
    email_discovery.discover_emails(rec)

    # The rebound (loopback) resolution is caught by the pin: Photon is never launched.
    assert ran["photon"] is False
    assert any("DNS-rebind guard" in n for n in rec.coverage_notes)


def test_photon_invoked_against_pinned_public_ip(monkeypatch):
    monkeypatch.setattr(
        email_discovery.socket, "getaddrinfo",
        lambda *a, **k: _addrinfo("93.184.216.34"),
    )
    monkeypatch.setattr(email_discovery.shutil, "which", _only_photon)

    captured = {"cmd": None}

    class _Completed:
        stdout = "found owner@rebind.example.com on the site"
        stderr = ""

    def fake_run(cmd, *args, **kwargs):
        captured["cmd"] = cmd
        return _Completed()

    monkeypatch.setattr(email_discovery.subprocess, "run", fake_run)

    rec = LeadRecord(business_name="Public Co", domain="rebind.example.com")
    email_discovery.discover_emails(rec)

    assert captured["cmd"] is not None, "Photon should run for a verified-public host"
    url = captured["cmd"][captured["cmd"].index("-u") + 1]
    # Photon is pointed at the pinned public IP, with NO hostname left for it to re-resolve.
    assert url == "http://93.184.216.34/", url
    assert "rebind.example.com" not in url
    # The harvested address is still recorded (provenance keeps the human-readable domain URL).
    assert "owner@rebind.example.com" in rec.emails
