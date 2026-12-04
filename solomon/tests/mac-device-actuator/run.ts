#!/usr/bin/env tsx
// Proves increment 5 (Mac-native actuator for Messages) WITHOUT touching the real Messages app or sending
// anything: a stateful mock ExecRunner records every {file,args} call and returns canned stdout, so the
// exact generated argv + control flow are asserted deterministically on any platform — the same way the
// BrowserDeviceActuator proved itself against a data: URL. Hardened after an adversarial review: injection
// safety, send isolation + no-double-send across the poll loop, chat.db as SOLE arbiter (handle + error +
// is_sent + BODY corroboration + is_from_me), fail-closed baseline, and the no-FDA fail-OPEN regression.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SOLOMON_DATA_DIR ||= mkdtempSync(join(tmpdir(), 'mda-'));

import { MacDeviceActuator, type ExecRunner, type ExecResult } from '../../server/src/runtime/mac-device-actuator.js';
import { executeDeviceAction } from '../../server/src/runtime/device-action-executor.js';
import type { DeviceAction } from '../../server/src/runtime/device-action-governance.js';

type Call = { file: string; args: string[] };
interface MockOpts {
  pollRows?: unknown[]; baselineCode?: number; baselineOut?: string; readbackOverride?: string;
  sendCode?: number; transcriptBefore?: string; transcriptAfter?: string;
  /** What the compose field already holds when typeDraft PRE-reads it (default empty = unoccupied). */
  priorFieldValue?: string;
  /** screencapture exit code (default 0). Nonzero simulates absent Screen Recording permission. */
  screencaptureCode?: number;
}

const hexOf = (s: string) => Buffer.from(s, 'utf8').toString('hex');

function makeMock(opts: MockOpts = {}) {
  const calls: Call[] = [];
  let lastDraft = '';
  let sent = false; // flips once the Return keypress fires — lets the transcript read differ before/after
  const runner: ExecRunner = {
    async run(file, args): Promise<ExecResult> {
      calls.push({ file, args: [...args] });
      const joined = args.join(' ');
      if (file === 'sqlite3' && joined.includes('MAX(ROWID)')) {
        if (opts.baselineCode) return { code: opts.baselineCode, stdout: '', stderr: 'Error: unable to open database (operation not permitted)' };
        return { code: 0, stdout: opts.baselineOut ?? '5', stderr: '' };
      }
      if (file === 'sqlite3' && args.includes('-json')) return { code: 0, stdout: JSON.stringify(opts.pollRows ?? []), stderr: '' };
      if (file === 'sqlite3') return { code: 0, stdout: 'tail', stderr: '' }; // read() tail
      if (file === 'osascript' && joined.includes('key code 36')) { sent = true; return { code: opts.sendCode ?? 0, stdout: '', stderr: opts.sendCode ? 'osascript is not allowed assistive access' : '' }; }
      if (file === 'osascript' && joined.includes('set the clipboard to theText')) {
        const i = args.indexOf('--'); lastDraft = i >= 0 ? args[i + 1] : ''; return { code: 0, stdout: '', stderr: '' };
      }
      // the PRE-read of the compose field (occupied-draft guard) — distinct from the post-paste readback.
      if (file === 'osascript' && joined.includes('preread active compose field')) return { code: 0, stdout: `${opts.priorFieldValue ?? ''}\n`, stderr: '' };
      if (file === 'osascript' && joined.includes('get value of')) return { code: 0, stdout: `${opts.readbackOverride ?? lastDraft}\n`, stderr: '' };
      if (file === 'osascript' && joined.includes('static texts')) return { code: 0, stdout: `${(sent ? opts.transcriptAfter : opts.transcriptBefore) ?? lastDraft}\n`, stderr: '' };
      // a successful screencapture writes a real file at the -o path; the actuator throws if it does not.
      if (file === 'screencapture') { const code = opts.screencaptureCode ?? 0; if (code === 0) { try { writeFileSync(args[args.length - 1], ''); } catch { /* ignore */ } } return { code, stdout: '', stderr: code ? 'could not create image' : '' }; }
      return { code: 0, stdout: '', stderr: '' }; // navigate / clear-field / etc.
    },
  };
  return { runner, calls };
}

