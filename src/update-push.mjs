// W7 — gated update push: the installed Kingmaker pushes updates of ITSELF
// to its own GitHub repo, through three gates, in order, fail-closed:
//
//   0. OWNER-COPY BINDING (owner-copy.mjs) — the capability is enabled only
//      in the installation bound to the owner's signer pin by the
//      owner-grant import. Any other copy: INERT, refused by name, before
//      anything else is read or computed for the push path.
//   1. RECORDED OWNER APPROVAL (approval.mjs) — a kingmaker.update-approval/1
//      record naming the exact bundle digest, dropped through the owner
//      approval path. Single-use: consumed by a successful push.
//   2. SCRIPTURE ARMOR SCAN (armor-scan.mjs) — an injected Armor scanner's
//      explicit green verdict over the exact bundle bytes. No scanner
//      injected: AWAITING-ARMOR-SCAN halt, never a pass.
//
// The remote is install configuration, never a code constant: this tree
// names no git remote (verified at build time — zero remotes on every repo
// in the release), so the config ships unset and the push refuses
// UPDATE-REMOTE-NOT-CONFIGURED until the owner sets it at install (the
// Kingmaker line — ronininc/kingmaker — per the owner's order).
//
// The push executor is an injected runner, like W6's signer/sealer: the
// default runner performs a real `git push` of the install tree; tests
// inject a recording fixture. Reaching the runner at all requires every
// gate above to have passed in the same call, against a digest recomputed
// in that call — a prepared or approved digest is never trusted stale.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalize } from './canonical.mjs';
import { checkOwnerCopy } from './owner-copy.mjs';
import { computeBundle } from './bundle.mjs';
import { findUpdateApproval, consumeUpdateApproval, listPendingApprovals } from './approval.mjs';
import { scanBundle } from './armor-scan.mjs';

export const UPDATE_CONFIG_FORMAT = 'ronin.update-push-config/1';
export const UPDATE_RECEIPT_FORMAT = 'kingmaker.update-receipt/1';
const CONFIG_FILE = 'update-push.config.json';
const LEDGER_FILE = 'update-ledger.jsonl';

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// --- config (install-time, owner-set) ---
export function loadUpdateConfig(stateDir) {
  const path = join(stateDir, CONFIG_FILE);
  if (!existsSync(path)) return null;
  try {
    const config = JSON.parse(readFileSync(path, 'utf8'));
    if (config.format !== UPDATE_CONFIG_FORMAT) return null;
    return config;
  } catch {
    return null;
  }
}

// --- append-only hash-chained ledger (W2/W5/W6 discipline) ---
export function appendUpdateLedger(stateDir, event, data = {}) {
  mkdirSync(stateDir, { recursive: true });
  const path = join(stateDir, LEDGER_FILE);
  let prev = 'GENESIS';
  let seq = 0;
  if (existsSync(path)) {
    const lines = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
    if (lines.length) {
      const last = JSON.parse(lines[lines.length - 1]);
      prev = last.hash;
      seq = last.seq + 1;
    }
  }
  const entry = { seq, ts: new Date().toISOString(), event, data, prev };
  entry.hash = sha256(prev + canonicalize(entry));
  appendFileSync(path, JSON.stringify(entry) + '\n', { mode: 0o600 });
  return entry;
}

export function verifyUpdateLedger(stateDir) {
  const path = join(stateDir, LEDGER_FILE);
  if (!existsSync(path)) return { ok: false, code: 'LEDGER-MISSING' };
  const lines = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
  let prev = 'GENESIS';
  for (let i = 0; i < lines.length; i++) {
    let entry;
    try { entry = JSON.parse(lines[i]); } catch { return { ok: false, code: 'LEDGER-CORRUPT', at: i }; }
    if (entry.prev !== prev) return { ok: false, code: 'LEDGER-CHAIN-BROKEN', at: i };
    const { hash, ...rest } = entry;
    if (sha256(prev + canonicalize(rest)) !== hash) return { ok: false, code: 'LEDGER-HASH-MISMATCH', at: i };
    prev = hash;
  }
  return { ok: true, entries: lines.length };
}

// --- the default push runner: a real git push of the install tree ---
// Array-argument execFile, no shell. Exercised only in a live installation
// after every gate has passed; this build's tests inject a fixture and the
// gates cannot pass on this VM (no binding record, no scanner, no remote).
export const gitPushRunner = {
  fixture: false,
  push({ repoDir, remote, branch }) {
    return new Promise((resolve) => {
      execFile('git', ['-C', repoDir, 'push', remote, branch], { timeout: 120000 }, (err, stdout, stderr) => {
        if (err) resolve({ ok: false, detail: String(stderr || err.message).trim() });
        else resolve({ ok: true, detail: String(stdout || '').trim() });
      });
    });
  },
};

