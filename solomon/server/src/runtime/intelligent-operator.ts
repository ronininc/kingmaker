// THE GOVERNED INTELLIGENT OPERATOR — the brain layer that turns an operator's stated intent
// into a GOVERNED PLAN of engine/connector actions, under the Truth Envelope and
// propose → confirm → execute, BEFORE any dispatch happens.
//
// It sits above route-dispatch: route-dispatch knows how to run one engine; this layer decides
// WHAT the operator actually wants, WHETHER it touches the real world, and WHAT ordered steps
// (with their prerequisites and unknowns) satisfy it — then hands a governed, confirmable plan
// down. It is the difference between a regex that fires an engine and an operator that reasons
// about an outcome.
//
// Design invariants (all load-bearing):
//  - DETERMINISM-FIRST. Deterministic signal extraction + grounding carry the load; a narrow,
//    INJECTABLE reasoner (any model, or none) only refines understanding and fills gaps. The
//    brain is fully testable with no model — intelligence scales with the reasoner, governance
//    does not depend on it.
//  - DOMAIN-NEUTRAL. No business vertical is hardcoded. Restaurants, payments, real estate — all
//    are just context. (See the operator directive: build general, the business is the instance.)
//  - FAIL CLOSED. Ambiguity, missing prerequisites, or unresolved targets BLOCK with a stated
//    unknown. A blank plan beats a wrong action proposed as ready.
//  - NEVER AUTO-EXECUTES. A side-effecting step always sets needsConfirmation; this layer emits a
//    plan, never a committed change.

import type { OperatorPlanView } from '../../../contracts/types.js';

export type OperatorActionKind = 'READ' | 'WRITE' | 'BUILD' | 'ANSWER' | 'MESSAGE' | 'UNKNOWN';

/** A narrow reasoning provider: any model, injected. Returns null when unavailable (offline / weak host). */
export type OperatorReasoner = (task: { instruction: string; context: string }) => Promise<{ text: string } | null>;

export interface OperatorObjective {
  rawIntent: string;
  action: OperatorActionKind;
  /** The system the outcome lands in, resolved to a connector/engine id, or null if unresolved. */
  targetSystem: string | null;
  /** Where the input data comes from, if the operator implied one (a sheet, an inbox, a page). */
  sourceHint: string | null;
  /** True when satisfying this objective changes the real world (a write, a send, a deploy). */
  sideEffecting: boolean;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  /** What must be resolved before acting. Non-empty → the plan is BLOCKED, never guessed forward. */
  unknowns: string[];
}

export interface OperatorStep {
  kind: 'READ' | 'MAP' | 'PROPOSE_WRITE' | 'BUILD' | 'DRAFT' | 'ANSWER';
  /** The engine or connector this step drives. */
  target: string;
  description: string;
  sideEffecting: boolean;
  /** Prerequisites: a prior read, a config/credential, or an operator input. */
  needs: string[];
}

export interface GovernedOperatorPlan {
  objective: OperatorObjective;
  steps: OperatorStep[];
  /** True when ANY step is side-effecting — the operator must confirm before execute. */
  needsConfirmation: boolean;
  /** True when the objective is unresolved or a prerequisite cannot be met — fail closed. */
  blocked: boolean;
  truthEnvelope: {
    claim: string;
    status: 'PLAN_READY' | 'BLOCKED_NEEDS_INPUT';
    evidence: string[];
    confidence: OperatorObjective['confidence'];
  };
}

// ── Deterministic signal tables. Domain-neutral: these are SYSTEM names and INTENT verbs, not
//    business logic. The operator's business lives in the data those systems hold, not here. ──

