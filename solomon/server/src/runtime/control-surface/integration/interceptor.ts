// WP5 — the control-surface turn interceptor (CS_KEYS.interceptor).
//
// Every conversation turn is offered here BEFORE any legacy lane can read it (routes/
// conversation.ts calls this right after the input rails). The order is fixed (architecture D3):
//
//   (i)   Kill switch. "Solomon, stand down" disarms for ANY principal (the broker cancels every
//         pending proposal). "Arm yourself" re-arms only for a principal that can authorize.
//   (i-a2) The comms autopilot by voice (comms-autopilot-voice.ts): start/stop/status run on the owner's word; "send
//         the acks" is a broker proposal over the exact queue. Owner only. Before (ii) so "stop handling my comms" is
//         not read as a NEGATE.
//   (i-b) File cleanup by voice (providers/files/cleanup-turn.ts): a request to delete named files ("delete my old
//         Blender versions"), an answer to one of its own open questions ("all except the latest", "no, only 4.2"),
//         or "delete them" / "put them back" once something is staged. It claims only its own words; a bare
//         yes/cancel always falls through to (ii), and its read-backs are broker proposals that (ii) resolves.
//   (i-c) Files into Google Drive by voice (providers/drive/drive-turn.ts): "put the backup files on my desktop into my
//         google drive", an answer to one of its own open questions (which file / account / folder, "make a new one
//         called X", "yes, create it"), or a correction of its pending read-back ("no, put it in Backups"). A yes is
//         claimed only as the answer to its own "Should I create it?" with no broker proposal waiting; its read-backs
//         are broker proposals (YELLOW drive.upload) that (ii) resolves.
//   (ii)  A reply-shaped utterance (the ONE reply grammar, parseReply):
//           - a broker proposal is pending for this tenant+user → broker.resolveReply;
//           - otherwise an AFFIRM/CHALLENGE from an enforced principal that cannot authorize is
//             refused HERE, so no legacy yes-resolver (pending-intent, production resume, the
//             showcase/login/comms confirmations, route-dispatch paths we do not own) ever sees it;
//           - otherwise the legacy path handles it (null).
//   (ii-fw) The owner's answer to a pending feature-watch / capability-gap ask (feature-watch-voice.ts): after the
//         broker had nothing to resolve, "yes, propose it" / "not now" / "skip it" record the decision through the
//         card's own decideFeatureWatchAsk. A generic "yes"/"no" counts only on the turn right after the ask was heard.
//   (ii-a) The owner's word on an open CRM bot ask ("approve them", "start wholesale") → a broker PROPOSAL with
//         a read-back (solomon-bot-orders.ts); only an authorizing principal gets one, and only the owner's yes runs it.
//   (ii-b) A goal write the goal grammar binds (goals.capture, a status/priority goals.update) → always a
//         broker PROPOSAL with a read-back, never AUTO (goals/goal-confirm.ts); the owner's yes stores it.
//   (ii-c) A goal READ the goal grammar binds ("what are my goals", "how am I doing on my <goal> goal",
//         "what are my reminders") → agent.runTurn directly. WP2's task detector never claims a
//         wh-question, so without this a goal question would fall to the legacy knowledge lane and never
//         reach the goals provider. The decision reads the goal store only for a principal that can
//         authorize (storeReads), so for anyone else it is a pure function of the utterance — no existence
//         oracle. The agent's own gate still decides who may read (touchesPrivateData).
//   (ii-d) A memory-mode command or question the runtime grammar binds ("go lean", "go full", "what mode are you
//         in") → agent.runTurn directly, for the same reason (a question is never claimed by the task detector).
//         The decision is a pure function of the utterance. The broker still decides: the owner's "go lean" runs,
//         "go full" is read back, anyone else gets the owner-only answer.
//   (iii) The agent (WP2) claims the utterance → agent.runTurn with this turn's principal.
//   (iv)  Anything else → null (legacy path).
//
// Fail closed: a missing broker only disables (i) and the broker half of (ii); a missing agent
// disables (iii). A service that THROWS never lets the turn fall through to a legacy commit point:
// the interceptor answers with an honest "nothing ran" line instead.
import {
  CS_KEYS,
  canAuthorize,
  getControlService,
  maxTier,
  parseControlCommand,
  parseReply,
  runWithTurnPrincipal,
  type ActionBroker,
  type AgentLoop,
  type AgentTurnResult,
  type ControlTurnInterceptor,
  type Principal,
  type ReplyResult,
  type RiskTier,
  type ToolCatalog,
} from '../contracts.js';
import type { ControlTurnResultWithMeta } from './control-turn-data.js';
import { looksLikeMoneyConfirmation, moneyTierEnabled } from '../authority/money-policy.js';
import { appendTurnDecisionLedger } from './turn-audit.js';
import { ownerRequiredLine } from './unverified-policy.js';
import { logger } from '../../../utils/logging.js';
import { interceptGoalWrite } from '../../goals/goal-confirm.js';
import { isStudioStopCommand } from '../../studio-project/stop-command.js';
import { GOALS_PROVIDER_ID, goalGrammarCalls } from '../../goals/goal-provider.js';
import { LIVE_WEB_PROVIDER_ID } from '../providers/live-web/live-web-provider.js';
import { isRuntimeProfileTurn, RUNTIME_PROVIDER_ID, RUNTIME_TOOL_IDS } from '../providers/runtime/runtime-provider.js';
import { interceptFileCleanup } from '../providers/files/cleanup-turn.js';
import { interceptDriveFiles } from '../providers/drive/drive-turn.js';
import { interceptCommsAutopilotVoice, parseCommsVoiceIntent } from '../../comms-autopilot-voice.js';
import { interceptFeatureWatchAskReply, parseAskDecision } from '../../feature-watch-voice.js';

