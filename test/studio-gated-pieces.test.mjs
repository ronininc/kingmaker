import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { sha256, subjectDigest } from '../studio/gated/owner-gate.mjs';
import { measureProject } from '../studio/gated/film-scopes.mjs';
import { checkBlenderRuntime, compareInventory, inventoryTree } from '../studio/gated/tree-inventory.mjs';
import { compareReaders } from '../studio/gated/ocr-compare.mjs';
import { proveSiteP0 } from '../studio/gated/site-p0.mjs';
import { createDraftStore } from '../studio/gated/draft-store.mjs';
import { reviewCrmJob } from '../studio/gated/crm-host-review.mjs';
import { prepareDraft, threadsFromFixture } from '../studio/gated/horus-draft.mjs';
import { observeStages } from '../studio/gated/evidence-watch.mjs';
import { openRetention } from '../studio/gated/retention.mjs';
import { connectorRecord, createMcporterAdapter, matchesIntegrity } from '../studio/gated/connector-intake.mjs';
import { reviewSecurityReport } from '../studio/gated/security-report-review.mjs';
import { checkBuildInputs, checkReleaseInputs, checkSigningRoles, createReleaseHandoff, preflightUpgrade } from '../studio/gated/release-preflight.mjs';
import { createMicRecovery } from '../studio/gated/mic-recovery.mjs';
import { sourceVersion } from '../studio/gated/source-version.mjs';
import { phoneGaps } from '../studio/gated/phone-gaps.mjs';
import { checkOfflineInstall } from '../studio/gated/offline-install.mjs';
import { grantBytes, hash, previewReceipt, tenantAuthority } from '../studio/agnostic-crm-container/protocol.mjs';

const temp = t => { const dir = mkdtempSync(join(tmpdir(), 'km-pieces-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const put = (root, path, value, mode = 0o644) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), value); chmodSync(join(root, path), mode); return join(root, path); };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const box = (type, ...body) => { const b = Buffer.concat(body); return Buffer.concat([u32(b.length + 8), Buffer.from(type), b]); };
const chunk = (type, body) => Buffer.concat([u32(body.length), Buffer.from(type), body, Buffer.alloc(4)]);
const png = (w, h) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.concat([u32(w), u32(h), Buffer.from([8, 0, 0, 0, 0])])), chunk('IDAT', deflateSync(Buffer.alloc((w + 1) * h))), chunk('IEND', Buffer.alloc(0))]);
const mp4 = (w, h, frames) => Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('moov', box('trak', box('tkhd', Buffer.alloc(76), u32(w * 65536), u32(h * 65536)),
  box('mdia', box('mdhd', Buffer.alloc(12), u32(24), u32(frames)), box('hdlr', Buffer.alloc(8), Buffer.from('vide')), box('minf', box('stbl', box('stsz', Buffer.alloc(8), u32(frames))))))), box('mdat', Buffer.alloc(8))]);

