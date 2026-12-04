// ── CRM ENGINES — Solomon driving the Ronin CRM's engine floor over /mcp/solomon ──────────────────────
//
// The CRM is Solomon's control plane: it already runs the engines (autopilot, acquisitions/wholesaling,
// partner program, the venture factory, the skill library, outreach campaigns, Kingmaker control signals).
// Solomon's job is to DRIVE them in plain language under governance — never to re-implement them:
//
//   READS  answer directly from the CRM (ventures, acquisitions, deals, partners, skills, stack
//          recommendations, campaigns, control signals).
//   WRITES are proposed with exactly what will happen, and run only on "go ahead", with a ledger
//          receipt either way (route-dispatch's governed Ronin write).
//
// This module is pure: it parses an utterance into an engine command and formats CRM results into
// speech. Resolution (address → deal id, campaign name → id, contact → meeting) and execution live in
// route-dispatch, which owns the governed write path.

import { isRevenueOperatorRequest } from './revenue-operator.js';
import { explicitWorkRequest } from './explicit-work-request.js';
import { parseOutreachCommand, type OutreachCommand } from './outreach-voice.js';
import type { RoninSiteRef, RoninSiteScan } from './ronin-crm-mcp.js';
import { isCouncilApprove, isCouncilStop, parseDailyTodos } from './muse-council.js';

export type CrmEngineCommand =
  // reads
  | { kind: 'ventures' }
  | { kind: 'acquisitions' }
  | { kind: 'find-deals'; q: string | null }
  // comps ARV: computes + stores a PROPOSAL (never the underwriting ARV), so it answers like a read
  | { kind: 'estimate-arv'; q: string | null }
  | { kind: 'partners' }
  | { kind: 'skills'; q: string | null }
  | { kind: 'skill'; slug: string }
  | { kind: 'recommend-stack'; goal: string }
  | { kind: 'campaigns' }
  | { kind: 'control-signals' }
  // the CRM's site engines (crawl + exposure + need); domain null = the CRM's own site when `own`, else ask
  | { kind: 'scan-site'; domain: string | null; own: boolean }
  // a compound READ question ("what ventures do I have and which skills should I use for X") — each part answered
  | { kind: 'multi'; parts: CrmEngineCommand[] }
  // writes
  | { kind: 'run-day' }
  | { kind: 'run-autopilot' }
  | { kind: 'set-autopilot'; enabled: boolean }
  | { kind: 'booking-link'; name: string }
  | { kind: 'outreach'; action: 'activate' | 'pause'; campaign: string }
  | { kind: 'add-deal'; address: string }
  | { kind: 'deal-values'; q: string; arvCents: number; repairCents: number }
  | { kind: 'confirm-arv'; q: string | null; level: 'light' | 'medium' | 'heavy' }
  | { kind: 'underwrite'; q: string | null }
  | { kind: 'disposition'; q: string | null }
  | { kind: 'create-partner'; name: string; email: string; partnerKind: 'referral' | 'affiliate' | 'reseller' }
  | { kind: 'sync-partners'; program: 'partnerstack' | 'impact' | 'gohighlevel' }
  | { kind: 'create-blog'; title: string; topics: string[] }
  | { kind: 'resolve-signal'; id: string; resolution: 'applied' | 'rejected' | 'acknowledged' }
  | { kind: 'revenue-workflow-status' }
  | { kind: 'revenue-workflow'; action: 'start' | 'stop' }
  | { kind: 'approve-wholesale-batch' }
  // the revenue OPERATOR: a goal ("make me money with my CRM") → read the engine floor, propose the steps (read)
  | { kind: 'revenue-operator' }
  // one CRM daemon on/off (write)
  | { kind: 'set-daemon'; daemon: string; on: boolean }
  // the Muse council: "start my daily todos" (today's permission + conduct), the owner's second approval, and stand-down
  | { kind: 'daily-todos'; outcomes: string[] }
  | { kind: 'council-approve' }
  | { kind: 'council-stop' }
  // Solomon's OWN morning outreach batch (outbound slice 2, outreach-voice.ts): show / why-held read, send-all /
  // drop / stop / rearm write. Planned locally (outreach-voice-plan.ts); the CRM is never called for these.
  | OutreachCommand;

export const ENGINE_WRITE_KINDS = new Set<CrmEngineCommand['kind']>([
  'run-day', 'run-autopilot', 'set-autopilot', 'booking-link', 'outreach', 'add-deal', 'deal-values', 'confirm-arv', 'underwrite',
  'disposition', 'create-partner', 'sync-partners', 'create-blog', 'resolve-signal', 'revenue-workflow', 'approve-wholesale-batch', 'set-daemon',
  'daily-todos', 'council-approve', 'council-stop',
  'outreach-send-all', 'outreach-drop', 'outreach-stop', 'outreach-rearm',
]);

