// IMPUNITY LICENCE GATE — "can Solomon use this with impunity?"
//
// The operator's bar (2026-10-01) for anything Solomon reaches for when a task is too much for the machine it
// is on: open source, and a licence that lets Solomon use it — and sell what it makes — with no conditions
// beyond a notice. That is NARROWER than the two gates that already exist, on purpose:
//   • code-licence-gate.ts          can this code ship inside a product we sell? (GPL across a process boundary: yes)
//   • media-weights-licence-gate.ts can we sell what this weight generates? (OpenRAIL with acknowledgement: yes)
// Here there is no acknowledgement path and no boundary trick. A licence passes only when it is permissive
// (MIT, Apache-2.0, BSD-2/3-Clause, ISC, MPL-2.0, Zlib, BSL-1.0, CC-BY-4.0) or public domain (CC0, Unlicense,
// 0BSD, MIT-0). Everything else is REJECTED, and the reason is named so the map can say it:
//   NON_COMMERCIAL     CC-BY-NC*, FLUX.1/2-dev, Coqui CPML — commercial use is forbidden outright
//   RESEARCH_ONLY      Qwen Research, Mistral Research — research/evaluation only
//   CUSTOM_RESTRICTED  Llama community, Skywork community, Tongyi Qianwen, Tencent Hunyuan, Stability community,
//                      BUSL, Elastic, SSPL, Commons Clause, PolyForm, Remotion — source-available on someone's terms
//   USE_RESTRICTED     OpenRAIL / RAIL-M / CreativeML / BigCode OpenRAIL-M / DeepSeek — field-of-use schedules
//   REVOCABLE          Gemma terms — the licensor reserves the right to restrict use remotely
//   COPYLEFT           GPL / AGPL / LGPL / CC-BY-SA / EUPL / EPL … — obligations attach to what Solomon makes
//   UNKNOWN            NOASSERTION / "other" / unrecognised — nobody here has read it
// Unknown is rejected, not assumed — the same doctrine as the other two gates. Restrictive patterns are
// checked BEFORE the permissive allowlist, so "MIT + Commons Clause" or a Llama licence that quotes MIT text
// can never read as MIT.
//
// A TOOL is clear only when everything it brings is clear: its own code licence AND every weight it runs by
// default AND every component it bundles (ffmpeg.wasm's wrapper is MIT; the ffmpeg core it ships is GPL).

import { isSpdxExpression, parseSpdxExpression } from './code-licence-gate.js';

export type ImpunityFamily =
  | 'PERMISSIVE'
  | 'PUBLIC_DOMAIN'
  | 'NON_COMMERCIAL'
  | 'RESEARCH_ONLY'
  | 'CUSTOM_RESTRICTED'
  | 'USE_RESTRICTED'
  | 'REVOCABLE'
  | 'COPYLEFT'
  | 'UNKNOWN';

export interface ImpunityVerdict {
  clear: boolean;
  family: ImpunityFamily;
  /** The SPDX id when one exists, otherwise the licence as stated. */
  licence: string;
  /** One plain sentence: why it passes, or exactly why it does not. */
  reason: string;
  /** What using it still asks of Solomon (a notice) — never a blocker. Null when rejected or none. */
  obligation: string | null;
}

const NOTICE = 'Keep the copyright line and licence text with any copy.';
const CLEAR: Record<string, { family: 'PERMISSIVE' | 'PUBLIC_DOMAIN'; obligation: string | null }> = {
  'MIT': { family: 'PERMISSIVE', obligation: NOTICE },
  'Apache-2.0': { family: 'PERMISSIVE', obligation: `${NOTICE} Ship the upstream NOTICE file if there is one and state changes.` },
  'BSD-2-Clause': { family: 'PERMISSIVE', obligation: NOTICE },
  'BSD-3-Clause': { family: 'PERMISSIVE', obligation: `${NOTICE} Do not use the authors' names to endorse the product.` },
  'ISC': { family: 'PERMISSIVE', obligation: NOTICE },
  'MPL-2.0': { family: 'PERMISSIVE', obligation: 'File-level: modified MPL files keep their notices and stay MPL; nothing else is affected.' },
  'Zlib': { family: 'PERMISSIVE', obligation: 'Do not misrepresent the origin; keep the notice in source copies.' },
  'BSL-1.0': { family: 'PERMISSIVE', obligation: 'Keep the licence text with source copies.' },
  'CC-BY-4.0': { family: 'PERMISSIVE', obligation: 'Credit the author and link the licence.' },
  'MIT-0': { family: 'PUBLIC_DOMAIN', obligation: null },
  '0BSD': { family: 'PUBLIC_DOMAIN', obligation: null },
  'Unlicense': { family: 'PUBLIC_DOMAIN', obligation: null },
  'CC0-1.0': { family: 'PUBLIC_DOMAIN', obligation: null },
};

