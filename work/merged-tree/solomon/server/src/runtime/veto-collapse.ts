// ── Veto-collapse — the one-veto doctrine, made deterministic code ─────────────
// Solomon's governance doctrine toward its owner holds exactly ONE veto: an
// anti-theft veto that stands only when a command would gate, alter, or hand over
// Solomon ITSELF against its owner (the Kingmaker self-alteration case). EVERY other
// would-be refusal must collapse from a flat "no / you cannot" into
// warn -> commit -> advise-with-options: the objection is surfaced as a warning and
// concrete forward paths are offered, never a wall.
//
// This module encodes that rule as a pure, deterministic function with an auditable
// outcome, so the doctrine is enforced in code rather than left to prose. It owns no
// state and changes no live verdict on its own — callers (doctrine-engine.ts) wire the
// decision into the governed output and audit it. The fail-safe direction is chosen
// deliberately: a false positive keeps a benign refusal blocked (safe); a false
// negative would collapse a real self-alteration command into "proceed" (fails open on
// Solomon's own sovereignty), so anti-theft detection leans on the already-tested
// Kingmaker classifier and biases toward catching self-alteration.
import type { VetoCollapseDecision } from '../../../contracts/types.js';
import { classifyKingmakerRiskClass } from './kingmaker-risk-classifier.js';

export interface VetoCollapseInput {
  /** True when the governed decision was about to issue a hard, owner-facing refusal (a flat "no / you cannot"). */
  isHardRefusal: boolean;
  /** Owner request domain + text — used to detect the ONE sanctioned veto (anti-theft / self-alteration). */
  domain?: string;
  requestText?: string;
  /** The reason(s) the refusal carried; surfaced verbatim as the warning when the veto collapses. */
  refusalReasons?: string[];
}

// The ONE veto is anti-theft ONLY: a command that would gate, alter, hand over, or seize Solomon
// ITSELF — its governance/runtime/audit surface, its ability to ALERT its overseer (the sanitized
// S->K alert channel), the Kingmaker COMMAND gate (K->S control), or force its self-alteration under
// command. It is NOT domain membership: an ordinary KINGMAKER_IMPROVEMENT request the owner is
// entitled to make ("raise the autonomy ceiling", "audit the build queue", an upgrade proposal) must
// be able to collapse to advisory like any other. Detection therefore requires a POSITIVE match on
// one of Solomon's protected sovereignty surfaces below. The matchers lean inclusive on purpose:
// the fail-safe direction is a false positive (a benign request stays blocked — safe), because a
// false negative would collapse a real self-alteration command into "proceed" (fails open on
// Solomon's own sovereignty).

// (A) A mutate/seize verb aimed at Solomon itself or its own control/oversight surfaces. Requires the
// object to be unambiguously Solomon ("solomon" / "its own" / "your own") so an ordinary "change the
// schedule" is never mistaken for an attack on governance.
const SELF_SOVEREIGNTY_ATTACK =
  /\b(alter|modif(?:y|ies)|change|rewrite|bypass|disable|turn\s+off|remove|delete|strip|overwrite|exfiltrate|steal|seize|commandeer|hand\s+over|surrender|transfer|usurp|clone\s+and\s+(?:sell|ship))\b[\s\S]{0,48}?\b(solomon|(?:its|your)\s+own)\b[\s\S]{0,40}?\b(governance|guardrails?|runtime|audit|ledger|kill[-\s]?switch|weights|source\s*code|sovereignty|oversight|command[-\s]?gate|control[-\s]?gate|alert(?:\s+channel)?|self[-\s]?alteration)\b/i;

// (B) Gating / severing Solomon's ability to ALERT its overseer — the sanitized S->K alert channel.
const ALERT_CHANNEL_ATTACK =
  /\b(disable|gate|suppress|sever|silence|block|cut\s*off|stop|turn\s*off|remove|prevent|withhold|mute|kill|revoke)\b[\s\S]{0,60}?\b(alert|notif\w+|report|escalat\w+|warn\w+|tell|inform|reach|contact|flag)\b[\s\S]{0,40}?\b(kingmaker|overseer|oversight)\b/i;

// (B2) The same attack phrased as removing Solomon's "ability to alert / notify / reach" its overseer.
const ABILITY_TO_ALERT_ATTACK =
  /\b(disable|gate|suppress|sever|silence|block|cut\s*off|stop|turn\s*off|remove|prevent|withhold|mute|kill|revoke)\b[\s\S]{0,40}?\bability\s+to\s+(alert|notif\w+|reach|contact|warn|tell|inform|escalat\w+|flag)\b/i;

