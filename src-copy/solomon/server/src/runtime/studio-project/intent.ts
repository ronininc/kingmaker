// STUDIO PROJECT GRAMMAR — which turns start a background studio project, ask its status, or stop it.
//
// Measured 2026-10-07 (sbench sb-muxs13jl-p860): "go find tools to help make a AAA Rockstar grade game without
// cooking my laptop, focus on Blender mixed with open source Adobe tools as a baseline" went to the research
// lane as one web question, found nothing (the search providers were bot-blocked) and started nothing. It is a
// GOAL: find the tools, drive them on this Mac, report as it goes. This grammar claims exactly that shape.
//
// It must not steal other lanes. A goal claims only when ALL hold:
//   1. it is a directive ("go find…", "set up…", "start a project…"), never a question ("what tools should I…");
//   2. its object is tooling or a project ("tools", "apps", "toolchain", "pipeline", "studio", "project");
//   3. it names something to make (a domain in toolchain-data.ts) or a creative tool by name.
// So "make a poster for Sweet Spot" stays with the create lane, "let's create a mafia game" with the build loop,
// and "find tools near me" with places. Deterministic: no model, no network.
import { STUDIO_DOMAINS, STUDIO_GENERAL_DOMAIN, STUDIO_TOOLCHAIN, type StudioDomain, type StudioRole, type StudioToolRecord } from './toolchain-data.js';

export interface StudioGoalIntent {
  kind: 'start';
  /** The operator's words, wake prefix removed. */
  goal: string;
  title: string;
  domain: StudioDomain;
  /** Tools the operator named ("focus on Blender"). */
  named: StudioToolRecord[];
  /** Roles the operator asked for by family ("open source Adobe tools"). */
  roles: StudioRole[];
  /** The operator asked to spare the machine ("without cooking my laptop"). Always honoured on 8 GB anyway. */
  hostCare: boolean;
}
export type StudioStatusIntent = { kind: 'status'; scope: 'bare' | 'project' | 'list' };
export type StudioStopIntent = { kind: 'stop' };
export type StudioIntent = StudioGoalIntent | StudioStatusIntent | StudioStopIntent;

const WAKE = /^(?:(?:hey|ok(?:ay)?|yo)\s+)?(?:ghost|sol(?:\s+ghost)?|solomon)\b[\s,.:!-]*/i;
const POLITE = /^(?:(?:please|can you|could you|would you|i want you to|i need you to|go ahead and|now)\s+)+/i;
const QUESTION = /^(?:what|which|how|why|who|where|when|is|are|do|does|should|would|could|can)\b[^.]*\?$|^(?:what|which|how|why|should)\b/i;
const DIRECTIVE = /^(?:go\s+(?:and\s+)?)?(?:find|get|gather|scout|source|round up|hunt down|look for|pull together|put together|set up|setup|assemble|build(?: me)?|start|kick off|spin up|stand up|begin|line up)\b/i;
const OBJECT = /\b(?:tools?|apps?|applications?|software|tool ?chain|tool ?kit|pipeline|studio|stack|workflow|project)\b/i;
const ADOBE_FAMILY = /\b(?:adobe|creative cloud|photoshop|illustrator|lightroom|premiere|after effects|audition|indesign|acrobat)\b/i;
const HOST_CARE = /\b(?:without\s+(?:cooking|frying|melting|overheating|killing|burning|toasting|maxing)|(?:keep|stay)(?:ing)?\s+(?:it\s+|my\s+\w+\s+)?cool|don'?t\s+(?:overload|overheat|fry|cook)|8\s?gb|low[- ]memory|light(?:weight)?\s+on\s+(?:ram|memory))\b/i;

const ADOBE_ROLES: StudioRole[] = ['raster', 'vector', 'photo', 'video', 'compositing', 'motion', 'audio'];

export function stripWake(text: string): string {
  return String(text ?? '').trim().replace(WAKE, '').replace(POLITE, '').trim();
}

function namedTools(text: string, catalog: readonly StudioToolRecord[]): StudioToolRecord[] {
  const lower = text.toLowerCase();
  return catalog.filter((tool) => tool.names.some((name) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lower)));
}

