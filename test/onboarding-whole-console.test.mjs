// The sign-in never stands between a person and Kingmaker. Checked on the whole console, because that is where it broke:
// its window covered the bar at every start, with no way past it and no mail service to send the code.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mailStandIn } from './helpers/mail-stand-in.mjs';
import { dataFolder, wholeConsole } from './helpers/whole-console.mjs';

const SENTENCE = 'Write a thank-you note to a customer', ANSWER = 'Thank you for coming in.';
const signIn = (said) => said.findLast((m) => m.onboarding)?.onboarding ?? {};
const tours = (said) => said.filter((m) => m.tour).length;
/** What puts the window over the bar: `cover` in this app, `needed` in the one before it. */
const covered = (said) => signIn(said).cover === true || signIn(said).needed === true;

const newHome = (t) => { const home = mkdtempSync(join(tmpdir(), 'km-home-')); t.after(() => rmSync(home, { recursive: true, force: true })); return home; };
const start = async (t, options) => { const k = await wholeConsole({ answer: ANSWER, ...options }); t.after(k.stop); return k; };
const mailService = async (t) => { const mail = await mailStandIn(); t.after(mail.close); return mail; };

/** What 4.6.3 leaves in its data folder after a day's use: chats, the tour's record, logs. It knew no sign-in. */
function leftBy463(home) {
  const data = dataFolder(home);
  mkdirSync(join(data, 'logs'), { recursive: true });
  writeFileSync(join(data, 'firstrun.json'), '{"seen":true,"how":"skipped","step":"access","at":"2026-12-13T09:00:00.000Z"}\n');
  writeFileSync(join(data, 'chats.json'), JSON.stringify([{ id: 'a', title: 'Hello', at: 1, lines: [['You', 'Hello'], ['Kingmaker', 'Hello.']] }]));
  writeFileSync(join(data, 'logs', 'voice.log'), '{"at":"2026-12-13T09:00:00.000Z","event":"request_intent"}\n');
}

