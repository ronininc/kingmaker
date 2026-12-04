// lib/standing-rules.mjs — K Office: the standing-rule record. The autonomy loop's memory
// (docs/AUTONOMY-LOOP-SPEC.md §4 and §5, gap 3): the ONE place standing rules live — the reserved set's
// home file (§2) and the accumulated answers to instruction calls (§4). Daemons read this record; the
// loop appends to it; nobody keeps a private copy of a rule.
//
// Why it exists: an instruction call happens when a daemon hits a case no standing rule covers. The
// owner answers once, on the call. That answer is written here as a standing rule — scope, subject,
// decision, and provenance (which proposal, which call) — and from then on the case is covered: the
// runner consults this record before parking a job as an instruction proposal, a covered case proceeds
// under the recorded decision, and the office never asks the same question twice. The measure of the
// record is that the owner's questions get rarer over time, because every answer is kept.
//
// The rules baked in here, none of them optional:
//   • One representation. The record is one file — standing-rules.json, beside the office's seat
//     tokens and ledger — rewritten atomically, never kept in two places. Recording and striking are
//     ledgered in the office's one append-only ledger (rule-recorded / rule-struck), so the record's
//     history reads in the same chain as everything else the office does.
//   • Rules cover instruction-class cases ONLY. The reserved set (spec §2) always escalates — no
//     standing rule pre-answers a money-out, key-lifecycle, publishing, denylist, or irreversible
//     question, and the runner never consults this record for one. A rule's decision is data the
//     case's handler interprets; this record stores the owner's words, it does not improvise on them.
//   • Provenance is mandatory. A rule names the proposal that produced it (and the call, when the
//     relay names one). An answer with no proposal behind it is an order with no question — refused.
//   • Striking is how a rule ends. A struck rule stays in the record, marked struck with its time and
//     reason — the office remembers that the case was answered and un-answered — and it never applies
//     again: lookups skip it, so revocation takes effect on the next job, mid-run or not. (Striking a
//     rule that touches a reserved class is itself a reserved-class act — that judgment is the
//     caller's, per spec §4; this record keeps the act ledgered either way.)
//
// Store layout (inside the office store's dir, with the rest of the office's state):
//   standing-rules.json — { schema, rules: [{ id, scope, subject, decision, provenance, recordedAt, struck }] }

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const K_OFFICE_RULES_SCHEMA = 'kingmaker.k-office/standing-rules/1';

/** The standing-rule record's file inside the office store's dir. */
export const standingRulesFile = (dir) => join(dir, 'standing-rules.json');

const checkCase = (scope, subject) => {
  if (typeof scope !== 'string' || !scope) throw new Error('a standing rule names its scope');
  if (typeof subject !== 'string' || !subject) throw new Error('a standing rule names its subject');
};

/** Read the record. A missing file is an empty record — the office has simply never been asked. */
export function loadStandingRules(dir) {
  try {
    const parsed = JSON.parse(readFileSync(standingRulesFile(dir), 'utf8'));
    return { schema: K_OFFICE_RULES_SCHEMA, rules: Array.isArray(parsed.rules) ? parsed.rules : [] };
  } catch {
    return { schema: K_OFFICE_RULES_SCHEMA, rules: [] };
  }
}

const saveStandingRules = (dir, record) => {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.standing-rules.${randomBytes(6).toString('base64url')}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, standingRulesFile(dir)); // atomic: a daemon never reads a half-written rule
};

/**
 * The live rule covering a case — exact match on scope + subject, struck rules skipped — or null.
 * Read fresh from the file on every call: a rule recorded or struck a moment ago applies NOW, which
 * is what makes striking a working brake instead of a note for the next restart.
 */
export function findStandingRule(dir, { scope, subject } = {}) {
  if (typeof scope !== 'string' || !scope || typeof subject !== 'string' || !subject) return null;
  return loadStandingRules(dir).rules.find((r) => !r.struck && r.scope === scope && r.subject === subject) ?? null;
}

/**
 * Record the owner's answer as a standing rule. `decision` is the answer as data, stored verbatim —
 * the case's handler interprets it when the rule applies. `provenance.proposal` is required (which
 * proposal the answer resolved); `provenance.call` names the call when the relay has one. A case that
 * already has a live rule is refused: the office does not stack two answers to one question — strike
 * the old rule first, so the record always shows exactly one live answer per case.
 */
export function recordStandingRule(store, { scope, subject, decision, provenance = {} } = {}, { now = Date.now } = {}) {
  if (!store || typeof store.ledger !== 'function' || !store.dir) throw new Error('recordStandingRule needs an office store');
  checkCase(scope, subject);
  if (decision === undefined) throw new Error('a standing rule records the decision — the owner\'s answer, as data');
  if (typeof provenance?.proposal !== 'string' || !provenance.proposal) throw new Error('a standing rule names the proposal that produced it');
  const existing = findStandingRule(store.dir, { scope, subject });
  if (existing) throw new Error(`case already covered by ${existing.id} — strike it before recording a new answer`);
  const rule = {
    id: `rule-${randomBytes(9).toString('base64url')}`,
    scope, subject, decision,
    provenance: { proposal: provenance.proposal, call: provenance.call ?? null },
    recordedAt: now(), struck: null,
  };
  const record = loadStandingRules(store.dir);
  record.rules.push(rule);
  saveStandingRules(store.dir, record);
  store.ledger({ type: 'rule-recorded', rule: rule.id, scope, subject, proposal: rule.provenance.proposal, call: rule.provenance.call });
  return rule;
}

/**
 * Strike a rule by id: it stops applying from this moment and stays in the record, marked, with the
 * reason. Returns true when a live rule was struck; false when the id is unknown or already struck.
 */
export function strikeStandingRule(store, { rule: id, note = null, by = null } = {}, { now = Date.now } = {}) {
  if (!store || typeof store.ledger !== 'function' || !store.dir) throw new Error('strikeStandingRule needs an office store');
  const record = loadStandingRules(store.dir);
  const rule = record.rules.find((r) => r.id === id);
  if (!rule || rule.struck) return false;
  rule.struck = { at: now(), note, by };
  saveStandingRules(store.dir, record);
  store.ledger({ type: 'rule-struck', rule: rule.id, scope: rule.scope, subject: rule.subject, note, by });
  return true;
}