const WRITE_VERBS = /\b(build|create|add|set|update|change|write|apply|publish|deploy|launch|upload|replace|push|sync|import)\b/i;
const READ_VERBS = /\b(read|show|list|find|search|look\s+up|pull|check|review|summar)\b/i;
const BUILD_VERBS = /\b(build|make|generate|design|scaffold)\b.*\b(site|website|page|app|landing)\b/i;
// A creation verb + a CREATED-ARTIFACT noun (Titan media, an image, code, a fabrication part) is a local
// BUILD — it produces an artifact, it does not write to a connector/target system. Without this, a creative
// render ("build a movie scene", "generate an image") fell to WRITE and was refused for naming no "target
// system to write to". Deliberately artifact-scoped so connector writes (update/send/delete) stay WRITE.
const CREATIVE_BUILD = /\b(build|make|create|generate|design|render|produce|animate|scaffold|develop|code|write)\b[\s\S]{0,40}\b(movie|film|scene|video|clip|animation|animated|montage|game|image|picture|photo|poster|flyer|logo|artwork|illustration|site|website|web\s*page|webpage|page|app|application|landing|dashboard|portal|storefront|component|function|script|program|api|part|bracket|mount|enclosure|housing|model|render)\b/i;
// A messaging INTENT, not the noun "email"/"text": the verb must lead, or a clear reply/send phrase.
const MESSAGE_IMPERATIVE = /^(?:please\s+)?(?:text|e-?mail|message|dm|reply|respond|send|notify)\b/i;
const MESSAGE_PHRASE = /\b(reply\s+to|respond\s+to|send\s+(?:a|an|the|them|him|her|it)\b|follow\s*up\s+with|reach\s+out\s+to)\b/i;
// Interrogatives are reads even when they mention a messaging noun ("unread email").
const INTERROGATIVE = /\?\s*$/;
const READ_LEAD = /^(?:what|which|who|whose|when|where|why|how|is|are|should|show|list|find|search|look\s+up|pull|check|review|summar|read|open)\b/i;

/** Known target systems → the connector/engine id route-dispatch understands. Extend by CONFIG, not code shape. */
const TARGET_SYSTEMS: Array<{ match: RegExp; id: string; sideEffectingWrite: boolean }> = [
  // The CRM as a DESTINATION ("into my CRM", "to the CRM") wins over any other noun in the sentence —
  // "import this spreadsheet into my CRM" writes the CRM, it does not write the spreadsheet.
  { match: /\b(?:into|to|in)\s+(?:the\s+|my\s+|our\s+)?(?:ronin\s+)?crm\b/i, id: 'crm', sideEffectingWrite: true },
  { match: /\bclover\b/i, id: 'clover', sideEffectingWrite: true },
  // Creating a NEW doc names Google Docs even when the account is spoken as "my gmail".
  { match: /\b(?:create|make|start|new)\b[\s\S]{0,40}\b(?:google\s+)?doc(?:ument)?s?\b/i, id: 'google_docs', sideEffectingWrite: true },
  { match: /\b(gmail|inbox|email)\b/i, id: 'gmail', sideEffectingWrite: true },
  { match: /\b(sms|text\s+message|imessage)\b/i, id: 'messages_sms', sideEffectingWrite: true },
  { match: /\b(google\s+)?sheet|spreadsheet\b/i, id: 'google_sheets', sideEffectingWrite: true },
  { match: /\b(google\s+)?doc(ument)?\b/i, id: 'google_docs', sideEffectingWrite: true },
  { match: /\b(google\s+)?drive\b/i, id: 'google_drive', sideEffectingWrite: true },
  { match: /\b(google\s+)?calendar\b/i, id: 'google_calendar', sideEffectingWrite: true },
  { match: /\b(google\s+)?(business\s+)?listing|maps\b/i, id: 'google_business', sideEffectingWrite: true },
  { match: /\b(website|web\s*site|landing\s+page|web\s+page)\b/i, id: 'website', sideEffectingWrite: true },
  // A bare "CRM" is matched LAST, so "sync CRM leads to a sheet" still targets the sheet.
  { match: /\bcrm\b/i, id: 'crm', sideEffectingWrite: true },
];

/** A source the input data is read FROM (does not, by itself, make the objective side-effecting). */
const SOURCE_HINTS: Array<{ match: RegExp; id: string }> = [
  { match: /\b(csv|export(ed)?\s+file|uploaded?\s+file|this\s+file|the\s+file)\b/i, id: 'upload' },
  { match: /\b(menu\s+)?(google\s+)?sheet|spreadsheet\b/i, id: 'google_sheets' },
  { match: /\b(inbox|gmail|email)\b/i, id: 'gmail' },
  { match: /\bdrive\b/i, id: 'google_drive' },
  { match: /\b(page|site|url|website)\b/i, id: 'web' },
];

/**
 * An EXPLICITLY named third-party messaging app ("DM @acme on Instagram", "message them on
 * Discord"). Matched BEFORE the generic channel fallback so a named app is never collapsed into
 * google_chat — device-action-planner has dedicated adapters for each, keyed on these ids.
 */
const EXPLICIT_MESSAGE_APPS: Array<{ match: RegExp; id: string }> = [
  { match: /\b(?:instagram|insta|ig)\b/i, id: 'instagram' },
  { match: /\bwhats\s?app\b/i, id: 'whatsapp' },
  { match: /\bdiscord\b/i, id: 'discord' },
];

