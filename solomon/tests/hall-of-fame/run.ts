#!/usr/bin/env tsx
// OPEN DEV HALL OF FAME + PUBLIC TELEMETRY proof — makes the North Star Lock's "Open Dev Hall of Fame /
// Public Idea Pot" real. Durable contributor credit + watermark; the weekly idea pot/draw; and — the key
// honesty invariant — the PUBLIC telemetry is GROUNDED: its counts are computed from the real audit passed
// in, never fabricated (two different inputs → two different faithful outputs). Hermetic.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  const m = await import('../../server/src/runtime/open-dev-hall-of-fame.js') as any;
  const { createContributor, createOpenDevIdea, canEnterWeeklyIdeaPot, markIdeaDrawn, drawAnnouncement, releaseAnnouncement, createPublicExpansionTelemetry, createFileOpenDev, createMemoryOpenDev } = m;

  // 1. Durable contributor credit + watermark.
  const c = createContributor({ contributorId: 'c1', displayName: 'Yordi', contributorType: 'PERSON', organizationName: 'Orosolu LLC', joinedAt: '2026-08-20T00:00:00.000Z' });
  assert.ok(c.hallOfFameVisible === true && /Yordi \/ Orosolu LLC/.test(c.publicCreditPlain) && /Ronin Inc/.test(c.publicCreditPlain), 'a contributor gets durable, watermarked public credit');

  // 2. Idea pot eligibility + draw.
  const idea = createOpenDevIdea({ ideaId: 'i1', contributorId: 'c1', displayName: 'Yordi', organizationName: 'Orosolu LLC', title: 'Merchant onboarding wizard', descriptionPlain: 'A guided flow', submittedAt: '2026-08-20T00:00:00.000Z' });
  assert.ok(idea.status === 'SUBMITTED' && idea.roninWatermark === 'Ronin Inc.' && idea.noPriceIncreaseFromContribution === true, 'a submitted idea carries the watermark + no-price-increase');
  assert.equal(canEnterWeeklyIdeaPot(idea), true, 'a submitted idea is eligible for the weekly pot');
  const drawn = markIdeaDrawn(idea, '2026-08-21T00:00:00.000Z');
  assert.ok(drawn.status === 'DRAWN' && canEnterWeeklyIdeaPot(drawn) === false, 'a drawn idea leaves the pot');
  assert.match(drawAnnouncement(drawn), /Merchant onboarding wizard.*Orosolu LLC/, 'the draw announcement credits the contributor');
  assert.match(releaseAnnouncement(drawn), /Released: Merchant onboarding wizard/, 'the release announcement names the work');

  // 3. PUBLIC TELEMETRY IS GROUNDED — counts come from the input audit, never invented.
  const t1 = createPublicExpansionTelemetry({ generatedAt: '2026-08-20T00:00:00.000Z', audit: { proven: 30, inProgress: 57, missing: 11 }, publicContributionExpansionCount: 2, lastReleasedAt: '2026-08-19T00:00:00.000Z', activeIdea: drawn, basisPlain: 'Aug 20 code audit' });
  assert.ok(t1.provenCount === 30 && t1.inProgressCount === 57 && t1.missingCount === 11 && t1.totalAudited === 98, 'telemetry reflects the exact audit passed in');
  assert.equal(t1.provenFraction, 0.306, 'the proven fraction is computed, not asserted');
  assert.ok(t1.timeSinceLastReleaseMs === 86400000 && /Orosolu LLC/.test(t1.activeContributorCreditPlain), 'time-since-release + active contributor credit are real');
  // A DIFFERENT audit yields a DIFFERENT, faithful output — proving nothing is hardcoded/fabricated.
  const t2 = createPublicExpansionTelemetry({ generatedAt: '2026-08-20T00:00:00.000Z', audit: { proven: 50, inProgress: 40, missing: 10 }, publicContributionExpansionCount: 5, basisPlain: 'later audit' });
  assert.ok(t2.provenCount === 50 && t2.totalAudited === 100 && t2.provenFraction === 0.5, 'different real numbers → different telemetry (grounded, never invented)');

  // 4. No customer data in a public Hall of Fame record.
  const led = createMemoryOpenDev();
  led.addContributor(c); led.addIdea(idea);
  const hof = led.hallOfFame();
  assert.ok(hof.length === 1 && !('email' in hof[0]) && !('customerData' in hof[0]) && /Yordi/.test(hof[0].publicCreditPlain), 'the public Hall of Fame carries credit only — no customer data');

  // 5. Durable across a "restart".
  const dir = mkdtempSync(join(tmpdir(), 'opendev-'));
  try {
    const f = createFileOpenDev(dir);
    f.addContributor(c); f.addIdea(idea);
    const reopened = createFileOpenDev(dir);
    assert.ok(reopened.contributors().length === 1 && reopened.ideas().length === 1 && reopened.hallOfFame().length === 1, 'contributors + ideas persist across a restart');
  } finally { rmSync(dir, { recursive: true, force: true }); }

  console.log('HALL_OF_FAME PASS · durable watermarked contributor credit; weekly idea pot + draw/release announcements; PUBLIC telemetry grounded in the real audit (two inputs → two faithful outputs, never fabricated); no customer data in public records; durable across restart.');
}

main().catch((error) => { console.error(error); process.exit(1); });