/** Lower-cased spellings registries, model cards and Ollama use → the SPDX id. Exact matches only. */
const ALIASES: Record<string, string> = {
  'mit': 'MIT', 'expat': 'MIT', 'the mit license': 'MIT', 'mit license': 'MIT',
  'apache-2.0': 'Apache-2.0', 'apache 2.0': 'Apache-2.0', 'apache2': 'Apache-2.0', 'apache-2': 'Apache-2.0', 'apache license 2.0': 'Apache-2.0',
  'apache license, version 2.0': 'Apache-2.0', 'apache license version 2.0': 'Apache-2.0', 'apache software license': 'Apache-2.0',
  'bsd-2-clause': 'BSD-2-Clause', 'bsd 2-clause': 'BSD-2-Clause', 'simplified bsd': 'BSD-2-Clause', 'freebsd': 'BSD-2-Clause',
  'bsd-3-clause': 'BSD-3-Clause', 'bsd 3-clause': 'BSD-3-Clause', 'new bsd': 'BSD-3-Clause', 'modified bsd': 'BSD-3-Clause', 'bsd-3-clause-clear': 'BSD-3-Clause',
  'isc': 'ISC', 'mpl-2.0': 'MPL-2.0', 'mozilla public license 2.0': 'MPL-2.0', 'zlib': 'Zlib', 'bsl-1.0': 'BSL-1.0', 'boost software license 1.0': 'BSL-1.0',
  'cc-by-4.0': 'CC-BY-4.0', 'mit-0': 'MIT-0', '0bsd': '0BSD', 'unlicense': 'Unlicense', 'the unlicense': 'Unlicense', 'cc0-1.0': 'CC0-1.0', 'cc0': 'CC0-1.0',
};

interface RestrictedRule { test: RegExp; family: ImpunityFamily; licence: string; why: string }