const noSleep = async () => {};
const PHONE = '+1 (555) 123-4567';
const CANON = '+15551234567';
const sendCount = (c: Call[]) => c.filter((x) => x.file === 'osascript' && x.args.join(' ').includes('key code 36')).length;
const usesObjectModelSend = (c: Call[]) => c.some((x) => /\bsend\b/.test(x.args.join(' ')) && /participant|buddy/.test(x.args.join(' ')));
// A verified outgoing row for a given draft: matching handle, delivered-ok, sent, body corroborates.
const okRow = (draft: string, over: Record<string, unknown> = {}) => ({ ROWID: 6, is_from_me: 1, is_sent: 1, error: 0, service: 'iMessage', body: hexOf(draft), textcol: '', date_delivered: 0, handle: CANON, ...over });
const EVIL = '"; do shell script "rm -rf ~"; set y to "`whoami` $(id) \\" end tell';

let passed = 0;
const ok = (l: string) => { console.log(`PASS ${l}`); passed += 1; };

async function main() {
  // 1) INJECTION SAFETY — the hostile body is only ever the argv after `--`, never in a script fragment.
  {
    const { runner, calls } = makeMock();
    await new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep }).typeDraft('', EVIL);
    const set = calls.find((c) => c.file === 'osascript' && c.args.join(' ').includes('set the clipboard to theText'))!;
    const dash = set.args.indexOf('--');
    assert.deepEqual(set.args.slice(dash + 1), [EVIL], 'the message must be the trailing argv, verbatim');
    assert.ok(!set.args.slice(0, dash).join(' ').includes('rm -rf ~'), 'no script fragment may contain the untrusted body');
    ok('MDA-01 injection-safe: hostile body reaches osascript only via the clipboard-from-argv');
  }

  // 2) navigate opens the thread via URL scheme; the handle is argv, the scheme is a constant fragment.
  {
    const { runner, calls } = makeMock();
    await new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep }).navigate();
    const nav = calls.find((c) => c.args.join(' ').includes('open location'))!;
    const dash = nav.args.indexOf('--');
    assert.deepEqual(nav.args.slice(dash + 1), [CANON], 'the canonical handle is the trailing argv');
    const pre = nav.args.slice(0, dash).join(' ');
    assert.ok(pre.includes('imessage://') && !pre.includes(CANON), 'scheme is a constant; the handle never touches a fragment');
    ok('MDA-02 navigate: imessage:// scheme constant, handle passed as argv');
  }

  // 3) HAPPY PATH — a new outgoing row (handle + error 0 + is_sent 1 + body matches) → landed:true; and
  //    SEND ISOLATION + no object-model send verb hold on the committing path.
  {
    const { runner, calls } = makeMock({ pollRows: [okRow('ABC')] });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep });
    await act.navigate(); await act.typeDraft('', 'ABC');
    const res = await act.commit({ kind: 'send', describe: 'send' });
    assert.equal(res.landed, true, res.detail);
    assert.match(res.detail, /body matched/i);
    const send = calls.find((c) => c.file === 'osascript' && c.args.join(' ').includes('key code 36'))!;
    assert.ok(!send.args.includes('--'), 'the send script takes no argv');
    assert.ok(!send.args.join(' ').includes(CANON) && !send.args.join(' ').includes('ABC'), 'the send script contains neither recipient nor body');
    assert.ok(!usesObjectModelSend(calls), 'the unreliable object-model send verb is never used, even on the commit path');
    ok('MDA-03 happy path landed:true (body-corroborated); send isolated, no object-model verb');
  }

  // 4) BASELINE precedes SEND; the poll SQL interpolates ONLY the integer baseline and locks is_from_me=1.
  {
    const { runner, calls } = makeMock({ pollRows: [okRow('ABC')] });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep });
    await act.typeDraft('', 'ABC');
    await act.commit({ kind: 'send', describe: 'send' });
    const baseAt = calls.findIndex((c) => c.file === 'sqlite3' && c.args.join(' ').includes('MAX(ROWID)'));
    const sendAt = calls.findIndex((c) => c.file === 'osascript' && c.args.join(' ').includes('key code 36'));
    assert.ok(baseAt >= 0 && sendAt >= 0 && baseAt < sendAt, 'baseline must be read before the send fires');
    const sql = calls.find((c) => c.file === 'sqlite3' && c.args.includes('-json'))!.args.at(-1)!;
    assert.ok(sql.includes('ROWID > 5'), 'poll keys on the integer baseline');
    assert.ok(sql.includes('is_from_me = 1'), 'poll only counts OUTGOING rows (never mistakes an inbound message for proof-of-send)');
    assert.ok(!sql.includes(CANON) && !sql.includes('5551234567'), 'the recipient never enters SQL');
    ok('MDA-04 baseline-before-send; poll SQL carries only the integer baseline + locks is_from_me=1');
  }

  // 5) A delivery-failure row (error != 0) whose body matches → landed:false, honest "Not Delivered".
  {
    const { runner } = makeMock({ pollRows: [okRow('ABC', { error: 1 })] });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep });
    await act.typeDraft('', 'ABC');
    const res = await act.commit({ kind: 'send', describe: 'send' });
    assert.equal(res.landed, false);
    assert.match(res.detail, /FAILED|Not Delivered/i);
    ok('MDA-05 chat.db error row → landed:false (Not Delivered), never a false success');
  }

  // 6) No matching row within budget → UNVERIFIED landed:false; polled N times; SEND FIRED EXACTLY ONCE.
  {
    const { runner, calls } = makeMock({ pollRows: [] });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep, pollAttempts: 3, pollIntervalMs: 1 });
    await act.typeDraft('', 'ABC');
    const res = await act.commit({ kind: 'send', describe: 'send' });
    assert.equal(res.landed, false);
    assert.match(res.detail, /UNVERIFIED/);
    assert.equal(calls.filter((c) => c.file === 'sqlite3' && c.args.includes('-json')).length, 3, 'must poll pollAttempts times');
    assert.equal(sendCount(calls), 1, 'the send fires exactly once even across N poll attempts (no double-send)');
    ok('MDA-06 no row → UNVERIFIED; polled the budget; send fired exactly once');
  }

  // 7) WRONG-HANDLE row → landed:false. The TS-side handle filter is proven NEGATIVELY.
  {
    const { runner } = makeMock({ pollRows: [okRow('ABC', { handle: '+19998887777' })] });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep, pollAttempts: 2, pollIntervalMs: 1 });
    await act.typeDraft('', 'ABC');
    const res = await act.commit({ kind: 'send', describe: 'send' });
    assert.equal(res.landed, false, 'a row to a DIFFERENT handle must not count as our send');
    ok('MDA-07 wrong-handle row → landed:false (handle arbiter proven negatively)');
  }

  // 8) BODY MISMATCH — right handle, delivered, but a different body → landed:false (a concurrent unrelated
  //    send to the same person is never attributed to us).
  {
    const { runner } = makeMock({ pollRows: [okRow('ABC', { body: hexOf('a totally different message') })] });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep, pollAttempts: 2, pollIntervalMs: 1 });
    await act.typeDraft('', 'ABC');
    const res = await act.commit({ kind: 'send', describe: 'send' });
    assert.equal(res.landed, false);
    assert.match(res.detail, /body did not match|UNVERIFIED/i);
    ok('MDA-08 body-mismatch row → landed:false (proof is of THIS send, not any send)');
  }

  // 9) QUEUED — right handle + body but is_sent=0 (offline) → landed:false, honest "queued".
  {
    const { runner } = makeMock({ pollRows: [okRow('ABC', { is_sent: 0 })] });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep, pollAttempts: 2, pollIntervalMs: 1 });
    await act.typeDraft('', 'ABC');
    const res = await act.commit({ kind: 'send', describe: 'send' });
    assert.equal(res.landed, false);
    assert.match(res.detail, /queued|is_sent/i);
    ok('MDA-09 is_sent=0 (queued/offline) → landed:false, not reported as sent');
  }

  // 10) A NONZERO send-keystroke exit is NEVER trusted as proof — the keypress may have fired, so chat.db
  //     still decides. It confirms when a row appears (with the exit noted), and reports UNVERIFIED when not.
  {
    // exit nonzero BUT chat.db shows the sent row → landed:true (the keypress landed; exit code is not proof).
    const okm = makeMock({ pollRows: [okRow('ABC')], sendCode: 1 });
    const a1 = new MacDeviceActuator({ recipient: PHONE, runner: okm.runner, sleep: noSleep });
    await a1.typeDraft('', 'ABC');
    const r1 = await a1.commit({ kind: 'send', describe: 'send' });
    assert.equal(r1.landed, true, r1.detail);
    // exit nonzero AND no matching row → landed:false UNVERIFIED, with the exit noted; still polled.
    const nom = makeMock({ pollRows: [], sendCode: 1 });
    const a2 = new MacDeviceActuator({ recipient: PHONE, runner: nom.runner, sleep: noSleep, pollAttempts: 2, pollIntervalMs: 1 });
    await a2.typeDraft('', 'ABC');
    const r2 = await a2.commit({ kind: 'send', describe: 'send' });
    assert.equal(r2.landed, false);
    assert.match(r2.detail, /UNVERIFIED/);
    assert.match(r2.detail, /exit 1/);
    assert.ok(nom.calls.some((c) => c.file === 'sqlite3' && c.args.includes('-json')), 'a nonzero exit must STILL poll (the keypress may have fired)');
    ok('MDA-10 nonzero send exit not trusted: chat.db decides (row → landed; none → UNVERIFIED, exit noted)');
  }

  // 11) IDEMPOTENCY — a second commit for the SAME staged draft returns the prior result without re-sending.
  {
    const { runner, calls } = makeMock({ pollRows: [okRow('ABC')] });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep });
    await act.typeDraft('', 'ABC');
    const first = await act.commit({ kind: 'send', describe: 'send' });
    const second = await act.commit({ kind: 'send', describe: 'send' });
    assert.equal(first.landed, true); assert.equal(second.landed, true);
    assert.equal(sendCount(calls), 1, 'the Return keypress must fire only once across repeated commits for one draft');
    ok('MDA-11 idempotent: repeat commit for the same draft never re-presses Return');
  }

  // 12) BASELINE fail-closed — a non-integer MAX(ROWID) never reaches SQL; falls to the UI path, no injection.
  {
    const { runner, calls } = makeMock({ baselineOut: '42; DROP TABLE message;--', transcriptBefore: '', transcriptAfter: 'ship it' });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep, pollAttempts: 2, pollIntervalMs: 1 });
    await act.typeDraft('', 'ship it');
    await act.commit({ kind: 'send', describe: 'send' });
    assert.ok(!calls.some((c) => c.args.join(' ').includes('DROP TABLE')), 'a malformed baseline never reaches any SQL');
    assert.ok(!calls.some((c) => c.file === 'sqlite3' && c.args.includes('-json')), 'malformed baseline fails closed off the DB poll path');
    ok('MDA-12 malformed baseline → fail-closed, no injected SQL, no DB poll');
  }

  // 13) NO-FDA SUCCESS — no Full Disk Access: send once, a NEW transcript bubble appears → UI-verified.
  {
    const { runner, calls } = makeMock({ baselineCode: 1, transcriptBefore: 'earlier chatter', transcriptAfter: 'earlier chatter\nship today' });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep, pollAttempts: 3, pollIntervalMs: 1 });
    await act.typeDraft('', 'ship today');
    const res = await act.commit({ kind: 'send', describe: 'send' });
    assert.equal(res.landed, true, res.detail);
    assert.match(res.detail, /UI-verified|Full Disk Access/i);
    assert.ok(!calls.some((c) => c.file === 'sqlite3' && c.args.includes('-json')), 'no DB poll without Full Disk Access');
    assert.equal(sendCount(calls), 1, 'send fires at most once');
    ok('MDA-13 no-FDA: send once, a NEW bubble → UI-verified only (never DB-confident)');
  }

  // 14) NO-FDA FAIL-OPEN REGRESSION — an OLD identical bubble already present + the send silently fails
  //     (no new bubble) → landed:false. The pre-send baseline prevents the false success the review caught.
  {
    const { runner } = makeMock({ baselineCode: 1, transcriptBefore: 'ok', transcriptAfter: 'ok' });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep, pollAttempts: 3, pollIntervalMs: 1 });
    await act.typeDraft('', 'ok');
    const res = await act.commit({ kind: 'send', describe: 'send' });
    assert.equal(res.landed, false, 'a pre-existing identical bubble must not read as a fresh send');
    assert.match(res.detail, /UNVERIFIED/);
    ok('MDA-14 no-FDA fail-open regression closed: old identical bubble ≠ a new send');
  }

  // 15) READBACK gate — if the compose field does not hold the drafted text, typeDraft refuses (fail-closed).
  {
    const { runner } = makeMock({ readbackOverride: 'something else entirely' });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep });
    await assert.rejects(() => act.typeDraft('', 'the real draft'), /DRAFT_UNCONFIRMED/);
    ok('MDA-15 draft readback mismatch → typeDraft refuses to offer send (fail-closed)');
  }

  // 16) Fail-closed recipient validation — a bare display name is not a handle.
  {
    const { runner } = makeMock();
    await assert.rejects(() => new MacDeviceActuator({ recipient: 'Sarah', runner, sleep: noSleep }).navigate(), /INVALID_RECIPIENT/);
    ok('MDA-16 bare display name → INVALID_RECIPIENT (must resolve to a phone/email handle first)');
  }

  // 17) Service selection — a DEFAULT (unspecified) service to an email uses iMessage; an EXPLICIT SMS to an
  //     email is REFUSED (never silently switched to a channel the operator did not approve).
  {
    const dflt = makeMock();
    await new MacDeviceActuator({ recipient: 'buyer@example.com', runner: dflt.runner, sleep: noSleep }).navigate();
    assert.ok(dflt.calls.find((c) => c.args.join(' ').includes('open location'))!.args.join(' ').includes('imessage://'), 'a default (non-SMS) email recipient uses iMessage');
    const sms = makeMock();
    await assert.rejects(() => new MacDeviceActuator({ recipient: 'buyer@example.com', service: 'sms', runner: sms.runner, sleep: noSleep }).navigate(), /UNREACHABLE/, 'explicit SMS to an email must fail closed, not silently switch to iMessage');
    ok('MDA-17 email → iMessage by default; explicit SMS-to-email REFUSED (no silent channel switch)');
  }

  // 17b) FAILED SCREENSHOT — screencapture exits nonzero (e.g. no Screen Recording permission) → screenshot()
  //      throws, so the executor pins NO live screen rather than a preview URL for a file that never existed.
  {
    const { runner } = makeMock({ screencaptureCode: 1 });
    await assert.rejects(() => new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep }).screenshot(), /SCREENSHOT_FAILED/);
    ok('MDA-17b screencapture failure → screenshot() throws (no false "pinned" evidence)');
  }

  // 17c) OCCUPIED COMPOSE FIELD — the operator already has an unsent draft; typeDraft refuses WITHOUT pasting,
  //      so their text is never appended-to or overwritten.
  {
    const { runner, calls } = makeMock({ priorFieldValue: 'my own half-written note' });
    await assert.rejects(() => new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep }).typeDraft('', 'ours'), /FIELD_OCCUPIED/);
    assert.ok(!calls.some((c) => c.args.join(' ').includes('set the clipboard to theText')), 'an occupied field must be refused before any paste');
    ok('MDA-17c occupied compose field → typeDraft refuses before pasting (operator draft preserved)');
  }

  // 17d) STAGED-DRAFT REUSE — the confirmed-send path builds a FRESH actuator and replays the action, but the
  //      approved message is already staged in the compose field from the preview drive. When the field holds
  //      EXACTLY that message, typeDraft reuses it (no re-paste, no throw) and re-arms the send — so the only
  //      path carrying live evidence can reach the commit instead of dying on FIELD_OCCUPIED.
  {
    const { runner, calls } = makeMock({ priorFieldValue: 'ours', pollRows: [okRow('ours')] });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep });
    await act.typeDraft('', 'ours'); // must NOT throw — the field already holds our own staged draft
    assert.ok(!calls.some((c) => c.args.join(' ').includes('set the clipboard to theText')), 'reusing a matching staged draft re-pastes nothing');
    const res = await act.commit({ kind: 'send', describe: 'send', target: 'send-button', verifyText: 'ours' } as DeviceActionStep);
    assert.equal(res.landed, true, 'the reused draft can still be committed (send reaches chat.db verify)');
    ok('MDA-17d staged-draft reuse: an exactly-matching field is reused and re-armed, not refused');
  }

  // 18) EXECUTOR SEAM — the Mac actuator plugs into the same gated executor: halt at send, resume → applied.
  {
    const msg = 'your order ships today';
    const { runner } = makeMock({ pollRows: [okRow(msg)] });
    const act = new MacDeviceActuator({ recipient: PHONE, runner, sleep: noSleep });
    const action: DeviceAction = { surface: 'mac_app', appTarget: 'Messages', intent: 'text a buyer', steps: [
      { kind: 'navigate', describe: 'open Messages', target: 'Messages' },
      { kind: 'type_draft', describe: 'type the message', target: 'message-field', text: msg },
      { kind: 'send', describe: 'send the iMessage', target: 'send-button', verifyText: msg },
    ] };
    const s1 = await executeDeviceAction(action, act);
    assert.equal(s1.phase, 'AWAITING_CONFIRM', s1.reason);
    assert.equal(s1.pendingStep, 2);
    assert.ok(s1.liveEvidence && s1.liveEvidence.previewUrl.startsWith('/evidence-screenshots/'), 'a live screen is pinned at the confirm checkpoint');
    const s2 = await executeDeviceAction(action, act, { resumeFrom: 2, confirmed: true });
    assert.equal(s2.phase, 'COMPLETED', s2.reason);
    assert.equal(s2.applied, true, s2.reason);
    ok('MDA-18 executor seam: halts at send with a pinned screen, resume+confirm → COMPLETED applied:true');
  }

  console.log(`MAC DEVICE ACTUATOR: ${passed}/21 PASSED`);
  if (passed !== 21) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
