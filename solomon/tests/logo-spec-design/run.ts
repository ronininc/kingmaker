import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// LOGO SPEC DESIGN — a described mark is drawn as described, under the right brand name.
// Regression: real run 2026-09-28 17:21Z (task_mulilgfu_182j1) turned the whole description into the
// brand ("Designed a logo for Like The One On Their Wall: A Round Seal …"), searched Commons for that
// sentence, and ignored the seal / rings / mascot.
process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'logo-spec-design-'));

let passed = 0;
function ok(id: string, cond: unknown, detail = ''): void {
  assert.ok(cond, `${id} ${detail}`);
  passed += 1;
  console.log(`  PASS ${id}${detail ? ` — ${detail}` : ''}`);
}

const QUIK = 'Make the Quik Burrito logo like the one on their restaurant wall: a round seal with a thick black outer ring, a mustard yellow ring inside it, and a white center with a black cartoon burrito character. Give me a clean SVG.';

async function main(): Promise<void> {
  const { parsePosterBrief, renderDesignSvg } = await import('../../server/src/runtime/poster-design-engine.js');
  const { extractOutputFormat, parseDesignSpec } = await import('../../server/src/runtime/logo-spec-design.js');
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');

  // ── LS-01 the exact operator sentence: brand / spec / format split.
  ok('LS-01a routes to create', inferWorkflowRoute(QUIK, '') === 'create');
  const quik = parsePosterBrief(QUIK);
  ok('LS-01b brand is Quik Burrito, not the description', quik.subject === 'Quik Burrito', quik.subject);
  ok('LS-01c kind is logo', quik.kind === 'logo', quik.kind);
  ok('LS-01d output format svg', quik.format === 'svg', String(quik.format));
  ok('LS-01e no location invented from the description', quik.location === '', quik.location);
  const spec = quik.spec!;
  ok('LS-01f round seal', spec?.shape === 'round' && spec.shapeWord === 'seal', JSON.stringify(spec && { shape: spec.shape, word: spec.shapeWord }));
  ok('LS-01g outer ring black + thick, inner ring mustard', spec.rings.length === 2 && spec.rings[0].hex === '#000000' && spec.rings[0].weight === 'thick' && spec.rings[1].hex === '#E1AD01', JSON.stringify(spec.rings));
  ok('LS-01h white center', spec.center?.hex === '#FFFFFF');
  ok('LS-01i black burrito mascot', spec.mascot?.glyph === 'burrito' && spec.mascot.color?.hex === '#000000');

  // ── LS-02 the SVG draws the spec.
  const svg = renderDesignSvg(quik);
  ok('LS-02a black ring circle (stroked)', /<circle [^>]*fill="#000000" stroke="#000000"[^>]*data-ring="black"/.test(svg));
  ok('LS-02b mustard ring circle', /<circle [^>]*fill="#E1AD01"[^>]*data-ring="mustard yellow"/.test(svg));
  ok('LS-02c white center circle', /<circle [^>]*fill="#FFFFFF" data-center="true"/.test(svg));
  ok('LS-02d brand set on the ring', /id="brand-ring" data-text="QUIK BURRITO"/.test(svg) && (svg.match(/rotate\(/g) ?? []).length >= 11);
  ok('LS-02e mascot group', /<g id="mascot" data-mascot="burrito" data-stand-in="true"/.test(svg));
  ok('LS-02f the description never becomes text on the mark', !/LIKE THE ONE|ROUND SEAL|GIVE ME/i.test(svg.replace(/<!--[\s\S]*?-->/g, '')));
  ok('LS-02g spec colors override the seed palette', !/#0B1120|#1A0A0C|#08140F|#120A24|#141210|#0C0E12/.test(svg));
  ok('LS-02h deterministic', renderDesignSvg(parsePosterBrief(QUIK)) === svg);

  // ── LS-03 other brands / phrasings (generic, not Quik-specific).
  const taco = parsePosterBrief('make a logo for Taco Loco with a red shield, a green border and a taco mascot, as a PNG');
  ok('LS-03a "a logo for X with …" → brand', taco.subject === 'Taco Loco' && taco.format === 'png', `${taco.subject} ${taco.format}`);
  ok('LS-03b shield + green border + taco', taco.spec?.shape === 'shield' && taco.spec.rings[0]?.name === 'green' && taco.spec.mascot?.glyph === 'taco');
  ok('LS-03c shield renders a path + taco mascot', /<path d="M[^"]+Z" fill="#2E9E44"/.test(renderDesignSvg(taco)) && /data-mascot="taco"/.test(renderDesignSvg(taco)));

  const java = parsePosterBrief('design a logo for Java Junction that has a round badge with a brown outer ring and a coffee cup character');
  ok('LS-03d "that has …" → brand', java.subject === 'Java Junction', java.subject);
  ok('LS-03e badge + brown ring + coffee cup', java.spec?.shapeWord === 'badge' && java.spec.rings[0]?.name === 'brown' && java.spec.mascot?.glyph === 'coffee cup');

  const lupita = parsePosterBrief("create the Lupita's Hot Dogs badge: a square with a thick navy blue border, a yellow center and a hot dog mascot. export it as svg");
  ok('LS-03f "the <Brand> badge: …" → brand', lupita.subject === "Lupita's Hot Dogs" && lupita.kind === 'badge' && lupita.format === 'svg', `${lupita.subject} ${lupita.kind} ${lupita.format}`);
  ok('LS-03g square + navy blue + yellow + hot dog', lupita.spec?.shape === 'square' && lupita.spec.rings[0]?.name === 'navy blue' && lupita.spec.center?.name === 'yellow' && lupita.spec.mascot?.glyph === 'hot dog');
  ok('LS-03h square renders rects + straight brand', /<rect [^>]*fill="#1E3A8A"/.test(renderDesignSvg(lupita)) && /LUPITA&#39;S HOT DOGS/.test(renderDesignSvg(lupita)));

  const rocket = parsePosterBrief('make a logo for Rocket Labs with a round seal, a thick purple ring, a white center and a rocket mascot');
  ok('LS-03i unknown mascot → monogram stand-in', rocket.subject === 'Rocket Labs' && rocket.spec?.mascot?.noun === 'rocket' && rocket.spec.mascot.glyph === null
    && /<g id="monogram" data-mascot-requested="rocket">/.test(renderDesignSvg(rocket)) && />RL</.test(renderDesignSvg(rocket)));

  // ── LS-04 no regression: phrasings without a visual description parse exactly as before.
  const sol = parsePosterBrief('make me a logo for El Sol Tacos, a taco truck in Phoenix');
  ok('LS-04a El Sol Tacos appositive intact', sol.subject === 'El Sol Tacos' && sol.kicker === 'TACO TRUCK' && sol.location === 'Phoenix' && sol.monogram === 'ST' && !sol.spec);
  ok('LS-04b El Sol renders the house emblem', !/data-ring=/.test(renderDesignSvg(sol)) && />EL SOL TACOS</.test(renderDesignSvg(sol)));
  ok('LS-04c "Vector Labs" is a brand, not a format', parsePosterBrief('make a logo for Vector Labs').subject === 'Vector Labs');
  ok('LS-04d a bare "the <Brand> logo" names the brand', parsePosterBrief('make the Quik Burrito logo').subject === 'Quik Burrito');
  ok('LS-04e poster connectives unchanged', parsePosterBrief('make a poster for a bakery called Sweet Spot that serves cupcakes').subject === 'Sweet Spot');
  ok('LS-04f format stripper leaves plain text alone', extractOutputFormat('make a logo for Ronin Inc').text === 'make a logo for Ronin Inc');
  ok('LS-04g non-visual text is not a spec', parseDesignSpec('a taco truck in phoenix') === null);

  // ── LS-05 the route: right name spoken, no Commons search on a sentence, honest mascot note.
  const plan = await planRoute('create', { tenantId: 'ronin', userId: 'op', conversationId: 'logo-spec', transcript: QUIK });
  ok('LS-05a READY plan names the brand', plan.kind === 'READY' && /design a logo for Quik Burrito\b/.test(plan.spoken), plan.kind === 'READY' ? plan.spoken : plan.kind);
  if (plan.kind !== 'READY') throw new Error('unreachable');
  const exec = await plan.execute();
  const out = (exec as { output?: Record<string, unknown> }).output ?? {};
  ok('LS-05b produced', exec.executed === true && String(out.svg).startsWith('<svg'));
  ok('LS-05c spoken names the seal + spec', /^Designed the Quik Burrito seal logo — thick black outer ring, mustard yellow ring, white center, burrito mascot\./.test(exec.spoken), exec.spoken.slice(0, 120));
  ok('LS-05d honest mascot stand-in', /simple vector stand-in/.test(exec.spoken));
  ok('LS-05e no reference search on a spec sentence', Array.isArray(out.references) && (out.references as unknown[]).length === 0 && /no reference image search/.test(String(out.groundingNote)) && !/Commons/.test(exec.spoken));
  ok('LS-05f spec rides the output as evidence', (out.designSpec as { mascot?: { glyph?: string } })?.mascot?.glyph === 'burrito' && out.format === 'svg');

  console.log(`\nLOGO SPEC DESIGN ${passed}/${passed} PASS`);
}

main().catch((error) => { console.error(error); process.exit(1); });
