// A QUESTION ABOUT A NAMED THING MUST BE ANSWERED BY SOURCES ABOUT THAT THING.
//
// Observed live 2026-09-23: "what do you know about Valley Titans" was answered with
//
//   "And blameless Cottus answered him again: 'Divine one, you speak that which we know well...'"
//
// Not a bad web result — Solomon's OWN classics shard. "Valley Titans" tokenizes to valley +
// titans, `titans` matches 499 MB of Hesiod's Theogony, and the operator's Mesa arena-football
// client was answered with Greek mythology.
//
// The rule these checks pin is general and needs no entity list, no model call and no network:
// a source may answer a question about a NAMED entity only if it mentions the WHOLE name.
// Theogony contains "Titans"; it never contains "Valley Titans".

import {
  extractEntitySubject, looksLikeNamedEntity, mentionsEntity, filterSourcesForEntity,
  groupEntityCandidates, composeEntityChoiceQuestion, resolveEntityChoice,
  holdEntityCandidates, applyEntityChoice, __resetEntityHolds, enrichEntityQuery,
  splitNameFromQualifiers,
} from '../../server/src/runtime/entity-resolution.js';

let pass = 0;
let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  if (ok) pass++;
}

// The verbatim Theogony passage Solomon actually answered with.
const HESIOD = 'And blameless Cottus answered him again: "Divine one, you speak that which we know well: no, even of ourselves we know that your wisdom and understanding is exceeding, and that you became a defender of the deathless ones from chill doom." The Titans fought on.';

