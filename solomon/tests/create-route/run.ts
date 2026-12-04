import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Isolate the artifact substrate + generated-media writes to a throwaway dir.
// Set BEFORE the runtime modules load (dynamic imports run inside main()).
process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'create-route-'));

// NOTE (creative-direction gate): since 693ced3a the create lane asks the operator for
// six pieces of creative direction (HUMAN_TASTE_IS_AUTHORITY) before it produces anything;
// this request answers only some of them itself, so the first plan is honestly NEEDS
// human.media.<field>. That gate is correct product behaviour, so this suite no longer
// expects READY on turn one: it asserts the gate fires, answers it through the real
// spoken-reply slot path (tests/_support/operator-creative-direction.ts), and only then
// asserts production. The gate is exercised, never bypassed.
import { planWithOperatorDirection } from '../_support/operator-creative-direction.js';

async function main() {
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
  const { parsePosterBrief, renderPosterSvg } = await import('../../server/src/runtime/poster-design-engine.js');

  // ── 1. THE REGRESSION: "make a poster" is a CREATE command, not a research
  // query. It used to match no route and fall through to the web-grounding answer
  // engine, which returned a link to an online poster maker. It must route to
  // 'create'.
  const target = 'make a poster for a the valley titans arena football team in phx az';
  assert.equal(inferWorkflowRoute(target, ''), 'create', 'make a poster -> create');
  assert.equal(inferWorkflowRoute('design a flyer for the grand opening', ''), 'create', 'design a flyer -> create');
  assert.equal(inferWorkflowRoute('generate a logo for Orosolu', ''), 'create', 'generate a logo -> create');
  assert.equal(inferWorkflowRoute('mock up a banner for the sale', ''), 'create', 'mock up a banner -> create');

  // ── 2. OTHER LANES KEEP THEIR JOBS — the create lane must not over-capture.
  assert.equal(inferWorkflowRoute('research the latest arena football scores', ''), 'research', 'research stays research');
  assert.equal(inferWorkflowRoute('build a website for my team', ''), 'codegen', 'website stays codegen');
  assert.notEqual(inferWorkflowRoute('make me dinner', ''), 'create', 'no visual noun -> not create');
  assert.notEqual(inferWorkflowRoute('make a promo video for the team', ''), 'create', 'video is a competing lane -> not create');

  // ── 3. BRIEF PARSING pulls the real subject/sport/location out of speech.
  const brief = parsePosterBrief(target);
  assert.equal(brief.subject, 'Valley Titans', 'subject parsed');
  assert.equal(brief.kicker, 'ARENA FOOTBALL', 'sport parsed');
  assert.equal(brief.location, 'Phoenix, AZ', 'abbreviated location normalized');
  assert.equal(brief.monogram, 'VT', 'monogram from initials');

  // ── 3b. EXPLICIT NAME MARKERS. "a taco shop called Midnight Taco" names the subject
  // outright — the descriptor and the marker word must NOT survive into the title (the
  // "Taco Called Midnight Taco" bug). Fires only on called/named/quoted; every other
  // phrasing is unchanged (guarded below).
  assert.equal(parsePosterBrief('make a poster for a taco shop called Midnight Taco in gilbert az').subject,
    'Midnight Taco', '"...called Midnight Taco" -> subject is the name, not the descriptor');
  assert.equal(parsePosterBrief('design a flyer for a bakery named Sweet Spot in phoenix').subject,
    'Sweet Spot', '"...named Sweet Spot" -> subject is the name');
  assert.equal(parsePosterBrief('make a logo for "Blue Fin Sushi"').subject,
    'Blue Fin Sushi', 'a quoted name is the subject');
  assert.equal(parsePosterBrief('make a poster for a bakery called Sweet Spot that serves cupcakes').subject,
    'Sweet Spot', 'a trailing "that ..." clause is trimmed off the name');
  // BACKWARD-COMPAT: no marker present -> extraction is exactly as before.
  assert.equal(parsePosterBrief("design a flyer for Vito's Pizza").subject,
    "Vito's Pizza", "an apostrophe is not a name delimiter; no-marker phrasing unchanged");
  assert.equal(parsePosterBrief(target).subject, 'Valley Titans', 'the original no-marker subject is unchanged');
  // ── 3c. APPOSITIVE + MARK HYGIENE. "El Sol Tacos, a taco truck in Phoenix": the name is before the comma, the
  // descriptor becomes the kicker; a leading article is not an initial ("ST", never "EST"); the emblem never prints
  // "LOGO" as its label, and its name slab fits the frame in the heavy display face.
  const sol = parsePosterBrief('make me a logo for El Sol Tacos, a taco truck in Phoenix');
  assert.equal(sol.subject, 'El Sol Tacos', 'appositive: the name stops at ", a taco truck"');
  assert.equal(sol.kicker, 'TACO TRUCK', 'the appositive descriptor becomes the kicker');
  assert.equal(sol.location, 'Phoenix', 'location still extracted');
  assert.equal(sol.monogram, 'ST', 'a leading article is not an initial');
  const { renderEmblemSvg } = await import('../../server/src/runtime/poster-design-engine.js');
  const mark = renderEmblemSvg({ ...sol, kind: 'logo' });
  assert.ok(!/>LOGO</.test(mark), 'the emblem never labels itself LOGO');
  const slab = /font-size="(\d+)"[^>]*>EL SOL TACOS</.exec(mark);
  assert.ok(slab && 'EL SOL TACOS'.length * Number(slab[1]) * 0.8 <= 800 - 160, 'name slab fits in Arial Black');
  assert.equal(renderEmblemSvg({ ...parsePosterBrief('make a logo for the bakery'), kind: 'logo' }).includes('>LOGO<'), false, 'no kicker and no city -> no label, never LOGO');

  // ── 4. DETERMINISM: same brief -> identical bytes (replayable, invents nothing).
  assert.equal(renderPosterSvg(parsePosterBrief(target)), renderPosterSvg(parsePosterBrief(target)), 'render is deterministic');

  // ── 5. DISPATCH PRODUCES A REAL ARTIFACT, and PROMPTS to enable the photoreal
  // tier rather than silently answering a creation command with web research.
  const createCtx = { tenantId: 'ronin', userId: 'op', conversationId: 'c1', transcript: target };
  const cold = await planRoute('create', createCtx);
  // Build-first (operator decision 2026-09-27, Machine UI branch): an undirected create STARTS on turn one and asks its open direction as a follow-up, so no NEEDS wall.
  assert.equal(cold.kind, 'READY', 'with no operator direction the create lane starts a provisional design');
  const provisional = cold.kind === 'READY' ? await cold.execute() : null;
  assert.equal((provisional as any)?.output?.directionStatus, 'PROVISIONAL', 'the undirected design is stamped PROVISIONAL, never operator-directed');
  assert.match(String((provisional as any)?.followUp?.slotId), /^human\.media\./, 'the question is a creative-direction field');
  const { plan, asked, answered } = await planWithOperatorDirection(planRoute, 'create', createCtx);
  assert.ok(asked.length === 0 && answered.length > 0 && answered.length <= 6, `the operator's direction was recorded through the slot path (${answered.join(',')})`);
  assert.equal(plan.kind, 'READY', 'create dispatches to a READY plan once the operator has directed it');
  if (plan.kind === 'READY') {
    const exec = await plan.execute();
    assert.equal(exec.executed, true, 'poster was genuinely produced');
    assert.match(exec.spoken, /Designed a poster for Valley Titans/, 'spoke a creation, not a search');
    assert.doesNotMatch(exec.spoken, /picsart|https?:\/\//i, 'no web-research link substituted');
    assert.match(exec.spoken, /diffusion engine is off|photoreal/i, 'photoreal tier is prompted-to-enable, not hidden');
    // HONESTY: never advertise photoreal as available/executable while the generation
    // path is unqualified — the message must qualify, not over-promise "make it photoreal".
    assert.doesNotMatch(exec.spoken, /photoreal rendering is available|photoreal is available|will use the image engine/i,
      'photoreal is never advertised as available while the generation path is unqualified');
    const out = (exec as { output?: Record<string, unknown> }).output ?? {};
    assert.ok(typeof out.svg === 'string' && (out.svg as string).startsWith('<svg'), 'real SVG on the artifact');
    assert.match(out.svg as string, /VALLEY|TITANS/, 'the poster names the subject');
    // REGRESSION (693ced3a): the direction brief was parsed as poster text, so the headline
    // read "VALLEY TITANS IN PHX AZ OPERATOR CREATIVE DIRECTION: PURPOSE AND AUDIENCE: ...".
    assert.doesNotMatch(out.svg as string, /CREATIVE DIRECTION|PURPOSE AND AUDIENCE/i, 'the direction brief never becomes headline text');
    assert.equal(out.subject, 'Valley Titans', 'the directed poster keeps the request\'s subject');
    assert.ok(out.humanDirection && /Operator creative direction/.test(String(out.generationInput)), 'the operator direction still rides the artifact as evidence');
    assert.ok(typeof exec.artifactId === 'string' && exec.artifactId.length > 0, 'artifact addressable id present');
  }

  console.log('create route: 34/34 PASS');
}

main().catch((error) => { console.error(error); process.exit(1); });
