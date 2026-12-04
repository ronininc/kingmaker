// Addressee context — "was that said TO me?"
//
// The wake spotter answers "did someone say my name?". This answers the question that
// follows it, from the words and the moment they were said in:
//   (a) a follow-up inside an active exchange needs no name ("and what about tomorrow?");
//   (b) the name used to CALL Solomon ("Solomon, check the CRM") is not the name used
//       ABOUT him ("I was telling Mike that Solomon booked it");
//   (c) a second-person command counts when the operator is looking at the window or
//       Solomon has just spoken;
//   (d) other people in the room, or on a call, are not talking to him.
//
// Contract (the operator's, 2026-10-01): acting on speech that was not meant for Solomon
// is WORSE than missing a command. So the classifier has three answers, not two:
//   addressed      → run the turn as before;
//   not_addressed  → drop it silently and keep listening;
//   ask            → act on nothing; show "Did you mean me?" and hold the words.
// The deterministic core is pure, synchronous and allocation-light (well under 1 ms).
// An optional local-model tiebreak (createAddresseeTiebreak) may only be consulted in
// the `ask` band, under a hard time budget, and never moves a verdict to `addressed`
// unless explicitly allowed. Everything here is local; no transcript leaves the device.

export const ADDRESSEE_VERDICTS = Object.freeze({ ADDRESSED: 'addressed', NOT_ADDRESSED: 'not_addressed', ASK: 'ask' });

const DEFAULT_NAMES = Object.freeze(['solomon']);
// Whisper renderings of "Solomon" seen or plausible on this machine. Only used for the
// default name; a custom name matches itself (plus its possessive).
const SOLOMON_ALIASES = ['solomon', 'salomon', 'soloman', 'solomen', 'salamon', 'salaman', 'solaman', 'sulomon'];
// What the keyword spotter can fire on when nobody said the name (measured near-miss:
// "a solemn occasion"). Seeing one of these and no name means the wake was false.
const SOUND_ALIKES = /\b(?:solemn(?:ly)?|salmon|so long|sullen|salami|salomé|salome|psalm(?:s)?)\b/i;

const LEAD_FILLER = new Set(['hey', 'hi', 'hello', 'ok', 'okay', 'yo', 'so', 'um', 'umm', 'uh', 'uhh', 'er', 'erm', 'alright', 'and', 'oh', 'well', 'now', 'right', 'listen', 'look', 'yeah', 'yes', 'wait', 'oye', 'excuse', 'me', 'sorry', 'please', 'hmm', 'mm', 'ah', 'also', 'but', 'all', 'then', 'actually']);
// A word right before the name that CALLS him.
const GREETING_BEFORE = new Set(['hey', 'hi', 'hello', 'yo', 'oye', 'ok', 'okay', 'thanks', 'thank', 'morning', 'night', 'evening', 'afternoon', 'please', 'sorry', 'cheers']);
// A word right before the name that makes him the OBJECT or SUBJECT of talk about him.
const REFERENTIAL_BEFORE = new Set([
  'to', 'with', 'about', 'from', 'for', 'at', 'by', 'of', 'than', 'like', 'that', 'the', 'a', 'an', 'this', 'our', 'my', 'your', 'his', 'her', 'their',
  'told', 'tell', 'telling', 'tells', 'ask', 'asked', 'asking', 'asks', 'call', 'called', 'calling', 'named', 'use', 'using', 'used', 'uses',
  'is', 'was', 'does', 'did', 'can', 'could', 'will', 'would', 'should', 'has', 'have', 'had', 'if', 'when', 'because', 'where', "where's", 'whether',
  'and', 'or', 'nor', 'but', 'let', 'make', 'made', 'trust', 'think', 'thinks', 'thought', 'blame', 'blamed', 'love', 'loves', 'hate', 'hates', 'like',
  'without', 'via', 'through', 'against', 'into', 'onto', 'upon', 'between', 'unless', 'until', 'since', 'whom', 'who', 'which', 'what', 'how',
  'said', 'says', 'say', 'saying', 'heard', 'hear', 'see', 'saw', 'show', 'showed', 'gave', 'give', 'got', 'get', 'need', 'needs', 'want', 'wants',
  'thank', // "thanks to Solomon" is caught by 'to'; bare "thank Solomon for…" is said about him
]);
// The subset that still makes the name an object at the END of a sentence.
// ("…do that Solomon?" keeps 'that' as the request's object, so demonstratives are not here.)
const END_REFERENTIAL_BEFORE = new Set(['to', 'with', 'about', 'from', 'for', 'at', 'by', 'of', 'than', 'like', 'the', 'a', 'an', 'our', 'my',
  'your', 'his', 'her', 'their', 'told', 'tell', 'telling', 'ask', 'asked', 'asking', 'call', 'called', 'named', 'use', 'using', 'used', 'and', 'or', 'nor',
  'without', 'via', 'through', 'against', 'into', 'onto', 'between', 'blame', 'blamed', 'trust', 'love', 'hate', 'thank', 'saw', 'heard', 'showed', 'gave',
  'need', 'needs', 'want', 'wants', 'is', 'was', 'have', 'had', 'has', 'let', 'make', 'made', 'see', 'hear', 'ping', 'text', 'email', 'whom', 'whether']);
