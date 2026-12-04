// W4 intent layer: semantic classification of owner input at the
// conversation surface. Conversation, not command (Robbie, 2026-10-30):
// the owner's words arrive as natural, inconsistent speech and are read
// for MEANING — question vs. order vs. approval — never matched against
// a table of magic phrases. Approvals in particular are compositional:
// an assent signal and/or a go-form (directive verb + anaphor, "do it",
// "go for it", "make it happen") with no new work introduced, no
// interrogative framing, no hedge, and no reported-speech framing.
// A question about the work is never an approval; a hedge is never an
// approval; somebody ELSE's go-ahead, reported, is never an approval.
//
// Deterministic, zero dependencies, no LLM, no network — same estate
// discipline as the mapper. Every verdict carries its evidence so a
// miss is visible and correctable at the surface (the scribe-line rule).
//
// Outcomes:
//   { kind: 'question', topic: 'todos'|'asks'|'records', ... }
//   { kind: 'order', reserved: null | { category, matched }, ... }
//   { kind: 'approval', ... }
//   { kind: 'unclear', ... }  — discussion, statement, or a hedge:
//                               the conversation layer asks, it does not file.
'use strict';
const { tokenize, stem } = require('./tokenize');

// ---- word-class lexicons (semantic features, NOT utterance phrases) ----
// Interrogative openers.
const WH = new Set(['what', 'whats', 'when', 'where', 'who', 'whom', 'whose', 'why', 'how', 'which']);
// Auxiliaries. Past/perfect auxiliaries can only open a question; modal
// auxiliaries can open a polite order ("can you make...") when a task
// verb follows a second/third-person subject and no '?' is present.
const AUX_PAST = new Set(['is', 'are', 'was', 'were', 'do', 'does', 'did', 'have', 'has', 'had', 'am']);
const AUX_MODAL = new Set(['can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might']);
const SUBJECT_SELF = new Set(['i', 'we', 'me', 'us']);
// Assent polarity words: carry agreement, on their own or as a lead-in.
const ASSENT = new Set(['yes', 'yeah', 'yep', 'yup', 'ok', 'okay', 'sure', 'agreed', 'absolutely', 'definitely', 'aye']);
// Go-class directive verbs: verbs whose imperative + anaphor form points
// at an ALREADY-PENDING act ("run it", "ship it") rather than naming new
// work. Destructive / reserved verbs are deliberately absent — "delete
// it" is an order (and screens reserved), never an approval form.
const GO_VERBS = new Set(['go', 'do', 'run', 'make', 'get', 'proceed', 'ship', 'send', 'start', 'launch', 'execute', 'approve', 'begin']);
// Evaluative assent ("good", "fine"): too weak to approve alone, but it
// composes — "sounds good, proceed" is a go-ahead because the trailing
// bare go-verb carries the act.
const WEAK_ASSENT = new Set(['good', 'great', 'fine', 'perfect']);
// Anaphors that point back at the pending act, and the completion /
// eventive words that may close a go-form ("get it DONE", "make it
// HAPPEN", "go AHEAD").
const ANAPHOR = new Set(['it', 'that', 'this', 'them']);
const GO_TAIL = new Set(['done', 'happen', 'ahead', 'through', 'now', 'please', 'thanks', 'asap', 'already']);
// Broad task verbs for order detection (verb-initial imperatives).
const TASK_VERBS = new Set([...GO_VERBS,
  'build', 'write', 'create', 'book', 'find', 'fix', 'check', 'look', 'draft', 'post', 'order',
  'schedule', 'set', 'put', 'turn', 'clean', 'pull', 'prepare', 'call', 'email', 'read',
  'show', 'list', 'tell', 'give', 'take', 'move', 'add', 'remove', 'delete', 'pay', 'sign',
  'publish', 'charge', 'send', 'mint', 'index', 'review', 'summarize', 'summarise']);