function main(): void {
  console.log('\n=== ENTITY RESOLUTION ===\n');

  // ── Subject extraction ──────────────────────────────────────────────────────
  const subject = extractEntitySubject('what do you know about Valley Titans');
  check('ER-01', subject?.phrase === 'Valley Titans' && subject.named === true,
    `the subject is the named thing, not the whole sentence (${JSON.stringify(subject)})`);

  check('ER-02', extractEntitySubject('what do you know about valley titans')?.named === true,
    'a spoken transcript without capitals still reads as a name');

  check('ER-03', extractEntitySubject('what is the square root of 995') === null
    || extractEntitySubject('what is the square root of 995')?.named === false,
    'a calculation is not a named entity');

  check('ER-04', extractEntitySubject('remind me')?.phrase === undefined,
    'no subject written means no subject guessed');

  // REGRESSION (sbench sb-muhdegce-uyh0): the trailing "on my 8GB M3" was taken as the subject, the
  // search was narrowed to "8GB M3" and every source was refused for not naming it.
  check('ER-04b', extractEntitySubject('look at qwen 3.5 9b abliterated for solomon — would it run on my 8GB M3?') === null,
    'a possessive phrase ("my 8GB M3") is operator context, never the named subject');
  check('ER-04e', extractEntitySubject('look at qwen 3.5 9b abliterated for solomon — what is it, who publishes it, license, size, and would it run on my 8GB M3?') === null,
    'the exact failing request: no subject is picked, so the question is searched whole');
  check('ER-04c', extractEntitySubject('tell me about our Phoenix office') === null
    && extractEntitySubject('what do you know about your memory') === null,
    'our/your phrases are not public entities either');
  check('ER-04d', extractEntitySubject('what do you know about Valley Titans')?.phrase === 'Valley Titans'
    && extractEntitySubject('tell me about the Valley Titans')?.phrase === 'Valley Titans',
    'non-possessive subjects are unchanged (a leading "the" is still just stripped)');

  // ── The Hesiod collision, pinned ────────────────────────────────────────────
  check('ER-05', mentionsEntity(HESIOD, 'Titans') === true,
    'Theogony genuinely does mention "Titans" — the partial match was real, which is why it won');
  check('ER-06', mentionsEntity(HESIOD, 'Valley Titans') === false,
    'Theogony never mentions "Valley Titans" — the whole-name test is what separates them');

  const sources = [
    { title: 'classics · theogony', summary: HESIOD },
    { title: 'valleytitans.com', summary: 'The Valley Titans are an arena football team based in Mesa, Arizona.' },
    { title: 'encyclopedia · titan', summary: 'In Greek mythology the Titans were the pre-Olympian gods.' },
  ];
  const filtered = filterSourcesForEntity(sources, { phrase: 'Valley Titans', named: true });
  check('ER-07', filtered.kept.length === 1 && filtered.kept[0].title === 'valleytitans.com',
    `only the source about the client survives (kept=${filtered.kept.map((s) => s.title).join(', ')})`);
  check('ER-08', filtered.droppedPartialMatch.length === 2,
    `both mythology sources are dropped as partial-name matches (dropped=${filtered.droppedPartialMatch.length})`);

  // ── The filter must not fire on ordinary phrases ────────────────────────────
  // Requiring a whole-phrase match on a common noun phrase would throw away legitimate
  // partial relevance, so the filter only applies to names.
  check('ER-09', looksLikeNamedEntity('my quality bar') === false,
    'a possessive common-noun phrase is not a name');
  const common = filterSourcesForEntity(sources, { phrase: 'quality bar', named: false });
  check('ER-10', common.kept.length === 3 && common.droppedPartialMatch.length === 0,
    'a non-named subject keeps the ordinary lexical behaviour untouched');

  // ── Word boundaries and ordering ────────────────────────────────────────────
  check('ER-11', mentionsEntity('welcome to valleytitansville', 'Valley Titans') === false,
    'a name embedded in a longer word is not a mention');
  check('ER-12', mentionsEntity('The VALLEY  TITANS, undefeated.', 'valley titans') === true,
    'case, punctuation and extra whitespace do not defeat a real mention');
  check('ER-13', mentionsEntity('titans of the valley', 'Valley Titans') === false,
    'the words in the wrong order are a different thing');

  // ── Other verticals, because Solomon is not a business-only tool ────────────
  const clinical = [
    { title: 'pubmed · marfan', summary: 'Marfan syndrome is a connective tissue disorder.' },
    { title: 'classics', summary: 'Marfan is not mentioned here; the syndrome of the gods is another matter.' },
  ];
  const clinicalFiltered = filterSourcesForEntity(clinical, { phrase: 'Marfan syndrome', named: true });
  check('ER-14', clinicalFiltered.kept.length === 1 && clinicalFiltered.kept[0].title === 'pubmed · marfan',
    'the same rule holds outside business — a clinical entity keeps only sources naming it');

  // ── SAME NAME, DIFFERENT THINGS ─────────────────────────────────────────────
  // Live, after the whole-name rule: "Blue Valley Titans Lacrosse... established in 2010 as
  // the Mid Valley Titans" — real organisations, none of them the operator's Mesa client.
  // Picking one by location would be a guess dressed as an answer, so Solomon asks.
  __resetEntityHolds();
  const namesakes = [
    { title: 'Blue Valley Titans Lacrosse', url: 'https://bvtitanslax.com/about', relevantPassage: 'Blue Valley Titans Lacrosse is a club in Overland Park, Kansas. Founded 2010.' },
    { title: 'Valley Titans Arena Football', url: 'https://facebook.com/valleytitans', relevantPassage: 'New Team Alert: welcome the Valley Titans. If you are in the Mesa, Arizona area, message us.' },
    { title: 'Central Valley Titans', url: 'https://cvtitans.org', relevantPassage: 'Central Valley Titans changed their name for the 2011-12 season.' },
  ];
  const subj = { phrase: 'Valley Titans', named: true };
  const candidates = groupEntityCandidates(namesakes, subj, 'Phoenix, Arizona');

  check('ER-15', candidates.length === 3,
    `three distinct namesakes are three candidates, not one answer (${candidates.length})`);
  check('ER-16', candidates[0].nearOperator === true && /Mesa|facebook/i.test(candidates[0].label + candidates[0].key),
    `the operator's own region ranks FIRST (top=${candidates[0].label})`);
  check('ER-17', candidates.filter((c) => c.nearOperator).length === 1,
    'only the Arizona one is marked near the operator');

  const question = composeEntityChoiceQuestion(subj, candidates);
  check('ER-18', /3 different things/.test(question) && /not going to guess/i.test(question) && /near you/.test(question),
    'the question shows every candidate, marks the likely one, and says it will not guess');

  // ── The operator picks ──────────────────────────────────────────────────────
  holdEntityCandidates('c-ent', subj, candidates);
  const byOrdinal = applyEntityChoice('c-ent', 'the first one');
  check('ER-19', byOrdinal?.chosen.key === candidates[0].key,
    'an ordinal reply binds the candidate');

  holdEntityCandidates('c-ent2', subj, candidates);
  const byWord = applyEntityChoice('c-ent2', 'the kansas lacrosse one');
  check('ER-20', byWord?.chosen.label === 'Blue Valley Titans Lacrosse',
    `a distinguishing word binds the right one (got ${byWord?.chosen.label})`);

  // An unrelated remark must NOT discard the question Solomon asked.
  holdEntityCandidates('c-ent3', subj, candidates);
  check('ER-21', applyEntityChoice('c-ent3', 'actually what time is it') === null
    && applyEntityChoice('c-ent3', 'the first one')?.chosen.key === candidates[0].key,
    'an unrelated reply leaves the hold standing so the choice can still be made');

  check('ER-22', resolveEntityChoice(candidates, 'titans') === null,
    'a reply that matches every candidate equally is ambiguous — ask again rather than bind wrong');

  // ── ASKING THE SEARCH A BETTER QUESTION ─────────────────────────────────────
  // The operator searched "valley titans arena football" and got the right team first try.
  // Solomon searched the SENTENCE, with no category and no location, and got Kansas.
  const enrichedBare = enrichEntityQuery(
    'what do you know about Valley Titans',
    { phrase: 'Valley Titans', named: true },
    { regionLabel: 'Phoenix, Arizona', transcript: 'what do you know about Valley Titans' },
  );
  check('ER-23', !/what do you know/i.test(enrichedBare.query),
    `the question words are dropped — they cannot find an organisation (${enrichedBare.query})`);
  check('ER-24', /Valley Titans/.test(enrichedBare.query) && /Phoenix, Arizona/.test(enrichedBare.query),
    `the entity plus the region the runtime already held ("${enrichedBare.query}")`);
  check('ER-25', enrichedBare.added.includes('Phoenix, Arizona'),
    'what was added is reported so the operator can see the search Solomon widened');

  // A category term is used ONLY when the operator wrote it — Solomon does not decide
  // what kind of thing this is.
  const withType = enrichEntityQuery(
    'what do you know about the Valley Titans arena football team',
    { phrase: 'Valley Titans', named: true },
    { regionLabel: 'Phoenix, Arizona', transcript: 'what do you know about the Valley Titans arena football team' },
  );
  check('ER-26', /arena/.test(withType.query) && /football/.test(withType.query),
    `a category the operator supplied is carried into the search (${withType.query})`);
  check('ER-27', !enrichedBare.added.some((term) => /football|arena/i.test(term)),
    'a category the operator did NOT supply is never invented');

  // No region held: enrich what can be justified and nothing more.
  const noRegion = enrichEntityQuery('what do you know about Valley Titans',
    { phrase: 'Valley Titans', named: true }, { regionLabel: null });
  check('ER-28', noRegion.query === 'Valley Titans' && noRegion.added.length === 0,
    `with no region the query is just the entity (${noRegion.query})`);

  // A research question is already phrased the way it should be searched.
  const untouched = enrichEntityQuery('what is the capital of France', null, { regionLabel: 'Phoenix, Arizona' });
  check('ER-29', untouched.query === 'what is the capital of France' && untouched.focusedOnEntity === false,
    'a non-named subject is left completely alone');

  // ── THE NAME IS NOT ITS CATEGORY ────────────────────────────────────────────
  // Found end-to-end, 2026-09-23: supplying the very qualifier that made the operator's own
  // Google search work made Solomon's WORSE. "tell me about the Valley Titans arena football
  // team" was taken whole as the name, so the entity guard demanded a source containing that
  // entire phrase verbatim — which nothing does — and the turn dead-ended.
  const withQualifiers = extractEntitySubject('tell me about the Valley Titans arena football team');
  check('ER-30', withQualifiers?.phrase === 'Valley Titans',
    `the NAME is the name (${withQualifiers?.phrase})`);
  check('ER-31', JSON.stringify(withQualifiers?.qualifiers) === JSON.stringify(['arena', 'football', 'team']),
    `the category words are kept separately (${JSON.stringify(withQualifiers?.qualifiers)})`);
  check('ER-32', enrichEntityQuery('tell me about the Valley Titans arena football team', withQualifiers ?? null,
    { regionLabel: 'Phoenix, Arizona' }).query === 'Valley Titans arena football team Phoenix, Arizona',
    'the qualifiers reach the SEARCH while the name-match requirement stays on the name');

  // A proper name may legitimately END in category words; capitalisation says where it stops.
  const league = extractEntitySubject('tell me about the Arena Football League');
  check('ER-33', league?.phrase === 'Arena Football League' && league.qualifiers.length === 0,
    `a capitalised name that ends in type words is left whole (${league?.phrase})`);

  const spoken = splitNameFromQualifiers('valley titans arena football team');
  check('ER-34', spoken.name === 'valley titans' && spoken.qualifiers.includes('football'),
    `a lowercase spoken phrase still splits (${spoken.name})`);
  check('ER-35', splitNameFromQualifiers('arena football league').name.split(' ').length >= 2,
    'peeling never reduces a spoken name below two words');

  // ── HOST IS NOT IDENTITY ────────────────────────────────────────────────────
  // Observed live 2026-10-03, packaged app: "what's the latest on the Phoenix Suns?" read three
  // sites about one team and answered "I found 3 different things called Phoenix Suns. I am not
  // going to guess which one you mean" — because candidates were clustered by HOST. Different
  // websites writing about one entity are one entity.
  const suns = extractEntitySubject("what's the latest on the Phoenix Suns?");
  check('ER-36', suns?.phrase === 'Phoenix Suns' && suns.named === true,
    `the live question's subject is the team (${JSON.stringify(suns)})`);
  const sunsLive = [
    { title: 'RailRide - Mortgage Matchup Center - Valley Metro', url: 'https://www.valleymetro.org/riderinfo/railride-mortgage-matchup-center',
      relevantPassage: 'Take light rail to Phoenix Suns and Phoenix Mercury games at Mortgage Matchup Center. Valley Metro Rail stops at 3rd St/Washington and 3rd St/Jefferson, steps from the arena.' },
    { title: 'How to Get to Phoenix Suns Arena by Bus or Light Rail? - Moovit', url: 'https://moovitapp.com/index/en/public_transit-Phoenix_Suns_Arena-Phoenix_AZ',
      relevantPassage: 'Directions to Phoenix Suns Arena (Phoenix) with public transportation. The following transit lines have routes that pass near Phoenix Suns Arena: Light Rail: A, B.' },
    { title: 'Preseason: Phoenix Suns v. San Antonio Spurs - Ticketmaster', url: 'https://www.ticketmaster.com/preseason-phoenix-suns-v-san-antonio/event/19006',
      relevantPassage: 'Buy Phoenix Suns v. San Antonio Spurs tickets at Mortgage Matchup Center in Phoenix, AZ. Find Phoenix Suns preseason event dates and seat maps.' },
  ];
  const sunsCandidates = groupEntityCandidates(sunsLive, suns ?? { phrase: 'Phoenix Suns', named: true, qualifiers: [] }, 'Phoenix, Arizona');
  check('ER-37', sunsCandidates.length === 1 && sunsCandidates[0].sourceCount === 3,
    `three hosts writing about one team are ONE thing, so no choice question fires (${sunsCandidates.length} candidate(s): ${sunsCandidates.map((c) => c.key).join(', ')})`);

  // The same team with more varied writing: an encyclopedia that says what it IS, a Title Case
  // "Watch …" headline, a venue named after it and a bar crawl. None contradicts the others.
  const sunsVaried = [
    ...sunsLive,
    { title: 'Phoenix Suns - Wikipedia', url: 'https://en.wikipedia.org/wiki/Phoenix_Suns',
      relevantPassage: 'The Phoenix Suns are an American professional basketball team based in Phoenix, Arizona. They compete in the NBA as a member of the Western Conference Pacific Division.' },
    { title: 'Watch Phoenix Suns Highlights - YouTube', url: 'https://www.youtube.com/@suns', relevantPassage: 'Official channel. Full game highlights every night.' },
    { title: 'The best Phoenix Suns bar crawl downtown', url: 'https://www.phoenixnewtimes.com/suns-bars', relevantPassage: 'Where to watch the Phoenix Suns basketball team play this season.' },
  ];
  const sunsVariedCandidates = groupEntityCandidates(sunsVaried, { phrase: 'Phoenix Suns', named: true, qualifiers: [] }, 'Phoenix, Arizona');
  check('ER-38', sunsVariedCandidates.length === 1 && sunsVariedCandidates[0].sourceCount === 6,
    `a title-case verb, a venue and a bar crawl are not namesakes (${sunsVariedCandidates.length} candidate(s): ${sunsVariedCandidates.map((c) => c.label).join(' | ')})`);

  // ── A REAL SAME-NAME CASE MUST STILL ASK ────────────────────────────────────
  // Two restaurants called Copper Kettle in different cities. Two of the three pages sit on ONE
  // host (a directory) — host never merged them before, and must not now.
  const kettle = { phrase: 'Copper Kettle', named: true, qualifiers: [] };
  const kettles = [
    { title: 'Copper Kettle - Mesa, AZ - Yelp', url: 'https://www.yelp.com/biz/copper-kettle-mesa',
      relevantPassage: 'Great breakfast spot. The Copper Kettle is a family restaurant in Mesa, Arizona, open since 1998.' },
    { title: 'Copper Kettle - Asheville, NC - Yelp', url: 'https://www.yelp.com/biz/copper-kettle-asheville',
      relevantPassage: 'The Copper Kettle is a restaurant located in Asheville, North Carolina, known for its biscuits.' },
    { title: 'Copper Kettle | Breakfast & Lunch', url: 'https://copperkettlemesa.com/',
      relevantPassage: 'Copper Kettle is a breakfast restaurant based in Mesa, AZ. Order online for pickup.' },
  ];
  const kettleCandidates = groupEntityCandidates(kettles, kettle, 'Phoenix, Arizona');
  check('ER-39', kettleCandidates.length === 2,
    `two businesses with one name in different cities are two candidates (${kettleCandidates.length}: ${kettleCandidates.map((c) => c.key).join(', ')})`);
  check('ER-40', kettleCandidates[0]?.nearOperator === true && kettleCandidates[0]?.sourceCount === 2
    && /asheville/i.test(`${kettleCandidates[1]?.label} ${kettleCandidates[1]?.distinguisher}`),
    `the Mesa one (two hosts, one business) ranks first near the operator; Asheville is the namesake (top=${kettleCandidates[0]?.label})`);
  check('ER-41', new Set(kettleCandidates.map((c) => c.key)).size === kettleCandidates.length,
    `one host carrying two namesakes yields distinct candidate ids (${kettleCandidates.map((c) => c.key).join(', ')})`);
  check('ER-42', /2 different things/.test(composeEntityChoiceQuestion(kettle, kettleCandidates)),
    'the choice question still fires when the sources genuinely describe different things');

  // A longer proper name is a different name; two sites about it are still one thing.
  const renamed = [
    { title: 'Blue Valley Titans Lacrosse', url: 'https://bvtitanslax.com/about',
      relevantPassage: 'Blue Valley Titans Lacrosse was established in 2010 as the Mid Valley Titans.' },
    { title: 'Youth lacrosse in Johnson County', url: 'https://jocoreport.com/lacrosse',
      relevantPassage: 'Parents praised the Blue Valley Titans for their spring season.' },
    { title: 'Valley Titans', url: 'https://facebook.com/valleytitans', relevantPassage: 'New Team Alert: welcome the Valley Titans to Mesa.' },
  ];
  const renamedCandidates = groupEntityCandidates(renamed, subj, 'Phoenix, Arizona');
  check('ER-43', renamedCandidates.length === 2
    && renamedCandidates.some((c) => c.key === 'bvtitanslax.com' && c.sourceCount === 2),
    `"Blue Valley Titans" (on two sites) is one namesake, apart from the Valley Titans (${renamedCandidates.map((c) => `${c.key}×${c.sourceCount}`).join(', ')})`);

  console.log(`\n=== ENTITY RESOLUTION: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main();
