"""SSRF guard for enrichment egress.

Before we point an OSINT tool (theHarvester / Photon / yt-dlp) at an OSM-derived host, verify it
resolves only to public IPs — never loopback/private/link-local/reserved. This is resolve-then-check;
a determined DNS-rebind still has a TOCTOU window, but it blocks the obvious internal-network pivots.
"""
from __future__ import annotations

import contextlib
import ipaddress
import socket
import threading
from collections import Counter
from urllib.parse import urlparse


class UnsafeHostError(RuntimeError):
    """Raised when a host resolves to a non-public address during guarded egress."""


def _is_non_public(addr: ipaddress._BaseAddress) -> bool:
    return bool(addr.is_private or addr.is_loopback or addr.is_link_local
                or addr.is_reserved or addr.is_multicast or addr.is_unspecified)


def is_public_host(host: str) -> bool:
    if not host:
        return False
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        return False
    for info in infos:
        ip = info[4][0].split("%")[0]
        try:
            addr = ipaddress.ip_address(ip)
        except ValueError:
            return False
        if _is_non_public(addr):
            return False
    return True


# Reference-counted, lock-guarded install of the resolve-time DNS check. The runner has TWO worker
# threads, so two lead runs can be inside guard_dns_egress() at once. The previous version captured the
# CURRENT socket.getaddrinfo per call and restored it on exit, so with overlap one run could capture the
# other's wrapper, then restoring on exit either unguarded the resolver while the other run was still active
# or left a stale wrapper installed forever. Here the guard is installed exactly ONCE (by the first entrant)
# and removed only when the LAST guard exits, all under a lock, and the wrapper closes over the true original
# resolver — so concurrent runs share one guarded resolver and neither can corrupt the global.
#
# SCOPED TO THE MEDIA HOST(S). Installing the wrapper replaces socket.getaddrinfo for the WHOLE process, but
# the check now applies ONLY to the hosts a media fetch explicitly guards (a ref-counted set). Every other
# resolution — the private Postgres host, the Compose nominatim geocoder, any legitimate private service a
# concurrent worker or API request uses — passes straight through. Before, the guard public-only-checked
# EVERY host while any yt-dlp fetch was active, so it failed unrelated private-service resolutions and broke
# concurrent paid runs / requests.
_guard_lock = threading.Lock()
_guard_depth = 0
_guarded_hosts: "Counter[str]" = Counter()
_original_getaddrinfo = None


def _normalize_host(host) -> str:
    return str(host).strip().lower().rstrip(".") if host else ""


def _guarded_getaddrinfo(host, *args, **kwargs):
    infos = _original_getaddrinfo(host, *args, **kwargs)
    # Only the explicitly-guarded media host(s) are re-validated; anything else passes through so a private
    # DB/geocoder/service resolution in the same process is never collateral-damaged by an active fetch.
    if _normalize_host(host) not in _guarded_hosts:
        return infos
    for info in infos:
        ip = info[4][0].split("%")[0]
        try:
            addr = ipaddress.ip_address(ip)
        except ValueError as exc:
            raise UnsafeHostError(f"{host!r} resolved to unparseable address {ip!r}") from exc
        if _is_non_public(addr):
            raise UnsafeHostError(f"{host!r} resolved to non-public {ip} — blocked (DNS-rebind guard)")
    return infos


@contextlib.contextmanager
def guard_dns_egress(*hosts):
    """Close the DNS-rebind TOCTOU window for a specific media fetch, WITHOUT touching other hosts.

    ``is_public_host`` validates a media host once, then a tool (yt-dlp) re-resolves the same hostname
    and connects — a rebind can point that second resolution at a loopback/private address after the
    check passed. Inside this context every ``socket.getaddrinfo`` for one of ``hosts`` is re-validated at
    resolve time and fails closed (``UnsafeHostError``) the instant it yields a non-public address, so the
    tool can never connect to an internal host. Resolutions of ANY OTHER host pass through unchanged.

    Pass the host(s) the fetch will contact (e.g. ``urlparse(channel).hostname``). Calling with no host is
    a no-op guard (nothing is enforced) — the check is deliberately opt-in per host so it can never block a
    concurrent worker's legitimate private-service (Postgres/nominatim) resolution.

    Thread-safe: the wrapper is reference-counted under ``_guard_lock`` and installed exactly once for the
    lifetime of any active guard, and the guarded-host set is itself ref-counted, so the runner's two
    concurrent worker threads share the single guarded resolver and each removes only its own hosts on exit.

    Only in-process resolutions are covered — subprocess CLIs (theHarvester/Photon) resolve in
    their own process and need a network-level egress policy instead (see net_guard docstring).
    """
    guarded = [h for h in (_normalize_host(x) for x in hosts) if h]
    global _guard_depth, _original_getaddrinfo
    with _guard_lock:
        if _guard_depth == 0:
            _original_getaddrinfo = socket.getaddrinfo
            socket.getaddrinfo = _guarded_getaddrinfo
        _guard_depth += 1
        for h in guarded:
            _guarded_hosts[h] += 1
    try:
        yield
    finally:
        with _guard_lock:
            for h in guarded:
                _guarded_hosts[h] -= 1
                if _guarded_hosts[h] <= 0:
                    del _guarded_hosts[h]
            _guard_depth -= 1
            if _guard_depth == 0:
                socket.getaddrinfo = _original_getaddrinfo
                _original_getaddrinfo = None
                _guarded_hosts.clear()


def safe_bare_domain(domain: str) -> bool:
    host = (domain or "").strip().lower()
    if not host or "/" in host or " " in host or ":" in host:
        return False
    return is_public_host(host)


def safe_http_url(url: str) -> bool:
    parsed = urlparse(url or "")
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return False
    return is_public_host(parsed.hostname)
