#!/usr/bin/env tsx
// HALL OF FAME CONTRIBUTORS proof — accepting a public idea PUBLISHES permanent contributor credit,
// and that credit is bound to a SERVER-OWNED identity, never a caller-supplied, reusable contributorId
// (Codex 3827476927). Before the fix, POST /idea trusted body.contributorId: an unauthenticated caller
// could submit under an EXISTING contributor's id, the contributor insert was skipped as a duplicate,
// and withDerivedCounts() counted the attacker's idea toward that contributor's permanent credit. The
// fix derives the credit key from the session — an authenticated submission is bound to its own
// account (accumulating idempotently); a guest gets a fresh server-generated id per submission (its own
// credited identity, unable to target or accumulate under anyone else's). Hermetic: temp dir, loopback.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(fileURLToPath(new URL('../../server/package.json', import.meta.url)));
const express = require('express');

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'hof-contributors-'));
  // env must be set BEFORE the route module first constructs its file-backed ledger.
  process.env.SOLOMON_OPENDEV_DIR = dataDir;

  const { hallOfFameRouter } = await import('../../server/src/routes/hall-of-fame.js') as any;

  const app = express();
  // Mirror the production mount: optional-auth populates req.solomonAuthSession when a session is present.
  // Here a test may authenticate by sending x-test-account (bound to that account id) — exactly the seam
  // getRequestAuthenticatedSession reads. No header ⇒ a guest.
  app.use('/api/hall-of-fame', (req: any, _res: any, next: any) => {
    const acct = req.headers['x-test-account'];
    if (acct) req.solomonAuthSession = { account: { id: acct, role: 'MERCHANT', accountStatus: 'ACTIVE' } };
    next();
  }, express.json({ limit: '1mb' }), hallOfFameRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}/api/hall-of-fame`;
  const get = () => fetch(base + '/').then((r) => r.json());
  const post = (body: unknown, account?: string) =>
    fetch(base + '/idea', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(account ? { 'x-test-account': account } : {}) },
      body: JSON.stringify(body),
    });

  try {
    // ── Clean deployment: no contributors, empty hall of fame ──
    let view = await get();
    assert.equal(view.contributors, 0, 'a clean deployment starts with zero contributors');
    assert.equal(view.hallOfFame.length, 0, 'a clean deployment starts with an empty hall of fame');

    // ── A guest submission still PUBLISHES a credited contributor (hall of fame non-empty) ──
    const first = await post({ contributorId: 'c1', displayName: 'Yordi', organizationName: 'Orosolu LLC', title: 'Merchant onboarding wizard', descriptionPlain: 'A guided flow' });
    assert.equal(first.status, 200, 'a valid guest idea submission is accepted');
    view = await get();
    assert.ok(view.contributors >= 1, 'after POST /idea the ledger reports contributors >= 1 (credit is published)');
    assert.ok(view.hallOfFame.some((h: any) => h.displayName === 'Yordi'), 'the submitting contributor appears in the hall of fame');

    // ── SECURITY (the fix): a SECOND guest submission claiming the SAME body.contributorId 'c1' does
    // NOT accumulate under the first submitter — the body id is ignored and a fresh server-owned
    // identity is minted. So an attacker can never grow (or hijack) another contributor's credit by
    // reusing their id. Both guest submissions exist as SEPARATE credited identities. ──
    const hijack = await post({ contributorId: 'c1', displayName: 'Attacker-as-Yordi', title: 'Claiming c1 credit', descriptionPlain: 'should not merge into c1' });
    assert.equal(hijack.status, 200, 'the second guest submission is accepted (but under its own identity)');
    view = await get();
    assert.equal(view.contributors, 2, 'a guest reusing another contributorId gets a SEPARATE server-owned identity, not accumulation (pre-fix: stayed 1, credited to the victim)');
    assert.equal(view.ideas, 2, 'both guest ideas are recorded');

    // ── An AUTHENTICATED contributor accumulates idempotently under their OWN account: two submissions
    // from account 'acct-sam' credit ONE contributor, not two. ──
    await post({ displayName: 'Sam', title: 'Sam idea one', descriptionPlain: 'first' }, 'acct-sam');
    await post({ displayName: 'Sam', title: 'Sam idea two', descriptionPlain: 'second' }, 'acct-sam');
    view = await get();
    assert.equal(view.contributors, 3, 'two submissions from the same account add exactly ONE contributor (idempotent by server-owned account identity)');
    assert.equal(view.ideas, 4, 'both of the authenticated contributor\'s ideas are recorded');

    // ── A DIFFERENT authenticated account is a distinct contributor; and it CANNOT claim Sam's credit
    // by sending Sam's account id in the body (body.contributorId is ignored entirely). ──
    await post({ contributorId: 'acct:acct-sam', displayName: 'Mallory', title: 'Trying to be Sam', descriptionPlain: 'ignored id' }, 'acct-mallory');
    view = await get();
    assert.equal(view.contributors, 4, 'a different account is a distinct contributor; a forged body contributorId cannot merge it into another account');
    assert.equal(view.ideas, 5, 'all five ideas are recorded in the ledger');

    console.log('hall-of-fame-contributors: PASS · credit is server-owned; guests cannot hijack/accumulate under a chosen id; accounts accumulate idempotently under their own identity');
  } finally {
    server.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
