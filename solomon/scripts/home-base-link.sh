#!/usr/bin/env bash
# Bring up the link your other devices use to reach this home base.
#   PRIVATE (default, whenever configured): Tailscale — `tailscale serve` publishes Solomon ONLY on your
#            private tailnet, with a real HTTPS name. Nothing is exposed to the public internet.
#   CLOUDFLARE (fallback, when the private network is not configured): a Cloudflare Tunnel, run from a
#            token you created in the Cloudflare dashboard. Put Cloudflare Access in front of the hostname.
# The link only carries traffic. Trust comes from pairing each device in Settings → Home base & devices.
# Never exposes Solomon on 0.0.0.0 and never opens a router port.
set -euo pipefail

PORT="${PORT:-3001}"
TARGET="http://127.0.0.1:${PORT}"

private_ready() {
  command -v tailscale >/dev/null 2>&1 || return 1
  tailscale status --json 2>/dev/null | grep -q '"BackendState": *"Running"'
}

if private_ready; then
  echo "Private network (Tailscale) is up — publishing Solomon on your tailnet only…"
  tailscale serve --bg "$TARGET"
  echo
  tailscale serve status
  echo
  echo "Done. Open the https://….ts.net address above from any device signed in to your tailnet,"
  echo "then pair it: Settings → Home base & devices → Pair a device (on this machine)."
  exit 0
fi

if command -v cloudflared >/dev/null 2>&1 && [ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]; then
  echo "Private network is not configured — using the Cloudflare Tunnel fallback."
  if [ -z "${SOLOMON_CF_TUNNEL_HOSTNAME:-}" ]; then
    echo "Set SOLOMON_CF_TUNNEL_HOSTNAME in server/.env to the tunnel's public hostname so Solomon can show it." >&2
  fi
  echo "Make sure a Cloudflare Access policy protects that hostname (Zero Trust → Access → Applications)."
  # The tunnel's ingress must point at ${TARGET} (configured on the tunnel in the Cloudflare dashboard).
  exec cloudflared tunnel --no-autoupdate run --token "$CLOUDFLARE_TUNNEL_TOKEN"
fi

cat <<'EOF'
No remote link is configured, so this home base is only usable at the desk.

Recommended — private network (nothing public):
  1. Install Tailscale on this machine and sign in:   https://tailscale.com/download
  2. Install Tailscale on your phone/laptop with the same account.
  3. Run this script again.

Fallback — Cloudflare Tunnel:
  1. Install cloudflared, create a tunnel in the Cloudflare dashboard pointing at http://127.0.0.1:3001,
     and protect its hostname with Cloudflare Access.
  2. Run:  CLOUDFLARE_TUNNEL_TOKEN=<token> scripts/home-base-link.sh
     and set SOLOMON_CF_TUNNEL_HOSTNAME=<hostname> in server/.env.
EOF
exit 1
