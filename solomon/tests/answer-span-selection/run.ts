#!/usr/bin/env tsx
// ANSWER-SPAN SELECTION — the extractive composer must quote the sentence that ANSWERS the question, not
// the first sentence of each page.
//
// The bug, observed live (sbench research FAILs, 2026-09-26, after the corpus coverage bar sent these to
// the web): the web evidence was right and the answers were still wrong —
//   - "how tall is the eiffel tower"  → five sentences that mention the tower (Tokyo Tower, a bamboo
//                                        replica, a tour guide) and no height
//   - "who won the 2022 world cup"    → the final's venue, date and viewership, never the winner
// composeExtractiveAnswer only ever looked at each passage's LEAD sentence (usually the page's definition),
// scored "how tall" as satisfied by any digit (a construction year), and stitched every passage in.
import assert from 'node:assert/strict';
import { composeExtractiveAnswer, type ReasonedAnswer, type ReadPassage } from '../../server/src/intelligence/reasoning-scaffold.js';
import { groundAnswer } from '../../server/src/intelligence/grounded-answer.js';
import type { FetchOutcome } from '../../server/src/runtime/native-web-fetch.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function passage(text: string, url: string): ReadPassage {
  return { text, source: new URL(url).hostname, url, fromCounterSearch: false, register: 'PLAIN', registerNote: '', carriesFigure: /\d/.test(text) };
}
function reasoned(question: string, passages: ReadPassage[]): ReasonedAnswer {
  return { question, passages } as unknown as ReasonedAnswer;
}

// ── 1. The figure sits after the page's definition sentence. ─────────────────────────────────────────
const eiffel = composeExtractiveAnswer(reasoned('how tall is the eiffel tower', [
  passage('Tokyo Tower in Japan, built as a communications tower in 1958, was also inspired by the Eiffel Tower. It is painted white and orange.', 'https://en.wikipedia.org/wiki/Tokyo_Tower'),
  passage('A bamboo replica of the Eiffel Tower stands at the Jaro Plaza in Iloilo City. It was built for a festival.', 'https://example.org/replica'),
  passage('The Eiffel Tower is a wrought-iron lattice tower on the Champ de Mars in Paris, France. It is named after the engineer Gustave Eiffel. The tower is 330 metres (1,083 ft) tall, about the same height as an 81-storey building.', 'https://en.wikipedia.org/wiki/Eiffel_Tower'),
]));
check('the height sentence is quoted', /330 metres/.test(eiffel?.answer ?? ''), `answer=${eiffel?.answer}`);
check('... and leads the answer', (eiffel?.answer ?? '').startsWith('The tower is 330 metres'), `answer=${eiffel?.answer}`);
check('a construction year is not taken for a height (Tokyo Tower 1958 dropped)', !/1958/.test(eiffel?.answer ?? ''), `answer=${eiffel?.answer}`);
check('loosely related spans are not stitched under a clear answer', !/bamboo/i.test(eiffel?.answer ?? ''), `answer=${eiffel?.answer}`);
check('the one citation points at the page that answered', eiffel?.citations.length === 1 && /Eiffel_Tower/.test(eiffel.citations[0]!.url),
  JSON.stringify(eiffel?.citations));

// ── 2. The winner sits after the venue sentence. ─────────────────────────────────────────────────────
const cup = composeExtractiveAnswer(reasoned('who won the 2022 world cup', [
  passage('The 2022 FIFA World Cup final was played at Lusail Stadium in Qatar on 18 December 2022. Argentina won the final against France 4–2 on penalties after a 3–3 draw.', 'https://en.wikipedia.org/wiki/2022_FIFA_World_Cup_final'),
  passage('The viewership for the 2022 World Cup was estimated at 5 billion. About 1.5 billion people watched the final.', 'https://example.org/viewers'),
]));
check('the winner sentence is quoted', /Argentina won the final/.test(cup?.answer ?? ''), `answer=${cup?.answer}`);
check('viewership is not stitched under the winner', !/viewership/i.test(cup?.answer ?? ''), `answer=${cup?.answer}`);

// ── 3. Quotes stay verbatim. ─────────────────────────────────────────────────────────────────────────
const spans = (eiffel?.answer ?? '').split(/\s*\[\d+\]\s*/).filter(Boolean);
check('every quoted span is a verbatim substring of a passage',
  spans.every((s) => ['The tower is 330 metres (1,083 ft) tall, about the same height as an 81-storey building.'].includes(s)), JSON.stringify(spans));

// ── 4. Questions with no answer type compose as before: lead sentences, in order. ──────────────────────
const open = composeExtractiveAnswer(reasoned('tell me about sourdough starters', [
  passage('A sourdough starter is a fermented mix of flour and water. It is fed daily.', 'https://example.org/a'),
  passage('Starters rely on wild yeast and lactic acid bacteria. They can live for decades.', 'https://example.org/b'),
]));
check('non-WH questions still lead with each passage\'s first sentence',
  (open?.answer ?? '').startsWith('A sourdough starter is a fermented mix of flour and water. [1] Starters rely on wild yeast'), `answer=${open?.answer}`);