/** Cheap pre-check (kept in step with solomon-bot-orders.ts BOT_ORDER_WORD_CUE): only words shaped like an answer to a
 *  bot ask load that module. */
const BOT_ORDER_WORD_CUE = /^\s*(?:(?:hey|ok|okay)\s+)?(?:solomon[\s,]+)?(?:please\s+)?(?:yes[\s,]+)?(?:approve|start|turn\s+on|switch\s+on|restart|resume|turn\s+\S+(?:\s+\S+)?\s+on)\b/i;

/** The read-only tools of the goals provider. A turn the goal grammar binds to one of these is a goal question. */
export const GOAL_READ_TOOL_IDS: ReadonlySet<string> = new Set(['goals.list', 'goals.review', 'reminders.list']);

/** True when the goal grammar binds this utterance to a goal READ — for a non-authorizer, without a store read. */
export function isGoalReadTurn(input: { tenantId: string; userId: string; utterance: string; principal: Principal }): boolean {
  try {
    const calls = goalGrammarCalls({ tenantId: input.tenantId, userId: input.userId, utterance: input.utterance, storeReads: canAuthorize(input.principal) });
    return !!calls?.length && calls.every((call) => GOAL_READ_TOOL_IDS.has(call.toolId));
  } catch { return false; }
}

export const STAND_DOWN_LINE = 'Standing down. Device control is off and nothing pending will run.';
export const NEEDS_OWNER_LINE = "I can only do that for my owner's verified voice. Say it again, or type it.";
export { HEARD_YES_UNVERIFIED_LINE } from './unverified-policy.js';
export const CONTROL_FAILURE_LINE = "Something went wrong in device control, so I stopped. Nothing further was run — check the activity panel for anything that already had.";

type InterceptInput = Parameters<ControlTurnInterceptor['intercept']>[0];

function ownerRequired(spoken: string, status = 'NEEDS_OWNER'): ControlTurnResultWithMeta {
  return { handled: true, kind: 'owner_required', spoken, executed: false, verified: false, status, proposal: null, runId: null };
}

