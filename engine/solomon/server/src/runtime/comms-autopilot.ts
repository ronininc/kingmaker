// COMMS AUTOPILOT — arm/disarm + the "solomon report" composer ([[tss-comms-autopilot-vision]]).
// "Handle my incoming comms" ARMS the channel watchers (iMessage first); everything they see and
// draft lands in the comms ledger; "solomon report" delivers the unreported tail as a terse
// spoken line + a breakdown, then marks it delivered. Interim acks are DRAFTED, never auto-sent
// ([[tss-autonomy-release-gate]]): release stays an explicit operator command.

import { listUnreportedCommsEvents, markCommsEventsReported, getCommsWatchState, setCommsWatchState, listCommsEventsByState, updateCommsEventState, appendCommsEvent, type CommsEvent, type CommsChannel } from './comms-ledger.js';
import { MacDeviceActuator } from './mac-device-actuator.js';
import type { DeviceActionStep } from './device-action-governance.js';
import { probeMessagesAccess, startImessageWatcher, stopImessageWatcher, imessageWatcherRunning, type MessagesAccessState } from './imessage-inbound-watcher.js';
import { buildStyleProfiles } from './style-profile-builder.js';
import { startGmailWatcher, stopGmailWatcher, gmailWatcherRunning } from './gmail-inbound-watcher.js';
import { startWhatsappWatcher, stopWhatsappWatcher, whatsappWatcherRunning, whatsappPortalSessionState } from './whatsapp-inbound-watcher.js';
import { startInstagramWatcher, stopInstagramWatcher, instagramWatcherRunning, instagramPortalSessionState } from './instagram-inbound-watcher.js';
import { startFacebookWatcher, stopFacebookWatcher, facebookWatcherRunning, facebookPortalSessionState } from './facebook-inbound-watcher.js';
import { startTiktokWatcher, stopTiktokWatcher, tiktokWatcherRunning, tiktokPortalSessionState } from './tiktok-inbound-watcher.js';
import { startXWatcher, stopXWatcher, xWatcherRunning, xPortalSessionState } from './x-inbound-watcher.js';
import { startLinkedinWatcher, stopLinkedinWatcher, linkedinWatcherRunning, linkedinPortalSessionState } from './linkedin-inbound-watcher.js';
import { startDiscordWatcher, stopDiscordWatcher, discordWatcherRunning, discordPortalSessionState } from './discord-inbound-watcher.js';
import { startTelegramWatcher, stopTelegramWatcher, telegramWatcherRunning, telegramPortalSessionState } from './telegram-inbound-watcher.js';
import { startGoogleBusinessWatcher, stopGoogleBusinessWatcher, googleBusinessWatcherRunning, googleBusinessPortalSessionState } from './google-business-inbound-watcher.js';
import { startYelpWatcher, stopYelpWatcher, yelpWatcherRunning, yelpPortalSessionState } from './yelp-inbound-watcher.js';
import { startNextdoorWatcher, stopNextdoorWatcher, nextdoorWatcherRunning, nextdoorPortalSessionState } from './nextdoor-inbound-watcher.js';
import { driveGovernedWrite, ensureLivePortalContext, type PortalSessionState } from './governed-browser-write-runtime.js';
import { getPortalAdapter } from '../connectors/login-portal-registry.js';
import { startCloverManagementFeed, stopCloverManagementFeed, cloverFeedStatus } from './clover-management-feed.js';
import { getGoogleWorkspaceVaultStatus } from './google-workspace-readonly-auth.js';
import { getCrmCoreSnapshot } from './crm-core.js';
import { normalizeTenantId } from './tenant-context.js';
import { deviceCommsSendEnabled } from './device-comms-send.js';
import { logger } from '../utils/logging.js';
import {
  CS_KEYS, canonicalJson, getControlService, sha256Hex,
  type ActionBroker, type ActionProposal, type ContinuationResult, type EffectVerdict, type Principal, type ProposeDecision, type RiskTier, type ToolDescriptor,
} from './control-surface/contracts.js';