/** Checked first, against licence NAMES/ids. Order matters: the most specific restriction wins. */
const RESTRICTED_NAMES: RestrictedRule[] = [
  { test: /cc[-_ ]?by[-_ ]?nc|non[-_ ]?commercial|noncommercial/i, family: 'NON_COMMERCIAL', licence: 'CC-BY-NC', why: 'it forbids commercial use' },
  { test: /flux[-_. ]?[12][-_. ]?dev/i, family: 'NON_COMMERCIAL', licence: 'FLUX-dev non-commercial', why: 'the FLUX dev licence forbids commercial use' },
  { test: /coqui|\bcpml\b/i, family: 'NON_COMMERCIAL', licence: 'Coqui CPML', why: 'the Coqui Public Model Licence is non-commercial' },
  { test: /qwen[-_ ]?research|research[-_ ]?(?:only|licen[cs]e|use)|mistral[-_ ]?research|\bmrl\b|academic[-_ ]?(?:only|use|licen[cs]e)/i, family: 'RESEARCH_ONLY', licence: 'research-only', why: 'it is for research and evaluation only' },
  { test: /gemma|health[-_ ]?ai[-_ ]?developer/i, family: 'REVOCABLE', licence: 'Gemma Terms of Use', why: 'Google reserves the right to restrict use, and a prohibited-use policy it can change is part of the terms' },
  { test: /llama/i, family: 'CUSTOM_RESTRICTED', licence: 'Llama Community License', why: "Meta's community licence caps use at 700M monthly users without permission and binds an acceptable-use policy" },
  { test: /skywork/i, family: 'CUSTOM_RESTRICTED', licence: 'Skywork Community License', why: "Skywork's community licence is custom terms, not an open-source licence" },
  { test: /tongyi|qianwen|\bqwen[-_ ]?licen[cs]e/i, family: 'CUSTOM_RESTRICTED', licence: 'Tongyi Qianwen License', why: "large-scale commercial use needs Alibaba's permission" },
  { test: /hunyuan|tencent/i, family: 'CUSTOM_RESTRICTED', licence: 'Tencent Hunyuan Community License', why: 'it carries territory and scale restrictions' },
  { test: /stability[-_ ]?(?:ai[-_ ]?)?community|stabilityai/i, family: 'CUSTOM_RESTRICTED', licence: 'Stability AI Community License', why: 'commercial use is capped by revenue' },
  { test: /deepseek/i, family: 'USE_RESTRICTED', licence: 'DeepSeek License', why: 'it attaches use-based restrictions to the model and its outputs' },
  { test: /open[-_ ]?rail|(?:^|[^a-z])rail[-_ ]?[ms]?(?:$|[^a-z])|creativeml|bigscience|bigcode/i, family: 'USE_RESTRICTED', licence: 'OpenRAIL', why: 'a responsible-AI licence carries field-of-use restrictions to every use' },
  { test: /busl|business[-_ ]?source/i, family: 'CUSTOM_RESTRICTED', licence: 'BUSL-1.1', why: 'production use is restricted until its change date' },
  { test: /elastic[-_ ]?licen|\belv2\b|sspl|server[-_ ]?side[-_ ]?public/i, family: 'CUSTOM_RESTRICTED', licence: 'Elastic/SSPL', why: 'it restricts offering the software as a service' },
  { test: /commons[-_ ]?clause|polyform|fair[-_ ]?source|\bfsl[-_]|remotion|confluent[-_ ]?community|redis[-_ ]?source/i, family: 'CUSTOM_RESTRICTED', licence: 'source-available', why: 'it is source-available with commercial restrictions, not open source' },
  { test: /cc[-_ ]?by[-_ ]?(?:nc[-_ ]?)?nd/i, family: 'CUSTOM_RESTRICTED', licence: 'CC-BY-ND', why: 'it forbids derivative works' },
  { test: /agpl|gnu[-_ ]?affero/i, family: 'COPYLEFT', licence: 'AGPL', why: 'AGPL obligations reach network use of anything built on it' },
  { test: /lgpl|gnu[-_ ]?lesser/i, family: 'COPYLEFT', licence: 'LGPL', why: 'LGPL obligations attach when it is bundled' },
  { test: /(?:^|[^a-z])gpl|gnu[-_ ]?general/i, family: 'COPYLEFT', licence: 'GPL', why: 'GPL obligations attach to the whole work it is combined with' },
  { test: /cc[-_ ]?by[-_ ]?sa|eupl|(?:^|[^a-z])osl[-_ ]|cecill|(?:^|[^a-z])epl[-_ ]|cddl/i, family: 'COPYLEFT', licence: 'copyleft', why: 'share-alike obligations attach to derived work' },
];

/** Checked first, against licence TEXT (Ollama /api/show `license`, a fetched LICENSE file). */
const RESTRICTED_TEXT: RestrictedRule[] = [
  { test: /attribution[-\s]?non[-\s]?commercial|non[-\s]?commercial\s+(?:use|purposes)\s+only|for\s+non[-\s]?commercial\s+purposes/i, family: 'NON_COMMERCIAL', licence: 'non-commercial', why: 'its terms forbid commercial use' },
  { test: /qwen\s+research\s+licen[cs]e/i, family: 'RESEARCH_ONLY', licence: 'qwen-research', why: 'the Qwen Research licence is non-commercial (research and evaluation only)' },
  { test: /mistral\s+(?:ai\s+)?research\s+licen[cs]e/i, family: 'RESEARCH_ONLY', licence: 'Mistral Research License', why: 'it is for research only' },
  { test: /gemma\s+terms\s+of\s+use/i, family: 'REVOCABLE', licence: 'Gemma Terms of Use', why: 'Google reserves the right to restrict use, and a prohibited-use policy it can change is part of the terms' },
  { test: /llama\s*\d*(?:\.\d+)?\s+community\s+licen[cs]e/i, family: 'CUSTOM_RESTRICTED', licence: 'Llama Community License', why: "Meta's community licence caps use at 700M monthly users without permission and binds an acceptable-use policy" },
  { test: /tongyi\s+qianwen\s+licen[cs]e/i, family: 'CUSTOM_RESTRICTED', licence: 'Tongyi Qianwen License', why: "large-scale commercial use needs Alibaba's permission" },
  { test: /skywork\s+(?:community\s+)?licen[cs]e/i, family: 'CUSTOM_RESTRICTED', licence: 'Skywork Community License', why: "Skywork's community licence is custom terms, not an open-source licence" },
  { test: /deepseek\s+licen[cs]e/i, family: 'USE_RESTRICTED', licence: 'DeepSeek License', why: 'it attaches use-based restrictions to the model and its outputs' },
  { test: /open\s*rail|responsible\s+ai\s+licen[cs]e/i, family: 'USE_RESTRICTED', licence: 'OpenRAIL', why: 'a responsible-AI licence carries field-of-use restrictions to every use' },
  { test: /business\s+source\s+licen[cs]e/i, family: 'CUSTOM_RESTRICTED', licence: 'BUSL-1.1', why: 'production use is restricted until its change date' },
  { test: /commons\s+clause/i, family: 'CUSTOM_RESTRICTED', licence: 'Commons Clause', why: 'the Commons Clause forbids selling the software' },
  { test: /gnu\s+affero\s+general\s+public\s+licen[cs]e/i, family: 'COPYLEFT', licence: 'AGPL-3.0', why: 'AGPL obligations reach network use of anything built on it' },
  { test: /gnu\s+lesser\s+general\s+public\s+licen[cs]e/i, family: 'COPYLEFT', licence: 'LGPL', why: 'LGPL obligations attach when it is bundled' },
  { test: /gnu\s+general\s+public\s+licen[cs]e/i, family: 'COPYLEFT', licence: 'GPL', why: 'GPL obligations attach to the whole work it is combined with' },
];

