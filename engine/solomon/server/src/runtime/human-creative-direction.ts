import type { HumanCreativeDirection } from './media-direction-control.js';

export type HumanCreativeField='purposeAudience'|'meaningStory'|'visualTaste'|'mustHave'|'mustAvoid'|'successTest';
export type HumanCreativeAnswers=Partial<Record<HumanCreativeField,string>>;

const ORDER:HumanCreativeField[]=['purposeAudience','meaningStory','visualTaste','mustHave','mustAvoid','successTest'];

function clean(value:unknown):string{return String(value ?? '').trim().replace(/\s+/g,' ').slice(0,4000);}


// ── DERIVING WHAT THE OPERATOR ALREADY SAID ──────────────────────────────────────
//
// The six questions are the brief, and human taste stays the authority. What was wrong
// is that this module took the operator's own request as `subject` and never read it —
// so "render me an Unreal-Engine-grade supercar using Blender and texture packs, for a
// hero banner" answered ZERO of the six and the operator was interrogated for direction
// they had just given. In a one-shot voice turn or a tandem that reads as a dead engine:
// planCreativeDesign returns kind:'NEEDS' and nothing is ever produced (observed
// 2026-09-22 — the supercar and the poster both produced nothing).
//
// So: read the request first, ask only about what is genuinely still missing.
//
// The hard rule is LITERAL EVIDENCE ONLY. A field is filled only when the operator's own
// words support it, and the filled value QUOTES those words back rather than paraphrasing
// or embellishing them. Nothing is inferred, guessed, or supplied by a model — that is the
// difference between reading the brief and writing it for them, and writing it for them is
// exactly the generic slop the six questions exist to prevent. A field with no evidence
// stays missing and is still asked.

const STYLE_WORDS = /\b(?:unreal[- ]engine(?:[- ]grade)?|photo-?real(?:istic)?|cinematic|film-?ic|black[- ]and[- ]white|monochrome|grayscale|minimal(?:ist)?|premium|luxur(?:y|ious)|professional|editorial|magazine|retro|vintage|modern|clean|bold|playful|elegant|dark|moody|bright|airy|neon|cyberpunk|brutalist|hand-?drawn|watercolou?r|sketch(?:y)?|isometric|flat|3-?d|low-?poly|high-?fidelity|hi-?fi|realistic)\b/gi;

const ARTIFACT_WORDS = /\b(?:poster|flyer|website|web ?site|landing page|hero banner|banner|logo|brochure|menu|advert(?:isement)?|ad|deck|slide ?deck|presentation|reel|thumbnail|business card|billboard|mockup|render|video|animation|icon|wallpaper|infographic)\b/i;

const AVOID_CLAUSE = /\b(?:no|without|avoid|don'?t(?: use| include)?|do not(?: use| include)?|never)\s+([a-z0-9][^.,;!?]{2,80})/gi;

const MUSTHAVE_CLAUSE = /\b(?:using|use|with|include|including|featuring|feature|in tandem with|based (?:up)?on|from)\s+([a-z0-9][^.,;!?]{2,80})/gi;

const MEANING_CLAUSE = /\b(?:that says|which says|celebrat(?:ing|e)|announc(?:ing|e)|promot(?:ing|e)|launch(?:ing)?|honou?r(?:ing)?|commemorat(?:ing|e)|show(?:ing|case[sd]?)?|tell(?:ing)? the story of)\s+([a-z0-9][^.,;!?]{2,90})/i;

const SUCCESS_CLAUSE = /\b(?:so that|so they|in order to|good enough to|finished when|done when)\s+([a-z0-9][^.,;!?]{2,90})/i;

const AUDIENCE_CLAUSE = /\bfor\s+((?:my |our |the )?[a-z0-9][^.,;!?]{2,60})/i;

/** Collect up to `limit` distinct matches of a global regex, preserving the operator's spelling. */
function gather(text: string, re: RegExp, limit = 4): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  re.lastIndex = 0;
  for (let m = re.exec(text); m && out.length < limit; m = re.exec(text)) {
    const raw = clean(m[1] ?? m[0]);
    const key = raw.toLowerCase();
    if (!raw || seen.has(key)) continue;
    seen.add(key);
    out.push(raw);
  }
  return out;
}

/** Quote the operator's own words back, so a derived answer can never read as Solomon's invention. */
function quoted(parts: string[]): string {
  return parts.map((part) => `"${part}"`).join(', ');
}

export interface DerivedCreativeAnswers {
  answers: HumanCreativeAnswers;
  /** Which fields were filled from the request rather than answered directly. */
  derived: HumanCreativeField[];
}

/**
 * Read the operator's request and fill only the brief fields their own words support.
 * Evidence-only: every value quotes the request. Unsupported fields are left missing.
 */
