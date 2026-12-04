// COMPOUND COMMANDS — one sentence, several verbs, several engines, one ordered chain.
//
// Doctrine (2026-09-27): SHOW = latest LIVE data, SCAN = REAL geometry of a named place/landmark,
// MAKE = the GENERATION system. Proven against the real splitter/classifier, the real multi-step
// planner, the real executor (with injected lane fakes — no network, no Blender, no downloads) and
// the real governed turn (isolated runtime root — never the operator's running backend).
//
//   CC-01 London/Big Ben → [SHOW London live, SCAN Big Ben (real geometry, London), MAKE cutscene]
//   CC-02 the cutscene step sources a REAL rigged character, animates it, renders around the scan
//   CC-03 executed end to end: live God's Eye, real OSM scan persisted, cutscene plan built on it;
//         no rigged asset on disk → honest, governed download PROPOSED, nothing downloaded, no fake video
//   CC-04 a rigged asset on disk is used; the render stays blocked while the worker can't import it
//   CC-05 weather in Tokyo → poster: SHOW weather, MAKE poster built from that live data
//   CC-06 single-clause commands are unchanged (no compound plan; planner behaviour identical)
//   CC-07 "and" inside a noun phrase never splits
//   CC-08 questions never split into actions
//   CC-09 location-agnostic: "near me" = the device home (any city), unknown home → ask; no Phoenix
//   CC-10 gates kept: outbound message / money clauses are never auto-confirmed
//   CC-11 a failed live pull never substitutes geometry; the cutscene step halts on the evidence gate
//   CC-12 through the governed turn: the compound runs as a chain, not one collapsed route
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
const RT = mkdtempSync(join(tmpdir(), 'compound-command-'));
process.env.SOLOMON_RUNTIME_ROOT = RT;
process.env.SOLOMON_DATA_DIR = join(RT, 'data');
process.env.SOLOMON_ENV_PATH = join(RT, '.env');
process.env.SOLOMON_SECURE_ROOT = join(RT, 'secure');

let passed = 0;
function ok(id: string, cond: unknown, detail = ''): void {
  assert.ok(cond, `${id} ${detail}`);
  passed += 1;
  console.log(`  PASS ${id}${detail ? ` — ${detail}` : ''}`);
}

const LONDON = 'show me London, scan Big Ben and make a video game cutscene of an action hero landing in front of it';
const TOKYO = 'show me the weather in Tokyo and make a poster about it';

