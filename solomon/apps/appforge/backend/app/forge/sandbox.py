"""Stage 4 — preview.

For a static generated app the preview IS its index.html, served by the API. For a container-style app
(agent-codegen route) a Docker sandbox would build + run it and expose a port — that path is left for the
agent engines; it is deliberately NOT WebContainers (commercial-license trap for a paid SaaS).
"""
from __future__ import annotations

import os


def static_preview(out_dir: str) -> str | None:
    index = os.path.join(out_dir, "index.html")
    return index if os.path.exists(index) else None