// ── THE SOCIAL CHANNEL REGISTRY ──────────────────────────────────────────────────────────────
// The SINGLE source of truth for every browser-portal social channel. arm / disarm / status /
// report / release / boot-resume ALL iterate this list, so a platform can never be wired into one
// lane and forgotten in another — the exact bug this replaces (a hand-listed arm block). Adding a
// platform is ONE entry here plus its <p>-web-dom / <p>-inbound-watcher / registry adapter. WhatsApp
// stays bespoke: its group-title send and 'group:' threadKey differ from the path-keyed social send.
interface SocialChannelWiring {
  channel: SocialChannel;
  label: string;
  start: (tenantId: string) => { stop(): void };
  stop: () => void;
  running: () => boolean;
  portalState: (tenantId: string) => PortalSessionState;
}
const SOCIAL_CHANNELS: readonly SocialChannelWiring[] = [
  { channel: 'instagram', label: 'Instagram', start: startInstagramWatcher, stop: stopInstagramWatcher, running: instagramWatcherRunning, portalState: instagramPortalSessionState },
  { channel: 'facebook', label: 'Facebook', start: startFacebookWatcher, stop: stopFacebookWatcher, running: facebookWatcherRunning, portalState: facebookPortalSessionState },
  { channel: 'tiktok', label: 'TikTok', start: startTiktokWatcher, stop: stopTiktokWatcher, running: tiktokWatcherRunning, portalState: tiktokPortalSessionState },
  { channel: 'x', label: 'X', start: startXWatcher, stop: stopXWatcher, running: xWatcherRunning, portalState: xPortalSessionState },
  { channel: 'linkedin', label: 'LinkedIn', start: startLinkedinWatcher, stop: stopLinkedinWatcher, running: linkedinWatcherRunning, portalState: linkedinPortalSessionState },
  { channel: 'discord', label: 'Discord', start: startDiscordWatcher, stop: stopDiscordWatcher, running: discordWatcherRunning, portalState: discordPortalSessionState },
  { channel: 'telegram', label: 'Telegram', start: startTelegramWatcher, stop: stopTelegramWatcher, running: telegramWatcherRunning, portalState: telegramPortalSessionState },
  { channel: 'google_business', label: 'Google Business', start: startGoogleBusinessWatcher, stop: stopGoogleBusinessWatcher, running: googleBusinessWatcherRunning, portalState: googleBusinessPortalSessionState },
  { channel: 'yelp', label: 'Yelp', start: startYelpWatcher, stop: stopYelpWatcher, running: yelpWatcherRunning, portalState: yelpPortalSessionState },
  { channel: 'nextdoor', label: 'Nextdoor', start: startNextdoorWatcher, stop: stopNextdoorWatcher, running: nextdoorWatcherRunning, portalState: nextdoorPortalSessionState },
];

/** The social channels the autopilot wires, from the SINGLE registry above — every lane (arm, status,
 *  report, release, resume) iterates this, so a platform can never be armed but unreported, or added
 *  to the enum but left unwired. The completeness guard test asserts this covers every social
 *  CommsChannel and that each has a registered portal adapter. */
export function socialChannelIds(): CommsChannel[] { return SOCIAL_CHANNELS.map((soc) => soc.channel); }
export function socialChannelLabels(): Record<string, string> { return Object.fromEntries(SOCIAL_CHANNELS.map((soc) => [soc.channel, soc.label])); }

/** Every browser-portal social/messaging channel. Adding a platform = one member here + one
 *  SOCIAL_CHANNELS registry entry + its <p>-web-dom/<p>-inbound-watcher/adapter. The status type,
 *  arm, disarm, report, release and resume all derive from this union, so none can be forgotten. */
export type SocialChannel =
  | 'instagram' | 'facebook' | 'tiktok' | 'x'
  | 'linkedin' | 'discord' | 'telegram' | 'google_business' | 'yelp' | 'nextdoor';
export type SocialChannelStatus = { portal: string; detail: string; watching: boolean };

export interface AutopilotStatus {
  armed: boolean;
  channels: {
    imessage: { state: MessagesAccessState; detail: string; watching: boolean };
    gmail: { connected: boolean; detail: string; watching: boolean };
    whatsapp: { portal: string; detail: string; watching: boolean };
    clover: { sessionLive: boolean; detail: string; watching: boolean };
  } & Record<SocialChannel, SocialChannelStatus>;
  spoken: string;
}

export async function setCommsAutopilot(tenantIdValue: string, armed: boolean): Promise<AutopilotStatus> {
  const tenantId = normalizeTenantId(tenantIdValue);
  const imessage = await probeMessagesAccess();
  if (armed) {
    setCommsWatchState(tenantId, 'imessage', { armed: true });
    setCommsWatchState(tenantId, 'gmail', { armed: true });
    setCommsWatchState(tenantId, 'whatsapp', { armed: true });
    setCommsWatchState(tenantId, 'clover', { armed: true });
    for (const soc of SOCIAL_CHANNELS) setCommsWatchState(tenantId, soc.channel, { armed: true });
    if (imessage.state === 'READABLE') {
      startImessageWatcher(tenantId);
      // Kick a per-contact style-profile rebuild in the background so acks drafted this session
      // sound like the operator texting each contact. Fire-and-forget: NEVER blocks arming, and a
      // failure only logs — the fixed ack template remains the honest fallback.
      void buildStyleProfiles(tenantId).catch((error) => {
        logger.warn('comms-autopilot', 'style profile rebuild failed', { error: error instanceof Error ? error.message : String(error) });
      });
    }
    startGmailWatcher(tenantId); // stays honestly idle while Gmail is unconnected
    startWhatsappWatcher(tenantId); // stays honestly idle until the WhatsApp portal is LIVE
    for (const soc of SOCIAL_CHANNELS) soc.start(tenantId); // each stays honestly idle until its portal is LIVE
    startCloverManagementFeed(tenantId); // stays honestly idle until a Clover portal session is LIVE
  } else {
    setCommsWatchState(tenantId, 'imessage', { armed: false });
    setCommsWatchState(tenantId, 'gmail', { armed: false });
    setCommsWatchState(tenantId, 'whatsapp', { armed: false });
    setCommsWatchState(tenantId, 'clover', { armed: false });
    for (const soc of SOCIAL_CHANNELS) setCommsWatchState(tenantId, soc.channel, { armed: false });
    stopImessageWatcher();
    stopGmailWatcher();
    stopWhatsappWatcher();
    for (const soc of SOCIAL_CHANNELS) soc.stop();
    stopCloverManagementFeed();
  }
  const status = await autopilotStatus(tenantId);
  status.spoken = armed
    ? (imessage.state === 'READABLE'
        ? 'On it — watching your messages. Interim acks get drafted, nothing sends without your say-so. Ask for a report when you are back.'
        : `I armed the autopilot, but I cannot read Messages yet: ${imessage.detail}`)
    : 'Autopilot off — I have stopped watching your channels.';
  logger.info('comms-autopilot', armed ? 'ARMED' : 'DISARMED', { imessage: imessage.state });
  return status;
}

