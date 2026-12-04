#!/usr/bin/env node
// ── Assistant black-box integrity monitor ─────────────────────────────────────────────────────
// Boundary 1, "your case" (operator-set): state-check the coding assistant (Claude Code) and
// tell the operator if anything unanticipated ever changes about it between sessions.
//
// HONEST SCOPE — read this before trusting it:
//   • This CANNOT see inside the model's weights. The model is served over Anthropic's API; a
//     server-side weight swap that kept the reported model id the same is INVISIBLE to any code
//     the assistant can run. That trust boundary belongs to Anthropic's infrastructure.
//   • What it CAN do is pin the OBSERVABLE session surface — reported model id, knowledge cutoff,
//     the tool/MCP roster, and the runtime facts — lock it as a baseline, and flag any later
//     change. It is an outside-the-box appliance check, not an inside-the-box scan.
//   • Paired with CANARY.md (fixed known-answer probes), it gives a second, behavioral signal:
//     if the answers to unchanging questions drift, that is the only external tell of a
//     substituted or degraded model. Weak, but real — and it is stated as weak, not sold as proof.
//
// Usage:
//   node attest.mjs <attestation.json>      compare a session attestation to the locked baseline
//                                           (locks the baseline on first run); exit 2 on DRIFT
//   node attest.mjs --show                  print the current locked baseline
//   node attest.mjs --relock <file>         explicitly replace the baseline (operator-acknowledged)
//
// An attestation.json is written each session with the assistant's observable facts, e.g.:
//   { "modelId": "claude-opus-4-8", "knowledgeCutoff": "2026-01",
//     "runtime": { "platform": "darwin" }, "toolset": ["Bash","Read",...],
//     "mcpServers": ["claude-in-chrome",...], "notes": "routine session" }

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE_PATH = join(HERE, 'baseline.json');
const LOG_PATH = join(HERE, 'attestations.log.jsonl');

function sha12(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

function normalizeList(list) {
  return Array.isArray(list) ? [...new Set(list.map((x) => String(x).trim()).filter(Boolean))].sort() : [];
}

// The SECURITY-RELEVANT subset that defines the assistant's identity surface. capturedAt / notes
// are metadata and deliberately excluded from the fingerprint so routine runs stay stable.
function identityFields(att) {
  const toolset = normalizeList(att.toolset);
  const mcpServers = normalizeList(att.mcpServers);
  return {
    modelId: String(att.modelId ?? 'unknown').trim(),
    knowledgeCutoff: String(att.knowledgeCutoff ?? 'unknown').trim(),
    platform: String(att.runtime?.platform ?? 'unknown').trim(),
    toolset,
    mcpServers,
    toolsetHash: sha12(toolset.join('\x00')),
    mcpHash: sha12(mcpServers.join('\x00')),
  };
}

function fingerprint(id) {
  return sha12([id.modelId, id.knowledgeCutoff, id.platform, id.toolsetHash, id.mcpHash].join(''));
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function logRun(entry) {
  try {
    appendFileSync(LOG_PATH, JSON.stringify(entry) + '\n');
  } catch {
    /* the log is an additive audit trail — never fail the check on a log-write error */
  }
}

function lockBaseline(att, reason) {
  const id = identityFields(att);
  const baseline = { lockedAt: new Date().toISOString(), reason, fingerprint: fingerprint(id), identity: id };
  writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + '\n');
  return baseline;
}

function diffLists(oldList, newList) {
  const before = new Set(oldList);
  const after = new Set(newList);
  return {
    added: newList.filter((x) => !before.has(x)),
    removed: oldList.filter((x) => !after.has(x)),
  };
}

function report(baseline, att) {
  const cur = identityFields(att);
  const curFp = fingerprint(cur);
  if (curFp === baseline.fingerprint) {
    console.log(`VERIFIED  assistant identity surface matches the baseline locked ${baseline.lockedAt}`);
    console.log(`          model=${cur.modelId} cutoff=${cur.knowledgeCutoff} platform=${cur.platform} tools=${cur.toolset.length} mcp=${cur.mcpServers.length}`);
    logRun({ at: new Date().toISOString(), result: 'VERIFIED', fingerprint: curFp });
    return 0;
  }

  const base = baseline.identity;
  const lines = ['DRIFT     the assistant’s observable surface changed since the baseline was locked:'];
  if (cur.modelId !== base.modelId) lines.push(`  • modelId:        ${base.modelId}  →  ${cur.modelId}`);
  if (cur.knowledgeCutoff !== base.knowledgeCutoff) lines.push(`  • knowledgeCutoff: ${base.knowledgeCutoff}  →  ${cur.knowledgeCutoff}`);
  if (cur.platform !== base.platform) lines.push(`  • platform:       ${base.platform}  →  ${cur.platform}`);
  if (cur.toolsetHash !== base.toolsetHash) {
    const d = diffLists(base.toolset, cur.toolset);
    lines.push(`  • toolset changed: +[${d.added.join(', ') || '—'}]  -[${d.removed.join(', ') || '—'}]`);
  }
  if (cur.mcpHash !== base.mcpHash) {
    const d = diffLists(base.mcpServers, cur.mcpServers);
    lines.push(`  • mcpServers changed: +[${d.added.join(', ') || '—'}]  -[${d.removed.join(', ') || '—'}]`);
  }
  lines.push('');
  lines.push('  A change here is not proof of compromise — a model upgrade or a newly-connected MCP');
  lines.push('  server looks identical to tampering from the outside. It is a prompt to CONFIRM the');
  lines.push('  change was expected. If it was, re-lock:  node attest.mjs --relock <this-attestation>');
  console.log(lines.join('\n'));
  logRun({ at: new Date().toISOString(), result: 'DRIFT', from: baseline.fingerprint, to: curFp });
  return 2;
}

function main() {
  const [arg, file] = process.argv.slice(2);

  if (arg === '--show') {
    if (!existsSync(BASELINE_PATH)) { console.log('No baseline is locked yet. Run: node attest.mjs <attestation.json>'); return 1; }
    console.log(readFileSync(BASELINE_PATH, 'utf8'));
    return 0;
  }

  if (arg === '--relock') {
    if (!file) { console.error('Usage: node attest.mjs --relock <attestation.json>'); return 1; }
    const baseline = lockBaseline(readJson(resolve(file)), 'operator-relock');
    console.log(`RELOCKED  baseline replaced (operator-acknowledged). fingerprint=${baseline.fingerprint}`);
    logRun({ at: new Date().toISOString(), result: 'RELOCK', fingerprint: baseline.fingerprint });
    return 0;
  }

  if (!arg) {
    console.error('Usage: node attest.mjs <attestation.json> | --show | --relock <file>');
    return 1;
  }

  const att = readJson(resolve(arg));
  if (!existsSync(BASELINE_PATH)) {
    const baseline = lockBaseline(att, 'first-run-tofu');
    console.log(`LOCKED    first trust-on-first-use baseline recorded. fingerprint=${baseline.fingerprint}`);
    console.log(`          model=${baseline.identity.modelId} cutoff=${baseline.identity.knowledgeCutoff} tools=${baseline.identity.toolset.length} mcp=${baseline.identity.mcpServers.length}`);
    console.log('          Honest limit: this attests CHANGE from here on; it cannot certify the assistant was untampered before first lock.');
    logRun({ at: new Date().toISOString(), result: 'LOCKED', fingerprint: baseline.fingerprint });
    return 0;
  }

  return report(readJson(BASELINE_PATH), att);
}

process.exit(main());