async function main(): Promise<void> {
  const [db, evi, twin, ws, conv, tenants, pi, cc, msp, gvw] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
    import('../../server/src/runtime/governed-conversation-service.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/pending-intent.js'),
    import('../../server/src/runtime/compound-command.js'),
    import('../../server/src/runtime/multi-step-planner.js'),
    import('../../server/src/runtime/governed-voice-workflow.js'),
  ]);
  db.initDb(); evi.initCommandRuntimeStorage(); twin.initDigitalTwinStorage(); ws.initWorkspaceStreamStorage();
  try { tenants.createTenant('primary', 'Compound command tenant'); } catch { /* exists */ }
  const { putArtifact, getArtifact } = await import('../../server/src/storage/artifact-substrate.js');
  const classify = (t: string) => gvw.inferWorkflowRoute(t, '');
  // A home that is deliberately NOT Phoenix, and an unknown home — injected, never read from this machine.
  const lisbon = { env: {}, cachePath: join(RT, 'no-such-location.json'), readRememberedRegion: () => ({ label: 'Lisbon', lat: 38.72, lng: -9.14, source: 'test' }) };
  const unknownHome = { env: {}, cachePath: join(RT, 'no-such-location.json'), readRememberedRegion: () => null, zoneTable: () => new Map(), systemTimezone: () => 'Etc/Nowhere' };

  // ── CC-01 the London example, as a plan ──
  const plan = cc.planCompoundCommand(LONDON, { classify, location: lisbon });
  assert.ok(plan, 'the London command is a compound command');
  const [show, scan, make] = plan!.clauses;
  ok('CC-01a', plan!.clauses.length === 3, `3 clauses: ${plan!.clauses.map((c) => c.verbClass).join(' → ')}`);
  ok('CC-01b', show.verbClass === 'SHOW' && show.lane === 'live-gods-eye' && show.place === 'London' && show.readOnly && !show.requiresConfirmation, 'SHOW London → God\'s Eye live, read-only, runs now');
  ok('CC-01c', scan.verbClass === 'SCAN' && scan.lane === 'geometry-scan' && scan.landmark === 'Big Ben' && scan.place === 'London' && scan.runPolicy === 'run-now-local-reversible', `SCAN Big Ben carries London: "${scan.resolved}"`);
  ok('CC-01d', scan.steps.some((s) => s.id === 'acquire-geometry' && /OpenStreetMap/.test(s.description) && /No synthetic/.test(s.description)), 'SCAN acquires real OSM geometry, never synthetic world-gen');
  ok('CC-01e', make.verbClass === 'MAKE' && make.lane === 'generation-cinematic' && make.runPolicy === 'build-first' && !make.requiresConfirmation, 'MAKE cutscene → generation, build-first');
  ok('CC-01f', /in front of Big Ben/.test(make.resolved) && make.consumesClause === 1, `"in front of it" → Big Ben, consumes the scan: "${make.resolved}"`);
  ok('CC-01g', !JSON.stringify(plan).includes('Phoenix'), 'no Phoenix anywhere in the plan');

  // ── CC-02 the cutscene sources a real rigged character, animates it, renders around the scan ──
  const stepIds = make.steps.map((s) => s.id);
  ok('CC-02a', stepIds.join(',') === 'source-rigged-character,animate,render-around-scan', `steps: ${stepIds.join(' → ')}`);
  ok('CC-02b', /REAL rigged character/.test(make.steps[0].description) && /no placeholder/i.test(make.steps[0].description) && /never automatic/.test(make.steps[0].detail ?? ''), 'rigged asset, no placeholder, download never automatic');
  ok('CC-02c', make.moves?.includes('landing') === true && /landing/.test(make.steps[1].description), `"landing" → landing move (${make.moves?.join(',')})`);
  ok('CC-02d', /scanned geometry of Big Ben/.test(make.steps[2].description) && make.steps[2].status === 'pending-upstream', 'render waits on the scan');
  ok('CC-02e', cc.RIGGED_CHARACTER_SOURCES.every((s) => s.license === 'CC0-1.0') && !cc.RIGGED_CHARACTER_SOURCES.some((s) => /mixamo/i.test(s.id)), 'rigged sources are CC0 only (no Mixamo)');
  const tp = cc.cutsceneTraversalPlan('Cutscene · Big Ben', ['landing']);
  ok('CC-02f', tp.trajectory.at(-1)?.move === 'landing' && tp.trajectory.at(-1)?.frame === tp.frames, 'the validated choreography ENDS in a landing');

  // ── the multi-step planner turns it into the ordered, gated chain ──
  const multi = await msp.planMultiStep({ tenantId: 'primary', userId: 'u', conversationId: 'cc-plan', transcript: LONDON });
  ok('CC-01h', multi.compound === true && multi.multiStep && multi.hops.length === 3, 'planMultiStep → 3-hop compound chain');
  ok('CC-01i', multi.hops[2].consumesArtifactFromHop === 1 && multi.hops[1].consumesArtifactFromHop === null && multi.hops.every((h) => !h.requiresConfirmation), 'MAKE is evidence-gated on the SCAN artifact; nothing needs a go-ahead');
  ok('CC-01j', multi.hops.map((h) => h.compound?.verbClass).join(',') === 'SHOW,SCAN,MAKE', 'hop order SHOW → SCAN → MAKE');

  // ── CC-03 run the chain's hops through the real executor with lane fakes ──
  const calls: string[] = [];
  const bigBenGeo = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[-0.1247, 51.5007], [-0.1244, 51.5007], [-0.1244, 51.5009], [-0.1247, 51.5007]]] }, properties: { osm_type: 'way', osm_id: 123, name: 'Elizabeth Tower', building: 'tower', isPart: false, heightMeters: 96, levels: null, heightSource: 'measured', attribution: '© OpenStreetMap' } },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[-0.1253, 51.4995], [-0.1240, 51.4995], [-0.1240, 51.5000], [-0.1253, 51.4995]]] }, properties: { osm_type: 'way', osm_id: 456, name: 'Palace of Westminster', building: 'yes', isPart: false, heightMeters: 30, levels: null, heightSource: 'est-tag', attribution: '© OpenStreetMap' } },
    ],
  };
  let rigged: Array<Record<string, unknown>> = [];
  let importSupported = false;
  let provenance: 'LIVE_OSM' | 'BOUNDED_FIXTURE' = 'LIVE_OSM';
  const deps = (runRoute?: (route: string, transcript: string) => Promise<{ kind: 'READY' | 'ANSWER' | 'NEEDS' | 'NONE'; spoken: string; executed: boolean; artifactId: string | null }>) => ({
    godsEyeHost: async () => { calls.push('godsEye'); return { ready: true, url: 'http://127.0.0.1:5199' }; },
    fetchWeather: async (text: string) => {
      calls.push(`weather:${text}`);
      return { answer: 'Tokyo: 18°C, light rain, 80% chance of rain.', location: 'Tokyo', observedAt: '2026-09-27T09:00:00Z', source: { title: 'Open-Meteo', url: 'https://open-meteo.com', domain: 'open-meteo.com', relevantPassage: '', proofId: 'p1' }, report: { kind: 'live-weather', location: 'Tokyo' } } as never;
    },
    geocode: async (text: string) => { calls.push(`geocode:${text}`); return /big ben/i.test(text) ? { name: 'Big Ben, London', latitude: 51.5007, longitude: -0.1246 } : null; },
    acquireBuildings: async (bbox: [number, number, number, number]) => {
      calls.push(`acquire:${bbox.map((n) => n.toFixed(4)).join(',')}`);
      return { layer: 'buildings', provenance, live: provenance === 'LIVE_OSM', networkMode: 'STANDARD', gateConsulted: true, routedThroughGate: true, geojson: bigBenGeo, attribution: '© OpenStreetMap contributors', reason: provenance === 'LIVE_OSM' ? 'LIVE' : 'OVERPASS_503' } as never;
    },
    isFixturePlace: () => false,
    photorealTilesStatus: () => ({ available: false, reason: 'no Google Maps Platform key in the vault' }),
    findRiggedCharacters: () => rigged as never,
    readArtifactPayload: (id: string, tenantId: string) => getArtifact(id, tenantId)?.payload ?? null,
    persist: (input: { tenantId: string; kind: string; producedBy: string; payload: unknown; metadata?: Record<string, unknown> }) => putArtifact(input),
    runRoute: (async (route: string, transcript: string) => {
      calls.push(`runRoute:${route}:${transcript}`);
      return runRoute ? runRoute(route, transcript) : { kind: 'READY' as const, spoken: 'Designed it.', executed: true, artifactId: null };
    }) as never,
    cinematicAssetImportSupported: () => importSupported,
  });
  const ctx = { tenantId: 'primary', confirmed: true };
  const r0 = await cc.executeCompoundHop(multi.hops[0].compound!, ctx, deps());
  ok('CC-03a', r0.godsEye?.ready === true && r0.godsEye.commands.some((c) => c.tool === 'fly_to_location' && c.args.query === 'London') && !r0.executed, 'SHOW: God\'s Eye flies to London live; nothing mutated');
  const r1 = await cc.executeCompoundHop(multi.hops[1].compound!, ctx, deps());
  ok('CC-03b', calls.includes('geocode:Big Ben, London') && calls.some((c) => c.startsWith('acquire:51.49')), 'SCAN geocodes "Big Ben, London" and pulls a landmark-sized bbox');
  ok('CC-03c', r1.executed && r1.artifactId && r1.scan?.buildingCount === 2 && r1.scan.provenance === 'LIVE_OSM', `SCAN persisted real geometry (${r1.scan?.buildingCount} footprints, ${r1.artifactId})`);
  ok('CC-03d', r1.scan?.anchor?.name === 'Elizabeth Tower' && r1.scan.anchor.heightMeters === 96 && /not a photogrammetry mesh/.test(r1.spoken), `anchor footprint ${r1.scan?.anchor?.name}; honest about massing vs mesh`);
  const r2 = await cc.executeCompoundHop(multi.hops[2].compound!, { ...ctx, activeArtifactId: r1.artifactId! }, deps());
  const prod = getArtifact<{ anchor: { subject: string; footprint: { name: string } }; character: { status: string }; choreography: { plan: { trajectory: Array<{ move: string }> } }; render: { status: string } }>(r2.artifactId!, 'primary')?.payload;
  ok('CC-03e', prod?.anchor.subject === 'Big Ben, London' && prod.anchor.footprint.name === 'Elizabeth Tower', 'MAKE is anchored on the scanned footprint');
  ok('CC-03f', prod?.choreography.plan.trajectory.at(-1)?.move === 'landing', 'MAKE built the landing choreography');
  ok('CC-03g', prod?.character.status === 'missing' && r2.pendingGate?.kind === 'asset-download' && r2.halt === true, 'no rigged asset on disk → governed download PROPOSED, walk stops');
  ok('CC-03h', /did not download anything/.test(r2.spoken) && /No video was produced/.test(r2.spoken) && !r2.executed && !calls.some((c) => /download/i.test(c)), 'nothing downloaded, no video faked, not reported as executed');
  ok('CC-03i', /Kenney/.test(r2.spoken) && /CC0/.test(r2.spoken), 'the proposal names a CC0 rigged source');

  // ── CC-04 a rigged asset on disk ──
  rigged = [{ id: 'kenney-char-a', category: 'character', name: 'Kenney character A', format: 'glb', sourcePath: join(RT, 'char.glb'), proceduralKind: null, provenance: 'acquired', license: 'CC0-1.0', tags: ['character', 'rigged'], meta: {}, createdAt: 0 }];
  const r3 = await cc.executeCompoundHop(multi.hops[2].compound!, { ...ctx, activeArtifactId: r1.artifactId! }, deps());
  const prod3 = getArtifact<{ character: { status: string; assetId: string }; render: { status: string; blocker: string } }>(r3.artifactId!, 'primary')?.payload;
  ok('CC-04a', prod3?.character.status === 'on-disk' && prod3.character.assetId === 'kenney-char-a' && !r3.pendingGate, 'the on-disk rigged CC0 asset is used');
  ok('CC-04b', prod3?.render.status === 'blocked' && /does not import them yet/.test(prod3.render.blocker) && /No video was produced/.test(r3.spoken), 'render honestly blocked: the Blender worker cannot import the asset yet (no stand-in render)');
  importSupported = true;
  const r4 = await cc.executeCompoundHop(multi.hops[2].compound!, { ...ctx, activeArtifactId: r1.artifactId! }, deps());
  const prod4 = getArtifact<{ render: { status: string } }>(r4.artifactId!, 'primary')?.payload;
  ok('CC-04c', prod4?.render.status === 'ready', 'with import support the render step becomes ready');
  rigged = []; importSupported = false;

  // ── CC-05 weather → poster ──
  const tokyo = cc.planCompoundCommand(TOKYO, { classify, location: lisbon })!;
  ok('CC-05a', tokyo.clauses.length === 2 && tokyo.clauses[0].lane === 'live-weather' && tokyo.clauses[0].place === 'Tokyo', 'SHOW weather in Tokyo → live weather');
  ok('CC-05b', tokyo.clauses[1].lane === 'generation-design' && tokyo.clauses[1].route === 'create' && tokyo.clauses[1].consumesClause === 0 && /about the weather in Tokyo/.test(tokyo.clauses[1].resolved), `MAKE poster → create, uses that data: "${tokyo.clauses[1].resolved}"`);
  const tmulti = await msp.planMultiStep({ tenantId: 'primary', userId: 'u', conversationId: 'cc-tokyo', transcript: TOKYO });
  ok('CC-05c', tmulti.hops[1].consumesAnswerFromHop === 0 && tmulti.hops[1].consumesArtifactFromHop === null, 'the poster threads the weather ANSWER (no phantom artifact gate)');
  const w = await cc.executeCompoundHop(tmulti.hops[0].compound!, ctx, deps());
  ok('CC-05d', calls.includes('weather:show me the weather in Tokyo') && Boolean(w.liveWeatherReport) && /18°C/.test(String(w.answerText)), 'SHOW read live weather for Tokyo');
  const p = await cc.executeCompoundHop(tmulti.hops[1].compound!, { ...ctx, priorAnswerText: w.answerText! }, deps());
  const posterCall = calls.find((c) => c.startsWith('runRoute:create:')) ?? '';
  ok('CC-05e', /poster about the weather in Tokyo/.test(posterCall) && /18°C, light rain/.test(posterCall) && p.executed, 'MAKE poster ran on the create lane WITH the live weather data');

  // ── CC-06 single-clause commands are unchanged ──
  for (const single of ['show me London', 'scan Big Ben', 'make a video game cutscene of an action hero landing in front of Big Ben', 'Make a poster for a bakery called Sweet Spot', 'show me the weather in Tokyo']) {
    assert.equal(cc.planCompoundCommand(single, { classify }), null, single);
    const m = await msp.planMultiStep({ tenantId: 'primary', userId: 'u', conversationId: 'cc-single', transcript: single });
    assert.ok(!m.compound && m.hops.every((h) => !h.compound), `${single} is not compound`);
  }
  ok('CC-06a', true, 'five single-clause commands: no compound plan, planner path unchanged');
  const leadSite = await msp.planMultiStep({ tenantId: 'primary', userId: 'u', conversationId: 'cc-lead', transcript: "add a lead for Vito's Pizza and build them a website" });
  ok('CC-06b', !leadSite.compound && leadSite.hops.length === 2 && leadSite.hops.every((h) => !h.compound), 'a MAKE-only chain (no SHOW/SCAN) stays on the existing multi-step planner');
  ok('CC-06c', gvw.inferWorkflowRoute('show me London', '') === 'question', 'single "show me London" still routes to the God\'s Eye question lane');

  // ── CC-07 "and" inside a noun phrase ──
  ok('CC-07a', cc.splitCompoundClauses('build me a salt and pepper shaker').length === 1, 'salt and pepper shaker is one clause');
  ok('CC-07b', cc.planCompoundCommand('show me the salt and pepper shaker designs', { classify }) === null, 'SHOW with a noun-phrase "and" is not split');
  const sp = cc.planCompoundCommand('show me Lisbon and make a salt and pepper shaker', { classify, location: lisbon })!;
  ok('CC-07c', sp.clauses.length === 2 && /salt and pepper shaker/.test(sp.clauses[1].clause), 'splits on "and make", keeps "salt and pepper" whole');

  // ── CC-08 questions never split ──
  for (const q of ['what is the weather in Tokyo and should I bring an umbrella', 'can you make videos and show me examples?', 'is London bigger than Paris and show me both?', 'should I show them London and make a poster?']) {
    assert.equal(cc.planCompoundCommand(q, { classify }), null, q);
  }
  ok('CC-08a', true, 'four questions: no compound action plan');
  ok('CC-08b', cc.planCompoundCommand('can you show me Paris and then scan the Eiffel Tower', { classify })?.clauses.length === 2, 'a polite command ("can you show me … and then scan …") is still a command');

  // ── CC-09 location-agnostic ──
  const near = cc.planCompoundCommand('show me what is near me and make a poster about it', { classify, location: lisbon })!;
  ok('CC-09a', near.clauses[0].place === 'Lisbon' && /Lisbon/.test(near.clauses[1].resolved), 'near me → the device home (Lisbon here), carried into "about it"');
  const ask = cc.planCompoundCommand('show me what is near me and make a poster about it', { classify, location: unknownHome })!;
  ok('CC-09b', ask.clauses[0].place === null && Boolean(ask.clauses[0].askPrompt), 'unknown home → ask, never a default city');
  const asked = await cc.executeCompoundHop(cc.compoundHopSpecOf(ask.clauses[0]), ctx, deps());
  ok('CC-09c', asked.halt === true && /Where is this Solomon installed/.test(asked.spoken), 'the executor asks instead of guessing');
  const named = cc.planCompoundCommand('show me Accra and scan Independence Arch', { classify, location: lisbon })!;
  ok('CC-09d', named.clauses[1].place === 'Accra' && named.clauses[1].landmark === 'Independence Arch', 'a named place always wins, anywhere');
  ok('CC-09e', !JSON.stringify([near, ask, named]).includes('Phoenix'), 'no Phoenix default anywhere');

  // ── CC-10 gates are kept ──
  const send = cc.planCompoundCommand('show me London and send an email to Bob about it', { classify, location: lisbon })!;
  ok('CC-10a', send.clauses[1].requiresConfirmation === true && send.clauses[1].runPolicy === 'gated', `outbound message → gated (${send.clauses[1].route})`);
  const sendMulti = await msp.planMultiStep({ tenantId: 'primary', userId: 'u', conversationId: 'cc-send', transcript: 'show me London and send an email to Bob about it' });
  ok('CC-10b', sendMulti.hops[1].requiresConfirmation === true, 'the send hop waits for a go-ahead in the chain');
  const pay = cc.planCompoundCommand('show me the weather in Tokyo and make a payment to the caterer', { classify, location: lisbon })!;
  ok('CC-10c', pay.clauses[1].requiresConfirmation === true, 'a money clause is gated even under a MAKE verb');
  const unconfirmed = await cc.executeCompoundHop(cc.compoundHopSpecOf(send.clauses[1]), { tenantId: 'primary' }, deps());
  ok('CC-10d', unconfirmed.halt === true && unconfirmed.pendingGate?.kind === 'confirm-route' && !calls.some((c) => c.includes('send an email')), 'an unconfirmed gated hop never runs its lane');
  ok('CC-10e', cc.planCompoundCommand('scan example.com for vulnerabilities and show me London', { classify }) === null, 'a security scan stays on its authorization-gated lane');

  // ── CC-11 honest failure: no live geometry → no substitute, and the cutscene is gated on it ──
  provenance = 'BOUNDED_FIXTURE';
  const fail = await cc.executeCompoundHop(multi.hops[1].compound!, ctx, deps());
  ok('CC-11a', !fail.executed && fail.artifactId === null && /will not substitute/.test(fail.spoken), 'a failed live pull substitutes nothing');
  provenance = 'LIVE_OSM';

  // ── CC-12 through the real governed turn ──
  conv.__resetGovernedConversationState(); pi.__resetPendingIntents();
  const factory = async (runRoute: Parameters<typeof deps>[0]) => deps(runRoute as never) as never;
  conv.__setCompoundExecDepsForTests(factory as never);
  const say = (conversationId: string, transcript: string, n: number) => conv.runGovernedConversationTurn({ tenantId: 'primary', userId: 'robbie', mode: 'text', conversationId, requestId: `cc-${n}`, transcript });
  const t1 = await say('cc-turn-london', LONDON, 1);
  const hops = t1.multiStepPlan?.hops ?? [];
  if (process.env.CC_VERBOSE) console.log(`    [turn] ${t1.responsePlain}`);
  ok('CC-12a', hops.length === 3 && hops.map((h) => h.route).join(',') === 'question,world,showcase', `turn produced the 3-hop chain (${hops.map((h) => h.route).join(' → ')}): ${String(t1.responsePlain).slice(0, 160)}`);
  ok('CC-12b', t1.godsEye?.place === 'London' && /Scanned Big Ben, London/.test(String(t1.responsePlain)), 'SHOW and SCAN ran in the same turn');
  ok('CC-12c', /Started the cutscene build at Big Ben, London/.test(String(t1.responsePlain)) && /did not download anything/.test(String(t1.responsePlain)), 'MAKE started building and stopped honestly at the asset gate');
  ok('CC-12d', !pi.hasPendingChain('cc-turn-london') && pi.peekPendingIntent('cc-turn-london') === null, 'nothing left armed to auto-run on a later "go ahead"');
  const t2 = await say('cc-turn-tokyo', TOKYO, 2);
  ok('CC-12e', /18°C/.test(String(t2.responsePlain)) && calls.some((c) => c.startsWith('runRoute:create:') && /18°C/.test(c)) && t2.liveWeatherReport !== undefined, 'weather → poster ran as one chain in one turn');
  const t3 = await say('cc-turn-send', 'show me London and send an email to Bob about it', 3);
  ok('CC-12f', /Next, step 2 of 2/.test(String(t3.responsePlain)) && /Say go ahead/.test(String(t3.responsePlain)) && pi.hasPendingChain('cc-turn-send'), 'SHOW ran; the outbound email is proposed and WAITS');
  conv.__setCompoundExecDepsForTests(null);

  console.log(`\ncompound-command: ${passed} checks passed`);
}

main().then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1); });