function replyFallbackLine(outcome: ReplyResult['outcome']): string {
  switch (outcome) {
    case 'CANCELLED': return 'Cancelled. Nothing was changed.';
    case 'NEEDS_OWNER': return "I heard a yes, but I couldn't verify it was your voice, so I didn't do it. Say it again, or press Confirm on the screen.";
    case 'NEEDS_CHALLENGE': return 'That one needs the two confirmation words. Say "confirm" and the two words, or say "cancel".';
    case 'EXPIRED': return 'That request expired before you confirmed it, so nothing ran. Ask me again.';
    case 'DISARMED': return 'Device control is off, so nothing ran.';
    case 'RATE_LIMITED': return 'Too many actions too quickly, so I stood down. Nothing more will run until you re-arm me.';
    case 'AMBIGUOUS': return 'I have more than one thing waiting for your OK — pick it on the screen.';
    case 'AUDIT_UNAVAILABLE': return "I couldn't write the audit record, so I didn't run it.";
    case 'CONFIRMED': return 'Confirmed.';
    default: return 'Nothing was run.';
  }
}

export function mapReplyResult(r: ReplyResult): ControlTurnResultWithMeta {
  const continuation = r.continuation ?? null;
  const executed = continuation?.status === 'EXECUTED';
  const spoken = String(r.spoken ?? '').trim() || String(continuation?.spoken ?? '').trim() || replyFallbackLine(r.outcome);
  return {
    handled: true,
    kind: 'reply',
    spoken,
    executed,
    verified: executed && continuation?.verified === true,
    status: r.outcome,
    proposal: r.proposal ?? null,
    runId: r.proposal?.runId ?? null,
    meta: {
      tier: r.proposal?.riskTier ?? null,
      plannerSource: r.proposal?.plannerSource ?? null,
      plannerModel: null,
      continuationStatus: continuation?.status ?? null,
    },
  };
}

export function mapAgentResult(r: AgentTurnResult): ControlTurnResultWithMeta {
  const steps = Array.isArray(r.steps) ? r.steps : [];
  // Executed means a tool call actually ran and reported OK — never a plan, never a proposal.
  const executed = steps.some((step) => step?.observation?.status === 'OK');
  const tiers = steps.map((step) => step.tier).filter((tier): tier is RiskTier => typeof tier === 'string');
  if (r.proposal?.riskTier) tiers.push(r.proposal.riskTier);
  return {
    handled: true,
    kind: 'agent',
    spoken: String(r.spoken ?? '').trim() || 'Nothing was run.',
    executed,
    verified: executed && r.verified === true,
    status: r.status,
    proposal: r.proposal ?? null,
    runId: r.runId ?? null,
    meta: {
      tier: tiers.length ? maxTier(...tiers) : null,
      plannerSource: r.plannerSource ?? null,
      plannerModel: r.plannerModel ?? null,
    },
  };
}

/**
 * The answer to a goal question. The agent's reply for a completed READ is "Done — I used List goals.": it never
 * voices a read's observation. For a goal read that the goals provider itself answered (first-party, trusted,
 * gated and audited by the agent's own tool gate) under a principal that can authorize, the owner hears the
 * answer instead. Nothing else is ever voiced from an observation: not a third-party tool's text, not a step
 * that did not run, and never for a principal that cannot authorize.
 */
export function goalReadAnswer(run: AgentTurnResult, principal: Principal, catalog: ToolCatalog | null | undefined): string | null {
  if (!canAuthorize(principal) || !catalog || run.status !== 'COMPLETED') return null;
  const steps = Array.isArray(run.steps) ? run.steps : [];
  if (!steps.length || !steps.every((step) => GOAL_READ_TOOL_IDS.has(step?.call?.toolId))) return null;
  const lines: string[] = [];
  for (const step of steps) {
    const obs = step.observation;
    if (!obs || obs.status !== 'OK' || obs.untrusted !== false) return null;
    let provider: ReturnType<ToolCatalog['providerFor']> = null;
    try { provider = catalog.providerFor(step.call.toolId); } catch { provider = null; }
    if (provider?.providerId !== GOALS_PROVIDER_ID) return null;
    const text = String(obs.text ?? '').trim();
    if (!text) return null;
    lines.push(text);
  }
  return lines.join(' ');
}

