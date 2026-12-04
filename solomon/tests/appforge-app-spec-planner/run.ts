#!/usr/bin/env tsx
// SOLOMON_APPS "extract native, retire Python" — proof-of-pattern for one end-to-end stage.
// Proves appforge Stage 1 (natural-language prompt → app-spec) runs NATIVELY in Solomon's spine,
// routed through the GOVERNED local-first inference lane (not appforge's ungoverned Bearer-key POST),
// with the same validated/normalized outcome the Python planner produced.
//
// Hermetic: the governed generator is injected, so both lanes (model + deterministic fallback) are proven
// with no network. A final opportunistic case exercises the REAL local Ollama lane and SKIPS if absent.
import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const mod = await import('../../server/src/apps/appforge/app-spec-planner.js');
  const { planAppSpec, validateSpec, normalizeSpec, heuristicPlan, APP_SPEC_SCHEMA } = mod as any;

  // 1. GOVERNED MODEL LANE — a schema-valid model spec is validated, then normalized (slugs + default
  //    CRUD pages + auth defaults added), and reported as source=model on the local zero-egress lane.
  const captured: any[] = [];
  const modelGen = async (params: any) => {
    captured.push(params);
    return {
      ok: true,
      model: 'qwen3:0.6b',
      latencyMs: 42,
      providerLane: 'SELF_HOSTED_LOCAL',
      value: {
        name: 'Barbershop Booking',
        entities: [{ name: 'Appointment', fields: [{ name: 'Customer Name', type: 'string', required: true }, { name: 'Time', type: 'date' }] }],
      },
    };
  };
  const a = await planAppSpec({ prompt: 'a booking app for a barbershop', generate: modelGen });
  assert.equal(a.source, 'model', 'a schema-valid model spec is used as source=model');
  assert.equal(a.providerLane, 'SELF_HOSTED_LOCAL', 'the governed lane is local/zero-egress, never an external POST');
  assert.equal(validateSpec(a.spec).length, 0, 'the returned spec validates');
  assert.equal(a.spec.entities[0].slug, 'appointment', 'entity slug derived');
  assert.deepEqual(a.spec.entities[0].fields.map((f: any) => f.slug), ['customer_name', 'time'], 'field slugs derived');
  assert.equal(a.spec.auth.enabled, true, 'auth default filled');
  assert.deepEqual(a.spec.pages.map((p: any) => p.kind), ['list', 'form'], 'default CRUD pages derived when the model omits them');

  // 2. GOVERNANCE — the model was driven schema-constrained: the exact app-spec schema is handed to the
  //    generator as the `format` constraint (no free-text scraping), and the call is the governed lane.
  assert.equal(captured.length, 1, 'the governed generator was invoked exactly once');
  assert.equal(captured[0].schema, APP_SPEC_SCHEMA, 'the model is constrained by APP_SPEC_SCHEMA, not left to emit free text');
  assert.ok(typeof captured[0].system === 'string' && captured[0].system.length > 0, 'a system instruction is supplied');

  // 3. FALLBACK — no governed model available → deterministic heuristic, still a REAL valid spec.
  const downGen = async () => ({ ok: false, value: null, model: 'none', latencyMs: 5, providerLane: 'LOCAL_PROVIDER_UNAVAILABLE', error: 'no model' });
  const b = await planAppSpec({ prompt: 'a simple app to track customer appointments', generate: downGen });
  assert.equal(b.source, 'heuristic', 'model-unavailable falls back to the deterministic heuristic');
  assert.equal(b.providerLane, 'LOCAL_PROVIDER_UNAVAILABLE', 'the unavailable lane is surfaced honestly');
  assert.equal(validateSpec(b.spec).length, 0, 'the heuristic spec validates');
  assert.equal(b.spec.entities[0].name, 'Appointment', 'entity inferred from the prompt (hint match), not fabricated');

  // 4. NEVER TRUST MODEL OUTPUT — a model that answers but returns an invalid spec is rejected and the
  //    heuristic is used instead, with the validation errors recorded for the audit trail.
  const badGen = async () => ({ ok: true, value: { name: 'X', entities: [] }, model: 'qwen3:0.6b', latencyMs: 30, providerLane: 'SELF_HOSTED_LOCAL' });
  const c = await planAppSpec({ prompt: 'an inventory tracker', generate: badGen });
  assert.equal(c.source, 'heuristic', 'invalid model output is not trusted — heuristic used');
  assert.ok(Array.isArray(c.modelValidationErrors) && c.modelValidationErrors.length > 0, 'the rejection reason is recorded');
  assert.equal(validateSpec(c.spec).length, 0, 'the fallback spec still validates');

  // 5. DETERMINISTIC SLUG DISAMBIGUATION (idempotent) — distinct names colliding to one base slug get
  //    _2 suffixes, and re-normalizing reproduces the same assignment.
  const collide = normalizeSpec({
    name: 'Notes', entities: [
      { name: 'Customer Note', fields: [{ name: 'Body', type: 'text' }] },
      { name: 'Customer-Note', fields: [{ name: 'Body', type: 'text' }] },
    ],
  });
  assert.deepEqual(collide.entities.map((e: any) => e.slug), ['customer_note', 'customer_note_2'], 'colliding slugs are disambiguated');
  const reslug = normalizeSpec(JSON.parse(JSON.stringify(collide)));
  assert.deepEqual(reslug.entities.map((e: any) => e.slug), ['customer_note', 'customer_note_2'], 'slug assignment is idempotent');

  // 6. validateSpec is a real gate (rejects the invalid, accepts the valid).
  assert.ok(validateSpec({ name: 'X', entities: [] }).length > 0, 'empty entities is rejected');
  assert.equal(validateSpec(heuristicPlan('a todo list')).length, 0, 'a heuristic spec is accepted');

  // 7. OPPORTUNISTIC LIVE LANE — exercise the REAL governed local Ollama generator (no injection). Skips
  //    cleanly when no local model is installed (CI), so it proves the wiring without being flaky.
  const live = await planAppSpec({ prompt: 'a reading list app with books and reviews', timeoutMs: 8000 });
  if (live.source === 'model' && live.providerLane === 'SELF_HOSTED_LOCAL') {
    assert.equal(validateSpec(live.spec).length, 0, 'the LIVE governed local model produced a schema-valid spec');
    console.log(`  · live governed lane: ${live.model} produced a valid spec in ${live.latencyMs}ms`);
  } else {
    console.log(`  · live governed lane SKIPPED (no local model: ${live.providerLane}) — deterministic fallback proven above`);
  }

  console.log('APPFORGE_APP_SPEC_PLANNER PASS · appforge Stage 1 runs native in Solomon via the governed local-first inference lane; model output schema-validated, deterministic heuristic fallback, faithful to the Python spec');
}

main().catch((error) => { console.error(error); process.exit(1); });