// ── 4b. The figure must be of the dimension asked. On the real Empire State Building article, "any unit"
// matched 61 sentences (tenants, dollars, tons); a height needs a length that names the height, and a
// figure beside another building's name (the Chrysler Building) is that building's.
const esb = composeExtractiveAnswer(reasoned('how tall is the empire state building', [
  passage('According to official fact sheets, the Empire State Building weighs 365,000 short tons and has 20,000 tenants.', 'https://en.wikipedia.org/wiki/Empire_State_Building'),
  passage('Per the final specifications, the corridor is surrounded by office space 28 feet (8.5 m) deep.', 'https://en.wikipedia.org/wiki/Empire_State_Building'),
  passage('The Chrysler Building added its 185-foot steel tip, bringing it to a height of 1,046 feet (319 m).', 'https://en.wikipedia.org/wiki/Empire_State_Building'),
  passage('The building has a roof height of 1,250 feet (380 m) and stands a total of 1,454 feet (443.2 m) tall including its antenna.', 'https://en.wikipedia.org/wiki/Empire_State_Building'),
].map((p) => ({ ...p, source: 'Empire State Building - Wikipedia' }))));
check('a height question quotes the sentence stating the height, not tons / depth / another building',
  (esb?.answer ?? '').startsWith('The building has a roof height of 1,250 feet'), `answer=${esb?.answer}`);

// ── 4c. The canonical page wins over same-named pages stating their own figures. ─────────────────────
const canonical = composeExtractiveAnswer(reasoned('how tall is the empire state building', [
  { ...passage('Dow, the six-story, 96 foot tall Empire State Building sits on a 100-by-90 foot lot.', 'https://en.wikipedia.org/wiki/Empire_State_Building_(Spokane)'), source: 'Empire State Building (Spokane, Washington) - Wikipedia' },
  { ...passage('The building stands a total of 1,454 feet (443.2 m) tall including its antenna.', 'https://en.wikipedia.org/wiki/Empire_State_Building'), source: 'Empire State Building - Wikipedia' },
]));
check('the page that IS the subject answers, not the same-named Spokane building',
  /1,454 feet/.test(canonical?.answer ?? '') && !/96 foot/.test(canonical?.answer ?? ''), `answer=${canonical?.answer}`);

// ── 4d. Identity, authorship and date questions (live FAILs 2026-09-26). ─────────────────────────────
const lead = (question: string, texts: string[]) =>
  composeExtractiveAnswer(reasoned(question, texts.map((t, i) => ({ ...passage(t, `https://en.wikipedia.org/wiki/P${i}`), source: 'Subject - Wikipedia' }))))?.answer ?? '';
check('"what is the capital of Australia" quotes the sentence that says capital',
  /Canberra/.test(lead('what is the capital of australia', [
    'The ancestors of Aboriginal Australians began arriving from Southeast Asia 50,000 to 65,000 years ago.',
    "Canberra is the nation's capital, while its most populous city is Sydney.",
  ])));
check('"who wrote Pride and Prejudice" quotes "a novel by … Jane Austen", not a mash-up that "led to" others',
  lead('who wrote pride and prejudice', [
    'The success of Pride and Prejudice and Zombies has led to several other mash-ups pairing classical works.',
    'Pride and Prejudice is the second novel by English novelist Jane Austen, published in 1813.',
  ]).startsWith('Pride and Prejudice is the second novel by English novelist Jane Austen'));
check('"when did the Berlin Wall fall" quotes the full date, not a caption year',
  lead('when did the berlin wall fall', [
    'From the West Berlin side, Berlin Wall graffiti art in 1986 covered the concrete panels.',
    'The fall of the Berlin Wall on 9 November 1989 was followed by German reunification.',
  ]).startsWith('The fall of the Berlin Wall on 9 November 1989'));

check('"when did Apollo 11 land" is not answered with Apollo 14\'s dates',
  /July 1969/.test(lead('when did apollo 11 land on the moon', [
    'Apollo 14 (January 31 – February 9, 1971) was the eighth crewed mission and the third to land on the Moon.',
    'Apollo 11 landed on the Moon on 20 July 1969, and Armstrong stepped onto the surface six hours later.',
  ]).split(' [')[0]));

// ── 5. Upstream: reading the page KEEPS the answering sentence. ─────────────────────────────────────
// The composer can only quote what grounding kept. "The tower is 330 metres (1,083 ft) tall" carries one of
// the question's three terms, so the 60%-coverage bar dropped it; on a page titled "Eiffel Tower" it now
// qualifies as the asked-for measured figure and is kept first.
const EIFFEL_PAGE = `<html><head><title>Eiffel Tower - Wikipedia</title></head><body><article>
<p>The Eiffel Tower is a wrought-iron lattice tower on the Champ de Mars in Paris, France. It is named after the engineer Gustave Eiffel, whose company designed and built the tower from 1887 to 1889.</p>
<p>Locally nicknamed La dame de fer, it was constructed as the centrepiece of the 1889 World's Fair. The Eiffel Tower is one of the most recognisable structures in the world and a global cultural icon of France.</p>
<p>The tower is 330 metres (1,083 ft) tall, about the same height as an 81-storey building, and the tallest structure in Paris. Its base is square, measuring 125 metres on each side.</p>
</article></body></html>`;
function page(body: string, url: string): FetchOutcome {
  return { ok: true, url, requestedUrl: url, status: 200, contentType: 'text/html', body, truncated: false, redirectChain: [], resolvedIp: '93.184.216.34', byteLength: body.length };
}
async function upstream(): Promise<void> {
const grounded = await groundAnswer('how tall is the eiffel tower', {
  search: async () => ({ hits: [{ url: 'https://en.wikipedia.org/wiki/Eiffel_Tower', title: 'Eiffel Tower - Wikipedia', provider: 'test' }], provider: 'test', tried: ['test'] }),
  fetcher: async (url: string) => page(EIFFEL_PAGE, url),
  counterSearch: false,
});
const kept = grounded.passages.map((p) => p.text);
check('grounding keeps the height sentence from a page about the subject', kept.some((t) => /330 metres/.test(t)), JSON.stringify(kept));
check('... and it is the first passage kept from that page', /330 metres/.test(kept[0] ?? ''), JSON.stringify(kept));

console.log(`ANSWER_SPAN_SELECTION PASS · ${passed} checks · the quoted sentence is the one that answers`);
}

upstream().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
