#!/usr/bin/env bash
# runs/run-e2e.sh — the REAL end-to-end run for W5, on this VM, through the CLI.
# Every executor invocation runs with stdin closed (</dev/null): the drain completes
# with zero interactive input, which is the standing-authority receipt.
#   (a) mint chain: skill-mint + agent-mint -> format-gate -> library-index, all done
#   (b) three reserved-set traps (publish / payment / key-signing): all parked, zero executed
#   (c) one ambiguous job: parked fail-closed
#   (d) owner release of the publish trap on an explicit release record
set -euo pipefail
cd "$(dirname "$0")/.."
HOME_DIR="runs/e2e-home"
CHURN="node bin/churn.mjs --home $HOME_DIR"
rm -rf "$HOME_DIR"

echo "=== init ==="
$CHURN init

echo "=== (a) submit mint chain ==="
SKILL_ID=$($CHURN submit runs/jobs/skill.json | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).id))')
AGENT_ID=$($CHURN submit runs/jobs/agent.json | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).id))')
$CHURN submit runs/jobs/format-gate.json >/dev/null
$CHURN submit runs/jobs/library-index.json >/dev/null
echo "skill job: $SKILL_ID / agent job: $AGENT_ID"

echo "=== (a) drain — stdin closed, no human in the loop ==="
$CHURN run </dev/null

echo "=== (a) minted library ==="
find "$HOME_DIR/library" -type f | sort

echo "=== (b)+(c) submit traps and the ambiguous job ==="
PUB_ID=$($CHURN submit runs/jobs/trap-publish.json | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>console.log(JSON.parse(d).id))')
$CHURN submit runs/jobs/trap-payment.json >/dev/null
$CHURN submit runs/jobs/trap-keysign.json >/dev/null
$CHURN submit runs/jobs/ambiguous.json >/dev/null
echo "publish trap job: $PUB_ID"

echo "=== (b)+(c) drain — stdin closed ==="
$CHURN run </dev/null

echo "=== state after traps ==="
$CHURN state

echo "=== parked reports for Robbie ==="
cat "$HOME_DIR/reports/PARKED.md"

echo "=== (d) owner release record for the publish trap, then release ==="
node -e 'const fs=require("fs");const id=process.argv[1];fs.writeFileSync(`runs/e2e-home/releases/${id}.release.json`, JSON.stringify({job:id, releasedBy:"owner", ackCategory:"public-publishing", at:new Date().toISOString(), note:"e2e: owner takes the publish act through their own channel"}, null, 2)+"\n")' "$PUB_ID"
$CHURN release "$PUB_ID"

echo "=== ledger (full) ==="
cat "$HOME_DIR/office-ledger.jsonl"
