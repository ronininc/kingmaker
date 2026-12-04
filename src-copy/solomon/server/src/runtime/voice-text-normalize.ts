// Initialisms people naturally SAY as letters — these are KEPT spelled, because a TTS
// engine reads them correctly and a human says them the same way ("A-P-I", "U-R-L"). Every
// OTHER all-caps run is treated as a word below, so the engine stops spelling out emphasis
// caps (NEVER) and word-acronyms (NASA) letter-by-letter, which breaks colloquial speech.
// NOTE: this Set is mirrored verbatim in desktop/packaged-speech-runners.mjs — keep them in
// sync (the packaged Kokoro/renderer path uses that copy; this one covers server/mesh TTS).
export const SPEAK_AS_LETTERS = new Set<string>([
  'API', 'URL', 'URI', 'HTTP', 'HTTPS', 'SQL', 'JSON', 'XML', 'HTML', 'CSS', 'DNS', 'TCP', 'IP',
  'SSL', 'TLS', 'CPU', 'GPU', 'RAM', 'ROM', 'SSD', 'USB', 'SDK', 'CLI', 'UI', 'UX', 'OS', 'IDE',
  'PDF', 'CSV', 'ID', 'FAQ', 'CRM', 'KPI', 'ROI', 'SEO', 'LLC', 'CEO', 'CTO', 'CFO', 'COO',
  'USA', 'US', 'UK', 'EU', 'UN', 'FBI', 'CIA', 'IRS', 'SSN', 'VPN', 'GPS', 'PIN', 'ATM', 'AI',
  'ML', 'AR', 'VR', 'AWS', 'GCP', 'RFC', 'DOI', 'ISBN', 'VIN', 'SKU', 'B2B', 'B2C', 'HR', 'PR',
  'QA', 'OK', 'TSS', 'GDP', 'FAQ', 'NDA', 'POS', 'ACH', 'EIN',
  // Sports/media initialisms people say AS LETTERS (not as words) — keep them spelled so they are not
  // title-cased to "Mma"/"Pfl" and mangled by the voice. Word-acronyms (NASA, FIFA) deliberately stay off.
  'MMA', 'UFC', 'PFL', 'NFL', 'NBA', 'MLB', 'NHL', 'MLS', 'WWE', 'PGA', 'ESPN',
]);

// Stop letter-by-letter spelling of acronyms. Keeps genuine letter-initialisms (SPEAK_AS_LETTERS)
// spelled; turns every other all-caps run into a spoken word (NEVER→Never, NASA→Nasa). Also
// separates a caps run glued to digits so it reads cleanly (RFC9110→"RFC 9110"). Pronunciation
// only — the displayed/audited text is untouched.
export function speakAcronymsNaturally(value: unknown): string {
  return String(value ?? '')
    .replace(/\b([A-Z]{2,})(\d)/g, '$1 $2')
    .replace(/\b([A-Z]{2,})\b/g, (_m, word: string) => (SPEAK_AS_LETTERS.has(word) ? word : word.charAt(0) + word.slice(1).toLowerCase()));
}