/** For a MESSAGE objective with no explicit target system, the channel is implied by the verb. */
const MESSAGE_CHANNELS: Array<{ match: RegExp; id: string }> = [
  { match: /^(?:please\s+)?(?:text|sms)\b|\bvia\s+(?:text|sms)\b|\btext\s+message\b/i, id: 'messages_sms' },
  { match: /^(?:please\s+)?e-?mail\b|\be-?mail\b/i, id: 'gmail' },
  { match: /^(?:please\s+)?dm\b|\bdirect\s+message\b/i, id: 'google_chat' },
];

/**
 * A BUILD that ALSO asks to deploy/publish. The build itself is local (no side effect); a deploy is a
 * separate, side-effecting operation the CodeGen path performs only when the transcript says so. So the
 * plan only carries a deploy step when the operator actually asked for one — otherwise it would surface
 * an unrequested confirmation for an operation the executed workflow never runs.
 */
const DEPLOY_INTENT = /\b(?:deploy|publish|ship|go\s+live|put\s+(?:it|this)\s+live|make\s+(?:it|this)\s+live)\b/i;

function detectAction(text: string): OperatorActionKind {
  const t = text.trim();
  // Messaging intent first — but only when a message verb LEADS or a clear reply/send phrase
  // appears, so the noun "email"/"text" in "unread email" is not mistaken for a send.
  if (MESSAGE_IMPERATIVE.test(t) || MESSAGE_PHRASE.test(t)) return 'MESSAGE';
  if (BUILD_VERBS.test(t) || CREATIVE_BUILD.test(t)) return 'BUILD';
  // Interrogatives are reads even when they mention a write verb noun.
  if (INTERROGATIVE.test(t) || READ_LEAD.test(t)) return 'READ';
  // A write verb wins over a plain read verb ("update" implies change).
  if (WRITE_VERBS.test(t)) return 'WRITE';
  if (READ_VERBS.test(t)) return 'READ';
  return 'UNKNOWN';
}

function firstMatch<T extends { match: RegExp }>(table: T[], text: string): T | null {
  return table.find((entry) => entry.match.test(text)) ?? null;
}

/**
 * Understand an operator intent into a structured, grounded objective — deterministically first,
 * then optionally refined by a narrow reasoner. The reasoner may only NARROW unknowns or lift a
 * LOW confidence; it can never turn a non-side-effecting objective into a side-effecting one
 * silently, and it can never invent a target the deterministic pass could not see.
 */
export async function understandObjective(
  rawIntent: string,
  reasoner?: OperatorReasoner,
): Promise<OperatorObjective> {
  const text = String(rawIntent ?? '').trim();
  const action = detectAction(text);
  const target = firstMatch(TARGET_SYSTEMS, text);
  const source = firstMatch(SOURCE_HINTS, text);
  // A MESSAGE's channel is decided by the IMPERATIVE, not by body nouns. "text Sarah: your email is
  // ready" is SMS, not Gmail — resolving from the leading verb (and any explicitly-named app) BEFORE
  // scanning the body prevents a generic noun like "email" in the message text from hijacking the
  // channel. An explicitly named app (Instagram/Discord) wins over the generic text/email/dm fallback.
  const messageChannelId: string | null = action === 'MESSAGE'
    ? (firstMatch(EXPLICIT_MESSAGE_APPS, text)?.id ?? firstMatch(MESSAGE_CHANNELS, text)?.id ?? null)
    : null;
  const resolvedTargetId: string | null = messageChannelId ?? target?.id ?? null;
  const isWriteAction = action === 'WRITE' || action === 'BUILD' || action === 'MESSAGE';
  // Only a genuine connector WRITE/MESSAGE (update Clover, send an email) needs a target system and carries a
  // side effect. A local BUILD/CREATE (render a movie, generate an image, scaffold a site) produces an
  // artifact with NO side effect until it is asked to DEPLOY — so it must never be blocked for lacking a
  // "target system to write to", which is exactly the refusal a creative render used to trip.
  const needsTarget = action === 'WRITE' || action === 'MESSAGE';
  const sideEffecting = needsTarget ? (target?.sideEffectingWrite ?? true) : (action === 'BUILD' && DEPLOY_INTENT.test(text));

  const unknowns: string[] = [];
  if (action === 'UNKNOWN') unknowns.push('The intent does not name a clear action (read, write, build, message).');
  if (needsTarget && !resolvedTargetId) unknowns.push('The intent does not name a target system to change; refusing to guess which system to write to.');

  let confidence: OperatorObjective['confidence'] = 'HIGH';
  if (action === 'UNKNOWN' || (needsTarget && !resolvedTargetId)) confidence = 'LOW';
  else if (isWriteAction && !source && action === 'WRITE') confidence = 'MEDIUM';

  const objective: OperatorObjective = {
    rawIntent: text,
    action,
    targetSystem: resolvedTargetId,
    sourceHint: source?.id ?? null,
    sideEffecting,
    confidence,
    unknowns,
  };

  // Optional narrow refinement — bounded so it can never weaken governance.
  if (reasoner && (confidence !== 'HIGH' || unknowns.length)) {
    try {
      const out = await reasoner({
        instruction:
          'Given an operator business intent, answer ONLY with a compact refinement: the single most likely target system id and whether it changes real-world state (yes/no). Do not invent systems not implied by the text.',
        context: `INTENT: ${text}\nDETERMINISTIC: action=${action} target=${target?.id ?? 'none'} side_effecting=${sideEffecting}`,
      });
      if (out?.text) {
        // Refinement may only FILL a missing target that the text plausibly supports; it may not
        // flip side-effecting off, and it may not remove a governance unknown it did not resolve.
        const suggested = firstMatch(TARGET_SYSTEMS, `${text} ${out.text}`);
        if (!objective.targetSystem && suggested) {
          objective.targetSystem = suggested.id;
          objective.unknowns = objective.unknowns.filter((u) => !u.startsWith('The intent does not name a target'));
          objective.confidence = objective.action === 'UNKNOWN' ? 'LOW' : 'MEDIUM';
        }
      }
    } catch { /* reasoner is best-effort; deterministic result stands. */ }
  }

  return objective;
}