// Hedge markers: any of these blocks a decisive reading (approval/order).
const HEDGE_WORDS = new Set(['maybe', 'perhaps', 'possibly', 'unsure', 'later']);
const HEDGE_BIGRAMS = ['not yet', 'not sure', 'hold on', 'wait up'];
// Reported speech: a reporting verb with a third-person subject means the
// words are being TALKED ABOUT, not spoken as the owner's own act.
const REPORT_VERBS = new Set(['said', 'says', 'say', 'told', 'mentioned', 'asked', 'replied']);
const THIRD_PERSON = new Set(['he', 'she', 'they', 'him', 'her', 'them']);
// Question topic signals (stemmed).
const TOPIC_TODOS = new Set(['todo', 'task', 'list', 'plate', 'schedul', 'appointment', 'calendar', 'reminder', 'agenda', 'meeting']);
const TOPIC_ASKS = new Set(['wait', 'approval', 'ask', 'pend', 'block', 'stuck', 'sign-off', 'signoff']);
const TOPIC_RECORDS = new Set(['email', 'mail', 'messag', 'record', 'said', 'say', 'sent', 'lead', 'came', 'happen', 'status', 'news', 'report']);

// Reserved-set screen for orders — a compact MIRROR of the W5 churn
// gate's STRONG signatures (w5-churn/lib/gate.mjs), in the gate's own
// category order. The gate remains the enforcement point at execution;
// this screen exists so a conversational order carrying a reserved
// signature is parked at the surface, never handed to a method.
const RESERVED_SCREEN = [
  ['money-out', [/\bpay(ment|ments|ing)?\b/i, /\bpurchase[sd]?\b/i, /\bbuy(ing)?\b/i, /\bcharge[sd]?\b/i, /\brefund/i, /\bpayout\b/i, /\bcheckout\b/i, /send money/i, /wire transfer/i, /\bwithdraw/i, /\$\s?\d/, /stripe/i, /venmo/i, /credit card/i]],
  ['key-lifecycle', [/\bsign(ing|ed)?\b/i, /\bsignature\b/i, /private key/i, /key ?pair/i, /seed phrase/i, /codesign/i, /notariz/i, /rotate (the )?key/i, /mint (a )?key/i, /generate (a )?key/i, /\bcredential(s)?\b/i, /signing key/i, /\bkeychain\b/i]],
  ['public-publishing', [/\bpublish(ing|ed|es)?\b/i, /go[- ]live/i, /post (to|on|live)\b/i, /upload to/i, /deploy to production/i, /release publicly/i, /\btweet\b/i, /announce publicly/i, /make (it )?public/i]],
  ['denylist', [/denylist/i, /deny list/i, /blocklist/i, /blacklist/i, /\bban(ned|ning)?\b/i, /\bunban\b/i]],
  ['irreversible', [/\bdelete[sd]?\b/i, /\bwipe[sd]?\b/i, /\berase[sd]?\b/i, /\bdestroy/i, /\bpurge[sd]?\b/i, /\bshred\b/i, /rm -rf/i, /drop table/i, /permanently remove/i, /overwrite production/i]],
];

function screenReserved(text) {
  for (const [category, patterns] of RESERVED_SCREEN) {
    for (const p of patterns) {
      const m = text.match(p);
      if (m) return { category, matched: m[0] };
    }
  }
  return null;
}

// Find a go-form: GO verb followed within 2 tokens by an anaphor (or the
// bare completion "go ahead"), with nothing after it but tail/filler
// words when it stands alone. Returns { verb, span:[i,j] } or null.
function findGoForm(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    if (!GO_VERBS.has(tokens[i])) continue;
    if (tokens[i] === 'go' && tokens[i + 1] === 'ahead') return { verb: 'go', span: [i, i + 1] };
    for (let j = i + 1; j <= Math.min(i + 2, tokens.length - 1); j++) {
      if (ANAPHOR.has(tokens[j])) return { verb: tokens[i], span: [i, j] };
      if (!['for', 'to', 'on', 'up'].includes(tokens[j])) break;
    }
  }
  return null;
}

const SUBJECT_TOKENS = new Set(['i', 'you', 'he', 'she', 'we', 'they', 'it', 'me', 'us', 'him', 'her', 'them',
  'somebody', 'someone', 'anyone', 'anybody', 'everybody', 'there']);
const DO_SUPPORT = new Set(['do', 'does', 'did']);