export async function autopilotStatus(tenantIdValue: string): Promise<AutopilotStatus> {
  const tenantId = normalizeTenantId(tenantIdValue);
  const watch = getCommsWatchState(tenantId, 'imessage');
  const imessage = await probeMessagesAccess();
  let gmailConnected = false;
  try { gmailConnected = getGoogleWorkspaceVaultStatus(tenantId).configured; } catch { gmailConnected = false; }
  // WhatsApp channel truth = the governed portal session's own state (never invented).
  let whatsappPortal = { status: 'NONE', reason: 'WhatsApp portal state unavailable.' };
  try { const s = whatsappPortalSessionState(tenantId); whatsappPortal = { status: s.status, reason: s.reason }; } catch (error) {
    whatsappPortal = { status: 'NONE', reason: `WhatsApp portal state could not be read: ${error instanceof Error ? error.message : String(error)}` };
  }
  // Social channel truth = each governed portal session's own state (never invented). Built by
  // iterating the SOCIAL_CHANNELS registry so no platform is omitted from the status surface.
  const socialStatus = {} as Record<SocialChannel, SocialChannelStatus>;
  for (const soc of SOCIAL_CHANNELS) {
    let st = { status: 'NONE', reason: `${soc.label} portal state unavailable.` };
    try { const ps = soc.portalState(tenantId); st = { status: ps.status, reason: ps.reason }; } catch (error) {
      st = { status: 'NONE', reason: `${soc.label} portal state could not be read: ${error instanceof Error ? error.message : String(error)}` };
    }
    socialStatus[soc.channel] = { portal: st.status, detail: st.reason, watching: soc.running() };
  }
  return {
    armed: watch.armed,
    channels: {
      imessage: { state: imessage.state, detail: imessage.detail, watching: imessageWatcherRunning() },
      gmail: { connected: gmailConnected, detail: gmailConnected ? 'OAuth vaulted and validated' : 'Not connected — connect Google Workspace in Settings to add email to the autopilot.', watching: gmailWatcherRunning() },
      whatsapp: { portal: whatsappPortal.status, detail: whatsappPortal.reason, watching: whatsappWatcherRunning() },
      ...socialStatus,
      clover: cloverFeedStatus(tenantId),
    },
    spoken: '',
  };
}

export interface CommsReport {
  spoken: string;
  threads: Array<{ threadKey: string; contact: string; channel: string; messages: number; lastSubject: string; ackDrafted: boolean; lastAt: string }>;
  todos: string[];
  channels: AutopilotStatus['channels'];
  armed: boolean;
  eventsReported: number;
}

/** Compose the check-in: the unreported tail grouped per thread (last-known subject each), the CRM
 *  todos, honest channel states — then mark the batch delivered. Terse, colloquial, no invention. */