// The word right after the name that makes him the SUBJECT of a statement about him.
const THIRD_PERSON_AFTER = new Set([
  'is', "isn't", 'was', "wasn't", 'has', "hasn't", 'had', "hadn't", 'does', "doesn't", 'did', "didn't", 'said', 'says', 'will', "won't", 'would',
  "wouldn't", 'can', "can't", 'cannot', 'could', "couldn't", 'should', "shouldn't", 'might', 'may', 'must', 'just', 'already', 'never', 'always',
  'still', 'also', 'keeps', 'kept', 'got', 'gets', 'made', 'makes', 'booked', 'books', 'sent', 'sends', 'told', 'tells', 'thinks', 'thought', 'knows',
  'knew', 'wants', 'wanted', 'needs', 'needed', 'seems', 'seemed', 'sounds', 'sounded', 'looks', 'looked', 'answered', 'replied', 'mentioned',
  'messed', 'broke', 'breaks', 'works', 'worked', 'crashed', 'crashes', 'helps', 'helped', 'handles', 'handled', 'runs', 'ran', 'built', 'builds',
  'wrote', 'writes', 'found', 'finds', 'calls', 'went', 'goes', 'came', 'comes', 'took', 'takes', 'gave', 'gives', 'did', 'does', 'saw', 'sees',
  'heard', 'hears', 'got', 'and', 'or', 'too', 'again', 'here', 'there', 'over', 'thing', 'stuff', 'island', 'islands', 'guy', 'app', 'ai',
  'lol', 'haha', 'though', 'right', "doesn't", 'never', 'probably', 'definitely', 'actually', 'apparently', 'totally', 'really', 'barely',
]);
// Imperative verbs a command to Solomon starts with.
const IMPERATIVES = new Set([
  'check', 'open', 'show', 'tell', 'give', 'find', 'look', 'pull', 'bring', 'set', 'make', 'book', 'schedule', 'send', 'call', 'text', 'email', 'remind',
  'add', 'create', 'start', 'stop', 'play', 'pause', 'resume', 'search', 'read', 'write', 'draft', 'go', 'take', 'put', 'get', 'run', 'build', 'close',
  'cancel', 'delete', 'remove', 'move', 'switch', 'turn', 'help', 'explain', 'summarize', 'summarise', 'compare', 'list', 'navigate', 'launch', 'enter',
  'update', 'save', 'print', 'translate', 'repeat', 'say', 'answer', 'reply', 'respond', 'mute', 'unmute', 'skip', 'scroll', 'zoom', 'go', 'clear',
  'note', 'log', 'file', 'track', 'calculate', 'convert', 'define', 'describe', 'estimate', 'figure', 'grab', 'hold', 'keep', 'lock', 'unlock',
  'order', 'plan', 'post', 'price', 'quote', 'rank', 'rename', 'reschedule', 'review', 'show', 'sort', 'split', 'spell', 'try', 'use', 'verify',
  'watch', 'dial', 'message', 'forward', 'confirm', 'approve', 'reject', 'decline', 'accept', 'flag', 'mark', 'pin', 'share', 'export', 'import',
  'refresh', 'reload', 'restart', 'focus', 'expand', 'collapse', 'highlight', 'select', 'pick', 'choose', 'jump', 'record', 'transcribe', 'research',
  'brainstorm', 'generate', 'render', 'design', 'fix', 'debug', 'test', 'deploy', 'publish', 'lookup', 'locate', 'map', 'route', 'direct',
]);
const WH = new Set(['what', "what's", 'whats', 'where', "where's", 'when', "when's", 'who', "who's", 'why', 'how', "how's", 'which', 'whose']);
const AUX = new Set(['can', 'could', 'would', 'will', 'do', 'did', 'are', 'have', 'should', 'shall', 'may', 'might', 'is', 'was', 'were', 'does', 'has', "won't", "can't", "don't", "didn't"]);
// Nicknames / group words that address a PERSON in the room, never Solomon.
const OTHER_VOCATIVES = new Set(['babe', 'baby', 'honey', 'hon', 'sweetie', 'sweetheart', 'bro', 'brother', 'dude', 'man', 'guys', 'mom', 'mommy', 'dad', 'daddy',
  'buddy', 'pal', 'kiddo', 'son', 'mija', 'mijo', 'mami', 'papi', 'hermano', 'primo', 'prima', 'compa', 'güey', 'wey', 'amigo', 'amiga', 'ma', 'pops',
  'girl', 'boss', 'chief', 'sis', 'bud', 'fam', 'folks', 'everyone', 'everybody', 'team', 'y\'all', 'yall', 'sir', "ma'am", 'mama', 'abuela', 'tío', 'tia', 'tio']);
const AMBIGUOUS_NICKS = new Set(['man', 'girl', 'boss', 'chief', 'ma', 'bud', 'team', 'son', 'sir', 'brother', 'everyone', 'everybody', 'folks']);
// Capitalized sentence-starters that are NOT someone's name when followed by a comma.
const STARTER_STOPLIST = new Set(['so', 'okay', 'ok', 'well', 'yes', 'yeah', 'yep', 'no', 'nope', 'right', 'now', 'then', 'also', 'wait', 'listen', 'look',
  'sorry', 'thanks', 'please', 'hey', 'hi', 'hello', 'alright', 'actually', 'anyway', 'honestly', 'basically', 'um', 'uh', 'oh', 'hmm', 'great', 'cool',
  'nice', 'sure', 'fine', 'good', 'perfect', 'awesome', 'first', 'second', 'third', 'next', 'finally', 'and', 'but', 'or', 'because', 'if', 'when',
  'yesterday', 'today', 'tomorrow', 'tonight', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'again', 'otherwise',
  'seriously', 'obviously', 'clearly', 'still', 'besides', 'plus', 'however', 'meanwhile', 'oops', 'wow', 'damn', 'dang', 'man', 'yo', 'bueno', 'pues',
  'oye', 'mira', 'claro', 'gracias', 'perfecto', 'exactly', 'true', 'correct', 'wrong', 'whatever', 'maybe', 'probably', 'definitely', 'absolutely',
  'interesting', 'weird', 'huh', 'ah', 'okay.', 'cheers', 'go', 'stop', 'hold', 'later', 'sometimes', 'usually', 'english', 'spanish']);
