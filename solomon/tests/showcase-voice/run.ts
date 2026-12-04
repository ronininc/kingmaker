#!/usr/bin/env tsx
// CALLING THE SHOWCASE OUT LOUD.
//
// Two things have to be true for this to be safe.
//
// FIRST: nothing a microphone hears may invent a product. A model that
// hallucinates here does not produce a wrong sentence — it produces a rendered
// video advertising food the merchant does not serve. So the parse is
// deterministic, and a request that names nothing renderable REFUSES instead of
// guessing or rendering an empty showcase.
//
// SECOND: a showcase is minutes of GPU and writes files, so it is not an answer.
// The first utterance proposes; only a short explicit affirmative in the same
// conversation executes. That is the propose/confirm/execute gate, and the tests
// below are mostly about the ways it must NOT fire.

import assert from 'node:assert/strict';
import {
  isShowcaseRequest, parseShowcaseCommand, proposalSentence,
  rememberProposal, resolveShowcaseConfirmation, hasPendingShowcase,
  __resetShowcaseCommands, __setShowcaseClock, showcaseSubmittedSentence, namedSourceSite,
} from '../../server/src/runtime/showcase-voice-command.js';
import { parseMediaIntent, resolvePromoSubject } from '../../server/src/runtime/media-intent.js';
import {
  submitShowcaseJob, getShowcaseJob, __resetShowcaseJobs,
} from '../../server/src/runtime/showcase-jobs.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  let passed = 0;
  __resetShowcaseCommands();
  __resetShowcaseJobs();

  // ── HEARING IT ────────────────────────────────────────────────────────────

  // SV-01: The shapes an operator actually says.
  for (const said of [
    'build a showcase of the sunday roast and the fish and chips',
    "make a commercial of what you're currently capable of",
    'create a commercial about your current capabilities',
    'make me a product reel of the roast, the pie and the crumble',
    'make a reel of the tacos',
    'cut me a quick 15-second reel of the brisket',
    'show off my sunday roast',
    'render my fish and chips',
  ]) {
    assert.equal(isShowcaseRequest(said), true, `not heard as a showcase: ${said}`);
  }
  console.log('PASS SV-01 the spoken shapes of a showcase request are recognised');
  passed += 1;

  const capabilities = parseShowcaseCommand("make a commercial of what you're currently capable of");
  assert.equal(capabilities.subject, 'SOLOMON_CAPABILITIES');
  assert.equal(capabilities.merchantName, 'Solomon');
  assert.ok(capabilities.items.length >= 5);
  assert.ok(capabilities.items.some((item) => item.label === 'Local Media Rendering'));
  assert.match(proposalSentence(capabilities), /locally demonstrated capabilities, not future claims/i);
  console.log('PASS SV-01B a Solomon capability commercial becomes a grounded render proposal');

  // SV-02: THE ROUTE COLLISION. "render" already belongs to Fabrication, so this
  // lane is checked first and would otherwise swallow every surface job that
  // happens to say "showcase". It stands down on any request naming a website.
  //
  // This asserts only what this lane controls — that it declines. Where such a
  // request goes NEXT is the existing router's business: measured live,
  // "build a website for the shop" reaches codegen and "build a showcase site"
  // reaches unknown, and both of those predate this lane.
  assert.equal(isShowcaseRequest('build me a showcase website for the shop'), false);
  assert.equal(isShowcaseRequest('build a showcase page'), false);
  assert.equal(isShowcaseRequest('build a showcase site'), false);
  assert.equal(isShowcaseRequest('build a storefront'), false);
  console.log('PASS SV-02 this lane declines every request that names a website, so it cannot take a surface job');
  passed += 1;

  // SV-03: Ordinary talk is not a showcase — including talk ABOUT a reel someone else posted, which
  // once sent a capability question to the media conductor.
  for (const said of [
    'what time is it', 'should I raise prices', 'what is 2 plus 2', '',
    "I just watched a reel where JARVIS calls a guy while he's driving and gets the bank to unfreeze the account. Why can't I use you like that yet?",
    'did you see that reel blake posted',
  ]) {
    assert.equal(isShowcaseRequest(said), false, `wrongly heard as a showcase: ${said}`);
  }
  console.log('PASS SV-03 questions and ordinary talk are not showcase requests');
  passed += 1;

  // ── PARSING IT ────────────────────────────────────────────────────────────

  // SV-04: THE COMPOUND DISH. "fish and chips" is ONE item. Splitting on every
  // "and" produced a showcase advertising a plate of "fish" and a plate of
  // "chips" — a menu the merchant does not have. So "and" separates only when
  // what follows starts an article, which is how people actually list things.
  const three = parseShowcaseCommand('build a showcase of the sunday roast, the fish and chips and the sticky toffee');
  assert.equal(three.refusal, undefined);
  assert.deepEqual(three.items.map((i) => i.label), ['sunday roast', 'fish and chips', 'sticky toffee']);
  assert.deepEqual(
    parseShowcaseCommand('showcase the roast and the pie').items.map((i) => i.label),
    ['roast', 'pie'],
  );
  console.log('PASS SV-04 "fish and chips" stays one dish while "the roast and the pie" is two');
  passed += 1;

  // SV-04b: A bare "X and Y" with no articles is genuinely ambiguous, so it is
  // left WHOLE — an item too few is corrected in one sentence, an invented item
  // could reach a customer. The proposal reads the parse back so the operator
  // hears it before anything renders.
  assert.deepEqual(parseShowcaseCommand('showcase roast and pie').items.map((i) => i.label), ['roast and pie']);
  assert.match(proposalSentence(three), /I heard: sunday roast, fish and chips, sticky toffee/);
  console.log('PASS SV-04b ambiguous "and" stays whole, and the parse is read back before rendering');
  passed += 1;

  // SV-05: NOTHING IS INVENTED. Voice carries no photograph and no price, so
  // every item from a microphone is name-only until the operator supplies
  // imagery. A fabricated price is a fabricated offer.
  for (const item of three.items) {
    assert.equal(item.imagePath, undefined);
    assert.equal(item.priceText, undefined);
  }
  console.log('PASS SV-05 a spoken item carries no invented photograph and no invented price');
  passed += 1;

  // SV-06: "for Vito's" is the business, not a dish on the menu.
  const named = parseShowcaseCommand("build a showcase for Vito's of the roast and the pie");
  assert.equal(named.merchantName, 'Vito');
  assert.deepEqual(named.items.map((i) => i.label), ['roast', 'pie']);
  console.log('PASS SV-06 a possessive business name is not parsed as an item');
  passed += 1;

  // SV-07: THE ONE THAT MATTERS MOST. "Showcase my menu" names no dish, and
  // Clover's connector is read-only with no snapshot loaded — so there is
  // nothing to render. It refuses and says why, rather than rendering a card
  // that literally says "menu".
  //
  // Every phrasing missed here becomes a rendered card with the word "menu" on
  // it, so the list is deliberately long — these are things an operator says.
  const wholeMenu = parseShowcaseCommand('build a showcase of my whole menu');
  assert.equal(wholeMenu.items.length, 0);
  assert.match(String(wholeMenu.refusal), /no menu to read/i);
  assert.match(String(wholeMenu.refusal), /Name the dishes/i);
  for (const said of [
    'build a showcase of my menu',
    'build a showcase of the entire menu',
    'build a showcase of all my items',
    'build a showcase of everything on the menu',
    'make a product reel of our full catalogue',
    'show off my specials',
  ]) {
    const parsed = parseShowcaseCommand(said);
    assert.equal(parsed.items.length, 0, `collection wrongly parsed as an item: ${said} -> ${JSON.stringify(parsed.items)}`);
    assert.ok(parsed.refusal, `should have refused: ${said}`);
  }
  console.log('PASS SV-07 "my menu" / "everything" / "all my items" refuse with the real reason, never a card saying "menu"');
  passed += 1;

  // SV-08: And a bare trigger with no items refuses too.
  const bare = parseShowcaseCommand('build a showcase');
  assert.equal(bare.items.length, 0);
  assert.match(String(bare.refusal), /did not catch which items/i);
  console.log('PASS SV-08 a showcase request naming nothing refuses rather than rendering an empty one');
  passed += 1;

  // SV-09: The proposal states the tier split before any GPU time is spent.
  const sentence = proposalSentence(three);
  assert.match(sentence, /name-only/);
  assert.match(sentence, /Say go ahead/);
  console.log(`PASS SV-09 the proposal states the split up front: "${sentence.slice(0, 96)}…"`);
  passed += 1;

  // ── THE GATE ──────────────────────────────────────────────────────────────

  // SV-10: No proposal means no confirmation. A stray "yes" starts nothing.
  assert.deepEqual(resolveShowcaseConfirmation('conv-a', 'yes'), { kind: 'NONE' });
  console.log('PASS SV-10 a "yes" with nothing pending starts nothing');
  passed += 1;

  // SV-11: A refusal is never remembered as a proposal — otherwise "yes" would
  // execute a showcase with no items in it.
  rememberProposal('conv-b', wholeMenu);
  assert.equal(hasPendingShowcase('conv-b'), false);
  assert.deepEqual(resolveShowcaseConfirmation('conv-b', 'yes'), { kind: 'NONE' });
  console.log('PASS SV-11 a refusal is not stored as a proposal, so "yes" cannot execute it');
  passed += 1;

  // SV-12: A real proposal confirms — and is CONSUMED, so the same yes cannot
  // be replayed to start a second render.
  rememberProposal('conv-c', three);
  const first = resolveShowcaseConfirmation('conv-c', 'go ahead');
  assert.equal(first.kind, 'EXECUTE');
  assert.equal(resolveShowcaseConfirmation('conv-c', 'go ahead').kind, 'NONE');
  console.log('PASS SV-12 a confirmation executes once and cannot be replayed');
  passed += 1;

  // SV-13: THE SCOPE. A confirmation in one conversation must not start the
  // showcase pending in another.
  rememberProposal('conv-d', three);
  assert.equal(resolveShowcaseConfirmation('conv-e', 'yes').kind, 'NONE');
  assert.equal(hasPendingShowcase('conv-d'), true);
  console.log('PASS SV-13 a confirmation only answers its own conversation');
  passed += 1;

  // SV-14: A LONG SENTENCE THAT MERELY BEGINS WITH "YES" IS NOT A CONFIRMATION.
  // It is a reply to something else, and it must not be able to spend GPU.
  assert.equal(
    resolveShowcaseConfirmation('conv-d', 'yes I was thinking we should also change the lunch prices next week').kind,
    'NONE',
  );
  assert.equal(hasPendingShowcase('conv-d'), true, 'the proposal must survive a non-confirmation');
  console.log('PASS SV-14 a long sentence starting with "yes" does not start a render');
  passed += 1;

  // SV-15: No cancels, and cancelling consumes the proposal too.
  assert.equal(resolveShowcaseConfirmation('conv-d', 'no, cancel that').kind, 'CANCELLED');
  assert.equal(hasPendingShowcase('conv-d'), false);
  console.log('PASS SV-15 "no" cancels and clears the proposal');
  passed += 1;

  // SV-16: A PROPOSAL EXPIRES. A confirmation is a reply, not a standing order —
  // an hour-old "yes" must not start a render the operator has forgotten about.
  let now = 1_000_000;
  __setShowcaseClock(() => now);
  rememberProposal('conv-f', three);
  assert.equal(hasPendingShowcase('conv-f'), true);
  now += 11 * 60 * 1000;
  assert.equal(hasPendingShowcase('conv-f'), false);
  assert.equal(resolveShowcaseConfirmation('conv-f', 'yes').kind, 'NONE');
  __resetShowcaseCommands();
  console.log('PASS SV-16 a proposal expires, so a stale "yes" starts nothing');
  passed += 1;

  // ── RUNNING IT ────────────────────────────────────────────────────────────

  // SV-17: The job reports per-item truth as renders land — not one flattened
  // status for the whole batch. A stub renderer stands in for the GPU.
  const job = submitShowcaseJob(
    { tenantId: 'primary', merchantName: "Vito's", items: [{ label: 'A' }, { label: 'B' }] },
    async ({ scene }) => {
      const label = (scene.parameters as Array<{ id: string; value: unknown }>).find((p) => p.id === 'headline')?.value;
      if (label === 'B') return { productionStatus: 'FAILED', failureReason: 'the product image could not be read' };
      return { productionStatus: 'PRODUCED', artifact: { artifactPath: `/tmp/${String(label)}.mp4` } };
    },
  );
  assert.equal(job.requested, 2);
  assert.equal(job.status, 'RUNNING');
  for (let i = 0; i < 100 && getShowcaseJob(job.id)?.status === 'RUNNING'; i += 1) await wait(10);
  const settled = getShowcaseJob(job.id)!;
  assert.equal(settled.status, 'PARTIAL');
  assert.equal(settled.produced, 1);
  assert.equal(settled.failed, 1);
  assert.equal(settled.items.find((i) => i.label === 'B')?.reason, 'the product image could not be read');
  console.log(`PASS SV-17 the job carries per-item truth: ${settled.status}, ${settled.produced} produced, ${settled.failed} refused with reasons`);
  passed += 1;

  // SV-18: A job that produced nothing settles FAILED, never PARTIAL — a
  // showcase with no shots in it must not read as a partial success.
  const dead = submitShowcaseJob(
    { tenantId: 'primary', merchantName: "Vito's", items: [{ label: 'A' }] },
    async () => ({ productionStatus: 'FAILED', failureReason: 'godot is not installed' }),
  );
  for (let i = 0; i < 100 && getShowcaseJob(dead.id)?.status === 'RUNNING'; i += 1) await wait(10);
  assert.equal(getShowcaseJob(dead.id)?.status, 'FAILED');
  console.log('PASS SV-18 a showcase that rendered nothing settles FAILED, not PARTIAL');
  passed += 1;

  // ── WHO IT IS FOR, AND WHAT IS SAID ABOUT IT ─────────────────────────────

  // SV-19: THE 2026-10-01 BUG. "Make a … video ad for Ronin Inc — dark, premium, industrial. Concept: …
  // Use only what's on ronininc.org." replied "Rendering 2 shots for This business now." — the subject
  // was never resolved, and the art direction after the dash became two shots titled "Ronin Inc — dark"
  // and "premium". The subject is resolved by the one resolver media-intent.ts also uses, and nothing
  // after a dash / colon / sentence end is an item.
  const roninAd = "Make a 30-second cinematic 9:16 video ad for Ronin Inc — dark, premium, industrial. Concept: Stop renting your operation. Build the machine. Use only what's on ronininc.org.";
  const ronin = parseShowcaseCommand(roninAd);
  assert.equal(ronin.merchantName, 'Ronin Inc');
  assert.equal(parseMediaIntent(roninAd).merchant, 'Ronin Inc', 'media-intent and the showcase parser must agree on the subject');
  assert.deepEqual(ronin.items, [], `art direction parsed as shots: ${JSON.stringify(ronin.items)}`);
  assert.equal(ronin.sourceSite, 'ronininc.org');
  assert.match(String(ronin.refusal), /for Ronin Inc/);
  assert.match(String(ronin.refusal), /did not read ronininc\.org/);
  assert.match(String(ronin.refusal), /Nothing was queued/);
  assert.doesNotMatch(String(ronin.refusal), /This business/);
  const solomonAd = parseShowcaseCommand("Make a 30-second cinematic commercial for Solomon, our governed engine — same look as the Ronin ad. Use only what's on ronininc.org/solomon.");
  assert.equal(solomonAd.merchantName, 'Solomon');
  assert.deepEqual(solomonAd.items, []);
  assert.equal(solomonAd.sourceSite, 'ronininc.org/solomon');
  // The resolver is general: no subject is known to it in advance.
  for (const [said, subject] of [
    ['make an ad for Acme Plumbing', 'Acme Plumbing'],
    ['create a promo for the Orosolu CRM', 'the Orosolu CRM'],
    ['make a commercial for Blue Door Bakery. Make it warm.', 'Blue Door Bakery'],
    ["make a 15 second ad for Instagram for Vito's featuring the roast and the pie", 'Vito'],
    ['make a commercial about yourself', 'Solomon'],
  ] as const) {
    assert.equal(resolvePromoSubject(said), subject, `subject of: ${said}`);
  }
  assert.equal(resolvePromoSubject('make a commercial with a moody look'), null, 'no subject must stay unresolved, never a placeholder');
  // Items named in the first clause survive; the art direction after the dash does not.
  assert.deepEqual(
    parseShowcaseCommand('make a commercial for Acme Plumbing showing the van and the crew — dark, premium, industrial').items.map((i) => i.label),
    ['van', 'crew'],
  );
  assert.deepEqual(
    parseShowcaseCommand("make a 15 second ad for Instagram for Vito's featuring the roast and the pie").items.map((i) => i.label),
    ['roast', 'pie'],
  );
  assert.equal(namedSourceSite('make a promo for Acme based on https://acme.example.com/about.'), 'https://acme.example.com/about');
  assert.equal(namedSourceSite('make a commercial for Node.js developers'), undefined);
  console.log('PASS SV-19 the subject is resolved, not "This business"; art direction and source instructions are never shots');
  passed += 1;

  // SV-20: PROVE BEFORE SPEAK. A submitted job has rendered nothing yet (the 2026-10-01 job died on memory
  // pressure with 0 of 2 produced while the reply said "Rendering … now"). The sentence names the job, says
  // nothing has rendered, and owns what it did not do — an unresolved subject, an unread source site.
  const submitted = showcaseSubmittedSentence({ id: 'show_abc', requested: 2 }, { merchantName: 'Acme Plumbing' });
  assert.match(submitted, /^Submitted a 2-shot render job for Acme Plumbing — job show_abc\./);
  assert.match(submitted, /Nothing has rendered yet/);
  assert.doesNotMatch(submitted, /\brendering\b.*\bnow\b/i);
  const unnamed = showcaseSubmittedSentence({ id: 'show_def', requested: 1 }, { merchantName: '', sourceSite: 'acme.example.com' });
  assert.match(unnamed, /could not tell which business/);
  assert.match(unnamed, /did not read acme\.example\.com/);
  assert.doesNotMatch(unnamed, /This business/);
  const unnamedPlan = parseShowcaseCommand('showcase the sunday roast and the fish and chips');
  assert.equal(unnamedPlan.merchantName, '');
  assert.doesNotMatch(proposalSentence(unnamedPlan), /This business/);
  console.log('PASS SV-20 a submitted showcase never claims it is rendering; it names the job and what was not honoured');
  passed += 1;

  // SV-21: The advertising family is heard as a showcase, whoever the subject is — and a still ad
  // (a poster) or a promo CODE is not a render.
  for (const said of [
    'make an ad for Acme Plumbing',
    'create a promo for the Orosolu CRM',
    'produce a teaser for Blue Door Bakery',
    'make a 30 second TV spot for Acme',
    'Make a 30-second cinematic commercial for Solomon, our governed engine',
  ]) {
    assert.equal(isShowcaseRequest(said), true, `not heard as a showcase: ${said}`);
  }
  for (const said of ['make an ad poster for Acme Plumbing', 'create a promo code for the spring sale', 'make an ad hoc report', 'build an ad landing page for Acme']) {
    assert.equal(isShowcaseRequest(said), false, `wrongly heard as a showcase: ${said}`);
  }
  console.log('PASS SV-21 ads, promos, teasers and spots are showcases; ad posters, promo codes and ad landing pages are not');
  passed += 1;

  console.log(`\nshowcase-voice ${passed}/22`);
  if (passed !== 22) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
