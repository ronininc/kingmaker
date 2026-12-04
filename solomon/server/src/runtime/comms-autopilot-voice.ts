// COMMS AUTOPILOT BY VOICE — the turn-lane half of [[tss-comms-autopilot-vision]].
//
// "Handle my comms", "autopilot on/off" and "send the acks" used to exist only as console actions over the
// /api/comms POST routes (the console settles them from TYPED words; a spoken one reached the server and found no
// lane). This is the governed turn's lane for them, a control-surface interceptor step (interceptor.ts):
//
//   start   "handle my comms" · "autopilot on"      → arm the inbound watchers now (local, closed system: the
//                                                     owner's word IS the go-ahead; acks are drafted, never sent)
//   stop    "stop handling my comms" · "autopilot off" → stand the watchers down now
//   status  "is the autopilot on" · "autopilot status" → what it is watching and how many acks wait
//   release "send the acks"                           → a PROPOSAL through the ActionBroker over the exact queued
//                                                     manifest (comms-autopilot proposeAckRelease). Nothing is
//                                                     sent here: the broker runs the 'comms-release' continuation
//                                                     only on the owner's yes (or the RED challenge words).
//
// OWNER ONLY: every intent needs a principal that can authorize (owner_voice / operator_typed). A local program,
// an unverified voice or no principal at all hears the owner-required line and nothing changes. The words are the
// console's own grammar (surface-command-grammar.ts classifyClientSurfaceCommand), so the same phrases work.
import {
  canAuthorize,
  type ActionBroker,
  type Principal,
} from './control-surface/contracts.js';
import type { ControlTurnResultWithMeta } from './control-surface/integration/control-turn-data.js';
import { ownerRequiredLine } from './control-surface/integration/unverified-policy.js';
import { appendTurnDecisionLedger } from './control-surface/integration/turn-audit.js';
import { classifyClientSurfaceCommand } from './surface-command-grammar.js';
import type { AckReleaseManifest, AutopilotStatus } from './comms-autopilot.js';
import type { ProposeDecision } from './control-surface/contracts.js';
import { logger } from '../utils/logging.js';

export const COMMS_VOICE_ROUTE = 'comms-autopilot';
export type CommsVoiceIntent = 'start' | 'stop' | 'status' | 'release';

// "is the autopilot on", "autopilot status", "what's the comms autopilot doing", "are you handling my comms".
const STATUS_RX = /^(?:(?:hey |ok |okay )?solomon,? )?(?:(?:is|are) (?:the |my )?(?:comms )?autopilot (?:on|off|running|armed|working)|(?:the |my )?(?:comms )?autopilot status|(?:what'?s|what is) (?:the |my )?(?:comms )?autopilot (?:doing|status|up to)|(?:how'?s|how is) (?:the |my )?(?:comms )?autopilot(?: doing)?|are you (?:still )?(?:handling|watching|covering) (?:my )?(?:incoming )?(?:comms|communications|messages|texts)|comms status)$/;

/** Pure: the comms-autopilot intent these words carry, or null. */
export function parseCommsVoiceIntent(raw: string): CommsVoiceIntent | null {
  const text = String(raw ?? '');
  const client = classifyClientSurfaceCommand(text);
  if (client === 'autopilot-on') return 'start';
  if (client === 'autopilot-off') return 'stop';
  if (client === 'release-acks') return 'release';
  const c = text.toLowerCase().trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ');
  return STATUS_RX.test(c) ? 'status' : null;
}

export interface CommsVoiceDeps {
  setAutopilot?: (tenantId: string, armed: boolean) => Promise<Pick<AutopilotStatus, 'armed' | 'spoken' | 'channels'>>;
  status?: (tenantId: string) => Promise<Pick<AutopilotStatus, 'armed' | 'channels'>>;
  queuedAcks?: (tenantId: string) => number;
  sendEnabled?: () => boolean;
  proposeRelease?: (input: { tenantId: string; userId: string; conversationId: string | null; principal: Principal; broker: ActionBroker }) => Promise<{ decision: ProposeDecision | null; manifest: Pick<AckReleaseManifest, 'count' | 'tier'>; reason: string }>;
}