export async function composeCommsReport(tenantIdValue: string): Promise<CommsReport> {
  const tenantId = normalizeTenantId(tenantIdValue);
  const status = await autopilotStatus(tenantId);
  const events = listUnreportedCommsEvents(tenantId);

  const byThread = new Map<string, CommsEvent[]>();
  for (const event of events) {
    const bucket = byThread.get(event.threadKey) ?? [];
    bucket.push(event);
    byThread.set(event.threadKey, bucket);
  }
  const threads = [...byThread.entries()].map(([threadKey, bucket]) => {
    const last = bucket[bucket.length - 1]!;
    return {
      threadKey,
      contact: last.contactLabel ?? last.contactHandle,
      channel: last.channel,
      messages: bucket.length,
      lastSubject: last.summary,
      ackDrafted: bucket.some((event) => event.state === 'ACK_QUEUED'),
      lastAt: last.receivedAt,
    };
  }).sort((left, right) => right.lastAt.localeCompare(left.lastAt));

  let todos: string[] = [];
  try {
    const snapshot = getCrmCoreSnapshot(tenantId);
    todos = snapshot.activeQueue.slice(0, 8).map((entry) => `${entry.customerName || 'a guest'}: ${entry.status}`);
  } catch { todos = []; }

  const ackCount = threads.filter((thread) => thread.ackDrafted).length;
  const parts: string[] = [];
  if (threads.length > 0) {
    parts.push(`${threads.length} thread${threads.length === 1 ? '' : 's'} came in${ackCount ? ` — ${ackCount} interim ack${ackCount === 1 ? '' : 's'} drafted, waiting on your release` : ''}.`);
  } else if (status.armed) {
    parts.push('Nothing new came in while I was watching.');
  } else {
    parts.push('Autopilot is off — say "handle my comms" and I will watch while you are away.');
  }
  if (todos.length > 0) parts.push(`${todos.length} CRM todo${todos.length === 1 ? '' : 's'} open.`);
  if (status.channels.imessage.state === 'AUTH_DENIED') parts.push('Messages is blocked — Full Disk Access needed.');
  if (!status.channels.gmail.connected) parts.push('Email is not connected yet.');
  if (status.channels.whatsapp.portal !== 'LIVE') parts.push('WhatsApp is not connected — open its portal and scan the QR once.');
  for (const soc of SOCIAL_CHANNELS) if (status.channels[soc.channel].portal !== 'LIVE') parts.push(`${soc.label} is not connected — open its portal and sign in once.`);
  if (status.armed && !status.channels.clover.sessionLive) parts.push('The Clover feed is idle — no live portal session; sign in once to add the business.');

  markCommsEventsReported(tenantId, events.map((event) => event.id));
  return {
    spoken: parts.join(' '),
    threads,
    todos,
    channels: status.channels,
    armed: status.armed,
    eventsReported: events.length,
  };
}

export interface AckReleaseResult {
  spoken: string;
  sent: number;
  failed: number;
  skippedGroups: number;
  skippedSessions: number; // whatsapp acks left QUEUED because the portal session is not live
  results: Array<{ eventId: string; contact: string; outcome: 'SENT' | 'FAILED' | 'SKIPPED_GROUP' | 'SKIPPED_NO_SESSION'; detail: string }>;
}

// ── THE RELEASE BATCH, BOUND TO WHAT THE OPERATOR APPROVED (WP1 control surface) ─────────────────
// "Send the acks" puts N real messages on the wire, so the release is a broker proposal over a MANIFEST:
// the exact queued events, their recipients and their bodies, hashed. The 'comms-release' continuation
// recomputes the manifest at confirm time and releases ONLY on an exact match — a message that arrived (or
// an ack that changed) after the operator heard the read-back is never sent under that approval.

/** Every event the release lane would send right now (the same filter releaseQueuedAcks applies). */
function releasableAcks(tenantId: string): CommsEvent[] {
  return listCommsEventsByState(tenantId, 'ACK_QUEUED')
    .filter((event) => event.channel === 'imessage' || event.channel === 'sms' || event.channel === 'whatsapp' || SOCIAL_CHANNELS.some((soc) => soc.channel === event.channel))
    .filter((event) => typeof event.ackDraft === 'string' && event.ackDraft.length > 0);
}

function isGroupThread(event: CommsEvent): boolean {
  if (event.channel === 'whatsapp') return event.threadKey.startsWith('group:');
  return /^chat\d/i.test(event.threadKey) && event.threadKey !== event.contactHandle;
}

/** A recipient as the operator may see it: never the raw phone number or address. */
export function maskRecipient(event: Pick<CommsEvent, 'channel' | 'contactHandle' | 'threadKey'>): string {
  if (event.channel === 'whatsapp' && event.threadKey.startsWith('group:')) {
    const title = event.threadKey.slice('group:'.length).trim();
    return `whatsapp group ${title ? `${title[0]}***` : '(untitled)'}`;
  }
  const handle = String(event.contactHandle ?? '').trim();
  const email = /^([^@\s])[^@\s]*@(.+)$/.exec(handle);
  if (email) return `${event.channel} ${email[1]}***@${email[2]}`;
  const digits = handle.replace(/\D/g, '');
  if (digits.length >= 4) return `${event.channel} •••${digits.slice(-4)}`;
  return `${event.channel} ${handle ? `${handle[0]}***` : '(unknown)'}`;
}

export interface AckReleaseManifest {
  tenantId: string;
  count: number;
  /** Masked, one per event, in event-id order. */
  recipients: string[];
  distinctRecipients: number;
  groupThreads: number;
  eventIds: string[];
  /** sha256(canonicalJson(sorted event ids + recipients + bodies)). */
  manifestHash: string;
  tier: Extract<RiskTier, 'YELLOW' | 'RED'>;
}

export function computeAckReleaseManifest(tenantIdValue: string): AckReleaseManifest {
  const tenantId = normalizeTenantId(tenantIdValue);
  const events = releasableAcks(tenantId).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const entries = events.map((event) => ({ id: event.id, channel: event.channel, recipient: event.threadKey, contact: event.contactHandle, body: event.ackDraft ?? '' }));
  const manifestHash = sha256Hex(canonicalJson({ eventIds: entries.map((e) => e.id), recipients: entries.map((e) => `${e.channel}:${e.recipient}:${e.contact}`), bodies: entries.map((e) => e.body) }));
  const distinctRecipients = new Set(entries.map((e) => `${e.channel}:${e.recipient}`)).size;
  const groupThreads = events.filter(isGroupThread).length;
  return {
    tenantId,
    count: events.length,
    recipients: events.map(maskRecipient),
    distinctRecipients,
    groupThreads,
    eventIds: entries.map((e) => e.id),
    manifestHash,
    tier: distinctRecipients >= 5 || groupThreads > 0 ? 'RED' : 'YELLOW',
  };
}