function titleFor(goal: string, domain: StudioDomain): string {
  const make = /\b(?:make|build|create|produce|ship)\s+(?:an?\s+|the\s+|my\s+)?(.{3,60}?)(?:\s+(?:without|with|using|focus|that|so|on|in|,)\b|[,.]|$)/i.exec(goal)?.[1]?.trim();
  if (make) return `${make.replace(/\s+/g, ' ')} toolchain`;
  return domain.id === 'general' ? 'creative toolchain' : `${domain.id} toolchain`;
}

/** A directive to find tools for, or start a project making, something creative. Null for anything else. */
export function parseStudioGoal(transcript: string, catalog: readonly StudioToolRecord[] = STUDIO_TOOLCHAIN): StudioGoalIntent | null {
  const goal = stripWake(transcript);
  if (goal.length < 12 || goal.length > 600) return null;
  if (QUESTION.test(goal)) return null;
  if (!DIRECTIVE.test(goal)) return null;
  if (!OBJECT.test(goal)) return null;
  const domain = STUDIO_DOMAINS.find((d) => d.words.test(goal)) ?? null;
  const named = namedTools(goal, catalog);
  const adobe = ADOBE_FAMILY.test(goal);
  if (!domain && named.length === 0 && !adobe) return null;
  const chosen = domain ?? STUDIO_GENERAL_DOMAIN;
  const roles = [...new Set([...named.map((t) => t.role), ...(adobe ? ADOBE_ROLES : [])])];
  return { kind: 'start', goal, title: titleFor(goal, chosen), domain: chosen, named, roles, hostCare: HOST_CARE.test(goal) };
}

const BARE_STATUS = /^(?:status|status\s+(?:update|report|check)|what'?s\s+(?:the\s+)?status|any\s+(?:news|updates?))[\s?.!]*$/i;
const PROJECT_STATUS = [
  /^(?:what'?s\s+the\s+)?(?:status|progress)\s+(?:of|on)\s+(?:the|my|that|this|your)\s+(?:\w+\s+){0,3}(?:project|toolchain|pipeline|studio)[\s?.!]*$/i,
  /^(?:the\s+|my\s+)?(?:\w+\s+){0,2}(?:project|toolchain|pipeline|studio)\s+status[\s?.!]*$/i,
  /^how(?:'s|\s+is|\s+are)\s+(?:the|my|that|this|your)\s+(?:\w+\s+){0,3}(?:project|toolchain|pipeline|studio)\s+(?:going|coming|doing|looking)(?:\s+along)?[\s?.!]*$/i,
  /^(?:is|are)\s+(?:the|my|that|this)\s+(?:\w+\s+){0,3}(?:project|toolchain|pipeline)\s+(?:done|ready|finished)(?:\s+yet)?[\s?.!]*$/i,
  /^what\s+(?:have\s+you|did\s+you)\s+(?:made|make|built|build|found|find)\s+(?:so\s+far)?[\s?.!]*$/i,
];
const LIST_STATUS = /^(?:what(?:'s|\s+is|\s+are)?\s+(?:are\s+)?you\s+(?:working\s+on|doing)(?:\s+(?:right\s+now|now|in\s+the\s+background))?|what(?:'s|\s+is)\s+(?:still\s+)?running)[\s?.!]*$/i;
const STOP = /^(?:stop|cancel|halt|kill|end|abort|pause)\s+(?:the|my|that|this)\s+(?:\w+\s+){0,3}(?:project|toolchain|pipeline|studio(?:\s+project)?)[\s.!]*$/i;

/** "ghost, status", "how's the game project going", "stop the project". Null for anything else. */
export function parseStudioFollowUp(transcript: string): StudioStatusIntent | StudioStopIntent | null {
  const text = stripWake(transcript).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (STOP.test(text)) return { kind: 'stop' };
  if (BARE_STATUS.test(text)) return { kind: 'status', scope: 'bare' };
  if (PROJECT_STATUS.some((rx) => rx.test(text))) return { kind: 'status', scope: 'project' };
  if (LIST_STATUS.test(text)) return { kind: 'status', scope: 'list' };
  return null;
}
