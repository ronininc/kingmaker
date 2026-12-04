"""Stage 6 — media vetting (the internal `site-media-fetch` capability; SERVER-ONLY, never a
user-facing downloader).

Pulls a prospect's PUBLIC reels/clips ONLY from a channel we already confirmed (a social/video URL),
never a blind name search — a name-search mismatch would fabricate an activity signal. Count + recency
become an activity/trigger signal; 1-2 clip URLs are stashed as candidate site media. Needs yt-dlp
(+ ffmpeg). Tool-gated and channel-gated: otherwise an honest coverage note.
"""
from __future__ import annotations

import shutil
from urllib.parse import urlparse

from ..net_guard import UnsafeHostError, guard_dns_egress, safe_http_url
from .provenance import LeadRecord


def _confirmed_channel(rec: LeadRecord) -> str | None:
    for url in rec.socials.values():
        if isinstance(url, str) and url.startswith("http"):
            return url
    return None


def enrich_media(rec: LeadRecord) -> None:
    channel = _confirmed_channel(rec)
    if not channel:
        rec.note("No confirmed video channel — activity/media signal not fetched")
        return
    if not safe_http_url(channel):  # SSRF guard
        rec.note("Media channel host is not public — skipped (SSRF guard)")
        return
    if not shutil.which("yt-dlp"):
        rec.note("yt-dlp not installed — media/activity signal skipped")
        return
    try:
        import yt_dlp  # noqa: PLC0415
    except Exception:
        rec.note("yt-dlp module unavailable — media skipped")
        return

    opts = {"quiet": True, "skip_download": True, "extract_flat": True, "playlistend": 5,
            "socket_timeout": 20}
    try:
        # guard_dns_egress re-validates yt-dlp's OWN resolution of THIS channel host: safe_http_url
        # checked it once, but yt-dlp re-resolves before connecting — a DNS rebind to a private/loopback
        # IP is refused here instead of pivoting into the internal network. Scoped to the channel host so
        # a concurrent worker's legitimate private-service (Postgres/nominatim) resolution is untouched.
        channel_host = urlparse(channel).hostname or ""
        with guard_dns_egress(channel_host), yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(channel, download=False)
    except UnsafeHostError:
        rec.note("Media channel re-resolved to a non-public address — blocked (DNS-rebind guard)")
        return
    except Exception:
        rec.note("media fetch failed for confirmed channel")
        return

    entries = info.get("entries") or []
    rec.media_count = len(entries)
    for entry in entries[:2]:
        url = entry.get("url") or entry.get("webpage_url")
        if url:
            rec.media_urls.append(url)
    if rec.media_count:
        rec.stamp("media_urls", "yt-dlp (public channel)", channel)
    # Recency is not reliably available from a flat extract; leave media_recent_days=None (honest).
