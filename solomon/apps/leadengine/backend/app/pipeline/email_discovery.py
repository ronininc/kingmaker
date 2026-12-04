"""Stage 2 — email discovery.

Sources, cheapest first:
  * Generic business inboxes (info@, sales@ …) derived from the domain — always available, verified by MX
    in stage 3. These are legitimate published business addresses, not guesses at a person.
  * theHarvester + Photon against the domain — run only if the CLIs are installed (see Dockerfile).
Found addresses are UNVERIFIED here; stage 3 (email_verify) is what proves deliverability.
"""
from __future__ import annotations

import ipaddress
import re
import shutil
import socket
import subprocess

from ..net_guard import _is_non_public, safe_bare_domain
from .provenance import LeadRecord

_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
_ROLE_LOCALPARTS = ("info", "contact", "sales", "hello", "office")


def _role_addresses(domain: str) -> list[str]:
    return [f"{lp}@{domain}" for lp in _ROLE_LOCALPARTS]


def _pinned_public_ip(host: str) -> str | None:
    """Resolve *host* once and return a single verified-public IP to pin a subprocess to.

    ``safe_bare_domain`` validates the host in *this* process, but Photon then spawns its own
    process and re-resolves the same hostname before connecting — a DNS rebind landing between the
    preflight and Photon's own lookup can point the crawl at a loopback/private service, and
    ``guard_dns_egress`` (which only patches in-process ``socket.getaddrinfo``) cannot reach the
    subprocess. Handing Photon the literal IP removes that second resolution: the subprocess connects
    to exactly the address validated here, closing the rebind window.

    Fails closed — returns ``None`` if the host does not resolve or ANY resolved address is
    non-public. (Pinning to an IP crawls the default vhost rather than the name-based one; that is
    an accepted trade for eliminating the subprocess re-resolution.)
    """
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        return None
    pinned: str | None = None
    for info in infos:
        ip = info[4][0].split("%")[0]
        try:
            addr = ipaddress.ip_address(ip)
        except ValueError:
            return None
        if _is_non_public(addr):
            return None
        if pinned is None:
            pinned = ip
    return pinned


def _run_cli(cmd: list[str], timeout: int = 90) -> str:
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
        return f"{out.stdout}\n{out.stderr}"
    except (subprocess.SubprocessError, OSError):
        return ""


def _add_email(rec: LeadRecord, addr: str, source: str, url: str = "", observed: bool = True) -> None:
    addr = addr.strip().lower()
    if not addr or addr.split("@")[-1] != rec.domain:
        return
    was_new = addr not in rec.emails
    if was_new:
        rec.emails.append(addr)
        rec.stamp("emails", source, url)
    if observed:
        # A real source saw this address — promote it out of the synthesized/pattern set.
        if addr in rec.pattern_emails:
            rec.pattern_emails.remove(addr)
    elif was_new and addr not in rec.pattern_emails:
        # Synthesized from the domain; unverified until a source observes it.
        rec.pattern_emails.append(addr)


def discover_emails(rec: LeadRecord) -> None:
    if not rec.domain:
        rec.note(f"{rec.business_name}: no domain — email discovery limited to none")
        rec.add_flag("no_domain")
        return

    for addr in _role_addresses(rec.domain):
        # Synthesized, not observed — rides along as a candidate inbox but stays UNVERIFIED.
        _add_email(rec, addr, "role-pattern (generic business inbox)", f"http://{rec.domain}", observed=False)

    # SSRF guard: only point external recon tools at a host that resolves to public IPs.
    if not safe_bare_domain(rec.domain):
        rec.note(f"{rec.domain}: not a public host — skipped external recon (SSRF guard)")
        return

    if shutil.which("theHarvester"):
        blob = _run_cli(["theHarvester", "-d", rec.domain, "-b", "duckduckgo,bing,crtsh", "-l", "50"])
        for match in set(_EMAIL_RE.findall(blob)):
            _add_email(rec, match, "theHarvester", f"http://{rec.domain}")
    else:
        rec.note("theHarvester not installed — pattern-only email discovery for this run")

    if shutil.which("photon"):
        # Pin to the verified public IP so the Photon subprocess cannot re-resolve the hostname to a
        # private/loopback target after the preflight passed (DNS-rebind guard for the subprocess).
        pinned_ip = _pinned_public_ip(rec.domain)
        if pinned_ip is None:
            rec.note(f"{rec.domain}: no verified-public IP to pin — skipped Photon (DNS-rebind guard)")
        else:
            target = f"[{pinned_ip}]" if ":" in pinned_ip else pinned_ip
            blob = _run_cli(["photon", "-u", f"http://{target}/", "-l", "2", "--only-urls"])
            for match in set(_EMAIL_RE.findall(blob)):
                _add_email(rec, match, "Photon", f"http://{rec.domain}")