test('row 3: still and film scopes stay apart and outputs are measured', t => {
  const d = temp(t), still = put(d, 'a.png', png(8, 6)), film = put(d, 'a.mp4', mp4(320, 180, 48));
  assert.deepEqual([measureProject('still', [still]).outputs[0].width, measureProject('film', [film]).outputs[0].frames, measureProject('film', [film]).outputs[0].seconds], [8, 48, 2]);
  assert.throws(() => measureProject('still', [film]), /SCOPE/); assert.throws(() => measureProject('film', [still]), /SCOPE/);
  assert.throws(() => measureProject('still', [put(d, 'cut.png', png(8, 6).subarray(0, 50))]), /COMPLETE_PNG/);
  assert.throws(() => measureProject('film', [put(d, 'cut.mp4', mp4(320, 180, 48).subarray(0, 100))]), /COMPLETE_MP4/);
});
test('rows 4, 43, 45: inventories notice every change, including a new executable bit', t => {
  const d = temp(t); put(d, 'blender', 'bin', 0o755);
  for (const f of ['scripts', 'datafiles', 'python']) put(d, `5.1/${f}/x.json`, f);
  const before = inventoryTree(d), clean = checkBlenderRuntime(before, { version: '5.1' });
  assert.equal(clean.ok, true); assert.equal(inventoryTree(d).treeSha256, before.treeSha256);
  chmodSync(join(d, '5.1/scripts/x.json'), 0o755); put(d, 'extra', 'x'); rmSync(join(d, '5.1/python/x.json'));
  const after = inventoryTree(d);
  assert.deepEqual(compareInventory(before, after), { ok: false, missing: ['5.1/python/x.json'], added: ['extra'], changed: ['5.1/scripts/x.json'] });
  assert.equal(checkBlenderRuntime(after, { version: '5.1' }).problems.length, 2);
  symlinkSync('../../outside', join(d, 'link')); assert.throws(() => inventoryTree(d), /LINK_ESCAPES/);
});
test('row 5: readers are compared without seeing the answers; a crash counts against the reader', async () => {
  const gold = { pageId: 'p1', items: [{ id: 'q1', question: 'Total?', expected: '12', quote: 'Total 12' }, { id: 'q2', question: 'Tip?', expected: null }] };
  const out = await compareReaders({ pages: [{ image: 'x', gold }], readers: {
    good: async input => { assert.doesNotMatch(JSON.stringify(input), /expected|Total 12/); return [{ id: 'q1', answer: '12', citation: { pageId: 'p1', quote: 'Total 12' } }, { id: 'q2', answer: null }]; }, broken: async () => { throw Error('x'); } } });
  assert.equal(out.moreCorrect, 'good'); assert.equal(out.totals.good.correct, 2);
  assert.deepEqual(out.totals.broken, { questions: 2, correct: 0, inventions: 0, readerErrors: 1 });
});
test('row 9: website prerequisites', t => {
  const d = temp(t); put(d, 'cup.png', png(2, 2));
  const html = '<!doctype html><html lang="en"><head><title>Cafe</title><meta name="viewport" content="width=device-width"><meta name="description" content="Coffee"></head><body><h1 id="top">Cafe</h1><a href="#top">Top</a><a href="https://order.test/menu">Order</a><img src="cup.png" alt="Cup"></body></html>';
  put(d, 'index.html', html); assert.deepEqual(proveSiteP0({ root: d, orderHosts: ['order.test'] }).problems, []);
  put(d, 'index.html', html.replace(' alt="Cup"', '').replace('#top"', '#gone"').replace('cup.png', 'none.png').replace('https://order.test/menu', 'javascript:x').replace(' lang="en"', ''));
  const bad = proveSiteP0({ root: d, orderHosts: ['order.test'] }).problems.join();
  for (const code of ['LANGUAGE', 'IMAGE_ALT', 'BROKEN_ANCHOR', 'MISSING_FILE', 'UNSAFE_LINK', 'ORDER_LINK']) assert.match(bad, new RegExp(code));
});
test('rows 10, 11: drafts survive a restart, complete once, and a changed draft is noticed', t => {
  const d = join(temp(t), 'store'), s = createDraftStore(d);
  assert.throws(() => s.complete('job-1', '<p>x</p>'), /NOT_OPEN/);
  s.open('job-1', 'A cafe page'); assert.equal(s.status('job-1').state, 'open');
  const digest = s.complete('job-1', '<p>x</p>'); assert.throws(() => s.complete('job-1', '<p>y</p>'), /EEXIST/);
  const again = createDraftStore(d); assert.equal(again.draft(digest), '<p>x</p>'); assert.deepEqual(again.status('job-1'), { state: 'complete', draftSha256: digest, published: false });
  writeFileSync(join(d, 'drafts', `${digest}.json`), '{"html":"swapped"}');
  assert.equal(again.status('job-1').state, 'draft-missing-or-changed'); assert.throws(() => again.draft(digest), /CHANGED/);
});
test('row 13: host review ties grant, container and receipt together', () => {
  const k = generateKeyPairSync('ed25519'), authority = tenantAuthority({ tenant: 'fixture', boardId: 'board', authorityPublicKey: k.publicKey.export({ type: 'spki', format: 'pem' }) });
  const grant = { tenant: 'fixture', boardId: 'board', jobId: 'job', rowSha256: 'a'.repeat(64), kind: 'crm.quote-check.v1', quoteId: 'QT-1', subtotalCents: 100, taxCents: 8, totalCents: 108, expiresAt: Date.now() + 60_000 };
  const packet = { grant, signature: sign(null, grantBytes(grant), k.privateKey).toString('base64url') }, image = `crm/worker@sha256:${'b'.repeat(64)}`;
  const durable = { grantSha256: hash(grantBytes(grant)), image, receipt: previewReceipt(grant), observedAt: Date.now() }, review = d => reviewCrmJob({ packet, authority, durable: d, image });
  assert.deepEqual([review(durable).ok, review(durable).result], [true, 'quote-total-matches']);
  assert.deepEqual(review({ ...durable, image: image.replace(/b/g, 'c') }).problems, ['DIFFERENT_CONTAINER_IMAGE']);
  assert.deepEqual(review({ ...durable, receipt: { ...durable.receipt, writes: 1 } }).problems, ['RECEIPT_CONTENT']);
  assert.throws(() => reviewCrmJob({ packet: { ...packet, grant: { ...grant, totalCents: 1 } }, authority, durable, image }), /GRANT_REQUIRED/);
});
test('row 14: a draft is bound to one synthetic thread and is not sent', () => {
  const threads = threadsFromFixture(readFileSync(new URL('./fixtures/horus-inbox/index.html', import.meta.url), 'utf8'));
  assert.deepEqual(threads.map(x => x.id), ['W01', 'P01']);
  const draft = prepareDraft({ threads, threadId: 'W01', text: ' Thanks.\r\nFriday works. ' });
  assert.deepEqual([draft.field, draft.text, draft.sent], ['work-draft', 'Thanks.\nFriday works.', false]);
  for (const text of ['', 'x'.repeat(1201), 'a\u202eb']) assert.throws(() => prepareDraft({ threads, threadId: 'W01', text }), /REFUSED/);
  assert.throws(() => prepareDraft({ threads, threadId: 'X99', text: 'hi' }), /NOT_FOUND/);
});
test('rows 17, 21: a stage is proven only by evidence that is present and unchanged', t => {
  const d = temp(t); put(d, 'a.txt', 'one'); put(d, 'b.txt', 'two'); symlinkSync('/etc/hostname', join(d, 'l.txt'));
  const stage = (id, evidence, body) => ({ id, evidence, sha256: sha256(body) });
  const out = observeStages({ root: d, stages: [stage('build', 'a.txt', 'one'), stage('sign', 'b.txt', 'old'), stage('ship', 'c.txt', 'x'), stage('link', 'l.txt', 'x'), stage('out', '../x', 'x'), { id: 'claim', state: 'proven' }] });
  assert.deepEqual(out.stages.map(s => s.state), ['proven', 'evidence-changed', 'evidence-missing', 'evidence-refused', 'evidence-refused', 'no-verifiable-evidence']);
  assert.deepEqual([out.ready, out.firstOpenStage], [false, 'sign']);
  assert.equal(observeStages({ root: d, stages: [stage('build', 'a.txt', 'one')], now: () => Date.now() + 90_000_000 }).ready, false);
});
test('row 20: the microphone recovers, reports refusal, and stays off after stop', async () => {
  const track = () => { const h = []; return { readyState: 'live', stop() { this.readyState = 'ended'; }, addEventListener: (_, f) => h.push(f), end() { this.readyState = 'ended'; h.forEach(f => f()); } }; };
  const stream = tr => ({ getAudioTracks: () => [tr], getTracks: () => [tr] }), fail = name => Object.assign(Error(name), { name }), tick = () => new Promise(r => setTimeout(r, 5));
  const make = plan => { const states = []; let opens = 0; const mic = createMicRecovery({ open: async () => { const next = plan[opens++]; if (next instanceof Error) throw next; return next; }, onState: s => states.push(s), sleep: async () => {}, delays: [1, 1] }); return { mic, states, opens: () => opens }; };
  const first = track(), second = track(); let m = make([fail('NotReadableError'), stream(first), stream(second)]);
  await m.mic.start(); assert.deepEqual(m.states, ['recovering', 'listening']);
  first.end(); await tick(); assert.equal(m.states.at(-1), 'listening'); assert.equal(m.opens(), 3);
  m.mic.stop(); second.end(); await tick(); assert.deepEqual([m.states.at(-1), m.opens(), second.readyState], ['off', 3, 'ended']);
  m = make([fail('NotAllowedError')]); assert.equal(await m.mic.start(), null); assert.deepEqual([m.states, m.opens()], [['permission-needed'], 1]);
  m = make([1, 2, 3].map(() => fail('NotReadableError'))); await m.mic.start(); assert.deepEqual([m.states.at(-1), m.opens()], ['unavailable', 3]);
  const late = track(); let give; const mic = createMicRecovery({ open: () => new Promise(r => { give = r; }) }), pending = mic.start(); mic.stop(); give(stream(late)); await pending; assert.equal(late.readyState, 'ended');
});
test('rows 22, 25: a dirty checkout is not called its commit; an unproven phone ability is a gap', t => {
  const d = temp(t), git = (...a) => execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...a], { stdio: 'ignore' });
  git('init'); put(d, 'a', '1'); git('add', '.'); git('commit', '-m', 'x');
  assert.equal(sourceVersion(d).clean, true); put(d, 'b', '2'); assert.deepEqual([sourceVersion(d).clean, sourceVersion(d).uncommittedPaths], [false, 1]);
  const o = (id, offline, passed) => ({ id, offline, passed, outputSha256: 'a'.repeat(64) });
  assert.deepEqual(phoneGaps({ required: ['talk', 'read', 'see', 'type'], observed: [o('talk', true, true), o('read', false, true), o('see', true, false)] }).gaps, ['read', 'see', 'type']);
});
test('row 29: receipts survive a restart, cannot be rewritten, and tampering shows', t => {
  const file = join(temp(t), 'kept.sqlite'); let r = openRetention(file);
  r.keep('enrollment', 'device-1', { device: 'fixture' }); r.keep('workflow-receipt', 'run-1', { ok: true }); r.keep('workflow-receipt', 'run-1', { ok: true });
  assert.throws(() => r.keep('workflow-receipt', 'run-1', { ok: false }), /IMMUTABLE/);
  assert.throws(() => r.keep('enrollment', 'device-2', { nested: [{ apiToken: 'x' }] }), /SECRET_FIELD/);
  const { head } = r.verify(); r.close(); r = openRetention(file);
  assert.deepEqual(r.get('enrollment', 'device-1'), { device: 'fixture' }); assert.deepEqual(r.verify(head), { ok: true, count: 2, head }); r.close();
  const db = new DatabaseSync(file); db.exec("DELETE FROM kept WHERE seq=2"); db.close();
  r = openRetention(file); assert.equal(r.verify(head).ok, false); r.close();
  const db2 = new DatabaseSync(file); db2.exec(`UPDATE kept SET body='{"device":"other"}'`); db2.close();
  r = openRetention(file); assert.equal(r.verify().ok, false); r.close();
});
test('rows 30, 33: a connector needs a real inspection; MCPorter calls only admitted tools', async () => {
  const body = Buffer.from('package'), integrity = `sha512-${createHash('sha512').update(body).digest('base64')}`;
  const input = { id: 'mcporter', kind: 'cli', version: '0.20.0', integrity, tools: [{ name: 'echo', inputSchema: { type: 'object' } }], inspection: { verdict: 'clean', scanned: 3 } };
  assert.equal(connectorRecord(input).state, 'reviewed-not-registered'); assert.equal(matchesIntegrity(body, integrity), true); assert.equal(matchesIntegrity(Buffer.from('other'), integrity), false);
  assert.throws(() => connectorRecord({ ...input, inspection: { verdict: 'clean', scanned: 0 } }), /REAL_INSPECTION/); assert.throws(() => connectorRecord({ ...input, version: 'latest' }), /INVALID/);
  const calls = [], call = createMcporterAdapter({ node: '/node', cli: '/cli', config: '/c.json', allowed: { files: ['read'] }, run: (_, argv, opts, done) => { calls.push({ argv, opts }); done(null, '{"ok":true}'); } });
  assert.deepEqual(await call('files', 'read', { path: '$(id) "x"' }), { ok: true });
  assert.equal(calls[0].opts.shell, false); assert.equal(JSON.parse(calls[0].argv[calls[0].argv.indexOf('--args') + 1]).path, '$(id) "x"');
  for (const [s, x] of [['files', 'delete'], ['other', 'read'], ['constructor', 'name'], ['files', '--stdio']]) await assert.rejects(call(s, x), /NOT_ADMITTED/);
  assert.equal(calls.length, 1);
});
test('row 37: security reports are checked offline for scope, completeness and secrets', () => {
  const long = 'A clear sentence about it.', report = { title: 'Stored XSS in profile', summary: long, impact: long, reproduction: long, remediation: long, severity: 'medium', weakness: 'CWE-79', asset: 'https://app.shop.test/x', authorization: 'program-rules-read' };
  const program = { inScope: ['*.shop.test'], outOfScope: ['pay.shop.test'] }, review = r => reviewSecurityReport({ report: { ...report, ...r }, program });
  assert.deepEqual([review({}).ok, review({}).submitted], [true, false]);
  for (const asset of ['https://pay.shop.test/', 'https://evilshop.test/', 'https://shop.test.evil.test/']) assert.deepEqual(review({ asset }).problems, ['OUT_OF_SCOPE']);
  assert.deepEqual(review({ impact: '' }).problems, ['IMPACT']); assert.deepEqual(review({ summary: `${long} AKIA${'A'.repeat(16)}` }).problems, ['CONTAINS_SECRET']);
});
const pem = () => generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
test('rows 40, 46, 47: public releases carry no private input, and build inputs are pinned', t => {
  const d = temp(t); put(d, 'lib/a.mjs', 'x'); put(d, 'lib/kingmaker-release-public.pem', 'public');
  assert.equal(checkReleaseInputs({ channel: 'public', inventory: inventoryTree(d) }).ok, true);
  put(d, 'private/plan.md', 'x'); const inv = inventoryTree(d);
  assert.equal(checkReleaseInputs({ channel: 'public', inventory: inv }).ok, false); assert.equal(checkReleaseInputs({ channel: 'private', inventory: inv }).ok, true);
  put(d, 'x-release-private.pem', 'x'); assert.match(checkReleaseInputs({ channel: 'private', inventory: inventoryTree(d) }).problems[0], /SECRET/);
  const pin = { version: '1.2.3', integrity: 'a'.repeat(64) };
  assert.equal(checkBuildInputs({ node: { ci: '22.1.0', bundle: 'v22.1.0' }, inputs: { a: pin } }).ok, true);
  assert.deepEqual(checkBuildInputs({ node: { ci: '22.1.0', bundle: '22.2.0' }, inputs: { a: { ...pin, version: '^1.2.3' } } }).problems.map(p => p.split(' ')[0]), ['NODE_VERSIONS_DISAGREE', 'INPUT_NOT_PINNED']);
});
test('rows 48, 49: upgrade preflight, separate signing roles, and a handoff that rechecks', async t => {
  const d = temp(t); put(d, 'app', 'x', 0o755); const inv = inventoryTree(d), roles = { ownerApproval: pem(), appSigning: pem(), releaseManifest: pem() };
  const base = { from: '4.6.2', to: '4.6.10', channel: 'public', sourceCommit: 'a'.repeat(40), expected: inv, actual: inv, roles, nodeVersion: '22.1.0', requiredNode: '22.1.0' }, good = preflightUpgrade(base);
  assert.deepEqual([good.ok, good.signed, good.published], [true, false, false]);
  assert.deepEqual(preflightUpgrade({ ...base, to: '4.6.1', nodeVersion: '20.0.0', roles: { ...roles, appSigning: roles.ownerApproval } }).problems.map(p => p.split(' ')[0]), ['NOT_AN_UPGRADE', 'NODE_TOOLCHAIN', 'SIGNING_ROLES_SHARE_A_KEY']);
  assert.throws(() => checkSigningRoles({ ...roles, appSigning: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) }), /GIVEN_PRIVATE_KEY/);
  let handed = 0; const receipt = { action: 'release-handoff', subjectSha256: subjectDigest(good.subject) };
  const hand = current => createReleaseHandoff({ recheck: async () => current, handOff: async () => { handed += 1; } });
  await assert.rejects(hand(good)(good.subject, undefined), /OWNER_APPROVAL/); put(d, 'app', 'y', 0o755);
  await assert.rejects(hand(preflightUpgrade({ ...base, expected: inventoryTree(d), actual: inventoryTree(d) }))(good.subject, receipt), /CHANGED_AFTER/); assert.equal(handed, 0);
  await hand(good)(good.subject, receipt); assert.equal(handed, 1);
});
test('row 42: an installer that reaches for the network is caught', t => {
  const d = temp(t), ok = put(d, 'ok.sh', 'set -e\nmkdir -p "$HOME/app"\necho hi > "$HOME/app/file"\n'), bad = put(d, 'bad.sh', 'mkdir -p "$HOME/app"; echo hi > "$HOME/app/file"; curl https://x.invalid || true\n');
  assert.equal(checkOfflineInstall({ script: ok, installed: 'app' }).ok, true);
  const caught = checkOfflineInstall({ script: bad, installed: 'app' }); assert.deepEqual([caught.ok, caught.networkCommands], [false, ['curl']]);
});
test('the ledger accounts for all 49 rows and every named file exists', () => {
  const ledger = JSON.parse(readFileSync(new URL('../studio/gated/ledger.json', import.meta.url), 'utf8'));
  assert.deepEqual(ledger.rows.map(r => r.row), Array.from({ length: 49 }, (_, i) => i + 1));
  assert.equal(ledger.rows.reduce((n, r) => n + r.outstanding, 0), ledger.outstanding); assert.equal(ledger.outstanding + ledger.exportedEarlier, ledger.changedFileOccurrences);
  for (const r of ledger.rows) { assert.ok(['rebuilt', 'on-main', 'original-elsewhere', 'likely-on-github'].includes(r.status)); assert.ok(r.files.length || r.note);
    for (const f of r.files) assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), `row ${r.row}: ${f}`); }
});
