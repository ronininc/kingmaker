// ── BUILD VOICE ─────────────────────────────────────────────────────────────────────────────────
//
// The conversation side of the build loop:
//   "let's create a mafia game"          → start the interview (asks the first question)
//   <answers>                             → one slot per turn; "you decide" takes the default
//   "just build it" / "surprise me"       → fill the rest with defaults and start building
//   "how's the build going" / "build status" → progress from the job file
//   "play it" / "run the game"            → launch the finished project in Godot
//   "retry the build"                     → resume a failed build at its failed chunk
//   "cancel the build"                    → drop the interview
// Pure parsing + a small durable interview store; the service calls it and speaks the result.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDataRoot } from '../../utils/runtime-paths.js';
import { GAME_INTERVIEW, type Spec } from './game-blueprint.js';
import {
  describeBuild, latestBuildJob, runBuildJob, startBuildJob, type BuildJob, type ChunkInventor, ollamaInventor,
} from './build-loop.js';
import { launchGodotProject } from './godot-window.js';

export interface Interview {
  kind: 'game';
  seed: string;
  answers: Spec;
  asked: string | null;
  startedAt: string;
}

const START = /\b(?:create|make|build|design|develop|code|program)\b[^.?!]{0,60}?\b(?:video\s*)?game\b/i;
// Asking ABOUT making a game is research, not an order to build one: "go find tools to help make a AAA game"
// (2026-10-07 sbench: the build interview asked for the premise instead of searching), "what engines can I use
// to build a game", "how do I make a game". The make-clause is the object of a request for tools/how-to.
const ABOUT_MAKING = /\b(?:tools?|software|apps?|programs?|engines?|resources?|librar(?:y|ies)|assets?|plugins?|add-?ons?|frameworks?|pipelines?|workflows?|tutorials?|courses?|guides?|ways?)\b[^.?!]{0,40}?\b(?:create|make|build|design|develop|code|program)\b|\bhow\s+(?:do|does|can|could|would|should|to)\b[^.?!]{0,20}?\b(?:create|make|build|design|develop|code|program)\b|^(?:(?:hey\s+)?solomon[,\s]+)?(?:go\s+)?(?:find|search|look\s+(?:up|for|into)|research|recommend|suggest|compare|list)\b/i;
const START_LEAD = /^(?:(?:hey\s+)?solomon[,\s]+)?(?:let'?s|lets|i\s+(?:want|wanna|would\s+like)\s+(?:to|you\s+to)|can\s+you|could\s+you|please|help\s+me|we\s+should|go\s+ahead\s+and)?\s*/i;
const DEFAULT_ALL = /\b(?:just\s+build\s+it|surprise\s+me|you\s+decide\s+(?:everything|the\s+rest|it\s+all)|use\s+(?:the\s+)?defaults?|skip\s+the\s+questions|go\s+ahead\s+and\s+build)\b/i;
const DEFAULT_ONE = /^(?:you\s+(?:decide|choose|pick)|your\s+call|dealer'?s\s+choice|whatever(?:\s+you\s+think)?|up\s+to\s+you|doesn'?t\s+matter|no\s+preference|any|idk|i\s+don'?t\s+know)[.!]?$/i;
const STATUS = /\b(?:build\s+status|status\s+of\s+(?:the\s+)?(?:build|game)|how(?:'?s|\s+is)\s+(?:the|my)\s+(?:build|game)(?:\s+(?:going|coming(?:\s+along)?))?|progress\s+on\s+(?:the\s+)?(?:build|game))\b/i;
const PLAY = /^(?:(?:ok(?:ay)?|now|great|nice)[,\s]+)?(?:play|run|launch|open|start)\s+(?:it|the\s+game|my\s+game|that)\b/i;
const RETRY = /\b(?:retry|resume|restart|continue)\s+(?:the\s+)?build\b/i;
const CANCEL = /\b(?:cancel|stop|forget|drop|scrap)\s+(?:the\s+)?(?:build|game|interview|questions)\b/i;

export type BuildVoiceIntent =
  | { kind: 'start'; seed: string }
  | { kind: 'answer'; text: string }
  | { kind: 'default-all' }
  | { kind: 'status' }
  | { kind: 'play' }
  | { kind: 'retry' }
  | { kind: 'cancel' };

/** The genre/subject in the operator's own words: "a mafia game" → "mafia". */
export function buildSeed(transcript: string): string {
  const m = /\b(?:a|an|the|my|our)?\s*([a-z][\w' -]{1,40}?)\s+(?:video\s*)?game\b/i.exec(String(transcript || '').replace(START_LEAD, ''));
  const raw = (m?.[1] ?? '').replace(/\b(?:create|make|build|design|develop|code|program|a|an|the|me|us|new|simple|small|little|cool|fun|quick)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  return raw.slice(0, 40);
}

/** Parse a turn against the build loop. `interview` is this conversation's open interview, if any. */
export function parseBuildVoiceIntent(transcript: string, interview: Interview | null): BuildVoiceIntent | null {
  const text = String(transcript || '').trim();
  if (!text) return null;
  if (CANCEL.test(text) && interview) return { kind: 'cancel' };
  if (STATUS.test(text)) return { kind: 'status' };
  if (RETRY.test(text)) return { kind: 'retry' };
  if (PLAY.test(text)) return { kind: 'play' };
  if (interview) {
    if (DEFAULT_ALL.test(text)) return { kind: 'default-all' };
    return { kind: 'answer', text };
  }
  if (START.test(text) && !ABOUT_MAKING.test(text)) return { kind: 'start', seed: buildSeed(text) };
  return null;
}

// ── Durable interview store (tenant + conversation) ─────────────────────────────────────────────
const storeFile = () => join(getDataRoot(), 'build-loop', 'interviews.json');
let cache: Record<string, Interview> | null = null;
const key = (tenantId: string, conversationId: string) => `${tenantId}␟${conversationId}`;
function load(): Record<string, Interview> {
  if (cache) return cache;
  try { cache = existsSync(storeFile()) ? JSON.parse(readFileSync(storeFile(), 'utf8')) : {}; } catch { cache = {}; }
  return cache!;
}
function persist(): void {
  mkdirSync(join(getDataRoot(), 'build-loop'), { recursive: true });
  writeFileSync(storeFile(), JSON.stringify(load(), null, 2));
}
const INTERVIEW_TTL_MS = 30 * 60 * 1000;
export function getInterview(tenantId: string, conversationId: string, now = Date.now()): Interview | null {
  const hit = load()[key(tenantId, conversationId)] ?? null;
  // A stale interview must not swallow unrelated commands as "answers".
  if (hit && now - Date.parse(hit.startedAt) > INTERVIEW_TTL_MS) {
    setInterview(tenantId, conversationId, null);
    return null;
  }
  return hit;
}
function setInterview(tenantId: string, conversationId: string, interview: Interview | null): void {
  const all = load();
  if (interview) all[key(tenantId, conversationId)] = interview; else delete all[key(tenantId, conversationId)];
  persist();
}

function nextSlot(interview: Interview) {
  return GAME_INTERVIEW.find((s) => !(s.id in interview.answers)) ?? null;
}

function fillDefaults(interview: Interview): Spec {
  const spec: Spec = { ...interview.answers };
  for (const slot of GAME_INTERVIEW) if (!(slot.id in spec)) spec[slot.id] = slot.fallback(interview.seed);
  return spec;
}

export interface BuildTurn {
  spoken: string;
  /** Set when this turn started a build. */
  job?: BuildJob;
  /** True while an interview is waiting for the operator's next answer. */
  awaiting?: boolean;
}

/** Run one build-loop turn. `inventor` is injectable for tests. */
export function handleBuildTurn(
  input: { tenantId: string; userId: string; conversationId: string },
  intent: BuildVoiceIntent,
  inventor: ChunkInventor = ollamaInventor,
): BuildTurn {
  const { tenantId, userId, conversationId } = input;
  const open = getInterview(tenantId, conversationId);

  const begin = (interview: Interview): BuildTurn => {
    setInterview(tenantId, conversationId, null);
    const spec = fillDefaults(interview);
    const job = startBuildJob({ tenantId, userId, conversationId, seed: interview.seed, spec }, inventor);
    return {
      spoken: `Got it. I'm building your ${interview.seed ? `${interview.seed} ` : ''}game now, one section at a time: concept, districts, characters, then missions, each checked against the last. It runs on this machine, so it takes a few minutes. Say "build status" anytime, and "play it" when it's done.`,
      job,
    };
  };

  switch (intent.kind) {
    case 'start': {
      const interview: Interview = { kind: 'game', seed: intent.seed, answers: {}, asked: GAME_INTERVIEW[0].id, startedAt: new Date().toISOString() };
      setInterview(tenantId, conversationId, interview);
      return { spoken: `Let's build it${intent.seed ? `: a ${intent.seed} game` : ''}. A few quick questions first; say "you decide" to any of them, or "just build it" to skip ahead. ${GAME_INTERVIEW[0].question}`, awaiting: true };
    }
    case 'answer': {
      if (!open) return { spoken: 'There is no build interview open. Say something like "let\'s create a mafia game" to start one.' };
      const slot = GAME_INTERVIEW.find((s) => s.id === open.asked) ?? nextSlot(open);
      if (slot) open.answers[slot.id] = DEFAULT_ONE.test(intent.text.trim()) ? slot.fallback(open.seed) : intent.text.trim().slice(0, 400);
      const next = nextSlot(open);
      if (!next) return begin(open);
      open.asked = next.id;
      setInterview(tenantId, conversationId, open);
      return { spoken: next.question, awaiting: true };
    }
    case 'default-all': {
      if (!open) return { spoken: 'There is no build interview open yet. Tell me what to build first.' };
      return begin(open);
    }
    case 'cancel': {
      setInterview(tenantId, conversationId, null);
      return { spoken: 'Okay, I dropped that build.' };
    }
    case 'status': {
      const job = latestBuildJob(tenantId, conversationId);
      return { spoken: job ? describeBuild(job) : 'Nothing is being built right now.' };
    }
    case 'retry': {
      const job = latestBuildJob(tenantId, conversationId);
      if (!job) return { spoken: 'There is no build to retry.' };
      if (job.status !== 'failed') return { spoken: describeBuild(job) };
      job.status = 'running';
      job.error = undefined;
      // runBuildJob reloads from disk; persist the reset first.
      writeFileSync(join(getDataRoot(), 'build-loop', 'jobs', `${job.id}.json`), JSON.stringify(job, null, 2));
      void runBuildJob(job.id, inventor);
      return { spoken: `Retrying ${job.title} from the section that failed.` };
    }
    case 'play': {
      const job = latestBuildJob(tenantId, conversationId);
      if (!job) return { spoken: 'There is no game built yet.' };
      if (job.status !== 'done') return { spoken: `Not ready yet. ${describeBuild(job)}` };
      const launched = launchGodotProject(job.projectDir);
      return { spoken: launched.ok ? `Opening ${job.title} in Godot. Arrow keys to walk, Enter to talk.` : `I couldn't open it: ${launched.detail}` };
    }
    default:
      return { spoken: '' };
  }
}
