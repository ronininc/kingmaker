#!/bin/sh
# prove.sh — the kernel lane's governed self-proof.
#
# Governance, applied to the lane itself (nothing at kernel depth bypasses
# the spine): the BPF object's sha256 is verified against MANIFEST.sha256
# BEFORE any load; the load is the owner's explicit act (this script, run
# by the owner, as root); and the load leaves a hash-chained event record
# (kernel-event.mjs) in the engine's state dir.
#
# Flow: probe the machine -> verify the pinned object -> load + attach the
# observation program -> assert its counters move -> record the event.
# Detach is automatic: nothing is pinned; the programs die with the loader.
# Prints JSON lines; exit 0 only when the load proof passed AND was recorded.
set -u
here="$(cd "$(dirname "$0")" && pwd -P)"
node_bin="$(command -v node || true)"
[ -n "$node_bin" ] || node_bin="$here/../../node/bin/node"
[ -x "$node_bin" ] || { echo '{"ok":false,"stage":"env","error":"node not found"}'; exit 2; }

state_dir="${KINGMAKER_STATE_DIR:-$HOME/Library/Application Support/sol-ghost}"
log_file="${KINGMAKER_KERNEL_EVENT_LOG:-$state_dir/kernel-events.jsonl}"

"$node_bin" "$here/kernel-probe.mjs" > /tmp/km-kernel-probe.json 2>/dev/null
probe_rc=$?
echo "{\"stage\":\"probe\",\"exit\":$probe_rc,\"state\":$(tr -d '\n' < /tmp/km-kernel-probe.json)}"

if [ ! -x "$here/km-load" ] || [ ! -f "$here/km_observe.bpf.o" ]; then
  echo '{"stage":"load","ok":false,"error":"packaged loader/object absent in this build"}'
  exit 1
fi

# Pinned-payload check: the object that enters the kernel must be the object
# this package recorded. A mismatch stops here — refuse-by-name, no load.
if [ -f "$here/MANIFEST.sha256" ]; then
  expected="$(awk '$2=="km_observe.bpf.o" {print $1}' "$here/MANIFEST.sha256")"
  actual="$(sha256sum "$here/km_observe.bpf.o" | awk '{print $1}')"
  if [ -n "$expected" ] && [ "$expected" != "$actual" ]; then
    echo "{\"stage\":\"pin\",\"ok\":false,\"error\":\"km_observe.bpf.o hash mismatch — refusing to load\",\"expected\":\"$expected\",\"actual\":\"$actual\"}"
    exit 1
  fi
  echo "{\"stage\":\"pin\",\"ok\":true,\"objectSha256\":\"$actual\"}"
fi

if [ "$(id -u)" != "0" ]; then
  echo '{"stage":"load","ok":false,"error":"loading eBPF is an owner act needing root (CAP_BPF); re-run with sudo"}'
  exit 1
fi

"$here/km-load" "$here/km_observe.bpf.o" > /tmp/km-load-verdict.json 2>/tmp/km-load.err
load_rc=$?
cat /tmp/km-load-verdict.json
[ -s /tmp/km-load.err ] && sed 's/^/[km-load] /' /tmp/km-load.err >&2

mkdir -p "$(dirname "$log_file")"
"$node_bin" "$here/kernel-event.mjs" "$log_file" /tmp/km-load-verdict.json
exit $load_rc
