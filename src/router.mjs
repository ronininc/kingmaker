// router.mjs — W3 CRM fallback routing engine.
//
// Pipeline (every step ledgered):
//   1. Availability switch — engage only when Kingmaker reports
//      unavailable (availability.mjs). Otherwise: not_engaged, no routing.
//   2. Reserved-set gate — a reserved task parks for Robbie with a named
//      reason and is NEVER dispatched (reserved.mjs).
//   3. Task classification — free text + hints -> taxonomy class
//      (taxonomy.mjs, derived from the registry itself).
//   4. Best-fit selection — deterministic scoring over all 256 desks
//      against their embedded definitions (scoring.mjs).
//   5. Ambiguity handling — a weak or near-tied field never gets a random
//      or coin-flip pick: it routes to the NAMED fallback generalist, or
//      parks when nothing scored at all.
//   6. Dispatch package — exactly the shape agents256-mcp.ts produces:
//      { desk, definition, task, artefact, context, instruction }.
//      The CRM hosts and serves; execution stays on the pulling side
//      under its own governance, per the crm-wiring package design.
//
// Bots are routed; they never self-coordinate: this engine is the only
// component that chooses a desk, and a desk receives a package, never a
// peer.

import { createHash } from 'node:crypto';
import { classifyTask } from './taxonomy.mjs';
import { indexRegistry, rankDesks } from './scoring.mjs';
import { checkReserved } from './reserved.mjs';
import { engagement, validateAvailability } from './availability.mjs';
import { Ledger } from './ledger.mjs';

// The named fallback: the registry's broadest-scope desk — end-to-end
// feature construction across client, API and data layers. Ambiguity
// routes HERE, by name, with the tied candidates recorded. Never random.
export const FALLBACK_DESK = 'fullstack-developer';
export const FALLBACK_REASONS = {
  lowConfidence: 'AMBIGUOUS_LOW_CONFIDENCE_GENERALIST_FALLBACK',
  nearTie: 'AMBIGUOUS_NEAR_TIE_GENERALIST_FALLBACK',
  exactTie: 'AMBIGUOUS_EXACT_TIE_GENERALIST_FALLBACK',
  noFit: 'NO_CLEAR_FIT_PARKED',
};

// Selection thresholds (integer scores; see scoring.mjs weights).
// An EXACT tie at the top is ambiguity at any score — the field is
// indistinguishable on this task — and always takes the fallback.
export const THRESHOLDS = {
  // Below this top score the field has no confident winner.
  minConfidence: 14,
  // Top-two gap at or below this, while the winner is below strongScore,
  // is a near tie -> fallback. A strong winner (>= strongScore) stands
  // even on a small gap: the registry contains expert/pro desk pairs
  // whose scores legitimately run close, and the deterministic
  // score-desc/name-asc order is the documented tiebreak there.
  nearTieGap: 2,
  strongScore: 30,
};

export const DISPATCH_INSTRUCTION =
  "Apply the definition (the desk's operating method) to the task and artefact, and return the work in the definition's output contract.";

export function loadRegistryFromJson(json) {
  const parsed = typeof json === 'string' ? JSON.parse(json) : json;
  const tools = parsed.tools ?? parsed;
  if (!Array.isArray(tools) || tools.length === 0) {
    throw new Error('registry has no tools array');
  }
  return { meta: parsed, tools, index: indexRegistry(parsed) };
}

