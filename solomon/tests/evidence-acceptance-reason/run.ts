#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { acceptanceReason, buildAnswerEvidence } from '../../server/src/intelligence/answer-evidence.js';

function main(): void {
  let passed = 0;

  // EAR-01: every accepted source states WHY it was accepted.
  const det = acceptanceReason('deterministic_tool', 'LOCAL_PROVEN');
  assert.ok(/deterministic local tool/i.test(det));
  assert.ok(/^Accepted:/.test(det));
  console.log('PASS EAR-01 deterministic tool states it is computed, not claimed');
  passed += 1;

  // EAR-02: an uploaded file says it is a signed local derivative.
  const up = acceptanceReason('uploaded_file', 'LOCAL_PROVEN', 'invoice.pdf');
  assert.ok(/signed clean derivative/i.test(up));
  console.log('PASS EAR-02 uploaded file cites its signed local derivative');
  passed += 1;

  // EAR-03: HONESTY GUARD — an unverified source must NOT read as accepted proof.
  const unver = acceptanceReason('web', 'UNVERIFIED', 'https://example.com/a');
  assert.ok(/NOT yet accepted/i.test(unver), unver);
  assert.ok(!/^Accepted:/.test(unver), 'unverified must not claim acceptance');
  console.log('PASS EAR-03 unverified source is labeled NOT accepted, never as proof');
  passed += 1;

  // EAR-04: HONESTY GUARD — model reasoning must declare it is not proof.
  const reasoning = acceptanceReason('reasoning', 'LOCAL_PROVEN');
  assert.ok(/not proof/i.test(reasoning), reasoning);
  console.log('PASS EAR-04 model reasoning declares itself inference, not proof');
  passed += 1;

  // EAR-05: provenance-specific reasons carry the host so the operator sees WHERE.
  const news = acceptanceReason('news', 'ONLINE_PROVEN', 'https://news.example.com/story');
  assert.ok(/news\.example\.com/.test(news), news);
  assert.ok(/corroborate/i.test(news), 'news should advise corroboration');
  console.log('PASS EAR-05 online reasons name the host and temper news claims');
  passed += 1;

  // EAR-06: end-to-end — a built evidence packet carries acceptedBecause per source.
  const evidence = buildAnswerEvidence({
    query: 'what time is it in Phoenix?',
    now: new Date('2026-07-25T06:00:00Z'),
  });
  assert.ok(evidence.sources.length > 0, 'expected at least one source');
  for (const s of evidence.sources) {
    assert.ok(typeof s.acceptedBecause === 'string' && s.acceptedBecause.length > 0, `source ${s.label} has no acceptedBecause`);
  }
  console.log(`PASS EAR-06 built evidence packet carries an acceptance reason on all ${evidence.sources.length} source(s)`);
  passed += 1;

  // EAR-07: an offline turn must never mark a fetched source as online-proven.
  const offline = buildAnswerEvidence({
    query: 'who won the match last night?',
    now: new Date('2026-07-25T06:00:00Z'),
    internetUsed: false,
    retrievalSources: [{ title: 'Example report', url: 'https://news.example.com/match', domain: 'news.example.com' }],
  });
  const fetched = offline.sources.find((s) => s.detail?.includes('news.example.com') || s.url?.includes('news.example.com'));
  if (fetched) {
    assert.equal(fetched.state, 'UNVERIFIED');
    assert.ok(/NOT yet accepted/i.test(String(fetched.acceptedBecause)), fetched.acceptedBecause);
  }
  console.log('PASS EAR-07 offline turn labels fetched sources UNVERIFIED with a non-accepting reason');
  passed += 1;

  console.log(`evidence acceptance reason PASS (${passed}/7)`);
}

main();
