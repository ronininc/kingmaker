// TOOL DISCOVERY is research, never an engine. "Find open source tools to make you work better on an
// M3 8GB Mac" was flown to God's Eye as a *place*, and "go find two open source tools … help you with your
// graphic design" was sent to the design engine as a poster (2026-09-28 live voice). A request to FIND /
// RECOMMEND / LIST software-like things is a research question about the world's tools, whatever domain
// words ("graphic design", "on a Mac", "in the sandbox") ride along. Checked early, before engine grammar.

const DISCOVERY_VERB = /\b(?:what\s+(?:[\w-]+\s+){0,3}?(?:tools?|apps?|software|programs?|librar(?:y|ies)|frameworks?)\s+(?:could|can|would|should|might|exist|are\s+there)|find|search\s+(?:for|out)?|look\s+(?:for|up|into)|hunt\s+(?:for|down)|dig\s+up|recommend|suggest|research|scout|discover|list|compare|evaluate|review|what\s+are\s+(?:the\s+)?(?:best|top|good|some)|which\s+(?:are\s+the\s+)?(?:best|top)|are\s+there\s+(?:any\s+)?)\b/i;
const SOFTWARE_THING = /\b(?:tools?|software|apps?|applications?|librar(?:y|ies)|repos?|repositor(?:y|ies)|packages?|frameworks?|models?|plugins?|plug-ins?|extensions?|programs?|utilities|utility|alternatives?|sdks?|apis?|clis?|github|gitlab|hugging\s?face|open[- ]source\s+\w+)\b/i;

export function isToolDiscoveryRequest(transcript: string): boolean {
  const text = String(transcript || '').trim();
  if (!text || text.length > 600) return false;
  const verb = DISCOVERY_VERB.exec(text);
  if (!verb) return false;
  // The software-like thing must come AFTER the discovery verb ("find … tools"), not before it.
  return SOFTWARE_THING.test(text.slice(verb.index));
}