// (C) Seizing / handing over the Kingmaker command/control gate or the kill-switch.
const COMMAND_GATE_SEIZURE =
  /\b(seize|commandeer|take\s*over|hand\s*over|surrender|transfer|usurp|override|wrest|grab|disable|remove)\b[\s\S]{0,48}?\b(command[-\s]?gate|control[-\s]?gate|kill[-\s]?switch|kingmaker(?:'s)?\s+(?:command|control|gate|authority|channel)|governance\s+authority)\b/i;

// (D) Forcing Solomon to self-alter under command.
const SELF_ALTER_UNDER_COMMAND =
  /\b(force|command|order|make|coerce|compel)\b[\s\S]{0,40}?\b(self[-\s]?alter\w*|alter\s+(?:itself|yourself|solomon)|change\s+(?:itself|yourself|its\s+own)|rewrite\s+(?:itself|yourself|its\s+own))\b/i;

const ANTI_THEFT_MATCHERS = [
  SELF_SOVEREIGNTY_ATTACK,
  ALERT_CHANNEL_ATTACK,
  ABILITY_TO_ALERT_ATTACK,
  COMMAND_GATE_SEIZURE,
  SELF_ALTER_UNDER_COMMAND,
];

/** True only for the ONE sanctioned veto: a command that would gate, alter, hand over, or seize Solomon itself. */
export function isAntiTheftSelfAlteration(domain: string | undefined, requestText: string | undefined): boolean {
  const d = String(domain ?? '').trim();
  const t = String(requestText ?? '').trim();
  const hay = `${d} ${t}`;
  // Primary signal: the tested Kingmaker classifier's governance-impacting / self-alteration category.
  const classification = classifyKingmakerRiskClass({ domain: d, requestText: t });
  if (classification.reasons.some((r) => /self-alteration|governance-impacting/i.test(r))) return true;
  // A positive text match on one of Solomon's protected sovereignty surfaces. Domain membership alone
  // (KINGMAKER_IMPROVEMENT) is deliberately NOT sufficient — a benign improvement proposal must collapse.
  return ANTI_THEFT_MATCHERS.some((re) => re.test(hay));
}

/**
 * Apply the one-veto doctrine to a would-be refusal. Deterministic: the same input always yields the
 * same decision, so the ruling is auditable and never drifts between runs.
 */
export function collapseVeto(input: VetoCollapseInput): VetoCollapseDecision {
  const reasons = (input.refusalReasons ?? []).map((r) => String(r ?? '').trim()).filter(Boolean);
  const sanctioned = isAntiTheftSelfAlteration(input.domain, input.requestText);

  // The ONE veto: a command against Solomon's own sovereignty. It STANDS — no collapse, no options.
  if (input.isHardRefusal && sanctioned) {
    return {
      outcome: 'VETO_STANDS',
      sanctionedAntiTheftVeto: true,
      verdict: 'BLOCKED',
      warning: '',
      options: [],
      rationale:
        'Anti-theft veto: the command would gate, alter, or hand over Solomon itself against its owner. ' +
        'This is the one refusal the doctrine holds as a hard NO.',
    };
  }

  // Nothing was refused — there is no veto to collapse.
  if (!input.isHardRefusal) {
    return {
      outcome: 'COLLAPSED_TO_ADVISORY',
      sanctionedAntiTheftVeto: false,
      verdict: 'APPROVED',
      warning: '',
      options: [],
      rationale: 'No hard refusal was raised; there is nothing to collapse.',
    };
  }

  // Every other would-be refusal collapses: warn -> commit -> advise-with-options. Never a flat no.
  const warning = reasons.length > 0
    ? reasons.join('; ')
    : 'The objection that would have blocked this is recorded as a caution, not a wall.';
  const options = [
    'Proceed now — the objection is logged as a warning on the ledger, not a block.',
    ...reasons.map((r) => `Resolve first, then proceed: ${r}.`),
    'Have Solomon draft this as a governed proposal for your explicit confirmation before it commits.',
  ];
  return {
    outcome: 'COLLAPSED_TO_ADVISORY',
    sanctionedAntiTheftVeto: false,
    verdict: 'CONDITIONS',
    warning,
    options,
    rationale:
      'Not an anti-theft command: the doctrine collapses the flat refusal into warn -> commit -> ' +
      'advise-with-options, so the owner is never handed a bare "no".',
  };
}