// Say dates, money, and symbols the way a person would, so the voice does not read
// "2026-08-15" as "two thousand twenty six dash zero eight dash fifteen" or "$500 million"
// as "500 dollars million". Pure string ops. MIRRORED verbatim (including the magnitude-aware
// currency rule) in desktop/packaged-speech-runners.mjs — keep the two copies in sync.
export function speakDatesAndNumbers(value: unknown): string {
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const ord = (n: number): string => { const s = ['th', 'st', 'nd', 'rd']; const v = n % 100; return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`; };
  return String(value ?? '')
    // ISO date 2026-08-15 -> August 15th, 2026
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m, y, mo, d) => {
      const mi = parseInt(mo, 10) - 1; const day = parseInt(d, 10);
      return MONTHS[mi] && day >= 1 && day <= 31 ? `${MONTHS[mi]} ${ord(day)}, ${y}` : m;
    })
    // US slash date 8/15/2026 or 08/15/26 -> August 15th, 2026 (only when it is a real date)
    .replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/g, (m, mo, d, y) => {
      const mi = parseInt(mo, 10) - 1; const day = parseInt(d, 10);
      const year = y.length === 2 ? `20${y}` : y;
      return MONTHS[mi] && day >= 1 && day <= 31 ? `${MONTHS[mi]} ${ord(day)}, ${year}` : m;
    })
    // Currency, magnitude-aware: "$500 million" -> "500 million dollars"; plain "$500" -> "500 dollars".
    .replace(/\$\s?(\d[\d,]*(?:\.\d+)?)(?:\s?(trillion|billion|bn|million|thousand|k|m|b|t))?\b/gi, (m, n, mag) => {
      const MAG: Record<string, string> = { k: 'thousand', m: 'million', b: 'billion', bn: 'billion', t: 'trillion', thousand: 'thousand', million: 'million', billion: 'billion', trillion: 'trillion' };
      const scale = mag ? (MAG[mag.toLowerCase()] || '') : '';
      return scale ? `${n} ${scale} dollars` : `${n} dollars`;
    })
    .replace(/(\d)\s?%/g, '$1 percent')
    .replace(/\s&\s/g, ' and ');
}

// Canonical server-side spoken-text normalization — the same transform the web
// narrator and packaged Kokoro feed apply, so EVERY synthesis path (local or mesh)
// speaks clean clauses instead of stumbling on markdown/newlines. Words are
// identical; only typography that isn't meant to be heard is removed, and acronym
// letter-spelling is repaired so speech stays colloquial.
export function normalizeSpokenText(value: unknown): string {
  const cleaned = String(value ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1').replace(/_([^_]+)_/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'the link')
    .replace(/\s*\n{2,}\s*/g, '. ')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\.{3,}/g, '… ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([.!?])\s*\1+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return speakAcronymsNaturally(speakDatesAndNumbers(cleaned));
}

// Robotic lead-ins that bury the answer behind preamble. Solomon should get to the
// point — say the operational thing the operator needs, not narrator throat-clearing.
const ROBOTIC_LEADINS: RegExp[] = [
  /^(?:i(?:'m| am) (?:happy|glad|pleased) to (?:report|say|inform you|tell you) that )/i,
  /^(?:i(?:'d| would) (?:like|want) to (?:inform|let) you(?: know)? that )/i,
  /^(?:i (?:want|wanted) to let you know that )/i,
  /^(?:just (?:so you know|to let you know),? )/i,
  /^(?:please (?:note|be advised) that )/i,
  /^(?:it(?:'s| is) (?:important|worth) (?:to note|noting|to understand|to mention|mentioning) that )/i,
  /^(?:it should be noted that )/i,
  /^(?:as you (?:can see|may know|might know),? )/i,
  /^(?:based on the (?:information|data)(?: available| provided| i have| i found)?,? )/i,
  /^(?:according to the (?:information|data),? )/i,
  /^(?:here(?:'s| is) what i (?:found|see):?\s*)/i,
  /^(?:to answer your question,? )/i,
  /^(?:in response to your (?:question|request),? )/i,
  /^(?:the answer to your question is(?: that)?,? )/i,
  /^(?:what i can tell you is(?: that)?,? )/i,
  /^(?:(?:to (?:be clear|summarize)|in summary|long story short),? )/i,
  /^(?:i(?:'ll| will) go ahead and )/i,
];

// Spoken-conciseness pass — UNLIKE normalizeSpokenText this may change WORDS. It strips
// robotic lead-ins and a few filler phrases so speech leads with the answer and sounds
// human, not scripted. Conservative and fail-safe: if it would empty the text, the
// original is returned unchanged. Applies to the SPOKEN rendering only; the governed
// record/displayed text is untouched.
export function tightenForSpeech(value: unknown): string {
  const original = String(value ?? '').trim();
  if (!original) return '';
  let text = original;
  for (let i = 0; i < 3; i += 1) {
    const before = text;
    for (const re of ROBOTIC_LEADINS) text = text.replace(re, '').trimStart();
    if (text === before) break;
  }
  text = text
    .replace(/\bin order to\b/gi, 'to')
    .replace(/\b(?:basically|essentially|at the end of the day|to be honest|for what it(?:'s| i)s worth)\b,?\s*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!text) return original;
  if (text !== original && /^[a-z]/.test(text)) text = text.charAt(0).toUpperCase() + text.slice(1);
  return text;
}

// NOTE (terse answer contract, 2026-09-02): a STANDARD answer's spoken text now arrives from the
// route as answerContract.spokenLine (server/src/intelligence/answer-contract.ts) — one deterministic
// sentence + "N% confident." — and data.spokenResponse equals it. The helpers below still run on
// that line downstream (server/mesh TTS here; the packaged Kokoro path through the mirrored copies in
// desktop/packaged-speech-runners.mjs, fed by desktop/packaged-speech-live-runners.mjs). They are
// word-preserving on the contract line; the purifier's refusal/meta patterns do not match it.

// ── SPOKEN-ANSWER PURIFIER ────────────────────────────────────────────────────
// Operator rule: SPEAK ONLY THE ANSWER. Solomon's answer text is laced with process /
// coverage / attribution / audit meta (search counts, "Source coverage is…", "Sources used:",
// "Local operating framework…", reasoning-scaffold "standing" paragraphs). ALL of that belongs in
// the evidence box (visual), never voiced. This strips meta from the SPOKEN rendering ONLY — the
// displayed answer + answerEvidence are emitted separately and stay intact. Fail-safe like
// tightenForSpeech: if purification would empty a real answer, the original is returned. Pattern set
// mapped exhaustively across source-attribution / informational-engine / grounded-answer /
// reasoning-scaffold / the packaged voice assembly. MIRRORED in desktop/packaged-speech-runners.mjs.

const SPOKEN_REFUSAL = "I don't have a grounded answer for that yet.";

// Whole-answer retrieval/status failure shapes → speak one clean refusal, not the process detail.
const WHOLE_ANSWER_REFUSAL: RegExp[] = [
  /^\s*Searched and found \d+ candidate page/i,
  /^\s*No search provider returned results/i,
  /^\s*INTERNET_UNAVAILABLE:/i,
  /^\s*Runtime mode:\s*LOCAL_ONLY\b/i,
  /^\s*I have nothing to go on\b/i,
  /^\s*I don'?t have a grounded answer to that\b/i,
];

// Appended meta blocks: strip from the marker to end-of-string (keeps the answer ABOVE the marker).
const STRIP_TO_END: RegExp[] = [
  /\n*\s*Local operating framework\s*\((?:not live proof|separate from the live findings)\):[\s\S]*$/i,
  /\n*\s*Sources used:[\s\S]*$/i,
  /\n*\s*Sources:\s*\n[\s\S]*$/i,
  /\n*\s*Release Boundary\b[\s\S]*$/i,
  /\n*\s*Retrieved Content Summary\b[\s\S]*$/i,
  /\n*\s*Validation Details\b[\s\S]*$/i,
];

// Whole meta sentences to DROP (matched against each sentence/line). Focused on search / coverage /
// attribution / source-quality meta — NOT governance/safety notices, which stay audible.
const DROP_SENTENCE: RegExp[] = [
  /\bSource coverage is (?:high|medium|low)\b/i,
  /^\s*Main uncertainty:/i,
  /\b(?:I|Solomon) found \d+ usable references?\b/i,
  /\b(?:I|Solomon) validated \d+ sources?\b/i,
  /\bThe practical next move is to inspect Source\b/i,
  /\bCoverage is bounded to the \d+ accepted sources\b/i,
  /\bOnly \d+ accepted sources? survived validation\b/i,
  /\bI would treat this as a current snapshot\b/i,
  /\bThe source set is narrow, so the conclusion stays\b/i,
  /^\s*No external sources used\.?\s*$/i,
  /^\s*Runtime mode:/i,
  /\b\d+ sources? met validation criteria\b/i,
  /^\s*LIMITED EVIDENCE\b/i,
  /^\s*Not used: \d+ page/i,
  /\bpublisher article bodies were not read\b/i,
  /\bnothing here is corroborated\b/i,
  /\bthat count describes my search, not the state of the evidence\b/i,
  /\bwritten in marketing language\b/i,
  /\bsearched specifically for evidence against this\b/i,
  /\bcandidate pages? discovered\b/i,
  /\bset aside \d+ weaker candidates?\b/i,
];

// Meta lead-in prefixes that INTRODUCE a real finding — strip the prefix, keep the finding.
const STRIP_PREFIX: RegExp[] = [
  /^\s*(?:Here'?s )?[Tt]he short version:\s*/i,
  /^\s*The most relevant accepted evidence indicates:\s*/i,
  /^\s*The supporting signal I would keep next to it is:\s*/i,
  /^\s*A second useful signal is:\s*/i,
  /^\s*Current indexed headline:\s*/i,
];

// Standalone report-structure section headers — drop the whole line.
const SECTION_HEADERS = new Set<string>([
  'executive summary', 'narrated summary', 'key developments', 'source coverage', 'evidence summary',
  'recommended next action', 'validation details', 'release boundary', 'retrieved content summary',
  'what the sources said', 'sources that disagree on a number', 'what would change this',
  'still unknown', 'what would settle it',
]);

// The voice layer (answerWithSpokenSources) appends a natural attribution as a single trailing
// line: "Sources used: <name> from <host>; <name2> from <host2>." SPEAK the source NAMES so Solomon
// says how it got the answer, but DROP the robotic parts — the "Sources used:" label, the
// "from <host>" domain read-aloud, and the semicolon list — rendering one short spoken clause.
// Matches ONLY the inline form (a space/tab after the colon); the multi-line raw dump
// ("Sources used:\n- …") has a newline after the colon, fails this, and is deleted by STRIP_TO_END.
const SPOKEN_SOURCES_TAIL = /\s*\n*\s*Sources used:[ \t]+([^\n]+?)\s*$/i;
const SPOKEN_SOURCE_LEAD = "That's from"; // single tunable lead phrase for the spoken attribution

// A bare hostname/URL — never voice these (e.g. an untitled page yields "statista.com").
const BARE_DOMAIN = /^(?:https?:\/\/)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i;
function naturalSourceClause(rawList: string): string {
  const names = String(rawList)
    .split(';')
    .map((item) => item.replace(/[.;,\s]+$/, '').replace(/\s+from\s+\S+$/i, '').trim())
    .filter(Boolean)
    .filter((name) => !BARE_DOMAIN.test(name)); // never speak a raw domain/URL as a "source name"
  if (names.length === 0) return '';
  const joined = names.length === 1
    ? names[0]
    : names.length === 2
      ? `${names[0]} and ${names[1]}`
      : `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
  return `${SPOKEN_SOURCE_LEAD} ${joined}.`;
}

/**
 * Strip process/coverage/attribution meta from a SPOKEN answer so Solomon voices only the finding.
 * Never empties a real answer (returns the original as a last resort); whole-answer refusal shapes
 * collapse to one clean spoken refusal. The displayed/evidence text is NOT passed through this.
 */
export function purifySpokenText(value: unknown): string {
  const original = String(value ?? '').trim();
  if (!original) return '';
  if (WHOLE_ANSWER_REFUSAL.some((re) => re.test(original))) return SPOKEN_REFUSAL;

  let text = original;
  // Preserve the natural spoken source attribution BEFORE the meta-strip deletes it.
  text = text.replace(SPOKEN_SOURCES_TAIL, (_m, list: string) => {
    const clause = naturalSourceClause(list);
    return clause ? ` ${clause}` : '';
  });
  for (const re of STRIP_TO_END) text = text.replace(re, '');
  // Casual-advisory self-description preamble spans two sentences — strip before splitting.
  text = text.replace(/This is a personal [^.]*\.\s*I am (?:built for|optimized for) institutional decision accountability, but[^:]*:\s*/i, '');
  text = text.replace(/\s*\[\d+\]/g, '');                    // inline [n] citation markers
  text = text.replace(/\(Recalled —[^)]*\)/gi, '')           // recall/provenance parentheticals
    .replace(/\s*\(\d+ discarded as being about other subjects\)/gi, '');

  const segments = text.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const kept: string[] = [];
  for (const seg of segments) {
    if (SECTION_HEADERS.has(seg.toLowerCase().replace(/[:.]+$/, '').trim())) continue;
    if (DROP_SENTENCE.some((re) => re.test(seg))) continue;
    let s = seg;
    for (const re of STRIP_PREFIX) s = s.replace(re, '');
    s = s.trim();
    if (s) kept.push(s);
  }
  const purified = kept.join(' ').replace(/\s{2,}/g, ' ').trim();
  return purified || original; // fail-safe: never speak nothing when the input had content
}

// Cap SPOKEN length to the first `maxSentences` — a terse personality says the headline
// and stops. Truncation is HONEST: it points to the console rather than silently dropping
// the rest (the full text is still displayed/available). maxSentences<=0 means no cap.
export function capSpeechToSentences(value: unknown, maxSentences: number): string {
  const text = String(value ?? '').trim();
  if (!text || !Number.isFinite(maxSentences) || maxSentences <= 0) return text;
  const parts = text.split(/(?<=[.!?…])\s+/).map((s) => s.trim()).filter((s) => s.length > 0);
  if (parts.length <= maxSentences) return text;
  return `${parts.slice(0, maxSentences).join(' ')} There's more in the console.`;
}