/**
 * The answer to "what's on this page" when the live-web provider read the page on screen. The page's own text is
 * NEVER voiced (it is untrusted): the owner hears the provider's structural, Solomon-authored line (which service,
 * which host, how many buttons / fields / links) and the controls themselves stay in the observation for the next
 * "click …" / "fill …". Only for a principal that can authorize, only when every step was a live-web snapshot.
 */
export function liveWebReadAnswer(run: AgentTurnResult, principal: Principal, catalog: ToolCatalog | null | undefined): string | null {
  if (!canAuthorize(principal) || !catalog || run.status !== 'COMPLETED') return null;
  const steps = Array.isArray(run.steps) ? run.steps : [];
  if (!steps.length || !steps.every((step) => step?.call?.toolId === 'live-web.snapshot')) return null;
  const step = steps[steps.length - 1]!;
  const obs = step.observation;
  if (!obs || obs.status !== 'OK') return null;
  let provider: ReturnType<ToolCatalog['providerFor']> = null;
  try { provider = catalog.providerFor(step.call.toolId); } catch { provider = null; }
  if (provider?.providerId !== LIVE_WEB_PROVIDER_ID) return null;
  const spoken = (obs.data as { spoken?: unknown } | undefined)?.spoken;
  return typeof spoken === 'string' && spoken.trim() ? spoken.trim().slice(0, 400) : null;
}

/**
 * The answer to a memory-mode command or question when the runtime provider itself answered (first-party,
 * Solomon-authored text about Solomon, never the owner's data and never third-party text). The mode question is
 * answered for anyone who asks; the result of a change only for a principal that can authorize (anyone else never
 * reaches execution: the broker answers them).
 */
export function runtimeProfileAnswer(run: AgentTurnResult, principal: Principal, catalog: ToolCatalog | null | undefined): string | null {
  if (!catalog || run.status !== 'COMPLETED') return null;
  const steps = Array.isArray(run.steps) ? run.steps : [];
  if (!steps.length || !steps.every((step) => RUNTIME_TOOL_IDS.has(step?.call?.toolId))) return null;
  if (!canAuthorize(principal) && steps.some((step) => step.call.toolId !== 'runtime.profile.status')) return null;
  const lines: string[] = [];
  for (const step of steps) {
    const obs = step.observation;
    if (!obs || obs.status !== 'OK' || obs.untrusted !== false) return null;
    let provider: ReturnType<ToolCatalog['providerFor']> = null;
    try { provider = catalog.providerFor(step.call.toolId); } catch { provider = null; }
    if (provider?.providerId !== RUNTIME_PROVIDER_ID) return null;
    const text = String(obs.text ?? '').trim();
    if (!text) return null;
    lines.push(text);
  }
  return lines.join(' ').slice(0, 400);
}

export function createTurnInterceptor(): ControlTurnInterceptor {
  return {
    async intercept(input: InterceptInput): Promise<ControlTurnResultWithMeta | null> {
      // Every service this turn reaches (the goal grammar, WP2's planners and task detector, the broker) sees
      // THIS turn's principal as the ambient one, even when the caller did not set it (HTTP turns already do).
      // Provider grammars get no principal argument, so they read it from here to decide what they may consult.
      return runWithTurnPrincipal(input.principal, () => interceptTurn(input));
    },
  };
}