// A start is mostly waiting, and every case has its own folder and ports: side by side.
describe('the sign-in, on the whole console', { concurrency: true }, () => {
  test('an installed 4.6.3 that updates itself is not covered: the first sentence typed gets its answer', async (t) => {
    const home = newHome(t); leftBy463(home);
    const k = await start(t, { home }), said = await k.ask('onboarding-check', 'onboarding');
    assert.equal(covered(said), false);
    assert.equal(tours(said), 0, 'its tour was seen under 4.6.3');
    assert.equal(await k.type(SENTENCE), ANSWER);
  });

  test('nor with a mail service set up: whoever worked here without a sign-in finds it in Customize', async (t) => {
    const home = newHome(t), { env } = await mailService(t); leftBy463(home);
    for (const when of ['the first start after the update', 'the next one']) {
      const k = await start(t, { home, env });
      assert.equal(covered(await k.ask('onboarding-check', 'onboarding')), false, when);
      assert.equal(signIn(await k.ask('onboarding-status', 'onboarding')).mail, true, 'Customize offers it');
      await k.stop();
    }
  });

  test('a fresh install without a mail service is not covered: the tour starts once, a sentence gets its answer', async (t) => {
    const home = newHome(t);
    let k = await start(t, { home }), said = await k.ask('onboarding-check', 'onboarding');
    assert.equal(covered(said), false);
    assert.equal(tours(said), 1, 'the tour starts as it did before the sign-in came');
    assert.equal(await k.type(SENTENCE), ANSWER);
    await k.ask('tour-done skipped access');
    assert.equal(tours(await k.ask('tour-start')), 1, 'the owner asks for it again');
    // Customize asks what to write in its row, and its button cannot put up a window that has no code to send.
    said = await k.ask('onboarding-status', 'onboarding');
    assert.equal(signIn(said).mail, false);
    assert.equal('cover' in signIn(said), false, 'filling in the row moves no window');
    assert.equal(covered(await k.ask('onboarding-start', 'onboarding')), false);
    await k.stop();
    k = await start(t, { home }); said = await k.ask('onboarding-check', 'onboarding');
    assert.equal(covered(said), false);
    assert.equal(tours(said), 0, 'the tour was seen');
  });

  test('with a mail service it comes up once; “Not now” holds for good, and Customize can still start it', async (t) => {
    const home = newHome(t), { env } = await mailService(t);
    let k = await start(t, { home, env }), said = await k.ask('onboarding-check', 'onboarding');
    assert.equal(covered(said), true);
    assert.equal(tours(said), 0, 'one thing at a time: the tour waits');
    assert.match(signIn(said).url, /^http:\/\/127\.0\.0\.1:\d+\/onboarding$/);
    // The app covers the bar only for a message with exactly the fields it knows (OnboardingOverlay.covers): both sides agree.
    const swift = readFileSync(new URL('../app/Kingmaker.swift', import.meta.url), 'utf8');
    assert.deepEqual(Object.keys(signIn(said)), /let known = \[([^\]]+)\]/.exec(swift)?.[1].match(/\w+/g));
    said = await k.ask('onboarding-later', 'onboarding');
    assert.equal(covered(said), false);
    assert.equal(tours(said), 1, 'then the tour');
    assert.equal(await k.type(SENTENCE), ANSWER);
    await k.ask('tour-done done first');
    assert.equal(covered(await k.ask('onboarding-check', 'onboarding')), false, 'the engine restarts under the same app');
    await k.stop();
    k = await start(t, { home, env }); said = await k.ask('onboarding-check', 'onboarding');
    assert.equal(covered(said), false, 'the next day');
    assert.equal(tours(said), 0);
    assert.equal(covered(await k.ask('onboarding-start', 'onboarding')), true, 'the button in Customize');
  });

  test('a finished account never comes back: not after a restart, not when the session has run out; the tour starts once', async (t) => {
    const home = newHome(t), mail = await mailService(t);
    let k = await start(t, { home, env: mail.env }), said = await k.ask('onboarding-check', 'onboarding');
    assert.equal(covered(said), true);
    const { origin } = new URL(signIn(said).url);
    const post = async (path, body) => (await fetch(`${origin}/api/onboarding/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    const email = 'someone@example.com';
    assert.equal((await post('request-code', { email })).ok, true);
    const { setupToken } = await post('verify-code', { email, code: /\b(\d{6})\b/.exec(mail.mails[0].split('text/plain')[1])[1] });
    assert.equal((await post('set-password', { setupToken, password: 'a long password' })).ok, true);
    said = await k.ask('onboarding-done', 'onboarding');
    assert.equal(covered(said), false, 'Continue on the welcome card');
    assert.equal(tours(said), 1);
    await k.ask('tour-done done first');
    await k.stop();
    const file = join(dataFolder(home), 'onboarding-account.json'), kept = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...kept, sessions: kept.sessions.map((s) => ({ ...s, expiresAt: 1 })) }));
    k = await start(t, { home, env: mail.env }); said = await k.ask('onboarding-check', 'onboarding');
    assert.equal(covered(said), false, 'a month later');
    assert.equal(signIn(said).complete, true);
    assert.equal(tours(said), 0);
  });

  test('a mail service that is set up but does not work covers nothing', async (t) => {
    const mail = await mailService(t);
    for (const [what, env] of [['nobody answers', { ...mail.env, SMTP_PORT: '9' }], ['it refuses the login', { ...mail.env, SMTP_PASS: 'an old login' }]]) {
      const k = await start(t, { home: newHome(t), env }), said = await k.ask('onboarding-check', 'onboarding');
      assert.equal(covered(said), false, what);
      assert.equal(tours(said), 1, what);
      assert.equal(signIn(await k.ask('onboarding-status', 'onboarding')).mail, false, `${what}: Customize says so`);
      await k.stop();
    }
  });
});
