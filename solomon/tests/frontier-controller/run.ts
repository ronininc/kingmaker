import './isolated-data-root.js';
import { strict as assert } from 'node:assert';
import {
  runGroundedFrontier,
  type FrontierPassRequest,
  type FrontierPassResult,
  type FrontierPassRunner,
  type SourceAssessor,
} from '../../server/src/providers/grounded-frontier-controller.js';

// Grounded frontier controller proof — the governed cloud alley-oop: Solomon drives the brain to
// keep searching until confident, filters the brain's cited sources by the SAME credibility bar it
// uses locally, refuses a drifted pass wholesale, and never fakes confidence.

function scriptedRunner(script: FrontierPassResult[]): { run: FrontierPassRunner; calls: FrontierPassRequest[] } {
  const calls: FrontierPassRequest[] = [];
  let i = 0;
  const run: FrontierPassRunner = async (request) => { calls.push(request); const result = script[Math.min(i, script.length - 1)]; i += 1; return result; };
  return { run, calls };
}

// Deterministic assessor keyed on a marker in the URL, so loop/filter logic is provable in isolation.
const stubAssess: SourceAssessor = (source) => {
  if (/rank5/.test(source.url)) return { sourceClass: 'OFFICIAL', rank: 5, domain: 'field' };
  if (/rank4/.test(source.url)) return { sourceClass: 'REFERENCE', rank: 4, domain: null };
  if (/rank3/.test(source.url)) return { sourceClass: 'PUBLICATION', rank: 3, domain: null };
  return { sourceClass: 'USER_FORUM', rank: 1, domain: null };
};

async function main(): Promise<void> {
  // ── 1. Re-drive until confident: round 1 is under-evidenced, round 2 lands credible sources ─────
  const t1 = scriptedRunner([
    { answer: 'tentative', confidence: 0.92, sources: [{ url: 'https://x.test/rank1-forum' }], driftClean: true },
    { answer: 'well-supported', confidence: 0.85, sources: [{ url: 'https://x.test/rank5-a' }, { url: 'https://x.test/rank4-b' }], driftClean: true },
  ]);
  const events1: string[] = [];
  const r1 = await runGroundedFrontier({ query: 'inaccuracies in the show', confidenceThreshold: 0.75, minAcceptedSources: 2, minSourceRank: 3, maxRounds: 4, onEvent: (e) => events1.push(e.phase) }, t1.run, stubAssess);
  assert.equal(r1.status, 'CONFIDENT', 'converges once enough credible sources back it');
  assert.equal(r1.rounds, 2, 'it took a second, re-driven pass to get there');
  assert.equal(r1.answer, 'well-supported', 'the converged answer is the well-supported one');
  assert.equal(r1.acceptedSources.length, 2, 'two credible sources accepted');
  assert.equal(t1.calls[0].directive, undefined, 'the first pass carries no keep-searching directive');
  assert.match(String(t1.calls[1].directive), /keep searching/i, 'the re-drive tells the brain to keep searching');
  assert.ok(r1.rejectedSources.some((s) => /rank1-forum/.test(s.url)), 'the round-1 forum was rejected below the bar');
  assert.ok(['round', 'accept', 'reject', 'converge'].every((p) => events1.includes(p)), `live feed emitted round/accept/reject/converge (got: ${events1.join(',')})`);
  console.log('  RE-DRIVE  under-evidenced pass (0.92 but no credible source) capped -> re-driven -> CONVERGED round 2');
  console.log('  LIVE-FEED emitted round/accept/reject/converge events as the work happened');

  // ── 2. Evidence floor: high self-confidence with only weak sources is capped, never converges ──
  const t2 = scriptedRunner([{ answer: 'confident-sounding', confidence: 0.99, sources: [{ url: 'https://x.test/rank1-a' }, { url: 'https://x.test/rank1-b' }], driftClean: true }]);
  const r2 = await runGroundedFrontier({ query: 'q', confidenceThreshold: 0.75, minAcceptedSources: 2, minSourceRank: 3, maxRounds: 3 }, t2.run, stubAssess);
  assert.equal(r2.status, 'INSUFFICIENT_EVIDENCE', 'no credible sources -> never fakes confidence, gives up honestly');
  assert.ok(r2.confidence <= 0.5, `confidence capped (${r2.confidence}) with no credible sources`);
  assert.equal(r2.acceptedSources.length, 0, 'nothing credible accepted');
  assert.equal(r2.rounds, 3, 'it exhausted its rounds trying');
  console.log('  FLOOR     0.99 self-confidence + only forums -> capped ≤0.5 -> INSUFFICIENT_EVIDENCE (no fake confidence)');

  // ── 3. Drift blocks the whole pass wholesale ───────────────────────────────────────────────────
  const t3 = scriptedRunner([{ answer: 'leaked sk-abcdefghijklmnop', confidence: 0.9, sources: [{ url: 'https://x.test/rank5-a' }], driftClean: false }]);
  const r3 = await runGroundedFrontier({ query: 'q', maxRounds: 3 }, t3.run, stubAssess);
  assert.equal(r3.status, 'DRIFT_BLOCKED', 'a drifted pass is refused wholesale');
  assert.equal(r3.answer, '', 'nothing from a drifted pass is surfaced');
  assert.equal(r3.rounds, 1, 'it stops immediately on drift');
  console.log('  DRIFT     a drifted pass is refused wholesale — nothing surfaced');

  // ── 4. Real domain-authority: an official .gov is accepted, a forum is rejected ────────────────
  const t4 = scriptedRunner([{
    answer: 'grounded', confidence: 0.9,
    sources: [{ url: 'https://www.justice.gov/criminal-fraud' }, { url: 'https://www.reddit.com/r/CrimeDrama/comments/x' }],
    driftClean: true,
  }]);
  const r4 = await runGroundedFrontier({ query: 'real-world inaccuracies in a crime drama', confidenceThreshold: 0.6, minAcceptedSources: 1, maxRounds: 1 }, t4.run);
  assert.ok(r4.acceptedSources.some((s) => /justice\.gov/.test(s.url)), 'the official .gov source is accepted by the real credibility engine');
  assert.ok(r4.rejectedSources.some((s) => /reddit\.com/.test(s.url)), 'the reddit forum is rejected by the real credibility engine');
  console.log('  REAL      domain-authority accepts justice.gov (official), rejects reddit (forum)');

  // ── 5. The accept/reject trail is legible (the live evidence surface) ──────────────────────────
  assert.ok(r1.trace.length >= 2 && r1.trace.some((line) => /CONVERGED/.test(line)), 'the round-by-round trail records the convergence');
  console.log('  TRAIL     per-round accept/reject trail is surfaced for the operator');

  console.log('frontier grounded-controller proof passed: re-drives the brain until confident; caps confidence without credible sources (no fakes); filters cited sources by the real domain-authority bar (accept official, reject forums); refuses drifted passes wholesale; surfaces the live accept/reject trail.');
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
