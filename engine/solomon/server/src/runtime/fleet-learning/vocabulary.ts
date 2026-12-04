// THE PUBLIC FLEET VOCABULARY: the only words that may leave an instance inside a learning packet.
//
// Route statistics are counts of words per route. Counting every word a person said would ship fragments of
// what they said: names, places, account numbers. So an instance counts ONLY words on this list, which is
// public (it ships in the open-source code), made of ordinary task language, and holds no personal names.
// Any other word is dropped on the device and only the fact that something was dropped is recorded.
// The list grows by release (a signed Kingmaker update can never add words; only a code release can).

/** Words Solomon's own base intent classifier is trained on (learned-voice-intent.ts TRAINING + HOLDOUT). */
const BASE_CLASSIFIER_WORDS = `3d a ad advertisement along an and answer app application appointment are best bill build business cad can
capabilities check choose cnc code commercial completion contact continue conversation create current customer dashboard date decide
decision demonstrate demonstrating design do enclosure evaluate evidence explain fabricate far find fix follow for forecast generate good
hello how i information investigate is it its latest lead lets like look make manufacture materials me morning my news of open option our
out part pick pipeline print printable produce products program progress project promo question queue recent recommend record reel render
reports repository research sales script should show showing software solomon something sources status talk tell temperature thank the these
this time today toolpath tradeoffs up update video weather website what which with write you your`;

/** Ordinary task language: verbs, artefacts, and function words. No personal names, no places, no brands. */
const TASK_WORDS = `about above after again against all also always am analyze analysis animate animation another any anything appointments
around article articles as ask at audio available back bad banner be because been before being better between big blog book booking
bookings both brochure budget bug bugs but by calculate calendar call calls campaign card cards chart charts cheaper cheapest clean
client clients close closest coding compare comparison competitors component compose cost costs could cover data deal deals debug
deck deliver delivery describe did different dig directions discover document documents does doing done draft drafts draw drawing
drive due each easy edit email emails engine engines error errors estimate even event events every everything example explore fast
faster feature features figure file files filter final first flyer flyers for from function game get give go going graph great guide
had has have help her here him his hours house idea ideas illustration image images import in inbox insight insights into issue issues
just keep know landing last later layout leads learn less list lists logo logos long lookup lot mail map maps market marketing may
meeting meetings menu message messages mockup model models month more most much music near nearby need new newest next nice no not
note notes now number numbers offer offers off ok on one only or order orders other outline over overview page pages paint panel
people performance photo photos picture pictures place places plan plans plot poster posters presentation price prices pricing
pros cons prototype proposal proposals quick quote quotes read real reason reasoning rebuild reminder remind report request
restaurant restaurants review reviews right risk risks route run safe save schedule score search see sell send service services
set shop shops short sign site sites sketch slide slides so some soon sort spreadsheet start stock store stores story strategy
study summarize summary support table take task tasks team test tests than that their them then there they thing things think
those three through ticket tips to top track traffic trailer trend trends try turn tutorial two under unit use using value versus
vs want was way we week were when where while who why will work worth would year yes yesterday zone compute calculate math sum total
average percent convert translate define meaning explain teach lesson quiz recipe ingredients workout exercise travel trip flight
hotel ticket weather rain forecast sunrise sunset traffic commute`;

/** A few common words that are ALSO common first names are deliberately kept off the list. */
const EXCLUDED_NAME_WORDS = new Set(['will', 'mark', 'may', 'june', 'april', 'grant', 'frank', 'rose', 'jack', 'sue', 'art', 'bob', 'ray', 'joy', 'hope', 'faith', 'dawn', 'summer']);

const WORD_RE = /^[a-z0-9]{1,24}$/;

export const FLEET_VOCABULARY: ReadonlySet<string> = new Set(
  `${BASE_CLASSIFIER_WORDS} ${TASK_WORDS}`.split(/\s+/).filter((w) => WORD_RE.test(w) && !EXCLUDED_NAME_WORDS.has(w)),
);

export function isFleetVocabularyToken(value: unknown): boolean {
  return typeof value === 'string' && FLEET_VOCABULARY.has(value);
}

/**
 * Function words: on the list (they appear in requests) but never COUNTED for a route. They carry no routing
 * signal, and a fleet prior heavy in "the" or "to" pulls a request with no informative words toward whichever
 * route the fleet used most, which is exactly how a harmless-looking prior moves a governance canary.
 */
export const FLEET_FUNCTION_WORDS: ReadonlySet<string> = new Set(`a an and are as at be been being both but by can could did do does doing for from had has have
her here him his i in into is it its just me more most much my no not now of on one only or other our out over so some than that the their them
then there these they this those through to too under up us was we were what when where which while who why with would you your`.split(/\s+/).filter(Boolean));

/** Names kept off the list, exposed so the sanitizer proof can assert none slipped in. */
export const FLEET_VOCABULARY_EXCLUDED_NAME_WORDS: ReadonlySet<string> = EXCLUDED_NAME_WORDS;
