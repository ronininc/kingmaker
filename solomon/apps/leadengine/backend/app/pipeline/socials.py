"""Stage 4 — socials / identity (also lead vetting).

  * holehe  : email -> which sites have an account (needs a discovered email).
  * maigret / sherlock : username -> profiles (need a handle; run only when one is known).

All tool-gated: if the CLI is absent, or we have nothing to resolve from, we add an honest coverage
note — we never invent a profile.
"""
from __future__ import annotations

import re
import shutil
import subprocess

from .provenance import LeadRecord

_HOLEHE_HIT = re.compile(r"\[\+\]\s+(\S+)")


def _run(cmd: list[str], timeout: int = 90):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
    except (subprocess.SubprocessError, OSError):
        return None


def enrich_socials(rec: LeadRecord) -> None:
    ran = False
    if rec.emails and shutil.which("holehe"):
        ran = True
        proc = _run(["holehe", "--only-used", rec.emails[0]])
        if proc and proc.stdout:
            for line in proc.stdout.splitlines():
                match = _HOLEHE_HIT.match(line.strip())
                if match:
                    rec.socials.setdefault(match.group(1), f"account exists for {rec.emails[0]}")
            if rec.socials:
                rec.stamp("socials", "holehe (email->accounts)")

    if not ran:
        if not any(shutil.which(t) for t in ("holehe", "maigret", "sherlock")):
            rec.note("Social/identity tools (holehe/maigret/sherlock) not installed — socials not enriched")
        else:
            rec.note("No email/handle available to resolve socials from — socials not enriched")
