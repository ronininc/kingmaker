// test/cli.test.mjs — the standalone program's door (bin/k-office.mjs): K Office running on
// its own, no Kingmaker host. The office folder is the only state; the CLI reads it through
// the same wires the companion uses (lib/access.mjs's gate, lib/tools.mjs's registry,
// lib/runner.mjs's runner), so a standalone office and a host-adopted office are one office.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { openGatedOffice } from '../lib/access.mjs';
import { writeInstallIdentity } from '../lib/install-identity.mjs';
import { defaultOfficeDir } from '../lib/k-office.mjs';
import { createOwnerGrant } from '../lib/owner-grant.mjs';

const execFileP = promisify(execFile);
const CLI = join(import.meta.dirname, '..', 'bin', 'k-office.mjs');

async function runCli(env, args) {
  try {
    const { stdout, stderr } = await execFileP(process.execPath, [CLI, ...args], { env: { ...process.env, ...env } });
    return { code: 0, out: stdout, err: stderr };
  } catch (err) {
    return { code: err.code ?? 1, out: err.stdout ?? '', err: err.stderr ?? '' };
  }
}

// A scratch Kingmaker home whose office folder is an owner installation.
function ownerHome() {
  const home = mkdtempSync(join(tmpdir(), 'k-office-cli-'));
  const env = { SOL_GHOST_HOME: home };
  const dir = defaultOfficeDir({ env: { ...process.env, ...env }, home: '/nonexistent-home' });
  const install = { installId: 'install-cli', deviceSha256: 'c'.repeat(64) };
  writeInstallIdentity(dir, install);
  createOwnerGrant({ dir, install });
  return { env, dir };
}

test('seats: the standalone CLI prints the seat registry with no office state at all', async () => {
  const home = mkdtempSync(join(tmpdir(), 'k-office-cli-'));
  const r = await runCli({ SOL_GHOST_HOME: home }, ['seats']);
  assert.equal(r.code, 0, r.err);
  const v = JSON.parse(r.out);
  assert.equal(v.seats.length, 11);
  assert.ok(v.seats.some((s) => s.id === 'authority'));
  assert.ok(v.seats.every((s) => s.money.executesTrades === false), 'no seat executes trades, standalone or not');
});

test('status: an office with no grant and no entitlement reports LOCKED, with the reason', async () => {
  const home = mkdtempSync(join(tmpdir(), 'k-office-cli-'));
  const r = await runCli({ SOL_GHOST_HOME: home }, ['status']);
  assert.equal(r.code, 0, r.err);
  const v = JSON.parse(r.out);
  assert.equal(v.access, 'locked');
  assert.match(v.refusals.join(' '), /no entitlement held for addon\.k-office/);
  assert.deepEqual(v.tools, ['kingmaker_office', 'kingmaker_binary_identify']);
});

test('status + tokens: an owner office resolves as owner, and its minted tokens list', async () => {
  const { env, dir } = ownerHome();
  const office = openGatedOffice(dir);
  await office.mint({ seatId: 'kronos-desk', mintedBy: 'kingmaker' });

  const s = await runCli(env, ['status']);
  assert.equal(s.code, 0, s.err);
  const sv = JSON.parse(s.out);
  assert.equal(sv.access, 'owner');
  assert.equal(sv.tokens.active, 1);

  const t = await runCli(env, ['tokens']);
  assert.equal(t.code, 0, t.err);
  const tv = JSON.parse(t.out);
  assert.equal(tv.tokens.length, 1);
  assert.equal(tv.tokens[0].seat, 'kronos-desk');
  assert.equal(tv.tokens[0].state, 'active');
  assert.ok(!('token' in tv.tokens[0]), 'token strings never print');
});

test('tool: the kingmaker_office surface answers standalone, through the companion registry', async () => {
  const { env } = ownerHome();
  const r = await runCli(env, ['tool', 'kingmaker_office', '{"view":"seats"}']);
  assert.equal(r.code, 0, r.err);
  const v = JSON.parse(r.out);
  assert.equal(v.schema, 'kingmaker.k-office/1');
  assert.equal(v.seats.length, 11);
  const bad = await runCli(env, ['tool', 'no_such_tool']);
  assert.match(bad.out, /unknown tool/);
});

test('run: without a seat token the runner refuses to start — it never mints its own', async () => {
  const home = mkdtempSync(join(tmpdir(), 'k-office-cli-'));
  const r = await runCli({ SOL_GHOST_HOME: home }, ['run', '--once']);
  assert.equal(r.code, 2);
  assert.match(r.err, /K_OFFICE_SEAT_TOKEN is not set/);
});
