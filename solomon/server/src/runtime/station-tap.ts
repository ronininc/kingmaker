// THE STATION TAP — Solomon's own browser presses the CRM Station's own Approve, on the owner's word, with the exact
// bytes on the owner's screen.
//
// Owner decision (2026-10-07, the CRM's belts.ts `outward`): a gate whose next stage sends, publishes, lists or posts passes
// ONLY on the Station's own Approve, never on a word relayed through a CRM tool. The CRM's bot report marks each such item
// `pass: 'station_tap'` with `station_tap: { path, role: 'button', name }`: the link that opens that item's review, and the
// Approve button's exact accessible name, which ends with the first 12 hex of the gate hash (new bytes, new name).
// The owner chose the lane (2026-10-07): Solomon's own browser (the governed 'browser' provider: one Solomon-managed
// Chromium profile, controls found by role + EXACT name). ghost-os never drives an outside browser, and this lane needs it
// not to. On the owner's "approve <belt>":
//   1. SHOW   browser.open_url on <the CRM's own web origin><path> — the origin comes from the CRM's MCP server URL, never
//             from the report. GREEN: the owner's attested command is its approval (broker rule 7, direct_command). The
//             review drawer for that item opens in Solomon's browser, where the owner reads the exact email or post.
//   2. ASK    browser.click { role: 'button', name: <that exact name> } is proposed to the broker (origin 'station-tap',
//             YELLOW): the read-back names the button and the work; nothing is pressed before his "yes, go ahead".
//   3. PRESS  the 'station-tap' continuation runs that one click through the ToolGate (which spends the approval). The
//             provider presses only a control named EXACTLY so: another version of the work, a sign-in page or a
//             missing drawer has no such button, and nothing is pressed. The CRM records the approval in the owner's own
//             session in that browser and re-checks the gate hash server-side.
// Nothing here runs while browser control is off in Settings; then the owner is told where to tap.

import { crmWebOrigin } from './crm-attachments.js';
import { appendLedger } from '../storage/ledger.js';
import {
  CS_KEYS, getControlService,
  type ActionBroker, type ActionProposal, type ContinuationResult, type EffectModel, type Principal, type ProposeDecision, type ToolCall, type ToolGate,
} from './control-surface/contracts.js';
import { browserToolDescriptor } from './control-surface/providers/browser/browser-provider.js';
import { isBrowserEnabled } from './control-surface/providers/mac/settings-store.js';
import { logger } from '../utils/logging.js';

export interface StationTap { path: string; role: 'button'; name: string }

/** The only links this lane opens: one item's review in the Station. */
export const STATION_REVIEW_PATH = /^\/admin\/\?review=[A-Za-z0-9._:-]{1,80}#station$/;
/** The Approve button's name: the CRM's words, then " · " and 12 hex of the gate hash. */
export const STATION_APPROVE_BUTTON = /^APPROVE [^\u0000-\u001f\u007f]{3,140} · [0-9a-f]{12}$/;
/** The broker origin of a Station press; its continuation clicks only a Station Approve. */
export const STATION_TAP_ORIGIN = 'station-tap';
/** What a pressed Approve shows (the Station's toast), checked as the click's post-condition. */
const PRESSED = 'Approved —';

/** A station_tap from the CRM report, or null when it is not exactly the shape this lane will act on. */
export function parseStationTap(v: unknown): StationTap | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const x = v as Record<string, unknown>;
  const path = typeof x.path === 'string' ? x.path : '';
  const name = typeof x.name === 'string' ? x.name : '';
  if (!STATION_REVIEW_PATH.test(path) || !STATION_APPROVE_BUTTON.test(name) || (x.role !== undefined && x.role !== 'button')) return null;
  return { path, role: 'button', name };
}

/** The review link on the CRM's own web origin, or null when either part is not one this lane opens. */
export function stationReviewUrl(webOrigin: string | null | undefined, path: string): string | null {
  const origin = crmWebOrigin(webOrigin ?? null);
  if (!origin || !STATION_REVIEW_PATH.test(path)) return null;
  return `${origin}${path}`;
}

export interface StationPressInput {
  tenantId: string; userId: string; conversationId: string | null; principal: Principal;
  crm: { key: string; label: string; webOrigin?: string | null };
  belt: { id: string; label: string };
  item: { id: string; title: string };
  tap: StationTap;
}
export type StationPressResult =
  | { kind: 'PROPOSED'; spoken: string; decision: Extract<ProposeDecision, { kind: 'PROPOSED' }> }
  | { kind: 'NEEDS_OWNER'; spoken: string }
  | { kind: 'REFUSED' | 'FAILED'; spoken: string; reason: string };