function routeIdFor(task, artefact, pick) {
  const canonical = JSON.stringify({ task, artefact: artefact ?? null, pick });
  return 'w3-' + createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/**
 * Build the dispatch package in EXACTLY the agents256-mcp.ts shape.
 * Kept field-for-field identical to that module's handler result so a
 * routed call is indistinguishable from a direct desk pull.
 */
export function buildDispatchPackage(entry, args) {
  return {
    desk: entry.name,
    definition: entry.definition.body,
    task: args.task,
    artefact: args.artefact ?? null,
    context: args.context ?? null,
    instruction: DISPATCH_INSTRUCTION,
  };
}

export class FallbackRouter {
  /**
   * @param {object} opts
   * @param {object} opts.registry - parsed agents256 registry JSON.
   * @param {object} opts.availabilityProvider - { getAvailability() } (see availability.mjs seam).
   * @param {string[]} [opts.denylist] - denylist names supplied by config/CRM; none are baked in.
   * @param {Ledger} [opts.ledger]
   * @param {() => string} [opts.now] - clock, injectable for deterministic tests.
   */
  constructor({ registry, availabilityProvider, denylist = [], ledger = new Ledger(null), now = () => new Date().toISOString() }) {
    if (!registry) throw new Error('registry required');
    if (!availabilityProvider) throw new Error('availabilityProvider required (the availability switch is not optional)');
    const loaded = registry.index ? registry : loadRegistryFromJson(registry);
    this.registry = loaded;
    this.availabilityProvider = availabilityProvider;
    this.denylist = denylist;
    this.ledger = ledger;
    this.now = now;
    this.byName = new Map(loaded.tools.map((t) => [t.name, t]));
    if (!this.byName.has(FALLBACK_DESK)) throw new Error(`fallback desk ${FALLBACK_DESK} missing from registry`);
  }

  /**
   * Route one task request.
   * @param {object} request - { task, artefact?, context?, hints? }
   *   hints: { class?, domain?, keywords?, action?, reserved_category?, denylist? }
   * @returns route record — also appended to the ledger.
   */
  route(request) {
    const task = String(request?.task ?? '').trim();
    if (!task) throw new Error('task is required');
    const hints = request.hints ?? {};
    const at = this.now();

    // 1. Availability switch.
    const availability = validateAvailability(this.availabilityProvider.getAvailability());
    const gate = engagement(availability);
    if (!gate.engaged) {
      return this.#record({
        at, task, outcome: 'not_engaged', reason: gate.reason,
        availability, task_class: null, candidates: [], pick: null, dispatch: null, reserved: null,
      });
    }

    // 2. Reserved-set gate — before any scoring or dispatch.
    const reserved = checkReserved(task, hints, this.denylist);
    const { classId: taskClass } = classifyTask(task, hints);
    if (reserved) {
      return this.#record({
        at, task, outcome: 'parked', reason: reserved.reason,
        availability, task_class: taskClass, candidates: [], pick: null, dispatch: null, reserved,
      });
    }

    // 3 + 4. Classification + deterministic best-fit scoring.
    const ranked = rankDesks(this.registry.index, task, taskClass, hints);
    const candidates = ranked.slice(0, 5).map((c) => ({
      desk: c.name, score: c.score, desk_class: c.deskClass, breakdown: c.breakdown,
    }));
    const top = ranked[0];
    const second = ranked[1];

    // 5. Ambiguity handling — named fallback, never a random pick.
    if (!top || top.score === 0) {
      return this.#record({
        at, task, outcome: 'parked', reason: FALLBACK_REASONS.noFit,
        availability, task_class: taskClass, candidates, pick: null, dispatch: null, reserved: null,
      });
    }
    const exactTie = !!second && top.score === second.score;
    const nearTie = !!second && (top.score - second.score) <= THRESHOLDS.nearTieGap && top.score < THRESHOLDS.strongScore;
    if (top.score < THRESHOLDS.minConfidence || exactTie || nearTie) {
      const entry = this.byName.get(FALLBACK_DESK);
      const dispatch = buildDispatchPackage(entry, request);
      // Reason precedence: a sub-threshold field is low-confidence first
      // (its top may also happen to tie — noise tying is not a verdict);
      // above threshold, an exact tie outranks a near tie.
      const reason = top.score < THRESHOLDS.minConfidence ? FALLBACK_REASONS.lowConfidence
        : exactTie ? FALLBACK_REASONS.exactTie
        : FALLBACK_REASONS.nearTie;
      return this.#record({
        at, task, outcome: 'fallback', reason,
        availability, task_class: taskClass, candidates,
        pick: { desk: FALLBACK_DESK, score: null, via: 'named-fallback-generalist' },
        dispatch, reserved: null,
      });
    }

    // 6. Confident pick -> dispatch package in the agents256 shape.
    const entry = this.byName.get(top.name);
    const dispatch = buildDispatchPackage(entry, request);
    return this.#record({
      at, task, outcome: 'routed', reason: 'BEST_FIT',
      availability, task_class: taskClass, candidates,
      pick: { desk: top.name, score: top.score, via: 'best-fit-score' },
      dispatch, reserved: null,
    });
  }

  #record(partial) {
    const record = {
      kind: 'route_decision',
      route_id: routeIdFor(partial.task, null, partial.pick?.desk ?? partial.outcome),
      at: partial.at,
      task: partial.task,
      task_class: partial.task_class,
      availability: partial.availability
        ? { kingmaker_available: partial.availability.kingmaker_available, source: partial.availability.source, installation_id: partial.availability.installation_id }
        : null,
      candidates: partial.candidates,
      pick: partial.pick,
      outcome: partial.outcome,
      reason: partial.reason,
      reserved: partial.reserved,
      dispatch: partial.dispatch,
    };
    this.ledger.append(record);
    return record;
  }

  /**
   * Result-return envelope: the shape a completed dispatch returns in.
   * The executor (the pulling side, per the package design) fills it;
   * the CRM side validates + ledgers it against the route_id.
   */
  createResultEnvelope(routeRecord, { status, output = null, error = null, executor = null } = {}) {
    if (!routeRecord?.route_id) throw new Error('routeRecord with route_id required');
    if (!['completed', 'failed'].includes(status)) throw new Error("status must be 'completed' or 'failed'");
    const envelope = {
      envelope: 'w3.result-return/1',
      route_id: routeRecord.route_id,
      desk: routeRecord.pick?.desk ?? routeRecord.dispatch?.desk ?? null,
      outcome_was: routeRecord.outcome,
      status,
      output,
      error,
      executor,
      returned_at: this.now(),
    };
    this.ledger.append({ kind: 'result_return', ...envelope });
    return envelope;
  }
}

export function validateResultEnvelope(envelope, routeRecord) {
  const problems = [];
  if (!envelope || envelope.envelope !== 'w3.result-return/1') problems.push('envelope tag is not w3.result-return/1');
  if (routeRecord && envelope?.route_id !== routeRecord.route_id) problems.push('route_id does not match the route record');
  if (!['completed', 'failed'].includes(envelope?.status)) problems.push('status is not completed|failed');
  if (envelope?.status === 'completed' && (envelope.output == null || envelope.output === '')) problems.push('completed envelope carries no output');
  if (envelope?.status === 'failed' && !envelope.error) problems.push('failed envelope carries no error');
  return { valid: problems.length === 0, problems };
}
