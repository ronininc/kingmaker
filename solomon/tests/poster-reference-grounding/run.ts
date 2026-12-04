import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Isolate the artifact substrate + generated-media writes to a throwaway dir.
// Set BEFORE the runtime modules load (dynamic imports run inside main()).
process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'poster-reference-grounding-'));

// POSTER REFERENCE GROUNDING searches WHAT THE BUSINESS IS, not its name. Logged 2026-10-07: "make a poster for a
// bakery called Sweet Spot" searched Commons for "Sweet Spot" and grounded on an iris photo ("…a sweet spot to hang
// out"), the Trifid Nebula and a basil leaf-spot disease shot. The descriptor ("bakery") leads when the request names
// the trade; the brand is searched only when it does not, and for a team (its colours are its brand). Every Commons
// call here is stubbed — no network.

type Asset = import('../../server/src/runtime/commons-cc0-lane.js').CommonsAsset;
const asset = (title: string): Asset => ({
  title,
  pageUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
  fileUrl: `https://upload.wikimedia.org/stub/${encodeURIComponent(title)}`,
  mime: 'image/jpeg', bytes: 1000, width: 800, height: 600,
  licence: 'cc0', licenceShortName: 'CC0', attributionRequired: false, restrictions: [],
  unrestrictedTierEligible: true, reason: '',
});
// The three references the 2026-10-07 log recorded for "Sweet Spot".
const SWEET_SPOT_JUNK = [
  asset('File:Iris germanica in the garden - a sweet spot to hang out.jpg'),
  asset('File:Trifid Nebula (Messier 20).jpg'),
  asset('File:Basil leaf spot disease (Ocimum basilicum).jpg'),
];