// --- prepare: compute the exact bytes (digest + manifest) and receipt them.
// Ungated by design: preparing changes nothing outside the state dir, and
// the digest is what the armor scan and the owner's approval then act on.
export function prepareUpdate({ stateDir, sourceDir } = {}) {
  if (!stateDir || !sourceDir) return { ok: false, code: 'ARGUMENTS-REQUIRED' };
  const { digest, manifest } = computeBundle(sourceDir);
  const dir = join(stateDir, 'update-prepares');
  mkdirSync(dir, { recursive: true });
  const receiptPath = join(dir, `${digest}.json`);
  writeFileSync(receiptPath, JSON.stringify({ digest, manifest, preparedAt: new Date().toISOString() }, null, 2) + '\n', { mode: 0o600 });
  appendUpdateLedger(stateDir, 'prepared', { digest, fileCount: manifest.fileCount });
  return { ok: true, digest, manifest, receiptPath };
}

// --- status: read-only report of the whole gate, safe on any copy ---
export function updatePushStatus({ stateDir } = {}) {
  if (!stateDir) return { ok: false, code: 'ARGUMENTS-REQUIRED' };
  const binding = checkOwnerCopy(stateDir);
  const config = loadUpdateConfig(stateDir);
  return {
    ok: true,
    ownerCopy: binding,
    remote: config?.remote ?? null,
    branch: config?.branch ?? 'main',
    remoteConfigured: Boolean(config?.remote),
    pendingApprovals: listPendingApprovals(stateDir),
  };
}

function refuse(stateDir, code, extra = {}) {
  appendUpdateLedger(stateDir, 'push-refused', { code, ...extra });
  return { ok: false, code, ...extra };
}

// --- the gated push ---
export async function pushUpdate({ stateDir, sourceDir, scanner, pushRunner = gitPushRunner } = {}) {
  if (!stateDir || !sourceDir) return { ok: false, code: 'ARGUMENTS-REQUIRED' };

  // Gate 0 — owner-copy binding. Inert everywhere else, checked first.
  const binding = checkOwnerCopy(stateDir);
  if (!binding.enabled) return refuse(stateDir, binding.code);

  // Remote — install configuration, owner-set. Unset: refuse.
  const config = loadUpdateConfig(stateDir);
  if (!config?.remote) return refuse(stateDir, 'UPDATE-REMOTE-NOT-CONFIGURED');
  const branch = config.branch || 'main';

  // The exact bytes, recomputed in this call.
  const { digest, manifest } = computeBundle(sourceDir);

  // Gate 1 — recorded owner approval for these exact bytes.
  const approval = findUpdateApproval(stateDir, digest);
  if (approval.status === 'missing') return refuse(stateDir, 'UPDATE-APPROVAL-MISSING', { digest });
  if (approval.status === 'digest-mismatch') {
    return refuse(stateDir, 'UPDATE-APPROVAL-DIGEST-MISMATCH', { digest, foundDigests: approval.foundDigests });
  }

  // Gate 2 — Scripture Armor scan, green, over the same digest.
  const scan = scanBundle(scanner, { digest, manifest });
  if (!scan.ok) return refuse(stateDir, scan.code, { digest, halt: Boolean(scan.halt), detail: scan.detail ?? null });

  // Execute — the only line in this package that can move bytes outward.
  const pushed = await pushRunner.push({ repoDir: sourceDir, remote: config.remote, branch, digest, manifest });
  if (!pushed?.ok) return refuse(stateDir, 'PUSH-FAILED', { digest, detail: pushed?.detail ?? null });

  consumeUpdateApproval(stateDir, digest);
  const receipt = {
    format: UPDATE_RECEIPT_FORMAT,
    digest,
    remote: config.remote,
    branch,
    fileCount: manifest.fileCount,
    totalBytes: manifest.totalBytes,
    approvalChannel: approval.record.channel,
    scanVerdict: scan.verdict.verdict,
    fixturePush: Boolean(pushRunner.fixture),
    pushedAt: new Date().toISOString(),
  };
  const receiptDir = join(stateDir, 'update-receipts');
  mkdirSync(receiptDir, { recursive: true });
  const receiptPath = join(receiptDir, `${digest}.json`);
  writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
  appendUpdateLedger(stateDir, 'pushed', { digest, remote: config.remote, branch });
  return { ok: true, digest, receipt, receiptPath };
}