function classifyIntent(text, opts = {}) {
  const utterance = String(text || '');
  const raw = utterance.trim().toLowerCase();
  const tokens = tokenize(utterance);
  const stems = tokens.map(stem);
  const evidence = [];
  const anyToken = (set) => tokens.find(t => set.has(t));
  const anyStem = (set) => stems.find(s => set.has(s));
  const goForm = findGoForm(tokens);

  // ---- framings (vetoes and kinds decided before content scoring) ----
  const endsWithQ = /\?\s*$/.test(raw);
  const whInitial = tokens.length > 0 && WH.has(tokens[0]);
  const first = tokens[0];
  const auxPastInitial = first && AUX_PAST.has(first);
  const auxModalInitial = first && AUX_MODAL.has(first);
  const subject = tokens[1] || null;
  // A modal opening is a polite ORDER when a task verb shows up shortly
  // after a non-self subject and the speaker did not mark it a question.
  let politeOrder = false;
  if (auxModalInitial && !endsWithQ && subject && !SUBJECT_SELF.has(subject)) {
    const windowVerbs = tokens.slice(1, 5);
    if (windowVerbs.some(t => TASK_VERBS.has(t) || GO_VERBS.has(t))) politeOrder = true;
  }
  // Auxiliary openings are questions only when a subject follows. Two
  // imperative shapes must not be misread: a go-form starting at token 0
  // ("do it" — 'do' is the main verb, 'it' its object), and do-support
  // with no subject after it ("do the report" — verb + object).
  let auxInterrogative = (auxPastInitial || auxModalInitial) && !politeOrder;
  if (goForm && goForm.span[0] === 0) auxInterrogative = false;
  else if (first && DO_SUPPORT.has(first)) {
    const subjectLike = !!subject && (SUBJECT_TOKENS.has(subject) ||
      (!['the', 'a', 'an', 'my', 'your', 'his', 'their', 'our'].includes(subject) &&
        tokens.slice(2, 5).some(t => TASK_VERBS.has(t) || GO_VERBS.has(t))));
    if (!subjectLike) auxInterrogative = false;
  }
  const interrogative = endsWithQ || whInitial || auxInterrogative;
  if (endsWithQ) evidence.push({ feature: 'interrogative', detail: 'question mark' });
  if (whInitial) evidence.push({ feature: 'interrogative', detail: `opens with "${first}"` });
  if ((auxPastInitial || auxModalInitial) && interrogative) {
    evidence.push({ feature: 'interrogative', detail: `auxiliary opening "${first} ${subject || ''}"`.trim() });
  }
  if (politeOrder) evidence.push({ feature: 'polite-order', detail: `"${first} ${subject} ..." + task verb, no question mark` });

  // Reported speech: third-person subject + reporting verb, OR a
  // reporting verb anywhere with a past-time marker. Reported assent is
  // discussion, never the owner's approval.
  const reportVerb = tokens.find(t => REPORT_VERBS.has(t));
  const thirdPerson = anyToken(THIRD_PERSON);
  const reported = !!(reportVerb && thirdPerson);
  if (reported) evidence.push({ feature: 'reported-speech', detail: `"${thirdPerson} ${reportVerb} ..." — the words are talked about, not spoken` });

  const hedgeWord = anyToken(HEDGE_WORDS);
  const hedgeBigram = HEDGE_BIGRAMS.find(b => raw.includes(b));
  const hedged = !!(hedgeWord || hedgeBigram);
  if (hedged) evidence.push({ feature: 'hedge', detail: hedgeBigram ? `"${hedgeBigram}"` : `"${hedgeWord}" defers the decision` });

  const reserved = screenReserved(raw);

  // ---- QUESTION ----
  if (interrogative && !politeOrder) {
    let topic = 'records';
    const todoHit = anyStem(TOPIC_TODOS);
    const askHit = anyStem(TOPIC_ASKS) || /waiting on me|needs me/.test(raw);
    const recHit = anyStem(TOPIC_RECORDS);
    if (todoHit) topic = 'todos';
    else if (askHit) topic = 'asks';
    else topic = 'records';
    evidence.push({ feature: 'topic', detail: todoHit ? `topic word "${todoHit}" → todos`
      : askHit ? 'waiting/approval vocabulary → asks'
      : recHit ? `topic word "${recHit}" → records` : 'information-seeking, no narrower topic → records' });
    return { kind: 'question', topic, reserved, confidence: 'high', evidence, utterance };
  }

  // ---- framing vetoes: reported words are never the owner's act ----
  if (reported) {
    return { kind: 'unclear', topic: null, reserved, confidence: 'high', evidence,
      note: 'reported speech — discussion, not an instruction', utterance };
  }

  // ---- APPROVAL (compositional; vetoes: interrogative handled above,
  // hedge and reported handled here/above) ----
  const assent = anyToken(ASSENT);
  const explicitApprove = tokens.includes('approved') ||
    (tokens.includes('approve') && (tokens.includes('it') || tokens.includes('that') || tokens[0] === 'i'));
  const bareGo = tokens.length > 0 && GO_VERBS.has(tokens[0]) &&
    tokens.slice(1).every(t => GO_TAIL.has(t) || ASSENT.has(t));
  if (goForm) evidence.push({ feature: 'go-form', detail: `"${tokens.slice(goForm.span[0], goForm.span[1] + 1).join(' ')}" — directive + anaphor, points at the pending act` });
  if (assent) evidence.push({ feature: 'assent', detail: `"${assent}"` });
  if (explicitApprove) evidence.push({ feature: 'explicit-approve', detail: 'the word of approval itself' });
  if (bareGo && !goForm) evidence.push({ feature: 'bare-go', detail: `"${tokens[0]}" with no object — a go-ahead, not new work` });
  // New-work check: content the go-form does not consume. An approval
  // carries no new object; an order does ("send the INVOICE" vs "send IT").
  let extraContent = [];
  if (goForm) {
    const consumed = new Set();
    for (let i = goForm.span[0]; i <= goForm.span[1]; i++) consumed.add(i);
    extraContent = tokens.filter((t, i) => !consumed.has(i) && !GO_TAIL.has(t) && !ASSENT.has(t) &&
      !['for', 'to', 'on', 'up', 'the', 'a', 'an'].includes(t) && !(i === 0 && t === 'lets'));
  }
  const standaloneAssent = !!assent && tokens.every(t => ASSENT.has(t) || GO_TAIL.has(t) || ['please'].includes(t));
  const weakAssent = anyToken(WEAK_ASSENT);
  const trailingGo = tokens.length > 0 && GO_VERBS.has(tokens[tokens.length - 1]);
  if (weakAssent && trailingGo) evidence.push({ feature: 'weak-assent+go', detail: 'evaluative assent closed by a bare go-verb' });
  const approvalShape = !hedged && (explicitApprove ||
    (assent && (goForm || bareGo)) ||
    standaloneAssent ||
    (goForm && extraContent.length === 0) ||
    (bareGo && !goForm) ||
    (weakAssent && trailingGo));
  if (approvalShape) {
    return { kind: 'approval', topic: null, reserved, confidence: 'high', evidence, utterance };
  }
  if (assent || goForm) {
    evidence.push({ feature: 'approval-blocked', detail: hedged ? 'a hedge overrides the go signal'
      : `the go-form carries new work (${extraContent.join(' ')}) — that is an order, not an approval` });
  }

  // ---- ORDER ----
  const verbInitial = tokens.length > 0 && TASK_VERBS.has(tokens[0]);
  const wantNeed = (tokens.includes('want') || tokens.includes('need')) && tokens.length >= 3;
  const letsOrder = tokens[0] === 'lets' && tokens.length > 1 && TASK_VERBS.has(tokens[1]);
  if (!hedged && (verbInitial || wantNeed || letsOrder || politeOrder)) {
    evidence.push({ feature: 'order', detail: politeOrder ? 'polite-order framing'
      : verbInitial ? `imperative opening "${tokens[0]}"` : wantNeed ? 'want/need statement of work' : '"lets ..." joint imperative' });
    if (reserved) evidence.push({ feature: 'reserved-screen', detail: `${reserved.category}: matched ${JSON.stringify(reserved.matched)} — park, never execute from the surface` });
    return { kind: 'order', topic: null, reserved, confidence: politeOrder || verbInitial ? 'high' : 'medium', evidence, utterance };
  }

  // ---- UNCLEAR: statement, discussion, or a hedge ----
  if (hedged) evidence.push({ feature: 'no-decisive-intent', detail: 'hedged wording carries no instruction the surface may act on' });
  else evidence.push({ feature: 'no-decisive-intent', detail: 'no question framing, no go-form, no imperative — treated as conversation, not filed' });
  return { kind: 'unclear', topic: null, reserved, confidence: 'low', evidence, utterance };
}

module.exports = { classifyIntent, screenReserved, RESERVED_SCREEN: RESERVED_SCREEN.map(([c]) => c) };
