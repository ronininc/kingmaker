// TOOL DISCOVERY is research, never an engine. "Find open source tools to make you work better on an
// M3 8GB Mac" was flown to God's Eye as a *place*, and "go find two open source tools … help you with your
// graphic design" was sent to the design engine as a poster (2026-09-28 live voice). A request to FIND /
// RECOMMEND / LIST software-like things is a research question about the world's tools, whatever domain
// words ("graphic design", "on a Mac", "in the sandbox") ride along. Checked early, before engine grammar.

const DISCOVERY_VERB = /\b(?:find|search\s+(?:for|out)?|look\s+(?:for|up|into)|hunt\s+(?:for|down)|dig\s+up|recommend|suggest|research|scout|discover|list|compare|evaluate|review|what\s+are\s+(?:the\s+)?(?:best|top|good|some)|which\s+(?:are\s+the\s+)?(?:best|top)|are\s+there\s+(?:any\s+)?)\b/i;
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
  [/\b(?:the\s+)?god'?s\s+eye\b/gi, 'CesiumJS 3D globe live data visualisation'],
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
  // No self-part named: keep the operator's words, minus self-references and filler lead-ins.
  let q = text.replace(/\b(?:go\s+out\s+and|please|can you|could you|i want you to|i need you to)\b/gi, ' ');
  for (const [pattern, meaning] of SELF_PARTS) q = q.replace(pattern, meaning === 'a local AI assistant' ? 'a local AI assistant' : meaning);
  q = q.replace(/\s+/g, ' ').replace(/[.?!]+$/, '').trim();
  if (!/open[- ]source/i.test(q)) q = `open source ${q}`;
  if (!/\b(?:mac|apple silicon|m[1-4]\b|8\s?gb)/i.test(q)) q = `${q} on an ${device}`;
  return q;
}