const defaults: Required<CommsVoiceDeps> = {
  setAutopilot: async (tenantId, armed) => (await import('./comms-autopilot.js')).setCommsAutopilot(tenantId, armed),
  status: async (tenantId) => (await import('./comms-autopilot.js')).autopilotStatus(tenantId),
  queuedAcks: () => 0, // replaced lazily below (the manifest read needs the comms module loaded)
  sendEnabled: () => String(process.env.SOLOMON_DEVICE_SEND_ENABLED ?? '').trim().toLowerCase() === 'true',
  proposeRelease: async (input) => (await import('./comms-autopilot.js')).proposeAckRelease(input),
};

async function resolveDeps(deps: CommsVoiceDeps): Promise<Required<CommsVoiceDeps>> {
  const merged = { ...defaults } as Required<CommsVoiceDeps>;
  if (!deps.queuedAcks) {
    const comms = await import('./comms-autopilot.js');
    merged.queuedAcks = (tenantId) => comms.computeAckReleaseManifest(tenantId).count;
  }
  if (!deps.sendEnabled) {
    const send = await import('./device-comms-send.js');
    merged.sendEnabled = () => send.deviceCommsSendEnabled();
  }
  for (const [k, v] of Object.entries(deps)) if (v !== undefined) (merged as unknown as Record<string, unknown>)[k] = v;
  return merged;
}

const CHANNEL_LABELS: Record<string, string> = {
  imessage: 'iMessage', gmail: 'email', whatsapp: 'WhatsApp', clover: 'Clover', instagram: 'Instagram', facebook: 'Facebook',
  tiktok: 'TikTok', x: 'X', linkedin: 'LinkedIn', discord: 'Discord', telegram: 'Telegram', google_business: 'Google Business',
  yelp: 'Yelp', nextdoor: 'Nextdoor',
};