function ledger(tenantId: string, userId: string, request: Record<string, unknown>, status: string, detail: Record<string, unknown>): void {
  try {
    appendLedger({ tenantId, userId, recordType: 'ACTION', requestPayload: { kind: 'station_tap', origin: 'solomon-bot-orders', ...request }, responsePayload: { status, ...detail } });
  } catch (error) {
    logger.warn('station-tap', 'Ledger append failed', { error: error instanceof Error ? error.message : String(error) });
  }
}

/** Open the item's review in Solomon's browser and propose pressing its Approve. Never presses anything itself. */
export async function showAndProposeStationPress(input: StationPressInput): Promise<StationPressResult> {
  const where = stationReviewUrl(input.crm.webOrigin, input.tap.path);
  const fallback = where ? ` Tap it yourself at ${where}.` : ' Tap it yourself in the Station.';
  const req = { crm: input.crm.label, crmKey: input.crm.key, belt_id: input.belt.id, item_id: input.item.id, button: input.tap.name, path: input.tap.path };
  const no = (kind: 'REFUSED' | 'FAILED', reason: string, spoken: string): StationPressResult => {
    ledger(input.tenantId, input.userId, req, kind === 'REFUSED' ? 'refused' : 'failed', { reason });
    return { kind, reason, spoken };
  };
  if (!parseStationTap(input.tap)) return no('REFUSED', 'malformed_station_tap', `That Station button isn't one I press, so nothing was opened.${fallback}`);
  if (!where) return no('REFUSED', 'no_crm_web_origin', `I don't know ${input.crm.label}'s web address, so I can't open its Station.${fallback}`);
  if (!isBrowserEnabled(input.tenantId)) return no('REFUSED', 'browser_control_disabled', `Browser control is off, so I can't press it for you.${fallback}`);
  const broker = getControlService<ActionBroker>(CS_KEYS.broker);
  const effect = getControlService<EffectModel>(CS_KEYS.effect);
  const gate = getControlService<ToolGate>(CS_KEYS.gate);
  const openDescriptor = browserToolDescriptor('browser.open_url');
  const clickDescriptor = browserToolDescriptor('browser.click');
  if (!broker || !effect || !gate || !openDescriptor || !clickDescriptor) return no('FAILED', 'authority_unavailable', `The confirmation step isn't running, so I won't open or press anything.${fallback}`);
  const runId = `station-tap:${input.item.id}`;

  // 1. SHOW — the owner's attested command opens the review (GREEN, direct_command); anything else opens nothing.
  const open: ToolCall = { toolId: 'browser.open_url', args: { url: where }, rationale: `Open ${input.belt.label} "${input.item.title}" for the owner to read.` };
  let shown: ProposeDecision;
  try {
    shown = await broker.propose({
      tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, origin: STATION_TAP_ORIGIN, runId,
      toolCall: open, descriptor: openDescriptor, verdict: effect.classify(openDescriptor, open, { url: where }),
      summary: `Open the Station review of ${input.belt.label} "${input.item.title}" in my browser.`,
      requester: input.principal, plannerSource: 'grammar', untrustedInputsUsed: false,
    });
  } catch (error) {
    return no('FAILED', `propose_failed: ${error instanceof Error ? error.message : String(error)}`, `I couldn't open the Station.${fallback}`);
  }
  if (shown.kind === 'NEEDS_OWNER') return { kind: 'NEEDS_OWNER', spoken: shown.spoken };
  if (shown.kind === 'PROPOSED') {
    // Direct-command approval is switched off on this install: the review is not opened on a second yes; he taps himself.
    try { await broker.cancel({ tenantId: input.tenantId, proposalId: shown.proposal.proposalId, principal: input.principal, reason: 'station_tap_open_needs_direct_command' }); } catch { /* it expires on its own */ }
    return no('REFUSED', 'open_not_direct', `I can only open the Station when your word opens it directly, and that is switched off here.${fallback}`);
  }
  if (shown.kind !== 'AUTO_APPROVED') return no('REFUSED', `open_${shown.kind.toLowerCase()}`, `${('spoken' in shown && shown.spoken) || "I didn't open it."}${fallback}`);
  const opened = await gate.execute({ tenantId: input.tenantId, userId: input.userId, runId, call: open, approvalId: shown.approvalId, principal: input.principal });
  if (opened.status !== 'OK') return no('FAILED', `open_${opened.status.toLowerCase()}`, `I couldn't open the Station in my browser (${opened.text.slice(0, 120)}).${fallback}`);
  ledger(input.tenantId, input.userId, req, 'shown', { url: where });

  // 2. ASK — one exact button, read back; the press waits for his yes.
  const click: ToolCall = { toolId: 'browser.click', args: { role: 'button', name: input.tap.name }, expect: PRESSED, rationale: `The Station's own Approve for ${input.belt.label}, on the owner's word.` };
  let decision: ProposeDecision;
  try {
    decision = await broker.propose({
      tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, origin: STATION_TAP_ORIGIN, runId,
      toolCall: click, descriptor: clickDescriptor, verdict: effect.classify(clickDescriptor, click, { targetLabel: input.tap.name, targetRole: 'button' }),
      summary: `Press "${input.tap.name}" in my browser: the Station's own button for ${input.belt.label} "${input.item.title}", open on your screen now. Read it first.`,
      evidence: { targetLabel: input.tap.name, targetRole: 'button' },
      requester: input.principal, plannerSource: 'grammar', untrustedInputsUsed: false,
    });
  } catch (error) {
    return no('FAILED', `propose_failed: ${error instanceof Error ? error.message : String(error)}`, `The confirmation step failed, so nothing was pressed.${fallback}`);
  }
  if (decision.kind === 'PROPOSED') {
    ledger(input.tenantId, input.userId, req, 'proposed', { proposalId: decision.proposal.proposalId });
    return { kind: 'PROPOSED', spoken: decision.spoken, decision };
  }
  if (decision.kind === 'NEEDS_OWNER') return { kind: 'NEEDS_OWNER', spoken: decision.spoken };
  if (decision.kind === 'AUTO_APPROVED') {
    // Never how a press commits: only through a proposal the owner confirms.
    try { await broker.markOutcome({ tenantId: input.tenantId, proposalId: null, approvalId: decision.approvalId, actionClass: clickDescriptor.actionClass, status: 'FAILED', verified: false, detail: 'station_tap_never_auto_approved' }); } catch { /* refused regardless */ }
    return no('REFUSED', 'auto_approval_not_accepted', 'I only press it after you hear it read back and say yes; nothing was pressed.');
  }
  return no('REFUSED', `broker_${decision.kind.toLowerCase()}`, ('spoken' in decision && decision.spoken) || "I didn't press that.");
}