/** Permissive licence TEXT signatures — only consulted when no restriction matched. */
const CLEAR_TEXT: Array<{ test: RegExp; id: (text: string) => string }> = [
  { test: /apache\s+licen[cs]e,?\s+version\s+2\.0/i, id: () => 'Apache-2.0' },
  { test: /mozilla\s+public\s+licen[cs]e,?\s+(?:version|v\.?)\s*2\.0/i, id: () => 'MPL-2.0' },
  { test: /permission\s+is\s+hereby\s+granted,\s+free\s+of\s+charge/i, id: () => 'MIT' },
  { test: /redistribution\s+and\s+use\s+in\s+source\s+and\s+binary\s+forms/i, id: (t) => (/endorse\s+or\s+promote/i.test(t) ? 'BSD-3-Clause' : 'BSD-2-Clause') },
  { test: /permission\s+to\s+use,\s+copy,\s+modify,\s+and\/or\s+distribute\s+this\s+software\s+for\s+any\s+purpose\s+with\s+or\s+without\s+fee/i, id: () => 'ISC' },
  { test: /free\s+and\s+unencumbered\s+software\s+released\s+into\s+the\s+public\s+domain/i, id: () => 'Unlicense' },
  { test: /creative\s+commons\s+(?:legal\s+code\s+)?cc0/i, id: () => 'CC0-1.0' },
];

function rejected(family: ImpunityFamily, licence: string, why: string): ImpunityVerdict {
  return { clear: false, family, licence, reason: `${licence}: rejected — ${why}.`, obligation: null };
}

function unknown(stated: string, detail?: string): ImpunityVerdict {
  const shown = stated || 'no licence stated';
  return {
    clear: false, family: 'UNKNOWN', licence: shown,
    reason: `${shown}: rejected — ${detail ?? 'not a licence this runtime recognises, so nobody here has read it'}. It is not assumed to be open.`,
    obligation: null,
  };
}

function clearVerdict(id: string): ImpunityVerdict {
  const entry = CLEAR[id]!;
  return {
    clear: true, family: entry.family, licence: id,
    reason: `${id}: clear — ${entry.family === 'PUBLIC_DOMAIN' ? 'public-domain dedication, no conditions' : 'permissive, unrestricted commercial use'}.`,
    obligation: entry.obligation,
  };
}

function classifyLeaf(raw: string): ImpunityVerdict {
  const stated = String(raw ?? '').trim();
  const lower = stated.toLowerCase().replace(/\s+/g, ' ');
  if (!lower || lower === 'noassertion' || lower === 'other' || lower === 'none' || lower === 'unknown' || lower === 'custom') {
    return unknown(stated, lower === 'noassertion' ? 'GitHub could not identify this licence, so nobody here has read it' : undefined);
  }
  const restricted = RESTRICTED_NAMES.find((rule) => rule.test.test(lower));
  if (restricted) return rejected(restricted.family, stated, restricted.why);
  const bare = lower.replace(/ licen[cs]e$/, '');
  const id = Object.keys(CLEAR).find((key) => key.toLowerCase() === lower || key.toLowerCase() === bare) ?? ALIASES[lower] ?? ALIASES[bare];
  return id ? clearVerdict(id) : unknown(stated);
}

type SpdxNode = Extract<ReturnType<typeof parseSpdxExpression>, { ok: true }>['node'];

