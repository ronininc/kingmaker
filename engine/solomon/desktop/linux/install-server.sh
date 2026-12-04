#!/bin/sh
# Turn an installed Solomon package (/opt/Solomon, from the .deb) into an always-on headless service.
#
#   sudo /opt/Solomon/resources/linux/install-server.sh [--profile strix-halo-64gb] [--ollama-dropin]
#                                                       [--owner-email you@example.com] [--no-start]
#
# What it does, and nothing else:
#   1. creates the system user "solomon" (home /var/lib/solomon, no login shell), in groups render + video;
#   2. writes /etc/solomon/solomon.env from the chosen profile, ONLY if that file does not exist yet;
#   3. installs /etc/systemd/system/solomon.service (and, with --ollama-dropin, the Ollama drop-in);
#   4. enables the unit (start at boot) and starts it, unless --no-start; then waits for /api/health.
# It never touches an existing /etc/solomon/solomon.env or the runtime data in /var/lib/solomon.
set -eu

here=$(dirname -- "$(readlink -f -- "$0")")
profile=default
ollama_dropin=0
start=1
owner_email=

while [ $# -gt 0 ]; do
  case "$1" in
    --profile) profile=${2:?--profile needs a name}; shift 2 ;;
    --ollama-dropin) ollama_dropin=1; shift ;;
    --owner-email) owner_email=${2:?--owner-email needs an address}; shift 2 ;;
    --no-start) start=0; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "install-server: unknown option $1" >&2; exit 2 ;;
  esac
done

[ "$(id -u)" = 0 ] || { echo "install-server: run with sudo" >&2; exit 1; }
command -v systemctl >/dev/null 2>&1 || { echo "install-server: systemd is required" >&2; exit 1; }
[ -x "$here/solomon-server" ] || { echo "install-server: $here/solomon-server missing (reinstall the package)" >&2; exit 1; }

case "$profile" in
  default) env_src="$here/solomon.env.example" ;;
  *) env_src="$here/profiles/$profile.env" ;;
esac
[ -f "$env_src" ] || { echo "install-server: no profile '$profile' ($env_src)" >&2; exit 1; }

if [ -n "$owner_email" ]; then
  case "$owner_email" in
    *[\#\"\'\`\\]*|*' '*) echo "install-server: --owner-email must be a plain address" >&2; exit 1 ;;
    *@*.*) ;;
    *) echo "install-server: --owner-email is not an email address" >&2; exit 1 ;;
  esac
fi

# 1. service account
if ! id solomon >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /var/lib/solomon --no-create-home --shell /usr/sbin/nologin solomon
  echo "created system user solomon"
fi
for g in render video; do
  if getent group "$g" >/dev/null 2>&1; then usermod -aG "$g" solomon; fi
done

# 2. settings (never overwritten)
install -d -m 0750 -o root -g solomon /etc/solomon
if [ ! -f /etc/solomon/solomon.env ]; then
  install -m 0640 -o root -g solomon "$env_src" /etc/solomon/solomon.env
  if [ -n "$owner_email" ]; then
    printf '\n# Set by install-server.sh. Read once, at the runtime'"'"'s first start.\nSOLOMON_PRIMARY_OWNER_EMAIL=%s\n' "$owner_email" >> /etc/solomon/solomon.env
  fi
  echo "wrote /etc/solomon/solomon.env (profile: $profile)"
else
  echo "kept existing /etc/solomon/solomon.env"
fi

# 3. units
install -m 0644 "$here/solomon.service" /etc/systemd/system/solomon.service
ln -sf "$here/solomon-server" /usr/local/bin/solomon-server
if [ "$ollama_dropin" = 1 ]; then
  install -d -m 0755 /etc/systemd/system/ollama.service.d
  install -m 0644 "$here/ollama-solomon.conf" /etc/systemd/system/ollama.service.d/solomon.conf
  echo "installed the Ollama drop-in (restart ollama to apply: systemctl restart ollama)"
fi
systemctl daemon-reload

# 4. start at boot, start now, wait for health
systemctl enable solomon.service >/dev/null
echo "solomon.service enabled (starts at boot)"
if [ "$start" = 1 ]; then
  systemctl restart solomon.service
  if systemctl is-active --quiet solomon.service; then
    echo "solomon.service is active (health answered); logs: journalctl -u solomon -f"
  else
    echo "solomon.service did not become active; see: journalctl -u solomon -n 100" >&2
    exit 1
  fi
fi