export function deriveHumanCreativeAnswers(subject: string, kind = 'media'): DerivedCreativeAnswers {
  const text = clean(subject);
  const answers: HumanCreativeAnswers = {};
  if (text.length < 3) return { answers, derived: [] };

  const styles = gather(text, STYLE_WORDS);
  if (styles.length) answers.visualTaste = `From your request, the look should be ${quoted(styles)}.`;

  const artifact = ARTIFACT_WORDS.exec(text)?.[0];
  const audience = AUDIENCE_CLAUSE.exec(text)?.[1];
  if (artifact || audience) {
    const piece = artifact ? `a ${artifact}` : `this ${clean(kind) || 'piece'}`;
    answers.purposeAudience = audience
      ? `From your request: ${piece} for ${quoted([clean(audience)])}.`
      : `From your request: ${piece}.`;
  }

  const musts = gather(text, MUSTHAVE_CLAUSE, 3);
  if (musts.length) answers.mustHave = `From your request, these are non-negotiable: ${quoted(musts)}.`;

  const avoids = gather(text, AVOID_CLAUSE, 3);
  if (avoids.length) answers.mustAvoid = `From your request, avoid ${quoted(avoids)}.`;

  const meaning = MEANING_CLAUSE.exec(text)?.[1];
  if (meaning) answers.meaningStory = `From your request, it should communicate ${quoted([clean(meaning)])}.`;

  const success = SUCCESS_CLAUSE.exec(text)?.[1];
  if (success) answers.successTest = `From your request, it is finished when ${quoted([clean(success)])}.`;

  return { answers, derived: ORDER.filter((field) => clean(answers[field]) !== '') };
}

export function nextHumanCreativeQuestion(input:{kind?:string;subject?:string;answers?:HumanCreativeAnswers;derive?:boolean}) {
  // Answers the operator gave DIRECTLY always win; derivation only fills what is still blank,
  // and only where their request literally supports it. `derive:false` restores the old
  // ask-everything behaviour for callers that want a cold brief.
  const given=input.answers ?? {};
  const fromRequest=input.derive===false ? {} : deriveHumanCreativeAnswers(input.subject ?? '', input.kind).answers;
  const answers:HumanCreativeAnswers={...fromRequest,...Object.fromEntries(ORDER.filter((f)=>clean(given[f])).map((f)=>[f,given[f]]))};
  const derivedFields=ORDER.filter((field)=>clean(answers[field]) && !clean(given[field]));
  // The subject is the operator's request; drop its leading command verb so the question reads
  // "Who will use a phone stand I can 3D print" rather than "Who will use design a phone stand …".
  const subject=clean(input.subject).replace(/^(?:(?:hey\s+)?solomon[,\s]+)?(?:please\s+)?(?:can\s+you\s+)?(?:design|make|build|create|generate|fabricate|model|draw|render|prototype|invent|produce)\s+(?:me\s+|us\s+)?/i,'').trim() || 'this piece';
  const kind=clean(input.kind) || 'media';
  const fabrication=/\b(?:fabrication|cad|part|product|device|machine|mechanical|prototype|digital twin)\b/i.test(kind);
  const mediaQuestions:Record<HumanCreativeField,string>={
    purposeAudience:`Who is ${subject} for, what should they understand or do, and where will the ${kind} be seen?`,
    meaningStory:`What is the specific moment, story, or idea this should communicate? Give me the context a generic model would miss.`,
    visualTaste:`Describe the visual taste in your own words. What should it feel like, and what real references or contrasts capture that taste?`,
    mustHave:`Which details are non-negotiable—subjects, materials, environment, wording, camera behavior, or continuity?`,
    mustAvoid:`What would make the result feel generic, wrong, dishonest, or off-brand?`,
    successTest:`What would make you call the result finished and exceptional? Name the visible tests Solomon should use.`,
  };
  const fabricationQuestions:Record<HumanCreativeField,string>={
    purposeAudience:`Who will use ${subject}, what must it accomplish, and in what real operating environment?`,
    meaningStory:`Describe the operating scenario and the ingenious principle you want the concept to explore. What context would an ordinary CAD model miss?`,
    visualTaste:`Describe the intended form, ergonomics, material character, and visual language in your own words.`,
    mustHave:`Which interfaces, dimensions, loads, tolerances, materials, motions, and compatibility requirements are non-negotiable?`,
    mustAvoid:`Which hazards, failure modes, manufacturing problems, or unwanted compromises must the Digital Twin test against?`,
    successTest:`What measurable Digital Twin tests and thresholds would prove this concept deserves a physical prototype?`,
  };
  const questions=fabrication ? fabricationQuestions : mediaQuestions;
  const missing=ORDER.find((field)=>!clean(answers[field]));
  if(!missing) return {ready:true,question:null,field:null,answered:ORDER.length,remaining:0,derivedFields,answers,principle:'HUMAN_TASTE_IS_AUTHORITY'};
  return {ready:false,question:questions[missing],field:missing,answered:ORDER.filter((field)=>clean(answers[field])).length,remaining:ORDER.filter((field)=>!clean(answers[field])).length,derivedFields,answers,principle:'HUMAN_TASTE_IS_AUTHORITY'};
}

export function compileHumanCreativeDirection(answers:HumanCreativeAnswers, domain:'media'|'fabrication'='media'):HumanCreativeDirection {
  const missing=ORDER.filter((field)=>!clean(answers[field]));
  if(missing.length) throw new Error(`HUMAN_CREATIVE_DIRECTION_INCOMPLETE:${missing.join(',')}`);
  return {source:'OPERATOR_RESPONSES',domain,purposeAudience:clean(answers.purposeAudience),meaningStory:clean(answers.meaningStory),visualTaste:clean(answers.visualTaste),mustHave:clean(answers.mustHave),mustAvoid:clean(answers.mustAvoid),successTest:clean(answers.successTest),complete:true,answeredAt:new Date().toISOString()};
}

export function humanCreativeDirectionBrief(direction:HumanCreativeDirection):string {
  return [`Purpose and audience: ${direction.purposeAudience}`,`Meaning and story: ${direction.meaningStory}`,`Visual taste: ${direction.visualTaste}`,`Non-negotiable details: ${direction.mustHave}`,`Avoid: ${direction.mustAvoid}`,`Success test: ${direction.successTest}`].join('\n');
}
