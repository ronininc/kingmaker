// Update approval record — the owner's recorded approval for ONE update,
// naming the exact bundle digest it approves. Modelled on the estate's
// existing approval machinery: W4 (w4-colloquial/src/approval.js) mints
// kingmaker.intent-approval/1 records as file drops into releases/, and
// W5's release_parked consumes explicit owner release records the same way.
//
// A push is a reserved-set-class act (public publishing + the release's own
// source), so it NEVER rides standing authority or a spoken approval alone:
// it releases only on this record, dropped through the owner approval path
// (the Kingmaker approver / vocal-consent chain records the owner's word as
// this file at his tap). Minting the record is the owner's act; this module
// is the seam that defines its shape and consumes it.
//
// Records are SINGLE-USE: a successful push consumes the record (moved to
// releases/consumed/), so one approval can never push twice or push a
// later, different bundle that happens to reuse the drop.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const UPDATE_APPROVAL_KIND = 'kingmaker.update-approval/1';

export function buildUpdateApproval({ digest, channel = 'owner-approval-record', at } = {}) {
  if (!digest || typeof digest !== 'string') {
    throw new Error('an update approval record names the bundle digest it approves');
  }
  return {
    kind: UPDATE_APPROVAL_KIND,
    digest,
    releasedBy: 'owner',
    channel,
    at: at || new Date().toISOString(),
  };
}

function releasesDir(stateDir) {
  return join(stateDir, 'releases');
}

export function approvalPathFor(stateDir, digest) {
  return join(releasesDir(stateDir), `update-${digest}.approval.json`);
}

// The seam the approver path uses to record the owner's approval.
export function dropUpdateApproval(stateDir, record) {
  const dir = releasesDir(stateDir);
  mkdirSync(dir, { recursive: true });
  const recordPath = approvalPathFor(stateDir, record.digest);
  writeFileSync(recordPath, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  return { recordPath, record };
}

// findUpdateApproval(stateDir, digest) ->
//   { status: 'found', record, recordPath }
//   { status: 'missing' }                                  no approval on file
//   { status: 'digest-mismatch', foundDigests: [...] }     approvals exist,
//                                                          none for these bytes
export function findUpdateApproval(stateDir, digest) {
  const dir = releasesDir(stateDir);
  if (!existsSync(dir)) return { status: 'missing' };
  const names = readdirSync(dir).filter((n) => /^update-[0-9a-f]{64}\.approval\.json$/.test(n));
  const foundDigests = [];
  for (const name of names) {
    let record;
    try {
      record = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch {
      continue;
    }
    if (record.kind !== UPDATE_APPROVAL_KIND || typeof record.digest !== 'string') continue;
    foundDigests.push(record.digest);
    if (record.digest === digest) {
      return { status: 'found', record, recordPath: join(dir, name) };
    }
  }
  if (foundDigests.length) return { status: 'digest-mismatch', foundDigests };
  return { status: 'missing' };
}

// Single-use discipline: after a successful push the record moves to
// releases/consumed/ and can never release another push.
export function consumeUpdateApproval(stateDir, digest) {
  const src = approvalPathFor(stateDir, digest);
  if (!existsSync(src)) return { consumed: false };
  const consumedDir = join(releasesDir(stateDir), 'consumed');
  mkdirSync(consumedDir, { recursive: true });
  renameSync(src, join(consumedDir, `update-${digest}.approval.json`));
  return { consumed: true };
}

export function listPendingApprovals(stateDir) {
  const dir = releasesDir(stateDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => /^update-[0-9a-f]{64}\.approval\.json$/.test(n))
    .map((n) => n.slice('update-'.length, -'.approval.json'.length));
}