async function interceptTurn(input: InterceptInput): Promise<ControlTurnResultWithMeta | null> {
  const principal: Principal = input.principal;
  const utterance = String(input.utterance ?? '');
  if (!utterance.trim()) return null;
  const broker = getControlService<ActionBroker>(CS_KEYS.broker);

  // (i) Kill switch / re-arm.
  const command = parseControlCommand(utterance);
  if (command) {
    if (!broker) return null;
    if (command === 'STAND_DOWN') {
      try {
        const outcome = broker.setArmed({ tenantId: input.tenantId, armed: false, principal, reason: 'turn_stand_down' });
        const disarmed = broker.isArmed(input.tenantId) === false;
        // Kill-switch honesty: "Standing down" is spoken ONLY when the broker reported success AND control
        // is observably off. Any other outcome speaks the broker's own failure line (never the stand-down
        // line) or, lacking one, the honest control-failure line.
        const brokerLine = String(outcome?.spoken ?? '').trim();
        const spoken = outcome?.ok === true && disarmed
          ? STAND_DOWN_LINE
          : (!outcome?.ok && brokerLine && brokerLine !== STAND_DOWN_LINE ? brokerLine : CONTROL_FAILURE_LINE);
        if (!(outcome?.ok === true && disarmed)) {
          logger.warn('turn-integration', 'stand-down did not take effect', { ok: outcome?.ok === true, disarmed });
        }
        return {
          handled: true, kind: 'arming',
          spoken,
          // executed only when the broker said ok AND control is observably off — never optimistic.
          executed: outcome.ok === true && disarmed, verified: disarmed, status: disarmed ? 'DISARMED' : 'DISARM_FAILED',
          proposal: null, runId: null,
        };
      } catch (error) {
        logger.warn('turn-integration', 'stand-down failed', { error: (error as Error)?.message });
        return { handled: true, kind: 'arming', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
      }
    }
    // ARM
    if (!canAuthorize(principal)) {
      appendTurnDecisionLedger({ tenantId: input.tenantId, userId: input.userId, event: 'owner_required', principal, utterance, conversationId: input.conversationId, status: 'OWNER_REQUIRED', reason: 'arm_needs_owner' });
      return ownerRequired(NEEDS_OWNER_LINE);
    }
    try {
      const outcome = broker.setArmed({ tenantId: input.tenantId, armed: true, principal, reason: 'turn_arm' });
      const armed = broker.isArmed(input.tenantId) === true;
      return {
        handled: true, kind: outcome.ok ? 'arming' : 'owner_required',
        spoken: String(outcome.spoken || (armed ? 'Device control is armed.' : NEEDS_OWNER_LINE)),
        executed: outcome.ok === true && armed, verified: armed, status: armed ? 'ARMED' : 'NOT_ARMED',
        proposal: null, runId: null,
      };
    } catch (error) {
      logger.warn('turn-integration', 're-arm failed', { error: (error as Error)?.message });
      return { handled: true, kind: 'arming', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
    }
  }

  // (i-a) Model trials ("find and test small coding models from Hugging Face", "how's the model test going", "use
  //       Yi-Coder as my coder"). Parsing is pure; an unparsed turn is not claimed. Adoption and rejection are broker
  //       proposals (origin 'model-trials'), run only on the owner's word. Before file cleanup so a trial model's name
  //       ("reject Yi-Coder") is never searched for as a file.
  try {
    const { interceptModelTrial } = await import('../../model-trials/model-trial-lane.js');
    const trial = await interceptModelTrial({ tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, utterance, mode: input.mode, principal }, broker);
    if (trial) return trial;
  } catch (error) {
    logger.warn('turn-integration', 'model trial lane failed; nothing further was run', { error: (error as Error)?.message });
    return { handled: true, kind: 'agent', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
  }

  // (i-a2) The comms autopilot by voice ("handle my comms", "autopilot off", "is the autopilot on", "send the acks").
  //       Owner only. Start/stop run on the owner's word (local watchers; acks are drafted, never sent); "send the
  //       acks" is a broker PROPOSAL over the exact queue, run only on the owner's yes. Before the reply grammar, so
  //       "stop handling my comms" is never read as a NEGATE that cancels some other pending proposal.
  if (parseCommsVoiceIntent(utterance)) {
    try {
      const comms = await interceptCommsAutopilotVoice({ tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, utterance, mode: input.mode, principal }, broker);
      if (comms) return comms;
    } catch (error) {
      logger.warn('turn-integration', 'comms autopilot lane failed; nothing was sent', { error: (error as Error)?.message });
      return { handled: true, kind: 'agent', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
    }
  }

  // (i-b) File cleanup by voice. Parsing is pure and never throws past interceptFileCleanup (an unparsable turn is not
  //       claimed); a failure after it claimed the turn is the honest "nothing further ran" line, never a fall-through.
  try {
    const cleanup = await interceptFileCleanup({ tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, utterance, mode: input.mode, principal }, broker);
    if (cleanup) return cleanup;
  } catch (error) {
    logger.warn('turn-integration', 'file cleanup failed; nothing further was run', { error: (error as Error)?.message });
    return { handled: true, kind: 'agent', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
  }

  // (i-c) Files into Google Drive by voice. Same contract as (i-b): pure parsing, a claimed turn never falls through.
  try {
    const drive = await interceptDriveFiles({ tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, utterance, mode: input.mode, principal }, broker);
    if (drive) return drive;
  } catch (error) {
    logger.warn('turn-integration', 'files into drive failed; nothing further was run', { error: (error as Error)?.message });
    return { handled: true, kind: 'agent', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
  }

  // A pending feature-watch ask answered by the owner's word. Pure grammar first: only words shaped like an ask
  // answer read the ask store. A failure after the words were claimed decides nothing and says so.
  const featureWatchAskTurn = async (): Promise<ControlTurnResultWithMeta | null> => {
    if (!parseAskDecision(utterance)) return null;
    try {
      return await interceptFeatureWatchAskReply({ tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, utterance, mode: input.mode, principal });
    } catch (error) {
      logger.warn('turn-integration', 'feature-watch ask reply failed; nothing was decided', { error: (error as Error)?.message });
      return { handled: true, kind: 'agent', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
    }
  };

  const goalWriteTurn = async (): Promise<ControlTurnResultWithMeta | null> => {
    try {
      return await interceptGoalWrite({ tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, utterance, principal }, broker);
    } catch (error) {
      logger.warn('turn-integration', 'goal read-back failed; nothing was saved', { error: (error as Error)?.message });
      return { handled: true, kind: 'agent', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
    }
  };

  // (ii-m) Money policy only (SOLOMON_MONEY_POLICY=spoken-second-confirm): the spoken second confirmation of a
  //       payment ("confirm payment of 42 dollars to Acme") is not reply-shaped, so it is offered to the broker
  //       here. The broker resolves it only against a money proposal awaiting it; anything else falls through.
  if (broker && moneyTierEnabled(process.env) && parseReply(utterance).kind === 'NOT_A_REPLY' && looksLikeMoneyConfirmation(utterance)) {
    let pendingCount = 0;
    try { pendingCount = broker.pending(input.tenantId, input.userId).length; } catch { pendingCount = 0; }
    if (pendingCount > 0) {
      try {
        const resolved = await broker.resolveReply({ tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, utterance, principal });
        if (resolved.outcome !== 'NOT_A_REPLY' && resolved.outcome !== 'NO_PENDING') return mapReplyResult(resolved);
      } catch (error) {
        logger.warn('turn-integration', 'broker.resolveReply (money confirmation) failed', { error: (error as Error)?.message });
        return { handled: true, kind: 'reply', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
      }
    }
  }

  // (ii) Reply-shaped utterances. "stop the <…> project" while a studio project runs is a command for that lane
  // (it stops the project and cancels its asks), not a bare "stop" reply that would only cancel the newest ask.
  const parsedReply = parseReply(utterance);
  const reply = parsedReply.kind === 'NEGATE' && isStudioStopCommand(input.tenantId, utterance) ? { kind: 'NOT_A_REPLY' as const } : parsedReply;
  if (reply.kind !== 'NOT_A_REPLY') {
    let pendingCount = 0;
    if (broker) {
      try { pendingCount = broker.pending(input.tenantId, input.userId).length; } catch { pendingCount = 0; }
    }
    if (broker && pendingCount > 0) {
      try {
        const resolved = await broker.resolveReply({ tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, utterance, principal });
        if (resolved.outcome !== 'NOT_A_REPLY' && resolved.outcome !== 'NO_PENDING') return mapReplyResult(resolved);
      } catch (error) {
        logger.warn('turn-integration', 'broker.resolveReply failed', { error: (error as Error)?.message });
        return { handled: true, kind: 'reply', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
      }
    }
    // (ii-fw) No broker proposal took the words: "yes" / "not now" / "save it for later" may answer a feature-watch ask
    //        the owner just heard (feature-watch-voice.ts decides whether these words are aimed at it).
    const askReply = await featureWatchAskTurn();
    if (askReply) return askReply;
    if ((reply.kind === 'AFFIRM' || reply.kind === 'CHALLENGE') && principal.enforced && !canAuthorize(principal)) {
      appendTurnDecisionLedger({ tenantId: input.tenantId, userId: input.userId, event: 'owner_required', principal, utterance, conversationId: input.conversationId, status: 'OWNER_REQUIRED', reason: 'unverified_affirm', detail: { replyKind: reply.kind } });
      return ownerRequired(ownerRequiredLine(input.mode, 'reply'));
    }
    // A negation with nothing pending may still be a goal statement ("my goal is to not drink soda",
    // "my goal is on hold"): it gets the same read-back as any other goal write, never a silent legacy turn.
    if (reply.kind === 'NEGATE') return goalWriteTurn();
    return null;
  }

  // (ii-fw) An ask answer that is not reply-shaped ("yes, propose it", "skip it", "go ahead with that").
  const askAnswer = await featureWatchAskTurn();
  if (askAnswer) return askAnswer;

  // (ii-a) The owner's word on a CRM bot's open ask ("approve them", "start wholesale"): proposed with a read-back
  //       (origin 'bot-orders'), run only on the owner's yes. Words that answer no open ask fall through untouched.
  if (BOT_ORDER_WORD_CUE.test(utterance)) {
    try {
      const { interceptBotOrderWord } = await import('../../solomon-bot-orders.js');
      const botTurn = await interceptBotOrderWord({ tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, utterance, mode: input.mode, principal }, broker);
      if (botTurn) return botTurn;
    } catch (error) {
      logger.warn('turn-integration', 'bot order word failed; nothing was ordered', { error: (error as Error)?.message });
      return { handled: true, kind: 'agent', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
    }
  }

  // (ii-b) A goal WRITE (capture, or a status/priority update) is never auto-approved: it is proposed with
  //       a read-back ("Save this as a goal: …? Say yes to save it.") and stored only on the owner's yes.
  const goalTurn = await goalWriteTurn();
  if (goalTurn) return goalTurn;

  // (iii) The agent loop.
  const agent = getControlService<AgentLoop>(CS_KEYS.agent);
  if (!agent) return null;
  // (ii-c) A goal question goes to the agent even though its task detector never claims a question.
  const goalRead = isGoalReadTurn({ tenantId: input.tenantId, userId: input.userId, utterance, principal });
  // (ii-d) A memory-mode command or question likewise goes to the agent (a pure function of the words).
  const runtimeTurn = !goalRead && isRuntimeProfileTurn(utterance);
  let claimed = goalRead || runtimeTurn;
  if (!claimed) try {
    claimed = (await agent.claims({ tenantId: input.tenantId, utterance, regexRoute: input.regexRoute })).claimed === true;
  } catch (error) {
    // A claims() failure is not a claim: the legacy path keeps the turn.
    logger.warn('turn-integration', 'agent.claims failed', { error: (error as Error)?.message });
    return null;
  }
  if (!claimed) return null;
  try {
    const run = await agent.runTurn({
      tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId,
      utterance, mode: input.mode, principal, regexRoute: input.regexRoute,
    });
    const mapped = mapAgentResult(run);
    if (goalRead) {
      const answer = goalReadAnswer(run, principal, getControlService<ToolCatalog>(CS_KEYS.catalog));
      if (answer) return { ...mapped, spoken: answer };
    }
    if (runtimeTurn) {
      const answer = runtimeProfileAnswer(run, principal, getControlService<ToolCatalog>(CS_KEYS.catalog));
      if (answer) return { ...mapped, spoken: answer };
    }
    const pageAnswer = liveWebReadAnswer(run, principal, getControlService<ToolCatalog>(CS_KEYS.catalog));
    if (pageAnswer) return { ...mapped, spoken: pageAnswer };
    return mapped;
  } catch (error) {
    logger.warn('turn-integration', 'agent.runTurn failed', { error: (error as Error)?.message });
    return { handled: true, kind: 'agent', spoken: CONTROL_FAILURE_LINE, executed: false, verified: false, status: 'FAILED', proposal: null, runId: null };
  }
}