function list(items: string[]): string {
  if (items.length <= 1) return items.join('');
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** The spoken state: on/off, the channels actually being watched, and the acks waiting for the owner's word. */
export function commsStatusLine(status: Pick<AutopilotStatus, 'armed' | 'channels'>, queued: number): string {
  const channels = (status.channels ?? {}) as unknown as Record<string, { watching?: boolean } | undefined>;
  const watching = Object.entries(channels).filter(([, ch]) => ch?.watching === true).map(([key]) => CHANNEL_LABELS[key] ?? key);
  const acks = queued > 0
    ? ` ${queued} interim ack${queued === 1 ? ' is' : 's are'} drafted and waiting for your word. Say "send the acks" to hear them read back.`
    : '';
  if (!status.armed) return `The comms autopilot is off.${acks} Say "handle my comms" to start it.`;
  return `The comms autopilot is on${watching.length ? `, watching ${list(watching)}` : ', but no channel is connected for it to watch yet'}.${acks}`;
}

const handled = (spoken: string, status: string, extra: Partial<ControlTurnResultWithMeta> = {}): ControlTurnResultWithMeta =>
  ({ handled: true, kind: 'agent', spoken, executed: false, verified: false, status, proposal: null, runId: null, ...extra, meta: { route: COMMS_VOICE_ROUTE, internetUsed: false, ...(extra.meta ?? {}) } });

export const ACKS_NOT_SENT_AUTO_LINE = "I didn't send anything: acks go out only after you hear them read back and say yes.";
export const RELEASE_AUTHORITY_DOWN_LINE = "The confirmation step isn't running, so nothing can be sent.";
export const SEND_DISABLED_LINE = 'Live sending is switched off, so nothing can be sent. It turns on with SOLOMON_DEVICE_SEND_ENABLED after the supervised smoke test.';

/**
 * The interceptor step. Null when the words are not a comms-autopilot intent (every other lane is untouched).
 * Never sends a message: "send the acks" only ever returns a broker proposal.
 */
export async function interceptCommsAutopilotVoice(
  input: { tenantId: string; userId: string; conversationId: string | null; utterance: string; mode: 'voice' | 'text'; principal: Principal },
  broker: ActionBroker | undefined,
  deps: CommsVoiceDeps = {},
): Promise<ControlTurnResultWithMeta | null> {
  const intent = parseCommsVoiceIntent(input.utterance);
  if (!intent) return null;
  if (!canAuthorize(input.principal)) {
    appendTurnDecisionLedger({ tenantId: input.tenantId, userId: input.userId, event: 'owner_required', principal: input.principal, utterance: input.utterance, conversationId: input.conversationId, status: 'OWNER_REQUIRED', reason: `comms_${intent}_needs_owner` });
    return { ...handled(ownerRequiredLine(input.mode, 'action'), 'NEEDS_OWNER'), kind: 'owner_required', meta: { route: COMMS_VOICE_ROUTE, output: { intent } } };
  }
  const d = await resolveDeps(deps);
  try {
    if (intent === 'start' || intent === 'stop') {
      const arming = intent === 'start';
      const status = await d.setAutopilot(input.tenantId, arming);
      const took = status.armed === arming;
      const spoken = String(status.spoken ?? '').trim() || (arming ? 'Autopilot armed.' : 'Autopilot off.');
      return handled(took ? spoken : `I tried, but the autopilot is still ${status.armed ? 'on' : 'off'}.`, took ? 'EXECUTED' : 'FAILED', {
        executed: took, verified: took, meta: { route: COMMS_VOICE_ROUTE, output: { intent, armed: status.armed } },
      });
    }
    if (intent === 'status') {
      const status = await d.status(input.tenantId);
      let queued = 0;
      try { queued = d.queuedAcks(input.tenantId); } catch { queued = 0; }
      return handled(commsStatusLine(status, queued), 'ANSWERED', { meta: { route: COMMS_VOICE_ROUTE, output: { intent, armed: status.armed, queuedAcks: queued } } });
    }
    // release: a proposal only.
    if (!d.sendEnabled()) return handled(SEND_DISABLED_LINE, 'REFUSED', { meta: { route: COMMS_VOICE_ROUTE, output: { intent, gate: 'SOLOMON_DEVICE_SEND_ENABLED' } } });
    if (!broker) return handled(RELEASE_AUTHORITY_DOWN_LINE, 'REFUSED', { meta: { route: COMMS_VOICE_ROUTE, output: { intent } } });
    const { decision, manifest, reason } = await d.proposeRelease({ tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, principal: input.principal, broker });
    const output = { intent, count: manifest.count, tier: manifest.tier };
    if (!decision) {
      return reason === 'nothing_queued'
        ? handled('No acks are queued, so there is nothing to send.', 'ANSWERED', { meta: { route: COMMS_VOICE_ROUTE, output } })
        : handled(RELEASE_AUTHORITY_DOWN_LINE, 'REFUSED', { meta: { route: COMMS_VOICE_ROUTE, output } });
    }
    if (decision.kind === 'PROPOSED') {
      return handled(decision.spoken, 'AWAITING_CONFIRMATION', {
        proposal: decision.proposal, runId: decision.proposal.runId ?? null,
        meta: { route: COMMS_VOICE_ROUTE, tier: decision.proposal.riskTier, plannerSource: decision.proposal.plannerSource, plannerModel: null, output: { ...output, proposalId: decision.proposal.proposalId } },
      });
    }
    if (decision.kind === 'NEEDS_OWNER') return { ...handled(decision.spoken, 'NEEDS_OWNER', { meta: { route: COMMS_VOICE_ROUTE, output } }), kind: 'owner_required' };
    if (decision.kind === 'AUTO_APPROVED') {
      // A release is an irreversible external write: it is never auto-approved. Spend the approval as failed.
      try { await broker.markOutcome({ tenantId: input.tenantId, proposalId: null, approvalId: decision.approvalId, actionClass: 'comms.release_acks', status: 'FAILED', verified: false, detail: 'comms_release_never_auto_approved' }); } catch { /* refused regardless */ }
      return handled(ACKS_NOT_SENT_AUTO_LINE, 'REFUSED', { meta: { route: COMMS_VOICE_ROUTE, output } });
    }
    return handled(decision.spoken || 'Nothing was sent.', 'REFUSED', { meta: { route: COMMS_VOICE_ROUTE, output } });
  } catch (error) {
    logger.warn('comms-autopilot-voice', 'comms voice intent failed; nothing was sent', { intent, error: error instanceof Error ? error.message : String(error) });
    return handled(intent === 'release' ? "I couldn't set that up, so nothing was sent." : "The comms runtime didn't answer, so the autopilot is unchanged.", 'FAILED', { meta: { route: COMMS_VOICE_ROUTE, output: { intent } } });
  }
}