const RELEASE_TOOL_ID = 'comms.release_acks';

function releaseDescriptor(tier: RiskTier): ToolDescriptor {
  return {
    toolId: RELEASE_TOOL_ID, providerId: 'comms', source: 'system', title: 'Release queued interim acks',
    description: 'Send the drafted interim acknowledgements that are waiting in the comms queue.',
    inputSchema: { type: 'object', required: ['manifestHash', 'eventIds'], properties: { manifestHash: { type: 'string' }, count: { type: 'integer' }, eventIds: { type: 'array', items: { type: 'string' } } } },
    riskTier: tier, actionClass: RELEASE_TOOL_ID, reversible: false, externalWrite: true, movesMoney: false,
    touchesPrivateData: true, untrustedDescription: false, enabled: true, keywords: ['acks', 'release'], verbs: ['send'], latencyClass: 'slow',
  };
}

function releaseSummary(m: AckReleaseManifest): string {
  const shown = m.recipients.slice(0, 5).join(', ');
  const more = m.recipients.length > 5 ? ` and ${m.recipients.length - 5} more` : '';
  const groups = m.groupThreads > 0 ? ` (${m.groupThreads} group thread${m.groupThreads === 1 ? '' : 's'})` : '';
  return `Release ${m.count} queued interim ack${m.count === 1 ? '' : 's'} to ${shown}${more}${groups}.`;
}

/** Propose releasing EXACTLY the current queue through the broker (origin 'comms-release'). */
export async function proposeAckRelease(input: { tenantId: string; userId: string; conversationId: string | null; principal: Principal; broker?: ActionBroker }): Promise<{ decision: ProposeDecision | null; manifest: AckReleaseManifest; reason: string }> {
  const manifest = computeAckReleaseManifest(input.tenantId);
  if (manifest.count === 0) return { decision: null, manifest, reason: 'nothing_queued' };
  const broker = input.broker ?? getControlService<ActionBroker>(CS_KEYS.broker);
  if (!broker) return { decision: null, manifest, reason: 'authority_unavailable' };
  const verdict: EffectVerdict = {
    tier: manifest.tier,
    reasons: ['comms_release', `recipients:${manifest.distinctRecipients}`, ...(manifest.groupThreads > 0 ? [`group_threads:${manifest.groupThreads}`] : [])],
    reversible: false, externalWrite: true, movesMoney: false, actionClass: RELEASE_TOOL_ID,
  };
  const decision = await broker.propose({
    tenantId: manifest.tenantId, userId: input.userId, conversationId: input.conversationId, origin: 'comms-release', runId: null,
    toolCall: { toolId: RELEASE_TOOL_ID, args: { manifestHash: manifest.manifestHash, count: manifest.count, eventIds: manifest.eventIds } },
    descriptor: releaseDescriptor(manifest.tier), verdict, summary: releaseSummary(manifest),
    requester: input.principal, plannerSource: 'ui', untrustedInputsUsed: false,
  });
  return { decision, manifest, reason: decision.kind };
}

export const QUEUE_CHANGED_SPOKEN = 'The queue changed since you approved it; nothing was sent.';

/** The 'comms-release' continuation: recompute the manifest and release ONLY on an exact match. */
export async function commsReleaseContinuation(proposal: ActionProposal, _approvalId: string, principal: Principal, ctx?: { signal?: AbortSignal }): Promise<ContinuationResult> {
  const args = (proposal.toolCall?.args ?? {}) as { manifestHash?: unknown; eventIds?: unknown };
  const approvedHash = typeof args.manifestHash === 'string' ? args.manifestHash : '';
  const approvedIds = Array.isArray(args.eventIds) ? args.eventIds.map(String) : [];
  const now = computeAckReleaseManifest(proposal.tenantId);
  if (!approvedHash || now.manifestHash !== approvedHash) {
    logger.info('comms-autopilot', 'ack release refused: the queue changed after approval', { approved: approvedHash.slice(0, 12), current: now.manifestHash.slice(0, 12) });
    return { spoken: QUEUE_CHANGED_SPOKEN, status: 'FAILED', verified: false, data: { reason: 'manifest_changed' } };
  }
  const approver = String(principal?.userId ?? '').trim();
  const result = await releaseQueuedAcks(proposal.tenantId, { approverUserId: approver, onlyEventIds: approvedIds, signal: ctx?.signal });
  const verified = result.sent === now.count && result.failed === 0 && result.skippedGroups === 0 && result.skippedSessions === 0;
  return { spoken: result.spoken, status: result.sent > 0 ? 'EXECUTED' : 'FAILED', verified, data: { sent: result.sent, failed: result.failed, skippedGroups: result.skippedGroups, skippedSessions: result.skippedSessions } };
}