/** The owner's confirmed press (registered in authority/register.ts): ONE browser.click on a Station Approve, through the gate. */
export async function stationTapContinuation(proposal: ActionProposal, approvalId: string, principal: Principal): Promise<ContinuationResult> {
  const call = proposal.toolCall;
  const a = (call?.args ?? {}) as Record<string, unknown>;
  const name = typeof a.name === 'string' ? a.name : '';
  const req = { proposalId: proposal.proposalId, button: name };
  if (call?.toolId !== 'browser.click' || a.role !== 'button' || !STATION_APPROVE_BUTTON.test(name) || Object.keys(a).some((k) => k !== 'role' && k !== 'name')) {
    ledger(proposal.tenantId, principal.userId, req, 'refused', { reason: 'not_a_station_approve' });
    return { spoken: 'That was not a Station Approve, so nothing was pressed.', status: 'REFUSED', verified: false };
  }
  const gate = getControlService<ToolGate>(CS_KEYS.gate);
  if (!gate) return { spoken: 'The control authority is not available, so nothing was pressed.', status: 'FAILED', verified: false };
  // The gate spends the approval (bound to this exact call) before the provider runs.
  const r = await gate.execute({ tenantId: proposal.tenantId, userId: principal.userId, runId: proposal.runId ?? `station-tap:${proposal.proposalId}`, call, approvalId, principal });
  ledger(proposal.tenantId, principal.userId, req, r.status === 'OK' ? 'pressed' : r.status.toLowerCase(), { verified: r.verified });
  if (r.status === 'OK') {
    return { spoken: r.verified ? `Pressed "${name}". The Station shows it approved.` : `I pressed "${name}", but I couldn't see the Station confirm it.`, status: 'EXECUTED', verified: r.verified };
  }
  if (r.status === 'NEEDS_DISAMBIGUATION') {
    return { spoken: `"${name}" isn't on the page in my browser (another version, or the CRM asks you to sign in there first), so nothing was pressed.`, status: 'FAILED', verified: false };
  }
  return { spoken: `Nothing was pressed: ${r.text.slice(0, 160)}`, status: r.status === 'REFUSED' ? 'REFUSED' : 'FAILED', verified: false };
}