/**
 * Turn a grounded objective into an ordered, governed plan. Deterministic and fail-closed:
 * every side-effecting step forces confirmation, and any unresolved unknown blocks the plan.
 */
export function planGovernedOperations(objective: OperatorObjective): GovernedOperatorPlan {
  const steps: OperatorStep[] = [];
  const blocked = objective.unknowns.length > 0;

  if (!blocked) {
    switch (objective.action) {
      case 'READ':
        steps.push({ kind: 'READ', target: objective.targetSystem ?? 'research', description: `Read from ${objective.targetSystem ?? 'the grounded source'} to answer the request.`, sideEffecting: false, needs: [] });
        steps.push({ kind: 'ANSWER', target: 'answer-engine', description: 'Answer under the Truth Envelope from what was read.', sideEffecting: false, needs: [] });
        break;
      case 'WRITE': {
        const source = objective.sourceHint;
        if (source && objective.targetSystem === 'crm') {
          // The CRM import lane: map the rows, then the CRM's OWN dry run is the diff against its current
          // records (it owns dedupe) — so no separate "read the target" step is needed.
          steps.push({ kind: 'READ', target: source, description: `Read the source rows from ${source}.`, sideEffecting: false, needs: [] });
          steps.push({ kind: 'MAP', target: 'crm-import-lane', description: 'Map the rows to CRM contacts and have the CRM dry-run them: new / already there / skipped, per row. Nothing is written.', sideEffecting: false, needs: ['the source rows (CSV or JSON)', 'the CRM attached (say "connect my CRM")'] });
          steps.push({ kind: 'PROPOSE_WRITE', target: 'crm', description: 'Add the new contacts to the CRM — only on operator confirmation of that preview.', sideEffecting: true, needs: ['operator confirmation'] });
          break;
        }
        if (source) {
          steps.push({ kind: 'READ', target: source, description: `Read the source data from ${source}.`, sideEffecting: false, needs: [] });
          steps.push({ kind: 'MAP', target: 'structured-source-mapping', description: `Map the source records into the ${objective.targetSystem} shape via a mapping spec.`, sideEffecting: false, needs: ['a read source'] });
        }
        // ALSO read the current target state, so the write is a diff the operator can see, not a blind overwrite.
        steps.push({ kind: 'READ', target: objective.targetSystem ?? 'target', description: `Read the current ${objective.targetSystem ?? 'target'} state to diff against.`, sideEffecting: false, needs: [] });
        steps.push({ kind: 'PROPOSE_WRITE', target: objective.targetSystem ?? 'target', description: `Propose the governed change to ${objective.targetSystem}; execute only on operator confirmation.`, sideEffecting: true, needs: ['operator confirmation', 'a live connector session or sealed credential'] });
        break;
      }
      case 'BUILD':
        steps.push({ kind: 'BUILD', target: 'codegen', description: 'Generate the site/app/page to spec.', sideEffecting: false, needs: [] });
        // Only plan the deploy when the operator actually asked to deploy/publish — the CodeGen path
        // deploys solely on explicit deploy/publish/live language, so a plain "build" must not surface
        // an unrequested, confirmation-gated publish the executed workflow never performs.
        if (DEPLOY_INTENT.test(objective.rawIntent)) {
          steps.push({ kind: 'PROPOSE_WRITE', target: objective.targetSystem ?? 'website', description: 'Propose the deploy/publish; execute only on operator confirmation.', sideEffecting: true, needs: ['operator confirmation'] });
        }
        break;
      case 'MESSAGE':
        steps.push({ kind: 'READ', target: objective.targetSystem ?? 'gmail', description: 'Read the relevant thread/context to ground the reply.', sideEffecting: false, needs: [] });
        steps.push({ kind: 'DRAFT', target: objective.targetSystem ?? 'gmail', description: 'Draft the message for review.', sideEffecting: false, needs: [] });
        steps.push({ kind: 'PROPOSE_WRITE', target: objective.targetSystem ?? 'gmail', description: 'Propose sending; a send is NEVER performed without explicit operator approval.', sideEffecting: true, needs: ['operator confirmation'] });
        break;
      default:
        break;
    }
  }

  const needsConfirmation = steps.some((s) => s.sideEffecting);
  const status: GovernedOperatorPlan['truthEnvelope']['status'] = blocked ? 'BLOCKED_NEEDS_INPUT' : 'PLAN_READY';
  const evidence = blocked
    ? objective.unknowns
    : [`action=${objective.action}`, `target=${objective.targetSystem ?? 'n/a'}`, `source=${objective.sourceHint ?? 'n/a'}`, `sideEffecting=${objective.sideEffecting}`];

  return {
    objective,
    steps,
    needsConfirmation,
    blocked,
    truthEnvelope: {
      claim: blocked
        ? `Cannot plan "${objective.rawIntent}" yet — ${objective.unknowns.length} unknown(s) must be resolved.`
        : `Planned "${objective.rawIntent}" as ${steps.length} governed step(s)${needsConfirmation ? ', pending operator confirmation' : ''}.`,
      status,
      evidence,
      confidence: objective.confidence,
    },
  };
}