// Revenue mission control (the CRM's Start / Stop / approve-the-frozen-batch). These must never fall to
// the open question lane: a spoken kill switch that only gets a prose answer has stopped nothing.
const REVENUE_WF = String.raw`(?:the\s+|my\s+|our\s+)?revenue\s+(?:workflow|mission|engine|machine|sourcing)`;
const WHOLESALE_BATCH = String.raw`(?:all\s+(?:of\s+)?)?(?:the\s+|my\s+|our\s+)?(?:(?:frozen\s+)?wholesale\s+(?:outreach\s+)?(?:batch|drafts?)|(?:frozen\s+)?approval\s+batch|revenue\s+batch)`;
const REVENUE_NEGATED = /\b(?:don'?t|do\s+not|never|not\s+yet)\b/i;

// SITE SCAN — "scan the entire site", "scan ronininc.org", "any broken links on midnighttaco.com",
// "check my website for errors", "run a site audit". Needs a scan verb with a site noun or a domain, or an
// explicit breakage question. "scan the room", "scan this receipt", "scan reddit.com for leads" are not site
// scans; neither is a file ("audit route-dispatch.ts for bugs", "scan package.json") or a request to MAKE
// something for the site ("build a 404 page for my site").
const DOMAIN_TOKEN = /\b(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,24}))\b(?![.@-])/gi;
// A domain ends in a real top-level domain. A file name or a runtime ("node.js") has a dot too, so the last
// label must be a known TLD — and never a code/file extension, even where a country code shares its letters
// (.md Moldova, .py Paraguay, .sh St Helena, .rs Serbia, .pl Poland, .cc Cocos).
const GENERIC_TLDS = 'com org net edu gov mil int info biz name pro mobi asia xyz app dev page blog site website online store shop tech cloud'
  + ' news live life world today club agency studio design media digital solutions services company group global network systems works tools'
  + ' social email art gallery photography events travel auto cars homes realty properties house land church academy school education music'
  + ' restaurant cafe bar pizza menu kitchen food coffee salon beauty fitness health care dental clinic law legal finance capital fund ventures'
  + ' partners consulting marketing city community center space zone one top vip win ltd inc llc boutique fashion jewelry florist garden farm'
  + ' pet vet insurance mortgage loans credit tax plumbing construction contractors builders roofing repair cleaning film games golf yoga team'
  + ' sport market trade deals sale gift gifts wine beer bio eco energy solar support help guide wiki chat link click host software computer'
  + ' technology web';
const COUNTRY_TLDS = 'ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bm bn bo br bs bt bw by bz ca cd cf cg'
  + ' cc ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm fo fr ga gd ge gf gg gh gi gl gm gn gp gq'
  + ' gr gs gt gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt'
  + ' lu lv ly ma mc md me mg mh mk ml mm mn mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg ph pk pm'
  + ' pl pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sk sl sm sn so sr ss st sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt tv tw'
  + ' tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw';
const SITE_TLDS: ReadonlySet<string> = new Set(`${GENERIC_TLDS} ${COUNTRY_TLDS}`.split(' '));
const FILE_EXTENSIONS: ReadonlySet<string> = new Set(('ts tsx mts cts js jsx mjs cjs json jsonc md mdx py pyc rs sh bash zsh rb go java kt swift c h cc cpp hpp cs'
  + ' php pl pm lua r css scss sass less html htm xml yml yaml toml ini cfg conf env lock txt csv tsv log sql db sqlite vue svelte ipynb'
  + ' zip gz tar png jpg jpeg gif svg webp ico mp3 mp4 mov wav pdf doc docx xls xlsx ppt pptx').split(' '));