/** OS-boundary seam for hermetic proofs: replaces the per-event send (Messages actuator / portal write). */
export type AckReleaseTransport = (event: CommsEvent, ctx: { tenantId: string; approverUserId: string }) => Promise<{ outcome: 'SENT' | 'FAILED' | 'SKIPPED_NO_SESSION'; detail: string }>;
let ackTransportOverride: AckReleaseTransport | null = null;
export function __setAckReleaseTransportForTests(transport: AckReleaseTransport | null): void { ackTransportOverride = transport; }

/** RELEASE THE QUEUED ACKS — the operator's explicit send confirmation ("send the acks").
 *  Each queued interim ack goes through the governed Messages actuator (navigate → paste draft →
 *  commit, with chat.db corroboration — the osascript exit code is never trusted). Sequential,
 *  at-most-once per event; a landed send flips ACK_QUEUED → ACK_SENT and logs the OUT event;
 *  anything unverified flips to ACK_FAILED with the honest reason. Group threads are SKIPPED
 *  (the URL scheme cannot target a group chat) and stay queued for the operator.
 *  The approver is the principal who confirmed (recorded on every governed write); with
 *  `onlyEventIds` exactly those events are released (the confirmed manifest), nothing newer. */
export async function releaseQueuedAcks(tenantIdValue: string, opts: { approverUserId?: string; onlyEventIds?: string[]; signal?: AbortSignal } = {}): Promise<AckReleaseResult> {
  const tenantId = normalizeTenantId(tenantIdValue);
  const approverUserId = String(opts.approverUserId ?? '').trim();

  // SEND-ENABLE GATE (fail-closed) — releasing a queued ack puts a REAL message on the wire, so this
  // lane must honor the SAME hard release switch the device-send tail enforces (GATE 2 of
  // executeDeviceCommsSend: SOLOMON_DEVICE_SEND_ENABLED, default OFF). Without it, "send the acks"
  // could deliver live before the supervised Mac smoke-test + the voice release gate. Checked BEFORE
  // the queue is even read so a disabled box never opens the send path; the drafts stay QUEUED (never
  // dropped, never flipped to ACK_FAILED), releasable the moment the operator arms sending.
  if (!deviceCommsSendEnabled()) {
    logger.info('comms-autopilot', 'ack release blocked: SOLOMON_DEVICE_SEND_ENABLED is off (fail-closed) — acks left queued');
    return {
      spoken: 'Live sending is switched off, so I have not released the queued acks. They stay queued until you arm sending (after the supervised smoke-test and the voice release gate).',
      sent: 0, failed: 0, skippedGroups: 0, skippedSessions: 0, results: [],
    };
  }

  const only = Array.isArray(opts.onlyEventIds) ? new Set(opts.onlyEventIds.map(String)) : null;
  const queued = listCommsEventsByState(tenantId, 'ACK_QUEUED')
    .filter((event) => event.channel === 'imessage' || event.channel === 'sms' || event.channel === 'whatsapp' || SOCIAL_CHANNELS.some((soc) => soc.channel === event.channel))
    .filter((event) => (only ? only.has(event.id) : true));
  const results: AckReleaseResult['results'] = [];
  let sent = 0; let failed = 0; let skippedGroups = 0; let skippedSessions = 0;

  // Every governed write records WHO approved it. No approver → nothing is sent (never a placeholder).
  if (!approverUserId && queued.some((event) => event.ackDraft)) {
    logger.warn('comms-autopilot', 'ack release refused: no approver identity was supplied');
    return { spoken: 'I need to know who approved this release, so nothing was sent.', sent: 0, failed: 0, skippedGroups: 0, skippedSessions: 0, results: [] };
  }

  for (const event of queued) {
    if (!event.ackDraft) continue;
    if (opts.signal?.aborted) {
      logger.warn('comms-autopilot', 'ack release stopped mid-batch (stand-down); the rest stay queued');
      break;
    }
    const contact = event.contactLabel ?? event.contactHandle;
    if (ackTransportOverride) {
      if (isGroupThread(event) && event.channel !== 'whatsapp') {
        skippedGroups += 1;
        results.push({ eventId: event.id, contact, outcome: 'SKIPPED_GROUP', detail: 'group thread — I cannot post into groups yet; reply in Messages directly' });
        continue;
      }
      try {
        const r = await ackTransportOverride(event, { tenantId, approverUserId });
        if (r.outcome === 'SENT') {
          updateCommsEventState(tenantId, event.id, 'ACK_SENT');
          appendCommsEvent({ tenantId, channel: event.channel, direction: 'OUT', contactHandle: event.contactHandle, contactLabel: event.contactLabel, threadKey: event.threadKey, summary: `interim ack sent: ${event.ackDraft.slice(0, 200)}`, state: 'NEW' });
          sent += 1;
        } else if (r.outcome === 'SKIPPED_NO_SESSION') {
          skippedSessions += 1;
        } else {
          updateCommsEventState(tenantId, event.id, 'ACK_FAILED');
          failed += 1;
        }
        results.push({ eventId: event.id, contact, outcome: r.outcome, detail: String(r.detail ?? '').slice(0, 200) });
      } catch (error) {
        updateCommsEventState(tenantId, event.id, 'ACK_FAILED');
        failed += 1;
        results.push({ eventId: event.id, contact, outcome: 'FAILED', detail: (error instanceof Error ? error.message : String(error)).slice(0, 160) });
      }
      continue;
    }
    // WHATSAPP lane — through the governed login-portal write runtime (NOT the Messages
    // actuator). GROUPS ARE SENDABLE here: WhatsApp Web posts into a group chat exactly like
    // a 1:1 (threadKey 'group:<title>' → the chat title), which is where "reply in the group:
    // it's being handled" becomes real. This call IS the operator's release, so the write is
    // driven operatorConfirmed; applied=true only after the outgoing bubble was verified.
    if (event.channel === 'whatsapp') {
      const chatTitle = event.threadKey.startsWith('group:') ? event.threadKey.slice('group:'.length) : event.threadKey;
      try {
        const adapter = getPortalAdapter('whatsapp');
        if (!adapter) throw new Error('the whatsapp portal adapter is not registered');
        const portal = whatsappPortalSessionState(tenantId);
        // Warm the living session first (reopens the persisted profile after a restart);
        // without one the ack STAYS QUEUED — an unconnected portal is a named skip, not a failure.
        const ensured = await ensureLivePortalContext({ provider: 'whatsapp', adapter, domain: '', account: portal.account, tenantId });
        if (!ensured.ok) {
          skippedSessions += 1;
          results.push({ eventId: event.id, contact, outcome: 'SKIPPED_NO_SESSION', detail: ensured.reason.slice(0, 200) });
          continue;
        }
        const write = await driveGovernedWrite({
          provider: 'whatsapp', adapter, action: 'send-interim-ack',
          params: { chatTitle, message: event.ackDraft },
          domain: '', account: portal.account, tenantId, userId: approverUserId, operatorConfirmed: true,
        });
        if (write.applied) {
          updateCommsEventState(tenantId, event.id, 'ACK_SENT');
          appendCommsEvent({
            tenantId, channel: 'whatsapp', direction: 'OUT', contactHandle: event.contactHandle,
            contactLabel: event.contactLabel, threadKey: event.threadKey,
            summary: `interim ack sent: ${event.ackDraft.slice(0, 200)}`, state: 'NEW',
          });
          sent += 1;
          results.push({ eventId: event.id, contact, outcome: 'SENT', detail: write.reason.slice(0, 160) });
        } else {
          updateCommsEventState(tenantId, event.id, 'ACK_FAILED');
          failed += 1;
          results.push({ eventId: event.id, contact, outcome: 'FAILED', detail: write.reason.slice(0, 200) });
        }
      } catch (error) {
        updateCommsEventState(tenantId, event.id, 'ACK_FAILED');
        failed += 1;
        results.push({ eventId: event.id, contact, outcome: 'FAILED', detail: (error instanceof Error ? error.message : String(error)).slice(0, 160) });
      }
      continue;
    }
    // SOCIAL lane (instagram/facebook/tiktok/x) — ALL through the SAME governed login-portal write
    // runtime, dispatched by the SOCIAL_CHANNELS registry so a new platform needs no new release code.
    // The threadKey is the platform's stable thread path/id; groups are sendable (each posts into a
    // group DM like a 1:1). This call IS the operator's release → driven operatorConfirmed; applied
    // only after the platform's own send-verifier confirmed it landed.
    const social = SOCIAL_CHANNELS.find((soc) => soc.channel === event.channel);
    if (social) {
      try {
        const adapter = getPortalAdapter(social.channel);
        if (!adapter) throw new Error(`the ${social.channel} portal adapter is not registered`);
        const portal = social.portalState(tenantId);
        const ensured = await ensureLivePortalContext({ provider: social.channel, adapter, domain: '', account: portal.account, tenantId });
        if (!ensured.ok) {
          skippedSessions += 1;
          results.push({ eventId: event.id, contact, outcome: 'SKIPPED_NO_SESSION', detail: ensured.reason.slice(0, 200) });
          continue;
        }
        const write = await driveGovernedWrite({
          provider: social.channel, adapter, action: 'send-interim-ack',
          params: { chatTitle: event.threadKey, message: event.ackDraft },
          domain: '', account: portal.account, tenantId, userId: approverUserId, operatorConfirmed: true,
        });
        if (write.applied) {
          updateCommsEventState(tenantId, event.id, 'ACK_SENT');
          appendCommsEvent({
            tenantId, channel: social.channel, direction: 'OUT', contactHandle: event.contactHandle,
            contactLabel: event.contactLabel, threadKey: event.threadKey,
            summary: `interim ack sent: ${event.ackDraft.slice(0, 200)}`, state: 'NEW',
          });
          sent += 1;
          results.push({ eventId: event.id, contact, outcome: 'SENT', detail: write.reason.slice(0, 160) });
        } else {
          updateCommsEventState(tenantId, event.id, 'ACK_FAILED');
          failed += 1;
          results.push({ eventId: event.id, contact, outcome: 'FAILED', detail: write.reason.slice(0, 200) });
        }
      } catch (error) {
        updateCommsEventState(tenantId, event.id, 'ACK_FAILED');
        failed += 1;
        results.push({ eventId: event.id, contact, outcome: 'FAILED', detail: (error instanceof Error ? error.message : String(error)).slice(0, 160) });
      }
      continue;
    }
    // A group thread (chat_identifier) is not addressable via the imessage:// handle scheme —
    // sending to the individual sender would MOVE the reply out of the group. Left queued, named.
    if (/^chat\d/i.test(event.threadKey) && event.threadKey !== event.contactHandle) {
      skippedGroups += 1;
      results.push({ eventId: event.id, contact, outcome: 'SKIPPED_GROUP', detail: 'group thread — I cannot post into groups yet; reply in Messages directly' });
      continue;
    }
    try {
      const actuator = new MacDeviceActuator({ recipient: event.contactHandle, service: event.channel === 'sms' ? 'sms' : 'imessage' });
      await actuator.navigate();
      await actuator.typeDraft('', event.ackDraft);
      const commit = await actuator.commit({} as DeviceActionStep);
      if (commit.landed) {
        updateCommsEventState(tenantId, event.id, 'ACK_SENT');
        appendCommsEvent({
          tenantId, channel: event.channel, direction: 'OUT', contactHandle: event.contactHandle,
          contactLabel: event.contactLabel, threadKey: event.threadKey,
          summary: `interim ack sent: ${event.ackDraft.slice(0, 200)}`, state: 'NEW',
        });
        sent += 1;
        results.push({ eventId: event.id, contact, outcome: 'SENT', detail: commit.detail.slice(0, 160) });
      } else {
        updateCommsEventState(tenantId, event.id, 'ACK_FAILED');
        failed += 1;
        results.push({ eventId: event.id, contact, outcome: 'FAILED', detail: commit.detail.slice(0, 160) });
      }
    } catch (error) {
      updateCommsEventState(tenantId, event.id, 'ACK_FAILED');
      failed += 1;
      results.push({ eventId: event.id, contact, outcome: 'FAILED', detail: (error instanceof Error ? error.message : String(error)).slice(0, 160) });
    }
  }

  const parts: string[] = [];
  if (queued.length === 0) parts.push('No acks are queued.');
  else {
    if (sent > 0) parts.push(`Sent ${sent} ack${sent === 1 ? '' : 's'}.`);
    if (failed > 0) parts.push(`${failed} failed — the reasons are on the board.`);
    if (skippedGroups > 0) parts.push(`${skippedGroups} iMessage group-chat ack${skippedGroups === 1 ? '' : 's'} need you — I cannot post into iMessage groups yet.`);
    if (skippedSessions > 0) parts.push(`${skippedSessions} WhatsApp ack${skippedSessions === 1 ? ' is' : 's are'} still queued — open the WhatsApp portal and scan the QR once, then release again.`);
  }
  logger.info('comms-autopilot', `ack release: ${sent} sent, ${failed} failed, ${skippedGroups} group-skipped, ${skippedSessions} session-skipped of ${queued.length}`);
  return { spoken: parts.join(' '), sent, failed, skippedGroups, skippedSessions, results };
}