// Solomon's OWN parts are not outside products to look up: "tools for the Titan engine" was searched as an
// entity called "Titan engine", nothing on the web named it, and the answer refused (2026-09-28). For a
// tool-discovery search, each self-reference becomes what it actually IS, plus this machine's real limits.
const SELF_PARTS: Array<[RegExp, string]> = [
  [/\b(?:the\s+)?titan(?:\s+engine)?\b/gi, 'Blender and Godot 3D rendering'],
  [/\b(?:the\s+)?codegen(?:\s+engine)?\b/gi, 'local AI code generation'],
  [/\b(?:the\s+)?(?:god['’]?s\s+eye|ron+[aeio]n\s+atlas)\b/gi, 'CesiumJS 3D globe live data visualisation'],
  [/\b(?:the\s+)?osiris\b/gi, 'open-source intelligence data feeds'],
  [/\bkokoro\b/gi, 'local text-to-speech'],
  [/\b(?:your\s+)?graphic(?:s)?\s+engine\b/gi, '3D graphics rendering'],
  [/\b(?:help\s+)?(?:yourself|you)\b/gi, 'a local AI assistant'],
  [/\bsolomon\b/gi, 'a local AI assistant'],
];
export function toolDiscoveryQuery(transcript: string, device = 'Apple Silicon M3 Mac with 8GB RAM'): string {
  const text = String(transcript || '');
  // Which of Solomon's own parts the request is about (excluding the generic self-reference).
  const targets: string[] = [];
  for (const [pattern, meaning] of SELF_PARTS) {
    if (meaning === 'a local AI assistant') continue;
    pattern.lastIndex = 0;
    if (pattern.test(text) && !targets.includes(meaning)) targets.push(meaning);
    pattern.lastIndex = 0;
  }
  const wantsSpeed = /\b(?:faster|speed|efficien\w*|perform\w*|lighter|less memory|optimi[sz]\w*|run (?:more|better))\b/i.test(text);
  const thing = (/\b(tools?|software|programs?|apps?|librar(?:y|ies)|models?|plugins?|frameworks?|alternatives?)\b/i.exec(text)?.[1] ?? 'tools').toLowerCase();
  if (targets.length) {
    return `open source ${thing} for ${targets.join(' and ')}${wantsSpeed ? ' performance' : ''} on an ${device}`;
  }
  // A PURPOSE clause names the job the tool is for ("tools to help you make a website"). The search is that job,
  // never the sentence: keeping the sentence searched "find open source tools to a local AI assistant make a
  // website on an …", which the compiler shredded into "find open tools local AI make" and every hit was
  // off-topic (live Kingmaker 2026-10-09). "help you" there is only how he asks, not what the tool is for.
  const purpose = purposeSearch(text, thing);
  if (purpose) return purpose;
  // No self-part named: keep the operator's words, minus self-references and filler lead-ins.
  let q = text.replace(/\b(?:go\s+out\s+and|please|can you|could you|i want you to|i need you to)\b/gi, ' ');
  for (const [pattern, meaning] of SELF_PARTS) q = q.replace(pattern, meaning === 'a local AI assistant' ? 'a local AI assistant' : meaning);
  // The discovery verb and a count are how he asks, not what to search ("go find two open source tools …").
  q = q.replace(/^\s*(?:go\s+)?(?:find|search\s+for|look\s+for|hunt\s+for|dig\s+up|scout|discover|recommend|suggest)\s+(?:me\s+)?(?:(?:a\s+few|some|any|two|three|four|five|\d+)\s+)?/i, '');
  q = q.replace(/\s+/g, ' ').replace(/[.?!]+$/, '').trim();
  if (!/open[- ]source/i.test(q)) q = `open source ${q}`;
  if (!/\b(?:mac|apple silicon|m[1-4]\b|8\s?gb)/i.test(q)) q = `${q} on an ${device}`;
  return q;
}

// The job a tool is wanted for, as a search: "<free|open source> <object> <tool-kind> <thing>".
const PURPOSE_CLAUSE = /\b(?:to|that|which|for|could|can|would)\s+(?:(?:could|can|would|will)\s+)?(?:help\s+(?:you|me|us|yourself)\s+(?:to\s+)?|let\s+(?:you|me|us)\s+|helps?\s+(?:you|me|us)\s+(?:to\s+)?)?(make|making|build|building|create|creating|edit|editing|design|designing|draw|drawing|animate|animating|record|recording|write|writing|compose|composing|mix|mixing|model|modeling|modelling|host|hosting|manage|managing|run|running|generate|generating|render|rendering|transcribe|transcribing|translate|translating)\s+(?:a\s+|an\s+|the\s+|my\s+|our\s+|your\s+|some\s+)?([a-z0-9][a-z0-9 +#.-]{1,40}?)\s*(?:$|[.?!,]|\b(?:on|with|in|for|that|which|and|faster|better|easier|quickly)\b)/i;
const VERB_ROOT: Record<string, string> = { making: 'make', building: 'build', creating: 'create', editing: 'edit', designing: 'design', drawing: 'draw', animating: 'animate', recording: 'record', writing: 'write', composing: 'compose', mixing: 'mix', modeling: 'model', modelling: 'model', hosting: 'host', managing: 'manage', running: 'run', generating: 'generate', rendering: 'render', transcribing: 'transcribe', translating: 'translate' };
const VERB_KIND: Record<string, string> = { make: 'builder', build: 'builder', create: 'builder', edit: 'editing', design: 'design', draw: 'drawing', animate: 'animation', record: 'recording', write: 'writing', compose: 'composition', mix: 'mixing', model: 'modeling', host: 'hosting', manage: 'management', run: 'runner', generate: 'generation', render: 'rendering', transcribe: 'transcription', translate: 'translation' };
// Some jobs have one established name for the tool; the verb-kind fallback covers the rest.
const OBJECT_KIND: Array<[RegExp, string]> = [
  [/^(?:web\s*)?(?:site|website)s?$/i, 'website builder'],
  [/^(?:web\s*)?pages?$/i, 'website builder'],
  [/^(?:video\s*)?games?$/i, 'game engine'],
  [/^logos?$/i, 'logo design'],
  [/^videos?$/i, 'video editor'],
  [/^(?:3d\s*)?models?$/i, '3D modeling'],
  [/^(?:music|songs?|beats?)$/i, 'music production'],
  [/^podcasts?$/i, 'podcast recording'],
  [/^apps?$/i, 'app builder'],
];
function singular(word: string): string {
  return /(?:ss|us|is)$/i.test(word) ? word : word.replace(/ies$/i, 'y').replace(/s$/i, '');
}
export function purposeSearch(transcript: string, thing = 'tools'): string | null {
  const text = String(transcript || '');
  const m = PURPOSE_CLAUSE.exec(text);
  if (!m) return null;
  // "to make you work better", "to help you run faster": the object is Solomon itself — self-improvement, not a job.
  if (/^(?:you|me|us|yourself|it|faster|better|more|less|smoother|quicker|efficient\w*|well)\b/i.test(m[2]!.trim())) return null;
  const verb = VERB_ROOT[m[1]!.toLowerCase()] ?? m[1]!.toLowerCase();
  const object = m[2]!.trim().replace(/\s+/g, ' ').replace(/\b(?:you|me|us|yourself|it|them|stuff|things?)\b/gi, '').trim();
  if (!object || object.split(' ').length > 4) return null;
  const named = OBJECT_KIND.find(([re]) => re.test(object))?.[1];
  const noun = named ?? `${object.split(' ').map(singular).join(' ')} ${VERB_KIND[verb] ?? verb}`;
  const free = /\bfree\b/i.test(text) && !/open[- ]source/i.test(text) ? 'free ' : '';
  const kind = /^(?:apps?|applications?|programs?|software)$/i.test(thing) ? 'software' : thing.replace(/s?$/, 's');
  return `${free}open source ${noun} ${kind}`.replace(/\s+/g, ' ').trim();
}
