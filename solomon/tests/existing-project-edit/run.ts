// EDIT AN EXISTING PROJECT — a codegen request that NAMES a project already on disk must
// produce a proposed diff against that project's real files, never a fresh scaffold
// (bench run sb-muis47il-7i2t: "Retheme the Quik Burrito website…" built a new 21-file
// site titled "Make Retheme the Quik Burrito"). Fixtures are synthetic sites in a temp
// root — the operator's real client folders are never read or written by this suite.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = mkdtempSync(join(tmpdir(), 'solomon-projects-'));
const BACKUPS = mkdtempSync(join(tmpdir(), 'solomon-project-backups-'));
process.env.SOLOMON_PROJECT_ROOTS = ROOT;
process.env.SOLOMON_PROJECT_EDIT_BACKUP_DIR = BACKUPS;

// Site A — a burrito shop whose order buttons share `.btn-primary` with other buttons and are
// marked only by data-order: the red must be KEPT there and removed everywhere else.
const siteA = `<!doctype html><html><head><title>Casa Verde Burritos — Phoenix</title><style>
:root{
  --paper:#F6EFE2;         /* warm cream */
  --ink:#241C17;           /* warm near-black */
  --ink-soft:#5E5346;
  --red:#B21E28;           /* chile red */
  --red-deep:#8C1620;
  --amber:#E0A32E;         /* gold */
  --line:rgba(36,28,23,.14);
  --orange:var(--red);
  --font:"Inter",sans-serif;
}
body{background:var(--paper);color:var(--ink)}
.eyebrow{color:var(--red)}
.btn-primary{background:var(--red);color:#FBF4E8}
.btn-primary:hover{background:var(--red-deep)}
.order-pop li:hover{background:var(--red)}
.tag{color:var(--red);background:rgba(178,30,40,.1)}
.ghost:hover{background:rgba(36,28,23,.04)}
</style></head><body>
<button class="btn btn-primary" data-order>Order Online</button>
<a class="btn btn-primary" href="#menu">See the menu</a>
</body></html>`;

// Site B — dark taqueria, accented name, orange family to be swapped for gold.
const siteB = `<!doctype html><html><head><title>Taquería Doña Rosa</title><style>
:root{
  --ink:#12100E; --panel:#221c17;
  --orange:#EA8322; --orange-deep:#C25E12; --orange-soft:#F4A24C;
  --cream:#F7EEDD;
}
.cta{background:var(--orange)}
.glow{box-shadow:0 0 0 4px rgba(234,131,34,.3)}
</style></head><body><a class="cta" href="#">Call</a></body></html>`;

function writeSite(slug: string, html: string, opts: { sub?: string; readme?: string } = {}) {
  const dir = join(ROOT, slug, opts.sub ?? '');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), html);
  if (opts.readme) writeFileSync(join(ROOT, slug, 'README.md'), opts.readme);
}
writeSite('casa-verde', siteA, { readme: '# Casa Verde Burritos — Website\n' });
writeSite('dona-rosa-site', siteB, { sub: 'public' });
writeSite('_templates', siteB);                        // underscore folders are not projects
mkdirSync(join(ROOT, 'no-entry'), { recursive: true }); // a folder with no entry file is skipped

const QUIK = 'Retheme the Casa Verde Burritos website: blend black and a lime yellowish green as the brand colors, drop the red and other extra colors, keep red only on the online ordering button. Give me the CSS color tokens for :root.';