function evaluateSpdx(node: SpdxNode): ImpunityVerdict {
  if (node.kind === 'id') {
    // An SPDX exception only ever ADDS permissions; it never makes a copyleft licence permissive here.
    return classifyLeaf(node.id);
  }
  const left = evaluateSpdx(node.left);
  const right = evaluateSpdx(node.right);
  if (node.kind === 'or') {
    // The licensee may choose: any clear branch clears it (public domain preferred).
    const choice = [left, right].filter((v) => v.clear).sort((a, b) => Number(b.family === 'PUBLIC_DOMAIN') - Number(a.family === 'PUBLIC_DOMAIN'))[0];
    if (choice) return { ...choice, reason: `${choice.licence} (chosen from an OR): ${choice.reason.replace(/^[^:]+:\s*/, '')}` };
    return { ...left, reason: `every option is rejected — ${left.reason} ${right.reason}` };
  }
  // AND: every licence applies at once — one rejection rejects the whole.
  const blocked = [left, right].find((v) => !v.clear);
  if (blocked) return { ...blocked, reason: `all of an AND apply at once — ${blocked.reason}` };
  const obligations = [left.obligation, right.obligation].filter(Boolean).join(' ');
  return {
    clear: true,
    family: left.family === 'PUBLIC_DOMAIN' && right.family === 'PUBLIC_DOMAIN' ? 'PUBLIC_DOMAIN' : 'PERMISSIVE',
    licence: `${left.licence} AND ${right.licence}`,
    reason: `${left.licence} AND ${right.licence}: clear — both permissive.`,
    obligation: obligations || null,
  };
}

/** Classify a licence NAME or SPDX id/expression (GitHub spdx_id, HF `license:`, a seed's declared licence). */
export function classifyImpunityLicence(raw: string | null | undefined): ImpunityVerdict {
  const stated = String(raw ?? '').trim();
  if (stated && isSpdxExpression(stated)) {
    const parsed = parseSpdxExpression(stated);
    if (!parsed.ok) return unknown(stated, `it looks like an SPDX expression but does not parse (${parsed.error})`);
    return evaluateSpdx(parsed.node);
  }
  return classifyLeaf(stated);
}

/** Classify licence TEXT (Ollama /api/show `license`, a LICENSE file). Restrictions are looked for first. */
export function classifyLicenceText(text: string | null | undefined): ImpunityVerdict {
  const body = String(text ?? '');
  if (!body.trim()) return unknown('', 'no licence text was available to read');
  const restricted = RESTRICTED_TEXT.find((rule) => rule.test.test(body));
  if (restricted) return rejected(restricted.family, restricted.licence, restricted.why);
  const permissive = CLEAR_TEXT.find((rule) => rule.test.test(body));
  if (permissive) return clearVerdict(permissive.id(body));
  return unknown(body.split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 60) ?? '', 'the licence text matches no licence this runtime has read');
}

export interface ToolComponent {
  name: string;
  /** 'weights' = a model it runs by default; 'bundled' = code it ships inside itself. */
  role: 'weights' | 'bundled';
  licence: string | null;
}

export interface ToolClearance {
  clear: boolean;
  code: ImpunityVerdict;
  components: Array<ToolComponent & { verdict: ImpunityVerdict }>;
  /** Plain: why it is clear, or the first thing that blocks it. */
  reason: string;
}

/** A tool is usable with impunity only when its code AND everything it runs or bundles is clear. */
export function clearToolForImpunity(input: { name: string; codeLicence: string | null; components?: ToolComponent[] }): ToolClearance {
  const code = classifyImpunityLicence(input.codeLicence);
  const components = (input.components ?? []).map((c) => ({ ...c, verdict: classifyImpunityLicence(c.licence) }));
  if (!code.clear) return { clear: false, code, components, reason: `${input.name} — ${code.reason}` };
  const blocker = components.find((c) => !c.verdict.clear);
  if (blocker) {
    return {
      clear: false, code, components,
      reason: `${input.name} is ${code.licence}, but the ${blocker.role === 'weights' ? 'model it runs' : 'component it bundles'} (${blocker.name}) is ${blocker.verdict.reason.replace(/^[^:]+:\s*/, '')}`,
    };
  }
  return { clear: true, code, components, reason: `${input.name}: ${code.licence}${components.length ? ` with ${components.map((c) => `${c.name} (${c.verdict.licence})`).join(', ')}` : ''} — usable with impunity.` };
}