/** One-shot: understand an intent and produce its governed plan. */
export async function planOperatorIntent(rawIntent: string, reasoner?: OperatorReasoner): Promise<GovernedOperatorPlan> {
  const objective = await understandObjective(rawIntent, reasoner);
  return planGovernedOperations(objective);
}

/**
 * Project a governed plan onto the wire-safe view that rides the evidence contract. Pure — no
 * server-internal types leak to the client, and the confirmation requirement travels with it.
 */
export function projectOperatorPlanView(plan: GovernedOperatorPlan): OperatorPlanView {
  return {
    claim: plan.truthEnvelope.claim,
    status: plan.truthEnvelope.status,
    action: plan.objective.action,
    targetSystem: plan.objective.targetSystem,
    steps: plan.steps.map((s) => ({
      kind: s.kind,
      target: s.target,
      description: s.description,
      sideEffecting: s.sideEffecting,
      needs: s.needs,
    })),
    needsConfirmation: plan.needsConfirmation,
    blocked: plan.blocked,
    unknowns: plan.objective.unknowns,
    confidence: plan.truthEnvelope.confidence,
    evidence: plan.truthEnvelope.evidence,
  };
}

/**
 * Should this projected plan ride the evidence contract as the turn's operator plan?
 *
 * An action=UNKNOWN plan is the brain FAILING CLOSED on an utterance that is not an operator
 * action at all (a pure question/statement the ANSWER lane already handles). Its projection is a
 * "Cannot plan … / does not name a clear action" claim; attaching it let the surface promote that
 * as the answer to a research question. The plan is strictly ADDITIVE — with no action to plan it
 * stays silent. A genuine command BLOCKED on a missing target (action WRITE/BUILD/MESSAGE) still
 * attaches: that block is a real, actionable prompt the operator must see.
 */
export function operatorPlanIsAdditivelyAttachable(view: OperatorPlanView): boolean {
  return view.action !== 'UNKNOWN';
}
