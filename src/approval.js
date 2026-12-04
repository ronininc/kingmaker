// W4 approval path: turn a classified owner APPROVAL into the release
// record the W5 churn gate accepts for an 'ambiguous' park.
//
// Doctrine (Robbie, 2026-10-30): the approval is intent, never a
// hardcoded phrase — so the record carries the classifier's verdict and
// its evidence, not the words that happened to express it.
//
// The reserved-set line holds at BOTH ends: this module refuses to mint
// a record for any park category other than 'ambiguous' (the owner's
// spoken approval resolves what the gate's classifier could not clear),
// and W5's releaseByIntentApproval refuses the same way on its side.
// A reserved-set act (money-out, key-lifecycle, public-publishing,
// denylist, irreversible) releases ONLY on the file-drop owner release
// record (W5 release_parked) — never on a spoken approval.
'use strict';
const fs = require('fs');
const path = require('path');

const APPROVAL_RECORD_KIND = 'kingmaker.intent-approval/1';

/**
 * Build the intent-approval record for a parked job.
 * classification: a classifyIntent() result with kind 'approval'.
 * park: { job: <jobId>, category: <the parked job's gate category> }.
 * Throws on anything else — fail-closed at mint time.
 */
function approvalRecord(classification, park, opts = {}) {
  if (!classification || classification.kind !== 'approval') {
    throw new Error(`intent-approval record requires an APPROVAL classification, got ${classification && classification.kind}`);
  }
  if (!park || !park.job) throw new Error('an approval record names the parked job it releases');
  if (park.category !== 'ambiguous') {
    throw new Error(`intent approval cannot release a ${park.category} park — reserved-set acts release only on an owner release record; a spoken approval resolves only what the gate could not classify ('ambiguous')`);
  }
  return {
    job: park.job,
    kind: APPROVAL_RECORD_KIND,
    releasedBy: 'owner',
    channel: 'intent-approval',
    ackCategory: 'ambiguous',
    utterance: classification.utterance,
    evidence: (classification.evidence || []).map(e => e.feature),
    classifiedBy: 'w4.intent/1',
    at: opts.at || new Date().toISOString(),
  };
}

/**
 * Drop the record into a churn home (releases/<jobId>.intent-approval.json),
 * the same file discipline as the owner release record it sits alongside.
 * The churn home path is a parameter — this module is the SEAM between
 * the conversation surface and W5; it imports nothing from W5.
 * Returns { recordPath, record }.
 */
function dropIntentApproval(churnHome, classification, park, opts = {}) {
  const record = approvalRecord(classification, park, opts);
  const dir = path.join(churnHome, 'releases');
  fs.mkdirSync(dir, { recursive: true });
  const recordPath = path.join(dir, `${park.job}.intent-approval.json`);
  fs.writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  return { recordPath, record };
}

module.exports = { approvalRecord, dropIntentApproval, APPROVAL_RECORD_KIND };
