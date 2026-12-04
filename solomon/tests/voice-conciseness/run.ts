// Proof of the spoken-conciseness transform: Solomon leads with the answer and drops
// robotic throat-clearing, without ever emptying the utterance. Pure function; no TTS.
import { createResultsHarness } from '../meta-governance/setup.js';
import { tightenForSpeech, normalizeSpokenText, capSpeechToSentences } from '../../server/src/runtime/voice-text-normalize.js';

const h = createResultsHarness('VOICE CONCISENESS');
h.start();
const eq = (a: string, b: string) => a === b;

h.check('VC-01 strips "I\'m happy to report that" + recapitalizes',
  eq(tightenForSpeech("I'm happy to report that the store is live."), 'The store is live.'), tightenForSpeech("I'm happy to report that the store is live."));

h.check('VC-02 strips "Based on the information available,"',
  eq(tightenForSpeech('Based on the information available, revenue is up.'), 'Revenue is up.'), tightenForSpeech('Based on the information available, revenue is up.'));

h.check('VC-03 "In order to" becomes "To" (recapitalized)',
  eq(tightenForSpeech('In order to save, click apply.'), 'To save, click apply.'), tightenForSpeech('In order to save, click apply.'));

h.check('VC-04 removes mid-sentence filler "basically"',
  eq(tightenForSpeech('This is basically done.'), 'This is done.'), tightenForSpeech('This is basically done.'));

h.check('VC-05 strips stacked lead-ins',
  eq(tightenForSpeech('Just so you know, please note that the sync finished.'), 'The sync finished.'), tightenForSpeech('Just so you know, please note that the sync finished.'));

h.check('VC-06 clean text is left unchanged',
  eq(tightenForSpeech('Revenue is up 12 percent this week.'), 'Revenue is up 12 percent this week.'), '');

h.check('VC-06b strips "The answer to your question is that"',
  eq(tightenForSpeech('The answer to your question is that the order shipped.'), 'The order shipped.'), tightenForSpeech('The answer to your question is that the order shipped.'));

h.check('VC-06c keeps natural discourse markers ("So,") intact',
  eq(tightenForSpeech('So, the sync is done.'), 'So, the sync is done.'), tightenForSpeech('So, the sync is done.'));

// fail-safe: a filler-only utterance must not vanish
h.check('VC-07 fail-safe: never returns empty', tightenForSpeech('basically').length > 0, tightenForSpeech('basically'));

// the typographic normalizer's word-identity contract is untouched
h.check('VC-08 normalizeSpokenText still strips markdown without changing words',
  eq(normalizeSpokenText('**Revenue** is up'), 'Revenue is up'), normalizeSpokenText('**Revenue** is up'));

h.check('VC-09 caps to N sentences and points to the console (honest truncation)',
  eq(capSpeechToSentences('Alpha one. Beta two. Gamma three. Delta four.', 2), "Alpha one. Beta two. There's more in the console."), capSpeechToSentences('Alpha one. Beta two. Gamma three. Delta four.', 2));

h.check('VC-10 does not cap when already within the limit',
  eq(capSpeechToSentences('Alpha one. Beta two.', 5), 'Alpha one. Beta two.'), '');

h.check('VC-11 no cap when max<=0 (uncapped default)',
  eq(capSpeechToSentences('Alpha. Beta. Gamma.', 0), 'Alpha. Beta. Gamma.'), '');

h.finish();
process.exit(0);