async function main() {
  const m = await import('../../server/src/runtime/existing-project-edit.js');
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
  const { parseColors } = await import('../../server/src/runtime/codegen-site-spec.js');

  // ── RESOLVE: the folders ARE the registry; aliases from slug / README H1 / <title>. ──
  assert.equal(m.resolveExistingProject('retheme the Casa Verde site')?.slug, 'casa-verde', 'slug alias');
  assert.equal(m.resolveExistingProject('update casa verde burritos colors')?.slug, 'casa-verde', 'README/title alias');
  const rosa = m.resolveExistingProject("recolor Doña Rosa's site");
  assert.equal(rosa?.slug, 'dona-rosa-site', 'accent + possessive + "-site" suffix resolve');
  assert.ok(rosa?.entryFile.endsWith(join('public', 'index.html')), 'public/index.html is the entry');
  assert.equal(m.resolveExistingProject('retheme the templates site'), null, '_templates is not a project');
  assert.equal(m.resolveExistingProject('retheme the no entry site'), null, 'no entry file → not a project');
  assert.equal(m.resolveExistingProject('retheme my website'), null, 'generic words never resolve');

  // ── INTENT: a MODIFY verb + a named project; fresh builds and questions are not edits. ──
  assert.equal(m.isExistingProjectEditRequest(QUIK), true, 'retheme = edit');
  assert.equal(m.isExistingProjectEditRequest('Make Retheme the Casa Verde website black'), true, 'CLI "Make" prefix still an edit');
  assert.equal(m.isExistingProjectEditRequest('add a catering section to the Doña Rosa site'), true, '"add … to" = edit');
  assert.equal(m.isExistingProjectEditRequest('build a new website for Casa Verde'), false, 'new site = fresh build');
  assert.equal(m.isExistingProjectEditRequest('should we change the Casa Verde colors?'), false, 'question ≠ command');
  assert.equal(m.isExistingProjectEditRequest('retheme the Blue Moon Diner website'), false, 'unknown project ≠ edit');
  assert.equal(m.isExistingProjectEditRequest('update the Casa Verde deal stage to won'), false, 'CRM action on a client ≠ site edit');
  assert.equal(m.isExistingProjectEditRequest('change the Casa Verde lead owner to Andrew'), false, 'CRM field edit ≠ site edit');

  // ── ROUTE: incidental nouns ("online ordering", "menu", "logo") cannot steal it. ──
  assert.equal(inferWorkflowRoute(QUIK, 'UNKNOWN'), 'codegen', 'retheme → codegen');
  assert.equal(inferWorkflowRoute('update the menu section on the Casa Verde site', 'UNKNOWN'), 'codegen', 'menu ≠ connector');
  assert.equal(inferWorkflowRoute('change the logo color on the Doña Rosa site to gold', 'UNKNOWN'), 'codegen', 'logo ≠ create lane');

  // ── COLOURS: spoken "lime" is the fruit's yellow-green, not CSS #00ff00. ──
  assert.ok(parseColors('lime').length === 1 && parseColors('lime')[0] !== '#00ff00', 'lime is yellow-green');

  // ── THEME PLAN (Site A) ──
  const a = m.planThemeEdit(siteA, QUIK, 'casa verde burritos');
  assert.ok(a.applicable, 'theme applicable');
  const change = (tok: string) => a.tokenChanges.find((c) => c.token === tok);
  assert.ok(change('--amber'), 'off-palette amber is remapped (drop "other extra colors")');
  assert.ok(change('--ink') && change('--ink')!.to !== '#241C17', 'ink moves toward black');
  assert.equal(change('--red'), undefined, 'red is KEPT');
  assert.ok(a.unchanged.some((u) => u.token === '--red' && /online ordering/.test(u.note)), 'red noted as reserved for ordering');
  assert.ok(change('--line') && /rgba\(/.test(change('--line')!.to) && !/36,28,23/.test(change('--line')!.to), 'rgba line follows ink');
  assert.ok(/--orange:var\(--amber\)/.test(a.proposedRoot), 'kit alias stops spreading red');
  const css = a.nextSource;
  assert.ok(/\.eyebrow\{color:var\(--amber-ink\)\}/.test(css), 'brand TEXT uses an AA ink shade');
  assert.ok(/\.btn-primary\{background:var\(--amber\);color:var\(--ink\)\}/.test(css), 'shared button re-pointed, light text → ink');
  assert.ok(/\.btn-primary:hover\{background:var\(--amber-deep\)\}/.test(css), 'hover keeps a darker shade');
  assert.ok(/--amber-deep:#[0-9A-F]{6}/.test(a.proposedRoot) && /--amber-ink:#[0-9A-F]{6}/.test(a.proposedRoot), 'derived tokens declared in :root');
  assert.ok(!/rgba\(178,30,40/.test(css.split('</style>')[0]!.replace(/\[data-order\][^}]*\}/g, '')), 'red tint removed outside scope');
  assert.ok(/rgba\(\d+,\d+,\d+,\.04\)/.test(css) && !/rgba\(36,28,23,\.04\)/.test(css), 'hard-coded ink tint follows ink');
  const scoped = /\n\[data-order\]\{background:var\(--red\)[^}]*\}\n\[data-order\]:hover\{background:var\(--red-deep\)/.exec(css);
  assert.ok(scoped, 'scoped rule keeps red on the order button');
  assert.ok(css.indexOf(scoped![0]) > css.indexOf('.btn-primary:hover'), 'scoped rule comes AFTER .btn-primary (wins the cascade)');
  assert.ok(/body\{background:var\(--paper\)/.test(css) && /<button class="btn btn-primary" data-order>Order Online<\/button>/.test(css), 'markup untouched');

  // Already on-palette → no changes proposed (idempotent: re-planning the result is a no-op).
  const again = m.planThemeEdit(a.nextSource, QUIK, 'casa verde burritos');
  assert.equal(again.tokenChanges.length, 0, `second pass proposes no token changes (got ${again.tokenChanges.map((c) => c.token).join(',')})`);
  assert.equal(again.nextSource, a.nextSource, 'second pass is byte-identical');

  // ── THEME PLAN (Site B) — explicit drop beats a neighbouring brand hue; the family moves together. ──
  const b = m.planThemeEdit(siteB, "Retheme the Doña Rosa site: black and gold, drop the orange", 'dona rosa');
  assert.deepEqual(b.tokenChanges.map((c) => c.token).sort(), ['--orange', '--orange-deep', '--orange-soft'], 'whole orange family remapped');
  assert.ok(b.tokenChanges.every((c) => /^#[0-9A-F]{6}$/.test(c.to)), 'upper-case hex preserved');
  assert.ok(!/rgba\(234,131,34/.test(b.nextSource) && /\.glow\{box-shadow:0 0 0 4px rgba\(\d+,\d+,\d+,\.3\)/.test(b.nextSource), 'hard-coded tint of a dropped colour follows it');
  const l = (hex: string) => parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5, 7), 16);
  const to = Object.fromEntries(b.tokenChanges.map((c) => [c.token, c.to]));
  assert.ok(l(to['--orange-deep']!) < l(to['--orange']!) && l(to['--orange']!) < l(to['--orange-soft']!), 'deep < base < soft preserved');

  // A project named with a colour word is not a colour request.
  assert.equal(m.parseThemeRequest('update the Red Robin site', 'red robin'), null, 'project name is not a colour');

  // ── DISPATCH: a READY, confirm-first plan whose spoken line IS the diff; nothing written. ──
  const fileA = join(ROOT, 'casa-verde', 'index.html');
  const ctx = { tenantId: 't', userId: 'u', conversationId: 'c', transcript: QUIK };
  const plan = await planRoute('codegen', ctx);
  assert.equal(plan.kind, 'READY', 'READY plan');
  if (plan.kind !== 'READY') throw new Error('unreachable');
  assert.equal(plan.confirmFirst, true, 'confirmFirst — never auto-executed on the proposing turn');
  assert.ok(/--- a\/casa-verde\/index\.html/.test(plan.spoken) && /Proposed :root:/.test(plan.spoken), 'spoken carries the diff + :root');
  assert.ok(!/Make Retheme|template scaffold/i.test(plan.spoken), 'no scaffold');
  assert.equal(readFileSync(fileA, 'utf8'), siteA, 'planning writes nothing');

  // An edit the engine cannot compute → honest report, still no scaffold, still nothing written.
  const unsupported = await planRoute('codegen', { ...ctx, transcript: 'add a testimonials section to the Casa Verde site' });
  assert.equal(unsupported.kind, 'ANSWER', 'unsupported edit → engine report');
  assert.ok(unsupported.kind === 'ANSWER' && /existing site/.test(unsupported.spoken) && /nothing was changed/i.test(unsupported.spoken), 'says it found the site and changed nothing');

  // Tandem gate: even an explicit "Make …" activation only PROPOSES a confirm-first plan.
  const { runEngineTandem } = await import('../../server/src/runtime/engine-tandem-runtime.js');
  const tandem = await runEngineTandem({ ...ctx, transcript: `Make ${QUIK}` }, { maxEngines: 1 });
  assert.equal(tandem.activatedByCommand, true, "\"Make …\" is an activation command");
  const cg = tandem.engines.find((r: { route: string }) => r.route === 'codegen');
  assert.ok(cg && cg.status === 'PROPOSED' && cg.executed === false, `tandem proposes, never executes (got ${cg?.status})`);
  assert.equal(readFileSync(fileA, 'utf8'), siteA, 'tandem wrote nothing');

  // ── APPLY (the "go ahead"): backup outside the project, then write; stale proposals refused. ──
  const exec = await plan.execute();
  assert.equal(exec.executed, true, 'confirmed apply executes');
  const written = readFileSync(fileA, 'utf8');
  assert.notEqual(written, siteA, 'file changed');
  assert.ok(/\[data-order\]\{background:var\(--red\)/.test(written), 'written file has the scoped rule');
  const backups = readdirSync(join(BACKUPS, 'casa-verde'));
  assert.equal(backups.length, 1, 'one backup');
  assert.equal(readFileSync(join(BACKUPS, 'casa-verde', backups[0]!), 'utf8'), siteA, 'backup = original bytes');
  assert.ok(!readdirSync(join(ROOT, 'casa-verde')).some((f) => f !== 'index.html' && f !== 'README.md'), 'no backup litter inside the project');

  const proposal = m.proposeExistingProjectEdit("Retheme the Doña Rosa site: black and gold, drop the orange")!;
  writeFileSync(proposal.project.entryFile, siteB.replace('--cream:#F7EEDD', '--cream:#FFFFFF'));
  const stale = m.applyExistingProjectEdit(proposal);
  assert.equal(stale.applied, false, 'stale proposal refused');
  assert.ok(/changed since/.test(stale.reason ?? ''), 'refusal names why');
  assert.ok(existsSync(proposal.project.entryFile), 'file intact');

  console.log('existing-project-edit: all assertions passed');
}

main().catch((err) => { console.error(err); process.exit(1); });
