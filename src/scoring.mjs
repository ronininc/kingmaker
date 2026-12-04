// scoring.mjs — deterministic best-fit scoring over the REAL registry.
//
// Every desk is scored against the task on five grounded signals, all
// computed from the registry entry itself — including the desk's full
// EMBEDDED definition body (registry field `definition.body`), never the
// slug alone:
//
//   name_match        task tokens hitting the desk's core name tokens
//                     (postgres-expert -> "postgres"): the strongest signal.
//   title_match       task tokens in the desk's title.
//   purpose_match     distinct task tokens in the desk's purpose text.
//   trigger_match     distinct task tokens in the desk's trigger clause
//                     ("Trigger when …" — the desk's own statement of when
//                     it applies).
//   definition_match  distinct task tokens present in the embedded
//                     definition body, plus a capped frequency component
//                     (a desk that returns to the task's terms throughout
//                     its method outranks one that mentions them once).
//   class_bonus       the desk's taxonomy class == the task's class.
//   hint_bonus        explicit caller hints (domain token / keywords).
//
// Determinism: integer arithmetic only; ranking sorts by score DESC then
// desk name ASC. Same registry + same task => same ranking, always.

import { tokenize, tokenSet, tokenCounts, coreTokens } from './text.mjs';
import { classifyAgent } from './taxonomy.mjs';

export const WEIGHTS = {
  namePerToken: 10, nameCap: 20,
  // A core name token owned by exactly ONE desk in the registry is a
  // direct address ("Stripe" names stripe-expert; "payment" names a
  // whole family). Unique-name matches earn this bonus.
  uniqueNameBonus: 5,
  // The task names the desk's ENTIRE core (stripe-expert's whole core is
  // "stripe"; payment-integration's is "payment integration" and only
  // half matched). Full coverage earns this bonus.
  fullCoreCoverageBonus: 4,
  titlePerToken: 3, titleCap: 6,
  purposePerToken: 3, purposeCap: 15,
  triggerPerToken: 2, triggerCap: 10,
  definitionPerToken: 1, definitionCap: 10,
  definitionFreqPerHit: 1, definitionFreqCap: 4,
  classBonus: 6,
  hintDomain: 12,
  hintKeywordPerToken: 4, hintKeywordCap: 12,
};

// Precompute per-desk token structures once per registry load.
export function indexRegistry(registry) {
  const tools = registry.tools ?? registry;
  const coreFreq = new Map();
  for (const entry of tools) {
    for (const tok of new Set(coreTokens(entry.name))) {
      coreFreq.set(tok, (coreFreq.get(tok) ?? 0) + 1);
    }
  }
  return tools.map((entry) => ({
    entry,
    name: entry.name,
    tool_name: entry.tool_name,
    core: coreTokens(entry.name),
    coreFreq,
    titleSet: tokenSet(entry.title ?? ''),
    purposeSet: tokenSet(entry.purpose ?? ''),
    triggerSet: tokenSet(entry.trigger ?? ''),
    definitionCounts: tokenCounts(entry.definition?.body ?? ''),
    deskClass: classifyAgent(entry).classId,
  }));
}

export function scoreDesk(indexed, taskTokens, taskClass, hints = {}) {
  const taskSet = new Set(taskTokens);
  const breakdown = {
    name_match: 0, unique_name: 0, title_match: 0, purpose_match: 0,
    trigger_match: 0, definition_match: 0, class_bonus: 0, hint_bonus: 0,
  };
  const matched = { name: [], purpose: [], trigger: [], definition: [] };

  for (const tok of indexed.core) {
    if (taskSet.has(tok)) {
      breakdown.name_match += WEIGHTS.namePerToken;
      if ((indexed.coreFreq?.get(tok) ?? 0) === 1) breakdown.unique_name += WEIGHTS.uniqueNameBonus;
      matched.name.push(tok);
    }
  }
  breakdown.name_match = Math.min(breakdown.name_match, WEIGHTS.nameCap);
  if (indexed.core.length > 0 && matched.name.length === indexed.core.length) {
    breakdown.unique_name += WEIGHTS.fullCoreCoverageBonus;
  }

  for (const tok of taskSet) {
    if (indexed.titleSet.has(tok)) breakdown.title_match += WEIGHTS.titlePerToken;
    if (indexed.purposeSet.has(tok)) { breakdown.purpose_match += WEIGHTS.purposePerToken; matched.purpose.push(tok); }
    if (indexed.triggerSet.has(tok)) { breakdown.trigger_match += WEIGHTS.triggerPerToken; matched.trigger.push(tok); }
    const freq = indexed.definitionCounts.get(tok) ?? 0;
    if (freq > 0) {
      breakdown.definition_match += WEIGHTS.definitionPerToken;
      // Frequency component: +1 once a token recurs at least 4 times in
      // the body (sustained treatment, not a passing mention), capped by
      // definitionFreqCap through the total below.
      if (freq >= 4) breakdown.definition_match += WEIGHTS.definitionFreqPerHit;
      matched.definition.push(tok);
    }
  }
  breakdown.title_match = Math.min(breakdown.title_match, WEIGHTS.titleCap);
  breakdown.purpose_match = Math.min(breakdown.purpose_match, WEIGHTS.purposeCap);
  breakdown.trigger_match = Math.min(breakdown.trigger_match, WEIGHTS.triggerCap);
  breakdown.definition_match = Math.min(breakdown.definition_match, WEIGHTS.definitionCap + WEIGHTS.definitionFreqCap);

  if (taskClass && taskClass !== 'general-engineering' && indexed.deskClass === taskClass) {
    breakdown.class_bonus = WEIGHTS.classBonus;
  }

  if (hints.domain) {
    const d = String(hints.domain).toLowerCase();
    if (indexed.core.includes(d) || indexed.name === d || indexed.tool_name === d) {
      breakdown.hint_bonus += WEIGHTS.hintDomain;
    }
  }
  if (Array.isArray(hints.keywords)) {
    const kw = new Set(tokenize(hints.keywords.join(' ')));
    let hits = 0;
    for (const tok of kw) {
      if (indexed.purposeSet.has(tok) || indexed.definitionCounts.has(tok)) hits += 1;
    }
    breakdown.hint_bonus += Math.min(hits * WEIGHTS.hintKeywordPerToken, WEIGHTS.hintKeywordCap);
  }

  const score = Object.values(breakdown).reduce((a, b) => a + b, 0);
  return { name: indexed.name, tool_name: indexed.tool_name, deskClass: indexed.deskClass, score, breakdown, matched };
}

/** Rank all desks for a task. Returns the full ranked list (score desc, name asc). */
export function rankDesks(index, taskText, taskClass, hints = {}) {
  const taskTokens = tokenize(`${taskText ?? ''} ${hints.domain ?? ''} ${(hints.keywords ?? []).join(' ')}`);
  const scored = index.map((d) => scoreDesk(d, taskTokens, taskClass, hints));
  scored.sort((a, b) => (b.score - a.score) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return scored;
}