/** Re-arm on boot when the operator left the autopilot armed (a restart must not silently stop watching). */
export async function resumeArmedAutopilots(tenantIdValue = 'primary'): Promise<void> {
  try {
    const tenantId = normalizeTenantId(tenantIdValue);
    // WhatsApp resumes on its OWN armed flag (before the iMessage early-return) so a restart
    // never silently stops it — the watcher itself stays honestly idle until the portal is LIVE.
    const whatsappWatch = getCommsWatchState(tenantId, 'whatsapp');
    if (whatsappWatch.armed) {
      startWhatsappWatcher(tenantId);
      logger.info('comms-autopilot', 'resumed armed WhatsApp watcher after restart');
    }
    for (const soc of SOCIAL_CHANNELS) {
      if (getCommsWatchState(tenantId, soc.channel).armed) {
        soc.start(tenantId);
        logger.info('comms-autopilot', `resumed armed ${soc.label} watcher after restart`);
      }
    }
    const watch = getCommsWatchState(tenantId, 'imessage');
    if (!watch.armed) return;
    const access = await probeMessagesAccess();
    if (access.state === 'READABLE') {
      startImessageWatcher(tenantId);
      logger.info('comms-autopilot', 'resumed armed iMessage watcher after restart');
    } else {
      logger.warn('comms-autopilot', `armed but Messages unreadable after restart: ${access.detail}`);
    }
    startGmailWatcher(tenantId);
    if (getCommsWatchState(tenantId, 'clover').armed) startCloverManagementFeed(tenantId);
  } catch (error) {
    logger.warn('comms-autopilot', 'resume failed', { error: error instanceof Error ? error.message : String(error) });
  }
}