async function main() {
  const sharp = (await import('../../server/node_modules/sharp/dist/index.mjs')).default;
  const { parsePosterBrief } = await import('../../server/src/runtime/poster-design-engine.js');
  const { gatherPosterReferences, posterReferenceQuery } = await import('../../server/src/runtime/poster-reference-grounding.js');
  const { searchCommonsCC0 } = await import('../../server/src/runtime/commons-cc0-lane.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');

  const warm = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 196, g: 128, b: 52 } } }).png().toBuffer();
  type Search = typeof searchCommonsCC0;
  type FetchBytes = NonNullable<Parameters<typeof gatherPosterReferences>[1]>['fetchBytes'];
  const stubCommons = (byQuery: Record<string, Asset[]>) => {
    const queries: string[] = [];
    const downloads: string[] = [];
    const search: Search = async (query) => { queries.push(query); return { ok: true, assets: byQuery[query] ?? [], reason: '' }; };
    const fetchBytes: FetchBytes = (async (url: string) => {
      downloads.push(url);
      return { ok: true, bytes: new Uint8Array(warm), truncated: false };
    }) as unknown as FetchBytes;
    return { queries, downloads, deps: { search, fetchBytes } };
  };

  // ── 1. THE QUERY PLAN: descriptor when the request names the trade, brand otherwise.
  const sweet = parsePosterBrief('make a poster for a bakery called Sweet Spot');
  assert.equal(sweet.subject, 'Sweet Spot', 'the name is still the subject');
  assert.equal(sweet.descriptor, 'bakery', '"a bakery called …" keeps what it is');
  assert.equal(sweet.kicker, 'BAKERY', '…and the kicker says it');
  assert.deepEqual(posterReferenceQuery(sweet), { query: 'bakery', basis: 'descriptor' }, 'a named bakery searches "bakery"');
  const titans = parsePosterBrief('make a poster for a the valley titans arena football team in phx az');
  assert.deepEqual(posterReferenceQuery(titans), { query: 'Valley Titans', basis: 'brand' }, 'a team searches its own name — the sport would carry other teams\' colours');
  assert.deepEqual(posterReferenceQuery(parsePosterBrief('make a poster for a football team called Valley Titans')),
    { query: 'Valley Titans', basis: 'brand' }, 'a marked team name is still searched by name');
  const elSol = parsePosterBrief('design a flyer for a taco truck named El Sol');
  assert.equal(elSol.descriptor, 'taco truck', 'a descriptor outside the kicker list still counts');
  assert.deepEqual(posterReferenceQuery(elSol), { query: 'taco truck', basis: 'descriptor' }, 'a named taco truck searches "taco truck"');
  assert.deepEqual(posterReferenceQuery(parsePosterBrief('make me a logo for El Sol Tacos, a taco truck')),
    { query: 'taco truck', basis: 'descriptor' }, 'the appositive descriptor leads too');
  assert.deepEqual(posterReferenceQuery(parsePosterBrief("make a flyer for my cousin's nail salon called Glam Nails")),
    { query: 'nail salon', basis: 'descriptor' }, 'a possessive is not the trade');
  assert.deepEqual(posterReferenceQuery(parsePosterBrief('make a poster of Nathan Drake')),
    { query: 'Nathan Drake', basis: 'brand' }, 'no descriptor -> the brand is all there is');
  assert.deepEqual(posterReferenceQuery(parsePosterBrief('make a poster for my business called Ronin')),
    { query: 'Ronin', basis: 'brand' }, 'a generic word ("business") describes nothing -> the brand');
  assert.deepEqual(posterReferenceQuery('Sweet Spot'), { query: 'Sweet Spot', basis: 'brand' }, 'a bare string is a brand (old callers unchanged)');

  // ── 2. "a bakery called Sweet Spot" grounds on bakeries, never on the phrase "sweet spot".
  {
    const commons = stubCommons({
      'Sweet Spot': SWEET_SPOT_JUNK,
      bakery: [asset('File:Bakery window in Lyon.jpg'), asset('File:Trifid Nebula (Messier 20).jpg'), asset('File:Bread rolls at a village bakery.jpg')],
    });
    const grounding = await gatherPosterReferences(sweet, commons.deps);
    assert.deepEqual(commons.queries, ['bakery'], 'Commons was searched for the trade, once, and never for "Sweet Spot"');
    assert.equal(grounding.query, 'bakery');
    assert.equal(grounding.basis, 'descriptor');
    assert.deepEqual(grounding.references.map((ref) => ref.title),
      ['File:Bakery window in Lyon.jpg', 'File:Bread rolls at a village bakery.jpg'], 'a result whose title is not about bakeries is rejected');
    assert.ok(grounding.palette && grounding.palette.name === 'reference-derived', 'the palette is read from the bakery references');
    assert.equal(commons.downloads.length, 2, 'at most two downloads');
    assert.match(grounding.note, /CC0 reference image\(s\) of "bakery"/, 'the note says what was searched');
  }

  // ── 3. A TEAM searches its name, and a brand needs two of its words in the title.
  {
    const commons = stubCommons({
      'Valley Titans': [asset('File:Valley Titans arena football home opener 2024.jpg'), asset('File:Titan (moon) true color.jpg'), asset('File:Death Valley sand dunes.jpg')],
      'arena football': [asset('File:Arena football game.jpg')],
    });
    const grounding = await gatherPosterReferences(titans, commons.deps);
    assert.deepEqual(commons.queries, ['Valley Titans'], 'the team is searched by its own name, not the sport');
    assert.equal(grounding.basis, 'brand');
    assert.deepEqual(grounding.references.map((ref) => ref.title), ['File:Valley Titans arena football home opener 2024.jpg'],
      'one shared word ("titan", "valley") is not enough for a two-word brand');
  }

  // ── 3b. The closest titles lead: Commons answers "taco truck" with every food truck; a taco truck goes first.
  {
    const commons = stubCommons({ 'taco truck': [asset('File:Ice cream food truck 2.jpg'), asset('File:Taco truck in East Austin.jpg'), asset('File:Austin Texas food truck.jpg')] });
    const grounding = await gatherPosterReferences(elSol, commons.deps);
    assert.deepEqual(commons.queries, ['taco truck']);
    assert.equal(grounding.references[0]?.title, 'File:Taco truck in East Austin.jpg', 'the title sharing both words ranks first');
    assert.equal(commons.downloads[0], asset('File:Taco truck in East Austin.jpg').fileUrl, 'and is the first one read for the palette');
  }

  // ── 4. FAIL-OPEN + HONEST: nothing relevant -> no references, no palette, no downloads, said plainly.
  {
    const commons = stubCommons({ 'Sweet Spot': SWEET_SPOT_JUNK, bakery: [asset('File:Trifid Nebula (Messier 20).jpg')] });
    const grounding = await gatherPosterReferences(sweet, commons.deps);
    assert.equal(grounding.references.length, 0, 'an irrelevant result is never a reference');
    assert.equal(grounding.palette, undefined, 'no palette is invented');
    assert.equal(commons.downloads.length, 0, 'nothing irrelevant is downloaded');
    assert.match(grounding.note, /none of them actually of it — the design is typographic/, 'the note says why it is ungrounded');
  }
  {
    const thrown = await gatherPosterReferences(sweet, { search: async () => { throw new Error('commons down'); } });
    assert.equal(thrown.references.length, 0, 'a search failure never sinks the design');
    assert.match(thrown.note, /Reference research unavailable \(commons down\)/);
  }

  // ── 5. BOUNDED: one deadline covers the search; a hung Commons is abandoned, not waited on.
  {
    const hung: Search = (_query, options) => new Promise((resolve) => {
      options?.signal?.addEventListener('abort', () => resolve({ ok: false, assets: [], reason: 'Commons could not be reached: aborted.' }));
    });
    const started = Date.now();
    const grounding = await gatherPosterReferences(sweet, { search: hung, deadlineMs: 50 });
    assert.ok(Date.now() - started < 2_000, 'the deadline ended the search');
    assert.equal(grounding.references.length, 0);
    assert.match(grounding.note, /could not be reached/, 'the abort is reported, not hidden');
    const aborted = await searchCommonsCC0('bakery', { signal: AbortSignal.abort() });
    assert.equal(aborted.ok, false, 'the Commons lane honours the signal on its own fetch');
    assert.match(aborted.reason, /could not be reached/);
  }

  // ── 6. THROUGH THE REAL ROUTE: the create lane hands the parsed brief to the grounding, so the Commons query the
  // route sends is the descriptor for the bakery and the brand for the team. Commons' API is stubbed at fetch.
  const commonsSearches: string[] = [];
  const routeQueries: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('https://commons.wikimedia.org/w/api.php')) {
      commonsSearches.push(new URL(url).searchParams.get('gsrsearch') ?? '');
      return new Response(JSON.stringify({ query: { pages: {} } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    const routed = async (transcript: string) => {
      const plan = await planRoute('create', { tenantId: 'ronin', userId: 'op', conversationId: `grounding-${commonsSearches.length}`, transcript });
      assert.equal(plan.kind, 'READY', `create lane starts for "${transcript}"`);
      if (plan.kind !== 'READY') throw new Error('unreachable');
      const exec = await plan.execute();
      assert.equal(exec.executed, true, `the design was produced for "${transcript}"`);
      return commonsSearches.at(-1) ?? '';
    };
    const bakeryQuery = await routed('make a poster for a bakery called Sweet Spot');
    assert.match(bakeryQuery, /\sbakery$/, `the route searched Commons for "bakery" (${bakeryQuery})`);
    assert.doesNotMatch(bakeryQuery, /sweet|spot/i, 'the brand phrase never reaches Commons for a described business');
    const teamQuery = await routed('make a poster for a the valley titans arena football team in phx az');
    assert.match(teamQuery, /\sValley Titans$/, `the route searched Commons for the team's name (${teamQuery})`);
    routeQueries.push(bakeryQuery, teamQuery);
  } finally {
    globalThis.fetch = realFetch;
  }

  console.log(`poster reference grounding: PASS (route searched Commons for: ${routeQueries.map((q) => JSON.stringify(q.replace(/^.*filemime:\S+\s+/, ''))).join(', ')})`);
}

main().catch((error) => { console.error(error); process.exit(1); });