const CALL_MARKERS = /\b(?:can you hear me|you(?:'re| are) (?:on )?mute(?:d)?|(?:i'?ll|let me) call you (?:back|later)|call you back|talk (?:to you )?(?:later|soon)|bye[ -]bye|nice (?:to meet|meeting) you|how(?:'s| is) it going|how are you(?: doing)?|how have you been|put you on hold|are you still there|still there\?|i can do (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today|that)|works for me|sounds good to me|let me (?:check|look) and (?:get back|call)|i'?ll (?:get back to|text|email) you|thanks for calling|who(?:'s| is) this|speaking\.?$|this is \w+ (?:from|with|at)\b|on the other line|my (?:wife|husband|boss|mom|dad|kid|son|daughter) (?:is|was)|hang on,? (?:my|the)\b)/i;
const CALL_OPENERS = /^(?:hello|hi|hey|yeah|yes)[?.!,]*\s*(?:(?:this is|it'?s)\s+\w+|[?.!]*$)/i;
const BACKCHANNEL = /^(?:(?:ha(?:ha)+|ha ha(?: ha)*|lol|lmao|mm+[- ]?hmm+|uh[- ]huh|mhm+|hmm+|oh my god|omg|no way|wow|damn|nice|cool|right|yeah|yep|okay|ok|sure|true|totally|exactly|oh|ah|ugh|whoa|jeez|geez|nah)[\s.!?,]*)+$/i;
const NARRATIVE = /^(?:so\s+|and\s+|then\s+|but\s+|like\s+)*(?:i|we|he|she|they|my \w+|his \w+|her \w+|our \w+|the \w+)\s+(?:was|were|went|told|said|had|did|got|saw|thought|called|met|came|left|bought|paid|spent|tried|asked|wanted|needed|used|kept|ended|started|finished|heard|felt|took|gave|made|found)\b/i;
const PAST_TIME = /\b(?:yesterday|last (?:night|week|month|year|time)|the other day|earlier today|this morning|back then|ago)\b/i;
// Openers that only make sense as the next move in an exchange already under way.
const CONTINUATION = /^(?:(?:and|also|plus|or|but|so|then|now|next|okay|ok|alright|hmm|um)[\s,.]+)*(?:what about|how about|what if|same (?:for|thing)|one more|another one|what else|anything else|why not|how come|or maybe|instead|make (?:it|that|them)|change (?:it|that)|do (?:that|it|the same)|the same (?:for|thing)|same with|read (?:it|that) (?:again|back)|say (?:it|that) again|again|which one|the (?:first|second|third|last|other) one)\b/i;
// "and …" / "also …" carry the exchange only when what follows is a question or request.
const CONJ_LEAD = /^(?:and|also|plus|or|but)\b/i;
const BARE_ANSWER = /^(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?|no|nope|nah|correct|right|exactly|please|go ahead|do it|do that|send it|book it|that one|this one|the (?:first|second|third|fourth|last|other|top|bottom|next|previous) one|both(?: of them)?|neither|all of them|none|tomorrow|today|tonight|this (?:morning|afternoon|evening|week|weekend)|next (?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:on )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|at \d{1,2}(?::\d{2})?(?: ?[ap]\.?m\.?)?|\d{1,2}(?::\d{2})? ?[ap]\.?m\.?|(?:the )?(?:morning|afternoon|evening)|(?:number )?\d+|one|two|three|four|five|cancel(?: it)?|never ?mind|not now|later|why|how|really|thanks|thank you|perfect|great|cool)[\s.,!?]*){1,3}$/i;
const SECOND_PERSON_REQUEST = /\b(?:if you could|i was wondering if you|would you be able|can you|could you|would you|will you|can u|could u|would you mind|do you (?:know|have|see|remember)|did you|have you|are you able|i need you to|i want you to|i'?d like you to)\b/i;
const VERB_PHRASE_REQUEST = /\b(?:help me|show me|tell me|give me|get me|find me|send me|remind me|let me (?:see|know|hear)|walk me through|read me|pull up|bring up|look up|go to|take me)\b/i;
// "let me pull up the numbers" / "I'll look up the order" — the speaker will do it.
const FIRST_PERSON_INTENT = /\b(?:let me|i'?ll|i will|i'?m gonna|i'?m going to|we'?ll|i can|i could|i'?d)\s+(?:just\s+)?(?:pull|bring|look|go|take|check|send|get|find|show|call|text|email|grab|read|help|tell|give)\b/i;
// Hands-on requests a desktop assistant cannot carry out: they are for a person in the room.
const PHYSICAL_REQUEST = /\b(?:pass|hand|grab|bring|get|fetch|hold|carry|throw|toss|pick up|put (?:on|away)|take out|feed|walk|clean|wash|open|close|check|turn off|turn on|answer)\s+(?:me\s+)?(?:the|my|your|that|this|a|some|his|her|our)?\s*(?:door|oven|stove|charger|keys?|dog|cat|kids?|baby|trash|garbage|dishes|coffee|water|shoes|jacket|coat|bag|box|plate|cup|remote|chair|table|bottle|towel|umbrella|groceries|laundry|fridge|lights?|car|mail|package)\b|\b(?:come (?:here|over|in|back)|get over here|put your shoes|go to bed|brush your teeth|keep it down|be quiet|sit down|watch out)\b/i;
const FIRST_PERSON_SELF = /\b(?:where did i (?:put|leave)|what was i (?:doing|saying)|i forgot|i can'?t find my|oh no|ugh|come on|let'?s see|hmm)\b/i;

const INTERJECTION = /^(?:m+|h+m+|u+h+|u+m+|a+h+|o+h+|e+h+|h+u+h+|u+g+h+|w+o+w+|o+o+p+s+|w+e+l+l+|y+e+a+h+|y+e+s+|n+o+|o+k+|s+o+)$/;
const RE_ESCAPE = /[.*+?^${}()|[\]\\]/g;
const esc = (s) => s.replace(RE_ESCAPE, '\\$&');

/** The name(s) a wake phrase calls: "Hey Solomon" → ["solomon"]; "Jarvis" → ["jarvis"]. */
export function namesFromWakePhrase(phrase) {
  const words = String(phrase || '').toLowerCase().replace(/[^a-z' -]/g, ' ').split(/\s+/).filter(Boolean);
  const kept = words.filter((w) => !['hey', 'hi', 'ok', 'okay', 'yo', 'hello', 'oye'].includes(w));
  const name = kept.join(' ').trim();
  return name ? [name] : DEFAULT_NAMES.slice();
}

function nameAlternatives(names) {
  const out = new Set();
  for (const n of (names && names.length ? names : DEFAULT_NAMES)) {
    const k = String(n).toLowerCase().trim();
    if (!k) continue;
    out.add(k);
    if (k === 'solomon') for (const a of SOLOMON_ALIASES) out.add(a);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

const tokenize = (s) => String(s || '').toLowerCase().replace(/[“”"]/g, '').match(/[a-z0-9áéíóúñü]+(?:'[a-z]+)?/g) || [];

/**
 * How is the name used in this utterance?
 * Returns { use: 'vocative'|'referential'|'ambiguous'|'absent', occurrences:[{use, why}], soundAlike }
 */
export function analyzeNameUse(text, names = DEFAULT_NAMES) {
  const raw = String(text || '');
  const alts = nameAlternatives(names);
  const re = new RegExp(`\\b(${alts.map(esc).join('|')})('s|s'|s)?\\b`, 'gi');
  const occurrences = [];
  let m;
  while ((m = re.exec(raw)) !== null) {
    const before = raw.slice(0, m.index);
    const after = raw.slice(m.index + m[0].length);
    occurrences.push(classifyOccurrence(before, after, m[2] || '', raw));
  }
  const soundAlike = occurrences.length === 0 && SOUND_ALIKES.test(raw);
  if (!occurrences.length) return { use: 'absent', occurrences, soundAlike };
  const uses = new Set(occurrences.map((o) => o.use));
  const use = uses.has('vocative') ? 'vocative' : uses.has('referential') ? 'referential' : 'ambiguous';
  return { use, occurrences, soundAlike };
}

function classifyOccurrence(before, after, suffix, whole) {
  if (suffix) return { use: 'referential', why: 'possessive' };
  // Left boundary: strip trailing whitespace; is there sentence punctuation right before?
  const leftTrim = before.replace(/\s+$/, '');
  const leftPunct = /[,.;:!?—–-]$/.test(leftTrim);
  const leftTokens = tokenize(leftTrim);
  // Everything before is lead filler ("okay so", "hey", "um") → the name opens the sentence.
  const leftAllFiller = leftTokens.every((w) => LEAD_FILLER.has(w));
  const prevWord = leftTokens.length ? leftTokens[leftTokens.length - 1] : null;
  const rightTrim = after.replace(/^\s+/, '');
  const rightPunct = /^[,.;:!?—–-]/.test(rightTrim);
  const rightTokens = tokenize(rightTrim);
  const next = rightTokens[0] || null;
  const next2 = rightTokens[1] || null;
  const atStart = leftTokens.length === 0 || leftAllFiller || leftPunct && /[.!?;:]$/.test(leftTrim);

  if (next === 'islands' || next === 'island') return { use: 'referential', why: 'place_name' };
  if (prevWord && !leftPunct && GREETING_BEFORE.has(prevWord)) {
    // "thank Solomon for…" (verb + object) vs "thank you Solomon" — the greeting set
    // only holds the vocative forms; "thanks to" never reaches here (prev is 'to').
    return { use: 'vocative', why: `greeting:${prevWord}` };
  }
  const rightEnd = rightTokens.length === 0;
  const endPos = rightEnd || /^[?!.]/.test(rightTrim);
  if (/\bthank(?:s| you)\s*,?$/i.test(leftTrim)) return { use: 'vocative', why: 'thanks' };
  // At the very end of a sentence only a preposition / object-taking verb makes the name
  // an object ("…talking to Solomon"); "what do you think Solomon" is still a call.
  if (prevWord && !leftPunct && !leftAllFiller && (endPos ? END_REFERENTIAL_BEFORE.has(prevWord) : REFERENTIAL_BEFORE.has(prevWord))) {
    return { use: 'referential', why: `object_of:${prevWord}` };
  }
  // "Mike, Solomon, and I went…" — a list of people.
  if (rightPunct && /^,\s*(?:and|or)\b/i.test(rightTrim)) return { use: 'referential', why: 'listed' };
  if (!rightPunct && next && THIRD_PERSON_AFTER.has(next) && next2 !== 'you' && next2 !== 'u') {
    return { use: 'referential', why: `subject_of:${next}` };
  }
  if (!rightPunct && next && /^[a-z]{3,}ed$/.test(next) && !IMPERATIVES.has(next)) {
    return { use: 'referential', why: `subject_of_past:${next}` };
  }
  if (atStart || leftPunct) {
    if (rightEnd || rightPunct) return { use: 'vocative', why: rightEnd ? 'bare_name' : 'name_then_pause' };
    if (next && (IMPERATIVES.has(next) || WH.has(next) || next === 'please' || next === 'you' || (AUX.has(next) && (next2 === 'you' || next2 === 'u' || next2 === 'i' || next2 === 'we'))
      || /^(?:i|i'm|i'd|let's|let|we|my|is there|are there)$/.test(next))) {
      return { use: 'vocative', why: `name_then_directive:${next}` };
    }
    return { use: 'ambiguous', why: 'name_then_unknown' };
  }
  // Mid/late in the sentence after an ordinary word.
  if (endPos) {
    // "what's on my calendar Solomon?" — the sentence itself is a request or a question.
    const shape = utteranceShape(whole);
    if (shape.directive || shape.question) return { use: 'vocative', why: 'trailing_name_on_request' };
    // "good job Solomon" / "you're the best Solomon" vs "my buddy named his dog Solomon".
    if (leftTokens.length <= 3 || /\b(?:you|your|you're|youre)\b/.test(leftTrim.toLowerCase())) return { use: 'vocative', why: 'trailing_name_on_remark' };
    return { use: 'referential', why: 'trailing_name_on_statement' };
  }
  if (rightPunct) return { use: 'ambiguous', why: 'mid_name_then_pause' };
  // Grammatically embedded after an ordinary word, no pause: "we built Solomon to…".
  return { use: 'referential', why: `embedded_after:${prevWord}` };
}

/** Lexical shape of the utterance with any vocative name removed. */
export function utteranceShape(text, names = DEFAULT_NAMES) {
  const raw = String(text || '').trim();
  const alts = nameAlternatives(names);
  const stripped = raw
    .replace(new RegExp(`^(?:[\\s,.!?]*(?:hey|hi|hello|ok|okay|yo|oye|so|um|uh|and|alright|well)\\b[\\s,]*)*(?:${alts.map(esc).join('|')})\\b[\\s,.:!?—-]*`, 'i'), '')
    .replace(new RegExp(`[\\s,]+(?:${alts.map(esc).join('|')})[\\s.!?]*$`, 'i'), '')
    .trim();
  const lower = stripped.toLowerCase();
  const tokens = tokenize(lower);
  const content = tokens.filter((w) => !LEAD_FILLER.has(w) || w === 'please');
  const first = content[0] || '';
  const second = content[1] || '';
  const imperative = IMPERATIVES.has(first) && !['look', 'listen', 'wait'].includes(first) || first === 'please' && IMPERATIVES.has(second);
  const firstPersonIntent = FIRST_PERSON_INTENT.test(lower);
  const youRequest = SECOND_PERSON_REQUEST.test(lower) || (!firstPersonIntent && VERB_PHRASE_REQUEST.test(lower));
  const auxQuestion = AUX.has(first) && /\b(?:you|u|we|i|there|it|this|that|my)\b/.test(content.slice(1, 4).join(' '));
  const whQuestion = WH.has(first) || /^(?:is there|are there|any|anything)\b/.test(content.join(' '));
  const question = /\?\s*$/.test(raw) || whQuestion || auxQuestion;
  const otherVocative = detectOtherVocative(stripped, alts);
  return {
    stripped,
    words: tokens.length,
    imperative,
    youRequest,
    directive: imperative || youRequest,
    question,
    whQuestion,
    continuation: tokens.length <= 12 && !NARRATIVE.test(lower) && (CONTINUATION.test(lower) || CONJ_LEAD.test(lower) && (/\?\s*$/.test(raw) || tokens.length <= 4 || IMPERATIVES.has(content[0]) || WH.has(content[0]) || SECOND_PERSON_REQUEST.test(lower))),
    wantStatement: /^(?:(?:okay|ok|so|um|and|now|alright)[\s,]+)*(?:i need|i want|i'?d like|i would like|let'?s|we need to|i'?m looking for|i have to)\b/i.test(lower) && !NARRATIVE.test(lower),
    bareAnswer: BARE_ANSWER.test(lower) && tokens.length <= 6,
    backchannel: BACKCHANNEL.test(lower),
    narrative: NARRATIVE.test(lower) && !youRequest,
    pastTime: PAST_TIME.test(lower),
    callMarker: CALL_MARKERS.test(lower) || CALL_OPENERS.test(lower),
    firstPersonIntent,
    physical: PHYSICAL_REQUEST.test(lower),
    selfTalk: FIRST_PERSON_SELF.test(lower) && !youRequest,
    otherVocative,
    mentionsYouGuys: /\b(?:you guys|y'?all|you two|both of you|everyone|everybody|you all)\b/i.test(lower),
    thirdPersonSolomon: /\b(?:he|she|it|they)\s+(?:said|says|booked|told|did|was|is|just|already)\b/i.test(lower),
  };
}

function detectOtherVocative(text, alts) {
  const t = String(text || '').trim();
  // Leading "Mike, …" / "Babe, …" — a capitalized or nickname word, then a comma.
  const lead = /^(?:hey\s+|yo\s+|oye\s+)?([A-Za-zÁÉÍÓÚÑáéíóúñ'’]+)\s*,/.exec(t);
  if (lead) {
    const w = lead[1].toLowerCase();
    if (!alts.includes(w) && !STARTER_STOPLIST.has(w) && !INTERJECTION.test(w)) {
      if (OTHER_VOCATIVES.has(w)) return w;
      if (/^[A-ZÁÉÍÓÚÑ]/.test(lead[1]) && w.length >= 3 && !/ly$/.test(w) && !IMPERATIVES.has(w) && !WH.has(w) && !AUX.has(w)) return w;
    }
  }
  // Trailing "…, Mike?" / "…, babe."
  const trail = /,\s*([A-Za-zÁÉÍÓÚÑáéíóúñ'’]+)[\s.!?]*$/.exec(t);
  if (trail) {
    const w = trail[1].toLowerCase();
    if (!alts.includes(w) && !STARTER_STOPLIST.has(w) && !['please', 'too', 'right', 'okay', 'ok', 'now', 'though', 'then', 'again', 'yet', 'thanks', 'today', 'tomorrow', 'tonight', 'yesterday', 'first', 'later'].includes(w)) {
      if (OTHER_VOCATIVES.has(w)) return w;
      if (/^[A-ZÁÉÍÓÚÑ]/.test(trail[1]) && !/^(?:I|I'm|I'll)$/.test(trail[1])) return w;
    }
  }
  // "honey can you…" / "dad can I…" / "mijo put your shoes on" — a nickname opening a request.
  const nickLead = /^(?:hey\s+|oye\s+|yo\s+)?([a-záéíóúñ'’]+)\s+(?=[a-z])/i.exec(t);
  if (nickLead && OTHER_VOCATIVES.has(nickLead[1].toLowerCase()) && !AMBIGUOUS_NICKS.has(nickLead[1].toLowerCase())) return nickLead[1].toLowerCase();
  // "hey Mike" / "oye Juan" in the middle of a sentence
  const hey = /\b(?:hey|yo|oye)\s+([A-Z][a-z]+)\b/.exec(t);
  if (hey && !alts.includes(hey[1].toLowerCase())) return hey[1].toLowerCase();
  const nick = new RegExp(`(?:^|[,]\\s*)(${[...OTHER_VOCATIVES].map(esc).join('|')})\\s*[,.!?]`, 'i').exec(t);
  if (nick) return nick[1].toLowerCase();
  return null;
}

const clamp01 = (x) => Math.max(0, Math.min(1, Number(x) || 0));

/**
 * Decide whether an utterance was addressed to Solomon.
 *
 * @param {object} input
 * @param {string} input.text                  the transcript
 * @param {'wake'|'session'|'barge_in'|'push_to_talk'|'clap'|string} input.trigger
 * @param {string[]} [input.names]             names Solomon answers to (from the wake phrase)
 * @param {number|null} [input.msSinceSolomonSpoke]
 * @param {string|null} [input.solomonLastSaid]
 * @param {number|null} [input.gaze]           fresh camera attention 0..1 (null = camera off)
 * @param {boolean|null} [input.windowFocused] Solomon's window is the frontmost app
 * @param {boolean|null} [input.ownerMatch]    owner voiceprint verdict (null = unknown)
 * @param {boolean|null} [input.speakerMatch]  same voice as this session's speaker (null = unknown)
 * @param {boolean} [input.otherVoicesRecent]  other voices heard recently
 * @param {boolean} [input.onCall]             the operator is on a call
 * @returns {{verdict:'addressed'|'not_addressed'|'ask', score:number, reasons:string[], nameUse:string, shape:object}}
 */
export function classifyAddressee(input = {}, opts = {}) {
  const text = String(input.text ?? '').trim();
  const trigger = String(input.trigger || 'session');
  const names = Array.isArray(input.names) && input.names.length ? input.names : DEFAULT_NAMES;
  const hi = opts.addressedAt ?? 2.5;
  const lo = opts.ignoreBelow ?? 0.5;
  const reasons = [];
  const add = (w, why) => { score += w; reasons.push(`${w >= 0 ? '+' : ''}${Math.round(w * 10) / 10} ${why}`); };
  let score = 0;

  // The talk button is the operator's hand on the device: always addressed.
  if (trigger === 'push_to_talk') {
    return { verdict: 'addressed', score: 10, reasons: ['explicit:push_to_talk'], nameUse: 'n/a', shape: null };
  }
  if (!text) return { verdict: 'not_addressed', score: -10, reasons: ['empty'], nameUse: 'absent', shape: null };

  const name = analyzeNameUse(text, names);
  const shape = utteranceShape(text, names);
  const since = Number.isFinite(input.msSinceSolomonSpoke) ? Number(input.msSinceSolomonSpoke) : null;
  const solomonAsked = typeof input.solomonLastSaid === 'string' && /\?\s*$/.test(input.solomonLastSaid.trim());
  const gaze = input.gaze === null || input.gaze === undefined ? null : clamp01(input.gaze);
  const focus = input.windowFocused === true ? true : input.windowFocused === false ? false : null;
  const owner = input.ownerMatch === true ? true : input.ownerMatch === false ? false : null;
  const sameSpeaker = input.speakerMatch === true ? true : input.speakerMatch === false ? false : null;
  const otherVoices = input.otherVoicesRecent === true;
  const onCall = input.onCall === true;
  // A camera that sees the operator looking away outranks a window that merely has focus.
  // A window in the BACKGROUND says nothing: a voice assistant is mostly talked to from
  // other apps, so only the camera can say "looking elsewhere".
  const attention = gaze !== null && gaze >= 0.5 ? 'gaze'
    : gaze !== null && gaze < 0.2 ? 'away'
    : focus === true ? 'focus' : 'unknown';

  // ── (b) the name ───────────────────────────────────────────────────────────
  // The wake spotter already heard the name CALLED. When the words agree it was not said ABOUT
  // him (no possessive, object or subject use), the grammar of where it landed ("Solomon the
  // websites you built…", "…, Solomon, …") is no reason to re-ask: live 2026-10-05 a wake-word turn
  // scored +0.5 name:ambiguous −0.5 shape:statement +0.5 window_focused and was put to "Did you mean
  // me?" — the operator had to yell. Talk about him and talk to someone else still cap below.
  const calledByWake = trigger === 'wake' && name.use === 'ambiguous';
  if (name.use === 'vocative') add(4, `name:vocative(${name.occurrences.map((o) => o.why).join('|')})`);
  else if (name.use === 'referential') add(-3.5, `name:about_him(${name.occurrences.map((o) => o.why).join('|')})`);
  else if (calledByWake) add(4, 'name:called_by_wake');
  else if (name.use === 'ambiguous') add(0.5, 'name:ambiguous');
  else if (trigger === 'wake') add(name.soundAlike ? -3 : -2, name.soundAlike ? 'wake:sound_alike_no_name' : 'wake:no_name_in_words');
  if (trigger === 'clap') add(1.5, 'explicit:clap_pair');

  // ── utterance shape ─────────────────────────────────────────────────────────
  if (shape.otherVocative) add(-3.5, `talks_to:${shape.otherVocative}`);
  if (shape.mentionsYouGuys) add(-3, 'talks_to:group');
  if (shape.physical) add(-1.5, 'physical_world_request');
  if (shape.callMarker) add(-2.5, 'call_language');
  if (shape.narrative || shape.pastTime && !shape.directive) add(-1.5, 'narrative');
  if (shape.backchannel && !(shape.bareAnswer && solomonAsked)) add(-2, 'backchannel');
  if (shape.selfTalk) add(-1, 'self_talk');
  if (shape.directive && !shape.mentionsYouGuys) add(1.5, shape.imperative ? 'shape:imperative' : 'shape:you_request');
  else if (shape.wantStatement) add(0.75, 'shape:request_statement');
  else if (shape.question) add(shape.whQuestion ? 1 : 0.5, 'shape:question');
  else if (!shape.wantStatement && !shape.bareAnswer && !shape.continuation && !shape.backchannel) add(-0.5, 'shape:statement');

  // ── (a) the exchange ────────────────────────────────────────────────────────
  const followUp = trigger === 'session' || trigger === 'barge_in';
  if (followUp) {
    if (since === null) add(-1, 'no_exchange');
    else if (since <= 6000) add(1.5, 'just_answered');
    else if (since <= 15000) add(1, 'recent_exchange');
    else if (since <= 45000) add(0, 'warm_exchange');
    else if (since <= 180000) add(-0.75, 'stale_exchange');
    else add(-1.5, 'cold_exchange');
    const recent = since !== null && since <= 15000;
    if (shape.continuation && recent) add(1.5, 'continues_exchange');
    else if (shape.continuation && since !== null && since <= 45000) add(0.75, 'continues_exchange_late');
    if (shape.bareAnswer && solomonAsked && recent) add(2, 'answers_his_question');
    else if (shape.bareAnswer && !shape.backchannel && recent) add(1, 'short_reply');
  }

  // ── (c) attention ───────────────────────────────────────────────────────────
  if (attention === 'gaze') add(gaze >= 0.75 ? 1.25 : 1, 'looking_at_window');
  else if (attention === 'focus') add(0.5, 'window_focused');
  else if (attention === 'away' && name.use !== 'vocative') add(-0.75, 'attention_elsewhere');

  // ── (d) who is speaking, who else is here ─────────────────────────────────
  const namedHim = name.use === 'vocative' || calledByWake;
  if (sameSpeaker === false && !namedHim) add(followUp ? -3 : -1.5, 'different_voice');
  else if (owner === false && !namedHim && sameSpeaker !== true) add(-1.5, 'not_owner_voice');
  if (owner === true) add(0.5, 'owner_voice');
  if (onCall && !namedHim) add(-1.5, 'on_a_call');
  if (otherVoices && !namedHim && followUp) add(-0.5, 'others_present');

  // ── hard limits (precision first) ──────────────────────────────────────────
  let verdict = score >= hi ? 'addressed' : score < lo ? 'not_addressed' : 'ask';
  // A follow-up with no name may never be ACTED on when it is clearly aimed at someone
  // else or a different voice said it — the best it can earn is a question.
  if (verdict === 'addressed' && !namedHim && (shape.otherVocative || shape.mentionsYouGuys || sameSpeaker === false || (onCall && !shape.continuation))) {
    verdict = 'ask'; reasons.push('cap:other_party_present');
  }
  // Talk ABOUT him is never acted on, however command-shaped the rest is.
  if (verdict === 'addressed' && name.use === 'referential') { verdict = 'ask'; reasons.push('cap:spoken_about'); }
  // A follow-up without the name is ACTED on only when something says it is still the
  // same person at the same screen: their voice (session speaker / owner) or the window.
  // Words alone cannot tell "read that out loud for me" to Solomon from the same words to
  // a person in the room — that is what the question is for.
  if (verdict === 'addressed' && followUp && !namedHim && sameSpeaker !== true && owner !== true && attention !== 'gaze' && attention !== 'focus') {
    verdict = 'ask'; reasons.push('cap:uncorroborated_follow_up');
  }
  // A wake with no name in the words acts only on the strongest corroboration.
  if (verdict === 'addressed' && trigger === 'wake' && name.use === 'absent' && attention !== 'gaze') { verdict = 'ask'; reasons.push('cap:false_wake_suspect'); }
  // Never pester about backchannel / laughter / call chatter: drop it.
  if (verdict === 'ask' && !namedHim && (shape.backchannel && !(shape.bareAnswer && solomonAsked) || shape.callMarker && onCall)) { verdict = 'not_addressed'; reasons.push('drop:chatter'); }
  return { verdict, score: Math.round(score * 100) / 100, reasons, nameUse: name.use, shape };
}

/** "yes / yeah I meant you / do it" in answer to "Did you mean me?" */
export function isAddressConfirmation(text) {
  const t = String(text || '').toLowerCase().replace(/[^a-z' ]/g, ' ').replace(/\s+/g, ' ').trim();
  return /^(?:(?:yes|yeah|yep|yup|sure|correct|right|affirmative|go ahead|do it|please|i did|i do|you|that was for you|i meant you|i was talking to you|talking to you|it was you|solomon|ok(?:ay)?)\s*)+$/.test(t);
}
/** "no / not you / never mind" in answer to "Did you mean me?" */
export function isAddressRejection(text) {
  const t = String(text || '').toLowerCase().replace(/[^a-z' ]/g, ' ').replace(/\s+/g, ' ').trim();
  return /^(?:(?:no|nope|nah|not you|wasn'?t (?:talking to )?you|i wasn'?t talking to you|never ?mind|ignore (?:that|it)|forget it|not for you|sorry|cancel)\s*)+$/.test(t);
}

/**
 * Optional local-model tiebreak for the `ask` band (qwen3:0.6b via Ollama by default).
 * Bounded by `budgetMs`; a timeout, error or unparseable answer returns { lean: null }.
 * It never sees audio or identity — only the words and a one-line context summary.
 */
export function createAddresseeTiebreak({ fetchImpl = globalThis.fetch, url = 'http://127.0.0.1:11434/api/chat', model = 'qwen3:0.6b', budgetMs = 250 } = {}) {
  return async function tiebreak({ text, context = {} }) {
    const started = Date.now();
    if (typeof fetchImpl !== 'function') return { lean: null, reason: 'no_fetch', latencyMs: 0 };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), budgetMs);
    const since = Number.isFinite(context.msSinceSolomonSpoke) ? `${Math.round(context.msSinceSolomonSpoke / 1000)}s ago` : 'not yet this session';
    const situation = [
      `Solomon last spoke ${since}.`,
      context.solomonLastSaid ? `Solomon said: "${String(context.solomonLastSaid).slice(0, 160)}"` : '',
      context.onCall ? 'The operator is on a phone call.' : '',
      context.otherVoicesRecent ? 'Other people are in the room.' : '',
    ].filter(Boolean).join(' ');
    try {
      const res = await fetchImpl(url, {
        method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model, think: false, stream: false, keep_alive: '10m', options: { num_predict: 2, temperature: 0 },
          messages: [
            { role: 'system', content: 'You decide if a spoken line was said TO the voice assistant Solomon. Reply with exactly one letter: A = said to Solomon, B = said to someone else or about Solomon.' },
            { role: 'user', content: `${situation}\nLine: "${String(text).slice(0, 300)}"` },
          ],
        }),
      });
      const body = await res.json();
      const out = String(body?.message?.content || '').trim().toUpperCase();
      const lean = out.startsWith('A') ? 'addressed' : out.startsWith('B') ? 'not_addressed' : null;
      return { lean, latencyMs: Date.now() - started };
    } catch (e) {
      return { lean: null, reason: e?.name === 'AbortError' ? 'over_budget' : 'error', latencyMs: Date.now() - started };
    } finally { clearTimeout(timer); }
  };
}

/**
 * Full decision: the deterministic core, plus the optional tiebreak in the `ask` band.
 * `allowTiebreakToAct` (default false) — the tiebreak may only quiet a question into a
 * silent drop; letting a 0.6B model turn an uncertain utterance into an ACTION is opt-in.
 */
export async function decideAddressee(input, { tiebreak = null, allowTiebreakToAct = false, allowTiebreakToDrop = true, now = () => Date.now() } = {}) {
  const t0 = now();
  const core = classifyAddressee(input);
  const decision = { ...core, source: 'rules', tiebreak: null, latencyMs: 0 };
  if (core.verdict === 'ask' && typeof tiebreak === 'function') {
    const tb = await tiebreak({ text: input.text, context: input });
    decision.tiebreak = tb;
    if (tb?.lean === 'not_addressed' && allowTiebreakToDrop) { decision.verdict = 'not_addressed'; decision.source = 'tiebreak'; decision.reasons = [...core.reasons, 'tiebreak:not_for_me']; }
    else if (tb?.lean === 'addressed' && allowTiebreakToAct) { decision.verdict = 'addressed'; decision.source = 'tiebreak'; decision.reasons = [...core.reasons, 'tiebreak:for_me']; }
  }
  decision.latencyMs = now() - t0;
  return decision;
}