/** The first real domain in the utterance (lowercased), skipping file names and code identifiers. */
function siteDomain(t: string): string | null {
  for (const m of t.matchAll(DOMAIN_TOKEN)) {
    const tld = m[2]!.toLowerCase();
    if (SITE_TLDS.has(tld) && !FILE_EXTENSIONS.has(tld)) return m[1]!.toLowerCase();
  }
  return null;
}
const SCAN_VERB = /\b(?:scan|crawl|audit|sweep|health[-\s]?check)\b/i;
const SITE_NOUN = /\b(?:(?:web)?site|web\s+site|domain|web\s*pages?|links?)\b/i;
// A 404 is breakage only when it is something the site returns ("any 404s", "404 errors on my site") —
// never the 404 PAGE someone wants built.
const BREAKAGE = /\b(?:broken|dead|bad)\s+(?:links?|pages?|images?|assets?|files?)\b|\b(?:any|find|found|got|getting|hitting|throwing|throws?|returns?|returning|shows?|showing|have|has|check\s+for|look\s+for|scan\s+for)\s+(?:(?:any|some|the)\s+)?404s?\b(?!\s+(?:page|template|screen|route|handler|component)s?\b)|\b404s?\s+(?:errors?|responses?|on|in)\b|\b(?:check|test|inspect)\s+(?:my|our|the)\s+(?:entire\s+|whole\s+)?(?:web)?site\s+for\s+(?:bugs|errors|problems|issues|breakage)\b|\bis\s+(?:my|our|the)\s+(?:web)?site\s+(?:down|broken|working)\b/i;
const SCAN_NOT_SITE = /\bfor\s+(?:new\s+)?(?:leads?|prospects?|businesses|contacts|emails?|jobs|deals?|buyers?|sellers?)\b/i;
// "build a 404 page for my site" / "make a broken-link report page" ask to MAKE something; with no scan verb
// they are a build, not a scan.
const MAKE_REQUEST = /^(?:\w+\s*,\s*)?(?:(?:please|can\s+you|could\s+you|would\s+you|let'?s)\s+)*(?:build|make|create|design|write|code|generate|draft|develop|add)\b(?!\s+sure\b)/i;
const OWN_SITE = /\b(?:my|our|this)\s+(?:(?:entire|whole)\s+)?(?:web)?site\b|\bthe\s+(?:(?:entire|whole)\s+)?(?:web)?site\b|\b(?:entire|whole)\s+(?:web)?site\b|\bronin(?:\s*inc)?(?:\.org)?(?:['’]s)?\s+(?:web)?site\b/i;

function parseSiteScan(t: string): CrmEngineCommand | null {
  if (SCAN_NOT_SITE.test(t)) return null;
  if (MAKE_REQUEST.test(t) && !SCAN_VERB.test(t)) return null;
  const domain = siteDomain(t);
  const asked = BREAKAGE.test(t) || /\bsite\s+(?:scan|audit|health|sweep|crawl)\b/i.test(t) || (SCAN_VERB.test(t) && (SITE_NOUN.test(t) || domain !== null));
  if (!asked) return null;
  // "the website of Joe's Pizza" / "the site for Midnight Taco" names someone else's site — ask for its domain.
  const namesAnother = /\b(?:web)?site\s+(?:of|for)\s+(?!(?:bugs|errors|problems|issues|breakage|broken|dead)\b)\w/i.test(t);
  return { kind: 'scan-site', domain, own: !domain && !namesAnother && OWN_SITE.test(t) };
}

const READ_CUE = /\b(?:how(?:'s|\s+is|\s+are)?|what(?:'s|\s+is|\s+are)?|which|show|list|give\s+me|tell\s+me|status|snapshot|overview|any|do\s+i\s+have|going|doing|look(?:ing)?)\b/i;

/** "300k" / "$300,000" / "1.2m" → cents. */
export function moneyToCents(raw: string): number | null {
  const m = /^\$?\s*([\d.,]+)\s*([km])?$/i.exec(String(raw).trim());
  if (!m) return null;
  const n = Number(m[1]!.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const mult = m[2]?.toLowerCase() === 'm' ? 1_000_000 : m[2]?.toLowerCase() === 'k' ? 1_000 : 1;
  return Math.round(n * mult * 100);
}

/** A deal reference: "the deal on 123 Main St" → "123 Main St"; "the deal I have in the crm" → null. */
function dealRef(raw: string | undefined): string | null {
  const s = String(raw ?? '')
    .replace(/\b(?:in|on)\s+(?:my|the)\s+crm\b/gi, '')
    .replace(/\b(?:i|we)\s+(?:have|got)\b/gi, '')
    .replace(/^(?:the\s+)?(?:deal|property|house)\s*/i, '')
    .replace(/^(?:on|at|for)\s+/i, '')
    .replace(/[?.!]+$/, '')
    .trim();
  return s.length >= 3 && /\d|[a-z]{3,}/i.test(s) && !/^(?:one|it|that|this|deal|deals)$/i.test(s) ? s : null;
}

// A "how do I …" / "what does it mean to …" is a QUESTION about a verb, never a command to run it.
const HOW_TO_QUESTION = /\b(?:how\s+(?:do|does|should|would|can|to)|what\s+does\s+it\s+mean\s+to|what\s+is\s+(?:a|an|the)\s+way\s+to|explain\s+how)\b/i;

const RUN_DAY_EXPLICIT = /\b(?:run|start|kick\s*off|handle|manage|take\s+care\s+of|work|begin|launch)\s+(?:my|the|today'?s|this)\s+(?:whole\s+|entire\s+|business\s+|work\s*)?(?:day|morning|workday|work\s*flow(?:\s+for\s+(?:the|to)\s*day)?|business(?:\s+(?:for\s+)?today)?)\b/i;
const RUN_DAY_VERB = /\b(?:handle|manage|run|take\s+care\s+of|deal\s+with|work(?:\s+through)?|go\s+through|process|check\s+(?:in\s+)?on|delegate|sort)\b/i;
const CHANNELS: RegExp[] = [
  /\b(?:e-?mails?|inbox|gmail|mail)\b/i,
  /\b(?:texts?|text\s+messages|imessages?|sms)\b/i,
  /\bwhats\s*app\b/i,
  /\b(?:crm|pipeline)\b/i,
  /\bleads?\b/i,
];
const BUSINESS_CHANNEL = /\b(?:crm|pipeline|leads?)\b/i;
/** "run my day" — or "handle my emails, texts and WhatsApp, check my CRM and delegate leads": an order
 *  that spans the business (CRM or leads plus at least one other channel). "check my email" alone stays
 *  with the comms briefing. */
export function isRunDayOrder(text: string): boolean {
  const t = String(text || '');
  if (RUN_DAY_EXPLICIT.test(t)) return true;
  // A code/review task can describe several channels. "check" + "CRM" +
  // "inbox" in that specification is not an order to operate the business.
  if (explicitWorkRequest(t)) return false;
  if (!RUN_DAY_VERB.test(t) || !BUSINESS_CHANNEL.test(t)) return false;
  return CHANNELS.filter((rx) => rx.test(t)).length >= 2;
}

export interface DayReport {
  summary?: string;
  armed?: string[];
  routines?: Array<{ id: string; label: string; state: string; note?: string | null }>;
  awaiting_approval?: Record<string, number>;
}

/** The CRM's run_day report in Solomon's voice: the summary, then only what needs the operator. */
export function formatDayReport(r: DayReport, label: string): string {
  const parts = [`${label} ran the day. ${r.summary ?? ''}`.trim()];
  const failed = (r.routines ?? []).filter((x) => x.state === 'error');
  if (failed.length) parts.push(`Failed: ${failed.map((f) => `${f.label.toLowerCase()} (${f.note ?? 'error'})`).join('; ')}.`);
  const waiting = Object.entries(r.awaiting_approval ?? {}).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`);
  if (waiting.length) parts.push(`Waiting on you: ${waiting.join(', ')}. Nothing outbound or paid goes out without your approval.`);
  return parts.join(' ');
}

export function parseCrmEngineCommand(text: string): CrmEngineCommand | null {
  const t = String(text || '').trim();
  if (!t) return null;
  // The Muse council's three orders come first: "start my daily todos: make me money with the packs" is today's
  // permission, not a revenue question; "approve the next send" is the owner's second approval; "stop my daily todos" stands down.
  if (isCouncilStop(t)) return { kind: 'council-stop' };
  const todos = parseDailyTodos(t);
  if (todos) return { kind: 'daily-todos', outcomes: todos.outcomes };
  if (isCouncilApprove(t)) return { kind: 'council-approve' };
  // A revenue GOAL ("use my CRM as your tool and make me money") is claimed before anything else — before the
  // codegen rule in particular, which read "make" + "tool" as a build request.
  if (isRevenueOperatorRequest(t)) return { kind: 'revenue-operator' };
  // Compound read questions: split on "and" before a new question word, answer every part that parses.
  const pieces = t.split(/\s+and\s+(?=(?:which|what|how|show|list|tell|any)\b)/i);
  if (pieces.length > 1) {
    const parts = pieces.map((p) => parseSingle(p)).filter((c): c is CrmEngineCommand => c !== null && !ENGINE_WRITE_KINDS.has(c.kind));
    if (parts.length > 1) return { kind: 'multi', parts };
  }
  return parseSingle(t);
}

function parseSingle(t: string): CrmEngineCommand | null {
  // The morning outreach batch first: its phrases all say outreach/outbound (or are bare whole utterances).
  const outreach = parseOutreachCommand(t);
  if (outreach) return outreach;
  let m: RegExpExecArray | null;
  const howTo = HOW_TO_QUESTION.test(t);

  // ── WRITES (most specific first) ──
  // THE MORNING ORDER: one command hands the CRM the whole day (its run_day routine). Any phrasing
  // works as long as it is an order to run the day, or to handle the business across channels.
  if (!howTo && !REVENUE_NEGATED.test(t)) {
    if (new RegExp(String.raw`\b(?:approve|sign\s+off\s+on)\s+` + WHOLESALE_BATCH + String.raw`\b`, 'i').test(t)) return { kind: 'approve-wholesale-batch' };
    if (new RegExp(String.raw`\b(?:stop|kill|halt|pause|shut\s+down|turn\s+off|disable)\s+` + REVENUE_WF + String.raw`\b|\b(?:turn|shut)\s+` + REVENUE_WF + String.raw`\s+(?:off|down)\b`, 'i').test(t)) return { kind: 'revenue-workflow', action: 'stop' };
    // One CRM daemon: "turn on the geocoder daemon", "switch off the lead-finder daemon".
    const dm = /\b(?:turn|switch)\s+(on|off)\s+(?:the\s+|my\s+)?([a-z0-9][\w\s-]{0,40}?)\s+daemon\b|\b(?:turn|switch)\s+(?:the\s+|my\s+)?([a-z0-9][\w\s-]{0,40}?)\s+daemon\s+(on|off)\b|\b(enable|disable|arm|disarm)\s+(?:the\s+|my\s+)?([a-z0-9][\w\s-]{0,40}?)\s+daemon\b/i.exec(t);
    if (dm) {
      const word = (dm[1] ?? dm[4] ?? dm[5])!.toLowerCase();
      const daemon = (dm[2] ?? dm[3] ?? dm[6])!.trim();
      if (daemon && !/^(?:a|an|every|all|each)$/i.test(daemon)) return { kind: 'set-daemon', daemon, on: word === 'on' || word === 'enable' || word === 'arm' };
    }
    if (new RegExp(String.raw`\b(?:start|resume|restart|turn\s+on|enable|kick\s*off|launch)\s+` + REVENUE_WF + String.raw`\b|\bturn\s+` + REVENUE_WF + String.raw`\s+on\b`, 'i').test(t)) return { kind: 'revenue-workflow', action: 'start' };
  }
  // "what is a revenue workflow?" is a definition, not a read of mine.
  if (!howTo && READ_CUE.test(t) && !/\bwhat(?:['’]?s|\s+is|\s+are)\s+(?:a|an)\s/i.test(t) && new RegExp(REVENUE_WF + '|' + WHOLESALE_BATCH, 'i').test(t)) return { kind: 'revenue-workflow-status' };
  if (!howTo && isRunDayOrder(t)) return { kind: 'run-day' };
  if (!howTo && /\b(?:run|trigger|kick\s*off|fire|start)\s+(?:an?\s+|the\s+)?autopilot(?:\s+pass)?\b/i.test(t)) return { kind: 'run-autopilot' };
  m = /\b(?:turn|switch)\s+(on|off)\s+(?:the\s+)?autopilot\b|\b(?:turn|switch)\s+(?:the\s+)?autopilot\s+(on|off)\b|\b(enable|disable)\s+(?:the\s+)?autopilot\b/i.exec(t);
  if (m) { const w = (m[1] ?? m[2] ?? m[3])!.toLowerCase(); return { kind: 'set-autopilot', enabled: w === 'on' || w === 'enable' }; }

  m = /\bsend\s+(.+?)\s+(?:a|the|their|his|her)?\s*(?:booking|scheduling|calendar)\s+link\b/i.exec(t)
    ?? /\bsend\s+(?:a|the)\s+(?:booking|scheduling|calendar)\s+link\s+to\s+(.+?)[?.!]*$/i.exec(t);
  if (m) { const name = m[1]!.replace(/^(?:the|my)\s+/i, '').trim(); if (name) return { kind: 'booking-link', name }; }

  m = /\b(pause|stop|hold|activate|resume|start|restart)\s+(?:the\s+|my\s+)?(.+?)\s+campaign\b/i.exec(t);
  if (m) {
    const verb = m[1]!.toLowerCase();
    return { kind: 'outreach', action: /^(?:pause|stop|hold)$/.test(verb) ? 'pause' : 'activate', campaign: m[2]!.trim() };
  }

  m = /\badd\s+(?:a\s+)?(?:new\s+)?(?:deal|property|house)\s+(?:at|on|for)\s+(.+?)(?:\s+(?:to|in)\s+(?:my\s+|the\s+)?(?:acquisitions|pipeline|crm))?[?.!]*$/i.exec(t);
  if (m) return { kind: 'add-deal', address: m[1]!.trim() };

  m = /\barv\s+(?:of\s+|at\s+|to\s+)?(\$?[\d.,]+\s*[km]?)\b.*?\brepairs?\s+(?:of\s+|at\s+|to\s+)?(\$?[\d.,]+\s*[km]?)\b.*?\b(?:on|for|at)\s+(?:the\s+)?(?:deal\s+(?:on|at)\s+)?(.+?)[?.!]*$/i.exec(t);
  if (m) {
    const arv = moneyToCents(m[1]!); const rep = moneyToCents(m[2]!); const q = dealRef(m[3]);
    if (arv !== null && rep !== null && q) return { kind: 'deal-values', q, arvCents: arv, repairCents: rep };
  }

  // Comps ARV: "confirm the ARV on 82nd St with medium repairs" (write) / "estimate the ARV on 82nd St" (proposal).
  if (!howTo && /\b(?:confirm|use|accept|lock\s+in|go\s+with)\s+(?:the\s+)?(?:comps?\s+)?arv\b/i.test(t)) {
    const level = (/\b(light|medium|heavy)\b/i.exec(t)?.[1]?.toLowerCase() ?? null) as 'light' | 'medium' | 'heavy' | null;
    const ref = /\b(?:on|for|at)\s+(.+?)(?:\s+(?:with|and|using|at)\s+(?:a\s+)?(?:light|medium|heavy)\b.*)?[?.!]*$/i.exec(t.replace(/\bwith\s+(?:light|medium|heavy)\s+(?:repairs?|rehab)\b/i, ''))?.[1];
    if (level) return { kind: 'confirm-arv', q: dealRef(ref), level };
  }
  m = howTo ? null : /\b(?:estimate|calculate|figure\s+out|get|pull)\s+(?:me\s+)?(?:the\s+)?(?:comps?\s+)?arv\b(?:\s+(?:on|for|of|at)\s+(.+))?|\b(?:run|pull)\s+comps\s+(?:on|for)\s+(.+)|\bwhat(?:'s|\s+is)\s+the\s+arv\s+(?:on|for|of|at)\s+(.+)/i.exec(t);
  if (m) return { kind: 'estimate-arv', q: dealRef(m[1] ?? m[2] ?? m[3]) };

  m = howTo ? null : /\bunderwrite\b\s*(.*)$/i.exec(t);
  if (m) return { kind: 'underwrite', q: dealRef(m[1]) };
  m = howTo ? null : /\b(?:disposition|dispo|match\s+(?:cash\s+)?buyers\s+(?:for|to))\b\s*(.*)$/i.exec(t);
  if (m) return { kind: 'disposition', q: dealRef(m[1]) };

  m = /\b(?:add|create|approve|onboard)\s+(?:a\s+)?(?:new\s+)?(referral|affiliate|reseller)?\s*partner\s+(?:named\s+|called\s+)?(.+?)\s*[,(]?\s*([^\s,()<>]+@[^\s,()<>]+\.[a-z]{2,})/i.exec(t);
  if (m) return { kind: 'create-partner', partnerKind: ((m[1] ?? 'reseller').toLowerCase()) as 'referral' | 'affiliate' | 'reseller', name: m[2]!.replace(/[,(]+$/, '').trim(), email: m[3]!.replace(/[).,]+$/, '') };

  m = /\bsync\s+(?:my\s+|the\s+)?(partnerstack|impact|go\s*high\s*level|gohighlevel)\b/i.exec(t);
  if (m) { const p = m[1]!.toLowerCase().replace(/\s+/g, ''); return { kind: 'sync-partners', program: (p === 'impact' ? 'impact' : p === 'partnerstack' ? 'partnerstack' : 'gohighlevel') }; }

  m = /\b(?:create|start|spin\s+up|launch|make)\s+(?:a\s+)?(?:new\s+)?(?:niche\s+)?blog\s+(?:called\s+|named\s+|titled\s+)?["“]?(.+?)["”]?\s+(?:about|on|covering|for)\s+(.+?)[?.!]*$/i.exec(t);
  if (m) {
    const topics = m[2]!.split(/\s*(?:,|\band\b|&)\s*/i).map((x) => x.trim()).filter(Boolean).slice(0, 40);
    if (m[1]!.trim() && topics.length) return { kind: 'create-blog', title: m[1]!.trim(), topics };
  }

  m = /\b(apply|reject|acknowledge|ack)\s+(?:the\s+)?(?:control\s+)?(?:signal|directive)\s+([A-Za-z0-9_-]{4,80})\b/i.exec(t);
  if (m) {
    const v = m[1]!.toLowerCase();
    return { kind: 'resolve-signal', id: m[2]!, resolution: v === 'apply' ? 'applied' : v === 'reject' ? 'rejected' : 'acknowledged' };
  }

  // ── READS ──
  m = /\b(?:which|what)\s+(?:skills?|stack|recipe)\s+(?:should|do|would|can)\s+(?:i|we)\s+use\s+(?:to\s+build|for)\s+(.+?)[?.!]*$/i.exec(t)
    ?? /\b(?:recommend|suggest)\s+(?:me\s+)?(?:a|the)?\s*(?:stack|recipe|skills?)\s+(?:to\s+build|for)\s+(.+?)[?.!]*$/i.exec(t);
  if (m) return { kind: 'recommend-stack', goal: m[1]!.replace(/^(?:a|an|the)\s+/i, '').trim() };
  m = /\b(?:tell\s+me\s+about|explain|describe|what\s+is)\s+(?:the\s+)?skill\s+["“]?([a-z0-9][a-z0-9-]{1,79})["”]?/i.exec(t);
  if (m) return { kind: 'skill', slug: m[1]!.toLowerCase() };
  if (/\bskills?\s+(?:library|catalog(?:ue)?)\b|\b(?:my|our|the)\s+skills\b|\blist\s+(?:the\s+|my\s+)?skills\b/i.test(t)) {
    const q = /\bskills?\b.*?\b(?:for|about|matching|on)\s+(.+?)[?.!]*$/i.exec(t)?.[1]?.trim() ?? null;
    return { kind: 'skills', q };
  }

  if (!howTo) { const scan = parseSiteScan(t); if (scan) return scan; }
  if (/\b(?:my|our)\s+ventures?\b|\bventures?\s+(?:do\s+i|have\s+i|going)\b|\bwhat\s+ventures\b|\bfactory\s+overview\b|\beverything\s+the\s+machine\s+is\s+running\b/i.test(t)) return { kind: 'ventures' };
  if (/\b(?:control\s+signals?|kingmaker\s+(?:directives?|signals?)|pending\s+directives?)\b/i.test(t)) return { kind: 'control-signals' };
  if (/\b(?:my|our|the)\s+(?:outreach\s+)?campaigns\b/i.test(t) && READ_CUE.test(t)) return { kind: 'campaigns' };
  if (/\b(?:my|our|the)\s+(?:partners?|affiliates?|resellers?|referral\s+program|referrals)\b/i.test(t) && READ_CUE.test(t)) return { kind: 'partners' };

  m = /\b(?:find|show|list|look\s+up|pull\s+up)\s+(?:me\s+)?(?:the\s+|my\s+)?(?:acquisition\s+|wholesale\s+)?deals?\s+(?:on|at|in|for|near)\s+(.+?)[?.!]*$/i.exec(t);
  if (m) return { kind: 'find-deals', q: dealRef(m[1]) };
  if (/\b(?:acquisitions?|wholesal\w*|cash\s+buyers?|flip\s+pipeline|real\s+estate\s+(?:deals|pipeline))\b/i.test(t) && READ_CUE.test(t)) return { kind: 'acquisitions' };

  return null;
}

export function isCrmEngineCommand(text: string): boolean { return parseCrmEngineCommand(text) !== null; }

// ── Formatting (speech) ─────────────────────────────────────────────────────────────────────────────

const usd = (cents: unknown) => { const n = Number(cents); return Number.isFinite(n) ? `$${Math.round(n / 100).toLocaleString('en-US')}` : '—'; };
const num = (v: unknown) => Number(v ?? 0) || 0;

export function formatVentures(v: Record<string, unknown>, label: string): string {
  const blogs = Array.isArray(v.blogs) ? v.blogs as Array<{ title?: string; enabled?: number }> : [];
  return `From ${label} — everything the machine is running: ${num(v.contacts)} contacts; ${num(v.deals_open).toLocaleString('en-US')} open acquisition deals with ${num(v.cash_buyers)} cash buyers; `
    + `${num(v.campaigns_active)} of ${num(v.campaigns_client) + num(v.campaigns_recruit)} campaigns active; `
    + `${num(v.blogs_active)} of ${num(v.blogs_total)} blogs live${blogs.length ? ` (${blogs.map((b) => `${b.title}${b.enabled ? '' : ' — off'}`).join(', ')})` : ''}, ${num(v.blog_posts)} posts; `
    + `store: ${num(v.store_products)} products, ${num(v.store_orders)} orders; sales team: ${num(v.reps_active)} of ${num(v.reps_total)} reps active; `
    + `revenue received ${usd(v.revenue_received_cents)}.`;
}

export function formatAcquisitions(a: Record<string, unknown>, label: string): string {
  const stages = Array.isArray(a.stages) ? a.stages as Array<{ stage: string; n: number }> : [];
  return `Acquisitions in ${label}: ${stages.map((s) => `${num(s.n).toLocaleString('en-US')} ${s.stage}`).join(', ') || 'no deals'}; `
    + `${num(a.active_buyers)} active cash buyers. Underwriting ${a.enabled ? 'on' : 'off'} at ${num(a.discount_pct)}% of ARV with a ${usd(a.default_fee_cents)} default fee.`;
}

export interface DealRow { id: string; address: string; city?: string | null; state?: string | null; stage: string; arv_cents?: number | null; repair_cents?: number | null; mao_cents?: number | null }

export function formatDeal(d: DealRow): string {
  const where = [d.address, d.city, d.state].filter(Boolean).join(', ');
  const nums = d.arv_cents ? ` — ARV ${usd(d.arv_cents)}, repairs ${usd(d.repair_cents)}${d.mao_cents ? `, MAO ${usd(d.mao_cents)}` : ''}` : ' — no ARV yet';
  return `${where} (${d.stage})${nums}`;
}

export interface ArvEstimateResult { sqft: number; comps: Array<{ month: string; price: number; sqft: number; ppsf: number }>; median_ppsf: number; p75_ppsf: number; as_is_cents: number; arv_cents: number; confidence: string; basis: string }
export function formatArvEstimate(address: string, e: ArvEstimateResult, label: string): string {
  return `${address}: comps ARV ${usd(e.arv_cents)}, as-is ${usd(e.as_is_cents)}, from ${e.comps.length} county sales (${e.basis}), ${e.confidence} confidence — $${e.median_ppsf}/sq ft median, $${e.p75_ppsf} at the top quartile, ${e.sqft.toLocaleString('en-US')} sq ft. It is a proposal in ${label}; say "confirm the ARV on ${address} with medium repairs" (or light / heavy) to use it for underwriting.`;
}

export function formatDeals(res: { total: number; deals: DealRow[] }, q: string | null, label: string): string {
  if (!res.deals.length) return `No acquisition deals ${q ? `matching "${q}" ` : ''}in ${label}.`;
  return `${res.total.toLocaleString('en-US')} deal${res.total === 1 ? '' : 's'}${q ? ` matching "${q}"` : ''} in ${label}; newest ${res.deals.length}: `
    + res.deals.map((d, i) => `${i + 1}. ${formatDeal(d)}`).join('; ') + '.';
}

export function formatPartners(p: Record<string, unknown>, label: string): string {
  const partners = Array.isArray(p.partners) ? p.partners as Array<{ name: string; kind: string; status: string; clicks: number; conversions: number; paid_cents: number }> : [];
  const programs = Array.isArray(p.programs) ? p.programs as Array<{ name: string; connected: number }> : [];
  const refs = Array.isArray(p.referrals_by_status) ? p.referrals_by_status as Array<{ status: string; n: number }> : [];
  const head = partners.length
    ? `${partners.length} partner${partners.length === 1 ? '' : 's'} in ${label}: ${partners.slice(0, 5).map((x) => `${x.name} (${x.kind}, ${x.status}) — ${num(x.clicks)} clicks, ${num(x.conversions)} conversions, ${usd(x.paid_cents)} paid`).join('; ')}.`
    : `No partners yet in ${label}.`;
  const referral = refs.length ? ` Referrals: ${refs.map((r) => `${r.n} ${r.status}`).join(', ')}.` : ' No referrals yet.';
  const connected = programs.filter((x) => x.connected).map((x) => x.name);
  return `${head}${referral} External programs connected: ${connected.length ? connected.join(', ') : 'none'}.`;
}

export function formatSkills(res: { count: number; skills: Array<{ slug: string; name: string; description?: string }> }, q: string | null): string {
  if (!res.skills.length) return `No skills in the Ronin library${q ? ` match "${q}"` : ''}.`;
  return `${res.count} skill${res.count === 1 ? '' : 's'} in the Ronin library${q ? ` for "${q}"` : ''}: `
    + res.skills.slice(0, 8).map((s) => s.slug).join(', ') + (res.count > 8 ? `, and ${res.count - 8} more` : '') + '.';
}

export function formatSkill(s: { slug: string; name?: string; description?: string }): string {
  const d = String(s.description ?? '').replace(/\s+/g, ' ').trim();
  return `${s.name ?? s.slug}: ${d.length > 420 ? `${d.slice(0, 417)}…` : d}`;
}

export function formatStack(r: { goal?: string; confident?: boolean; recipe?: { title?: string; note?: string; stack?: string[] }; buildOrder?: string[] }): string {
  if (!r.recipe) return `The Ronin skill library has no recipe that fits "${r.goal}".`;
  const stack = r.recipe.stack ?? [];
  return `${r.confident ? 'Best fit' : 'Closest fit'} for "${r.goal}": the ${r.recipe.title} recipe${r.recipe.note ? ` (${r.recipe.note})` : ''} — `
    + `${stack.length} skills: ${stack.slice(0, 8).join(', ')}${stack.length > 8 ? `, +${stack.length - 8} more` : ''}.`
    + (r.buildOrder?.length ? ` First step: ${String(r.buildOrder[0]).slice(0, 160)}` : '');
}

export function formatCampaigns(res: { campaigns: Array<{ name: string; status: string; campaign_kind?: string }> }, label: string): string {
  if (!res.campaigns.length) return `No outreach campaigns in ${label}.`;
  return `${res.campaigns.length} campaign${res.campaigns.length === 1 ? '' : 's'} in ${label}: ${res.campaigns.map((c) => `${c.name} (${c.status}${c.campaign_kind ? `, ${c.campaign_kind}` : ''})`).join('; ')}.`;
}

export function formatSignals(res: { signals: Array<{ id: string; source?: string; directive?: string; created_at?: number }> }, label: string): string {
  if (!res.signals.length) return `No pending control signals in ${label}.`;
  return `${res.signals.length} pending control signal${res.signals.length === 1 ? '' : 's'} in ${label}: `
    + res.signals.map((s) => `${s.directive} from ${s.source ?? 'unknown'} (id ${s.id})`).join('; ') + '. Say "apply signal <id>" or "reject signal <id>".';
}

/** Mission control in speech: state, then the exact batch the operator would be approving. */
export function formatRevenueWorkflow(st: { workflow?: { state?: string; changed_by?: string | null }; approval_batch?: { count?: number; manifest_hash?: string; drafts?: Array<{ to_name?: string | null; subject?: string; channel?: string }> } }, label: string): string {
  const state = st.workflow?.state === 'active' ? 'running (internal sourcing, analysis and drafting only)' : 'stopped';
  const b = st.approval_batch ?? {};
  const n = Number(b.count || 0);
  const parts = [`The revenue workflow in ${label} is ${state}${st.workflow?.changed_by ? `, last changed by ${st.workflow.changed_by}` : ''}.`];
  if (!n) parts.push('No wholesale drafts are waiting for approval.');
  else {
    const shown = (b.drafts ?? []).slice(0, 5).map((d) => `${d.to_name || 'unnamed recipient'}${d.subject ? ` — "${d.subject}"` : ''}${d.channel ? ` (${d.channel})` : ''}`);
    parts.push(`${n} wholesale draft${n === 1 ? '' : 's'} await${n === 1 ? 's' : ''} approval: ${shown.join('; ')}${n > shown.length ? `; and ${n - shown.length} more` : ''}. Batch ${String(b.manifest_hash || '').slice(0, 8)}.`);
    parts.push('Say "approve the wholesale batch" to approve exactly these. Approval never transmits a message.');
  }
  return parts.join(' ');
}

const pathOf = (url: string) => { try { const u = new URL(url); return (u.pathname + u.search) || '/'; } catch { return url; } };
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };
const refLine = (r: RoninSiteRef, external = false) => `${external ? hostOf(r.url) + pathOf(r.url).replace(/^\/$/, '') : pathOf(r.url)} (${r.status}, on ${pathOf(r.from)})`;

/** The CRM's site scan, spoken: what was checked, what is broken (worst first, capped), then exposure and need. */
export function formatSiteScan(s: RoninSiteScan, label: string): string {
  const c = s.crawl ?? {};
  const parts: string[] = [];
  if (c.pages_checked === undefined) {
    parts.push(c.status === 'skipped' ? `I did not crawl ${s.domain}.` : `The crawl of ${s.domain} did not finish (${c.status ?? 'no result'}), so I can't say what is broken.`);
  } else {
    const broken = [
      ...(c.broken_pages ?? []).map((r) => refLine(r)),
      ...(c.broken_assets ?? []).map((r) => refLine(r)),
      ...(c.broken_external ?? []).map((r) => refLine(r, true)),
    ];
    const secs = s.elapsed_ms ? ` in ${Math.max(1, Math.round(s.elapsed_ms / 1000))} s` : '';
    const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
    const scope = `${n(c.pages_checked, 'page', 'pages')}, ${n(c.assets_checked ?? 0, 'file', 'files')} and ${n(c.external_checked ?? 0, 'outbound link', 'outbound links')}`;
    parts.push(broken.length
      ? `Scanned ${s.domain}: ${scope}${secs} — ${broken.length} broken: ${broken.slice(0, 5).join('; ')}${broken.length > 5 ? `; and ${broken.length - 5} more` : ''}.`
      : `Scanned ${s.domain}: ${scope}${secs} — nothing broken.`);
    if (c.truncated) parts.push(`I hit the ${c.truncated_reason ?? 'scan limit'}, so not everything was checked.`);
    const walled = c.blocked_external ?? [];
    if (walled.length) parts.push(`${walled.length} outbound link${walled.length > 1 ? 's' : ''} sit${walled.length > 1 ? '' : 's'} behind a bot wall (${[...new Set(walled.map((r) => hostOf(r.url)))].slice(0, 3).join(', ')}) — likely fine for people.`);
    const insecure = c.insecure_links ?? [];
    if (insecure.length) parts.push(insecure.length > 1 ? `${insecure.length} links still use plain http.` : '1 link still uses plain http.');
  }
  const rd = s.render;
  if (rd) {
    if (rd.status === 'not-configured') { if (rd.error !== 'skipped') parts.push('I could not run the pages\' JavaScript: the CRM has no browser (Browser Run) configured.'); }
    else if (rd.status !== 'ok' || rd.pages_rendered === undefined) parts.push(`The JavaScript pass did not finish (${rd.error ?? rd.status ?? 'no result'}), so script problems are unchecked.`);
    else {
      const pagePath = (u: string) => (/^\(/.test(u) ? u : pathOf(u));
      const failedReqs = [...(rd.failed_requests ?? []), ...(rd.broken_script_links ?? [])];
      const reqLine = (r: RoninSiteRef) => `${hostOf(r.url) === hostOf(r.from) || /^\(/.test(r.from) ? pathOf(r.url) : hostOf(r.url) + pathOf(r.url).replace(/^\/$/, '')} (${r.status}, on ${pagePath(r.from)})`;
      const errs = rd.page_errors ?? [];
      const cons = rd.console_errors ?? [];
      const bits: string[] = [];
      if (failedReqs.length) bits.push(`${failedReqs.length} failed request${failedReqs.length > 1 ? 's' : ''}: ${failedReqs.slice(0, 3).map(reqLine).join('; ')}${failedReqs.length > 3 ? `; and ${failedReqs.length - 3} more` : ''}`);
      if (errs.length) bits.push(`${errs.length} script error${errs.length > 1 ? 's' : ''}: ${errs.slice(0, 2).map((e) => `"${e.message.slice(0, 90)}" on ${pagePath(e.page)}`).join('; ')}`);
      if (cons.length) bits.push(`${cons.length} console error${cons.length > 1 ? 's' : ''}, first: "${cons[0]!.message.slice(0, 90)}"`);
      const pages = `${rd.pages_rendered} page${rd.pages_rendered === 1 ? '' : 's'}`;
      parts.push(bits.length ? `With JavaScript running (${pages}): ${bits.join('. ')}.` : `With JavaScript running (${pages}): no script problems.`);
      if (rd.truncated) parts.push(`The JavaScript pass hit the ${rd.truncated_reason ?? 'limit'}.`);
    }
  }
  const ex = s.exposure ?? {};
  if (Array.isArray(ex.findings)) {
    parts.push(ex.findings.length
      ? `Exposure: ${ex.findings.slice(0, 3).map((f) => `${f.finding} (${f.severity})`).join('; ')}${ex.findings.length > 3 ? `; and ${ex.findings.length - 3} more` : ''}.`
      : 'Exposure: no openings from the passive checks.');
  }
  const nd = s.need ?? {};
  if (typeof nd.score === 'number') parts.push(`Rebuild need: ${Math.round(nd.score * 100)} of 100${nd.reason && nd.score > 0 ? ` (${nd.reason})` : ''}.`);
  parts.push(`(${label}, read-only — nothing was changed on the site.)`);
  return parts.join(' ');
}

export const CRM_ENGINE_CAPABILITIES = 'your revenue brief and next best sales action, making you money (I read the engines, say what blocks them and propose the steps), the revenue workflow (start, stop, approve the wholesale batch), CRM daemons (on/off), your pipeline and leads, any contact by name, notes and status changes, adding or importing contacts, '
  + 'the ventures overview, acquisitions (find, add, value, underwrite, disposition deals), partners (overview, add, sync), '
  + 'the skill library and stack recommendations, outreach campaigns (pause/activate), booking links, the autopilot (run, on/off), '
  + 'new blogs, Kingmaker control signals, and site scans (broken pages, files and links, script errors with the JavaScript running, exposure, rebuild need)';
