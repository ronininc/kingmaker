// STAFF COMMS — "please tell Erica to handle this" from the owner's CRM, carried out through THIS Mac.
//
// Two request kinds arrive from the CRM's Mia dock (POST /api/staff-comms/request, routes/staff-comms.ts):
//
//   staff_send    {recipient:{name, phone?, email?}, task, channels?: ('text'|'imessage'|'sms'|'whatsapp'|'email'|'call')[]}
//                 PROPOSE ONLY. One read-back names the person, the text app (only apps this Mac has), the email
//                 address and the exact message: "Text Erica on iMessage and email her at erica@x.com: '…'? Say
//                 yes, or tell me which app." Nothing is sent until the OWNER says yes — a voice/typed owner turn
//                 (principal canAuthorize: owner_voice | operator_typed) or the owner console. A dock / CRM /
//                 any other loopback program is a `local_process` principal: it can propose, never approve, never
//                 edit. The owner may answer with an app choice ("use WhatsApp", "just email", "also call her",
//                 "no call") — that EDITS the proposal and asks yes again; it never sends.
//                 On yes, per channel: text via Messages (iMessage, or SMS through the paired iPhone) or the
//                 WhatsApp app (the existing governed app send); email via the connected Google account (Gmail
//                 send gate + COMMS_SEND_ENABLED + send scope, unchanged); call via tel: (FaceTime / iPhone
//                 calling, which still shows its own Call button). Every channel gets a receipt; the reply says
//                 exactly which went out and which failed.
//
//   notify_owner  {message, channels?: ('text'|'call')[]} — a bot telling the OWNER something ("new lead needs a
//                 site built"). Goes ONLY to the owner's own saved number (owner-contact.json, set from the owner
//                 console, or SOLOMON_OWNER_PHONE). No per-send yes: the owner opted in by saving his number. Any
//                 recipient in the payload is ignored; no saved number → nothing is sent.
//
// Text/WhatsApp still honour SOLOMON_DEVICE_SEND_ENABLED (the same live-send switch as every device send).
// Nothing here weakens an existing gate: Gmail's three gates run as-is, the Messages actuator's chat.db proof
// runs as-is, the WhatsApp app send keeps its verify step.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { canonicalHandle, handlesMatch } from './handle-normalization.js';
import { canAuthorize, type Principal } from './control-surface/contracts.js';
import { normalizeTenantId } from './tenant-context.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { getGoogleWorkspaceVaultStatus } from './google-workspace-readonly-auth.js';

export type TextApp = 'imessage' | 'sms' | 'whatsapp';
export type StaffChannel = TextApp | 'email' | 'call';
export type RequestedChannel = StaffChannel | 'text';

export interface StaffRecipient { name: string; phone: string | null; email: string | null }
export interface StaffSendProposal {
  id: string;
  tenantId: string;
  recipient: StaffRecipient;
  message: string;
  /** The text app this proposal uses, or null when no text goes out. */
  textApp: TextApp | null;
  email: boolean;
  call: boolean;
  /** Text apps this Mac actually has, for the read-back's "or …". */
  availableTextApps: TextApp[];
  origin: { source: string; principal: string };
  createdAtMs: number;
  spoken: string;
}

export interface ChannelReceipt { channel: StaffChannel; to: string; ok: boolean; detail: string; receiptId: string; at: string }

export interface StaffCommsDeps {
  /** Text apps this Mac can send through (Messages → imessage/sms; the WhatsApp app → whatsapp). */
  availableTextApps?: () => TextApp[];
  sendEnabled?: () => boolean;
  sendText?: (app: TextApp, to: { handle: string; name: string }, message: string) => Promise<{ ok: boolean; detail: string }>;
  emailConnected?: (tenantId: string) => boolean;
  sendEmail?: (tenantId: string, input: { id: string; to: string; subject: string; body: string }) => Promise<{ ok: boolean; detail: string }>;
  placeCall?: (phone: string) => Promise<{ ok: boolean; detail: string }>;
  record?: (tenantId: string, receipt: ChannelReceipt, label: string, message: string) => void;
  ownerContact?: () => OwnerContact | null;
  now?: () => number;
}

export const STAFF_PROPOSAL_TTL_MS = 10 * 60_000;
const MAX_MESSAGE = 1_000;

// ── pending proposals (tenant-scoped; the newest one is what a spoken answer binds to) ──────────────────
const pending = new Map<string, StaffSendProposal[]>();
const tkey = (t: string) => normalizeTenantId(t);

function live(tenantId: string, now: number): StaffSendProposal[] {
  const list = (pending.get(tkey(tenantId)) ?? []).filter((p) => now - p.createdAtMs <= STAFF_PROPOSAL_TTL_MS);
  pending.set(tkey(tenantId), list);
  return list;
}
export function listStaffProposals(tenantId: string, now = Date.now()): StaffSendProposal[] { return [...live(tenantId, now)]; }
export function peekStaffProposal(tenantId: string, id?: string, now = Date.now()): StaffSendProposal | null {
  const list = live(tenantId, now);
  return (id ? list.find((p) => p.id === id) : list[list.length - 1]) ?? null;
}
function takeStaffProposal(tenantId: string, id: string): StaffSendProposal | null {
  const list = pending.get(tkey(tenantId)) ?? [];
  const i = list.findIndex((p) => p.id === id);
  if (i < 0) return null;
  const [p] = list.splice(i, 1);
  return p;
}
export function __resetStaffCommsForTests(): void { pending.clear(); receipts.length = 0; }

// ── owner's own number ──────────────────────────────────────────────────────────────────────────────
export interface OwnerContact { phone: string; name?: string | null; updatedAt?: string }
/** Where the owner's number and the receipts file live: the runtime data root (SOLOMON_STAFF_COMMS_DIR overrides). */
function staffCommsDir(): string {
  return String(process.env.SOLOMON_STAFF_COMMS_DIR ?? '').trim() || join(getDataRoot(), 'staff-comms');
}
function ownerContactPath(): string {
  return join(staffCommsDir(), 'owner-contact.json');
}
export function readOwnerContact(env: NodeJS.ProcessEnv = process.env): OwnerContact | null {
  try {
    const p = ownerContactPath();
    if (existsSync(p)) {
      const j = JSON.parse(readFileSync(p, 'utf8')) as OwnerContact;
      const c = canonicalHandle(String(j?.phone ?? ''));
      if (c?.kind === 'phone') return { phone: c.handle, name: j.name ?? null, updatedAt: j.updatedAt };
    }
  } catch { /* unreadable → fall through to env */ }
  const c = canonicalHandle(String(env.SOLOMON_OWNER_PHONE ?? ''));
  return c?.kind === 'phone' ? { phone: c.handle, name: null } : null;
}
/** Owner console only (routes/staff-comms.ts). */
export function saveOwnerContact(phone: unknown, name?: unknown): OwnerContact {
  const c = canonicalHandle(String(phone ?? ''));
  if (!c || c.kind !== 'phone') throw new StaffCommsError(422, 'invalid_owner_phone', 'the owner number must be a phone number');
  const contact: OwnerContact = { phone: c.handle, name: typeof name === 'string' ? name.trim().slice(0, 80) || null : null, updatedAt: new Date().toISOString() };
  const p = ownerContactPath();
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, JSON.stringify(contact, null, 2), { mode: 0o600 });
  return contact;
}

export class StaffCommsError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

// ── read-back ───────────────────────────────────────────────────────────────────────────────────────
const APP_LABEL: Record<TextApp, string> = { imessage: 'iMessage', sms: 'SMS', whatsapp: 'WhatsApp' };
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const firstName = (n: string) => n.split(' ')[0] || n;

export function readBack(p: Omit<StaffSendProposal, 'spoken'>): string {
  const who = firstName(p.recipient.name);
  const parts: string[] = [];
  if (p.textApp) {
    const others = p.availableTextApps.filter((a) => a !== p.textApp).map((a) => APP_LABEL[a]);
    parts.push(`text ${who} on ${APP_LABEL[p.textApp]}${others.length ? ` (or ${others.join(' or ')})` : ''}`);
  }
  if (p.email && p.recipient.email) parts.push(`email ${parts.length ? 'them' : who} at ${p.recipient.email}`);
  if (p.call) parts.push(`call ${who}${p.recipient.phone ? ` at ${p.recipient.phone}` : ''}`);
  if (!parts.length) return `There is no way left to reach ${who} on this proposal. Tell me which app to use, or say no to drop it.`;
  const lead = parts.join(' and ');
  const ask = p.call ? 'Say yes, or tell me which app.' : `Say yes, "also call ${who}", or tell me which app.`;
  return `${lead[0].toUpperCase()}${lead.slice(1)}: "${p.message}"? ${ask}`;
}

// ── propose (any local program may) ─────────────────────────────────────────────────────────────────
export function proposeStaffSend(
  input: { tenantId: string; recipient: unknown; task: unknown; channels?: unknown; source?: unknown; principal?: Principal | null },
  deps: StaffCommsDeps = {},
): StaffSendProposal {
  const d = withDefaults(deps);
  const r = (input.recipient ?? {}) as Record<string, unknown>;
  const name = clean(r.name, 80);
  if (!name) throw new StaffCommsError(422, 'recipient_name_required', 'a staff send needs the recipient\'s name');
  const phoneH = canonicalHandle(clean(r.phone, 40));
  const emailH = canonicalHandle(clean(r.email, 200));
  const recipient: StaffRecipient = { name, phone: phoneH?.kind === 'phone' ? phoneH.handle : null, email: emailH?.kind === 'email' ? emailH.handle : null };
  if (!recipient.phone && !recipient.email) throw new StaffCommsError(422, 'recipient_handle_required', `no usable phone or email for ${name}`);
  const message = clean(input.task, MAX_MESSAGE);
  if (!message) throw new StaffCommsError(422, 'task_required', 'a staff send needs the task text');
  const asked = new Set<RequestedChannel>((Array.isArray(input.channels) ? input.channels : ['text', 'email'])
    .map((c) => String(c).toLowerCase().trim()) as RequestedChannel[]);
  const available = d.availableTextApps();
  const wantText = asked.has('text') || asked.has('imessage') || asked.has('sms') || asked.has('whatsapp');
  const explicit = (['imessage', 'whatsapp', 'sms'] as TextApp[]).find((a) => asked.has(a) && available.includes(a));
  const textApp = recipient.phone && wantText ? (explicit ?? available[0] ?? null) : null;
  const base = {
    id: `staff_${randomBytes(6).toString('hex')}`,
    tenantId: normalizeTenantId(input.tenantId),
    recipient, message, textApp,
    email: asked.has('email') && Boolean(recipient.email),
    call: asked.has('call') && Boolean(recipient.phone),
    availableTextApps: recipient.phone ? available : [],
    origin: { source: clean(input.source, 120) || 'local program', principal: input.principal?.kind ?? 'local_process' },
    createdAtMs: d.now(),
  };
  const proposal: StaffSendProposal = { ...base, spoken: readBack(base) };
  const list = live(input.tenantId, d.now());
  list.push(proposal);
  if (list.length > 10) list.shift();
  return proposal;
}

// ── the owner's answer ──────────────────────────────────────────────────────────────────────────────
export type StaffAnswerKind = 'executed' | 'partial' | 'failed' | 'edited' | 'cancelled' | 'owner_required' | 'not_an_answer';
export interface StaffAnswer { kind: StaffAnswerKind; spoken: string; proposal: StaffSendProposal | null; receipts: ChannelReceipt[] }

const YES_RX = /^(?:yes|yeah|yep|yup|sure|ok(?:ay)?|do it|go ahead|send it|send them|confirm(?:ed)?|please do|correct)(?:[\s,.!]+(?:please|send it|do it|go ahead|thanks?))*[\s.!]*$/i;
const NO_RX = /^(?:no|nope|cancel|don'?t(?: send(?: it)?)?|stop|never ?mind|forget it|drop it)[\s.!]*$/i;

/** Parse an app-choice edit. Null when the words are not an edit. */
export function parseAppChoice(text: string, p: StaffSendProposal): Partial<Pick<StaffSendProposal, 'textApp' | 'email' | 'call'>> | null {
  const t = text.toLowerCase().replace(/[.!?]+$/, '').trim();
  const edit: Partial<Pick<StaffSendProposal, 'textApp' | 'email' | 'call'>> = {};
  const app: TextApp | null = /whats ?app/.test(t) ? 'whatsapp' : /i ?message|imsg|blue bubble/.test(t) ? 'imessage' : /\bsms\b|text message|green bubble|regular text/.test(t) ? 'sms' : null;
  const only = /\b(?:just|only)\b|\bonly$/.test(t);
  if (/\b(?:no|don'?t|skip|without)\b[^,]*\bcall/.test(t)) edit.call = false;
  else if (/\b(?:also |and )?call (?:her|him|them|\w+)(?: too| as well)?\b|\bcall too\b/.test(t)) edit.call = true;
  if (/\b(?:no|don'?t|skip|without)\b[^,]*\be-?mail/.test(t)) edit.email = false;
  else if (/\be-?mail\b/.test(t) && !only) edit.email = true;
  if (/\b(?:no|don'?t|skip|without)\b[^,]*\btext/.test(t)) edit.textApp = null;
  if (app) edit.textApp = app;
  else if (/\b(?:use|via|on|by)\b.*\b(?:messages|text)\b|^(?:just )?text(?: (?:her|him|them))?$/.test(t) && !('textApp' in edit)) edit.textApp = p.textApp ?? p.availableTextApps[0] ?? null;
  if (only) {
    if (/\be-?mail\b/.test(t)) { edit.email = true; edit.textApp = null; edit.call = false; }
    else if (/\bcall\b/.test(t)) { edit.call = true; edit.textApp = null; edit.email = false; }
    else if (app || /\btext\b/.test(t)) { edit.email = false; edit.call = false; }
  }
  return Object.keys(edit).length ? edit : null;
}

/**
 * The owner's (or anyone's) answer to the newest proposal. Only a principal that canAuthorize may confirm or edit;
 * any other caller (the dock, a CRM, a loopback program) gets owner_required and nothing changes.
 */
export async function answerStaffSend(
  input: { tenantId: string; text: string; principal: Principal | null; id?: string },
  deps: StaffCommsDeps = {},
): Promise<StaffAnswer> {
  const d = withDefaults(deps);
  const p = peekStaffProposal(input.tenantId, input.id, d.now());
  if (!p) return { kind: 'not_an_answer', spoken: '', proposal: null, receipts: [] };
  const text = clean(input.text, 400);
  const isYes = YES_RX.test(text);
  const isNo = NO_RX.test(text);
  const edit = isYes || isNo ? null : parseAppChoice(text, p);
  if (!isYes && !isNo && !edit) return { kind: 'not_an_answer', spoken: '', proposal: p, receipts: [] };
  if (!canAuthorize(input.principal)) {
    return { kind: 'owner_required', proposal: p, receipts: [],
      spoken: `Only the owner can approve or change the message to ${firstName(p.recipient.name)}: say it yourself, or answer from your console. Nothing was sent.` };
  }
  if (isNo) {
    takeStaffProposal(input.tenantId, p.id);
    return { kind: 'cancelled', proposal: p, receipts: [], spoken: `Cancelled. Nothing was sent to ${firstName(p.recipient.name)}.` };
  }
  if (edit) {
    if (edit.textApp && !p.availableTextApps.includes(edit.textApp)) {
      return { kind: 'edited', proposal: p, receipts: [], spoken: `${APP_LABEL[edit.textApp]} isn't available on this Mac${p.recipient.phone ? '' : ` (no phone number for ${firstName(p.recipient.name)})`}. ${p.spoken}` };
    }
    if (edit.email && !p.recipient.email) edit.email = false;
    if (edit.call && !p.recipient.phone) edit.call = false;
    Object.assign(p, edit);
    p.createdAtMs = d.now();
    p.spoken = readBack(p);
    return { kind: 'edited', proposal: p, receipts: [], spoken: p.spoken };
  }
  const claimed = takeStaffProposal(input.tenantId, p.id);
  if (!claimed) return { kind: 'not_an_answer', spoken: '', proposal: null, receipts: [] };
  return executeStaffSend(claimed, d);
}

async function executeStaffSend(p: StaffSendProposal, d: Required<StaffCommsDeps>): Promise<StaffAnswer> {
  const out: ChannelReceipt[] = [];
  const who = firstName(p.recipient.name);
  const add = (channel: StaffChannel, to: string, r: { ok: boolean; detail: string }) => {
    const receipt: ChannelReceipt = { channel, to, ok: r.ok, detail: r.detail.slice(0, 300), receiptId: `rcpt_${randomBytes(6).toString('hex')}`, at: new Date(d.now()).toISOString() };
    out.push(receipt);
    try { d.record(p.tenantId, receipt, p.recipient.name, p.message); } catch { /* the ledger never un-sends */ }
  };
  const guard = async (fn: () => Promise<{ ok: boolean; detail: string }>) => { try { return await fn(); } catch (e) { return { ok: false, detail: e instanceof Error ? e.message : String(e) }; } };
  if (p.textApp && p.recipient.phone) {
    if (!d.sendEnabled()) add(p.textApp, p.recipient.phone, { ok: false, detail: 'live device sending is switched off (SOLOMON_DEVICE_SEND_ENABLED)' });
    else add(p.textApp, p.recipient.phone, await guard(() => d.sendText(p.textApp as TextApp, { handle: p.recipient.phone as string, name: p.recipient.name }, p.message)));
  }
  if (p.email && p.recipient.email) {
    if (!d.emailConnected(p.tenantId)) add('email', p.recipient.email, { ok: false, detail: 'email is not connected on this Mac (connect Google with send permission)' });
    else add('email', p.recipient.email, await guard(() => d.sendEmail(p.tenantId, { id: p.id, to: p.recipient.email as string, subject: `Task: ${p.message.slice(0, 60)}`, body: p.message })));
  }
  if (p.call && p.recipient.phone) add('call', p.recipient.phone, await guard(() => d.placeCall(p.recipient.phone as string)));
  receipts.push(...out.map((r) => ({ ...r, tenantId: p.tenantId, proposalId: p.id })));
  const label = (r: ChannelReceipt) => (r.channel === 'email' ? 'the email' : r.channel === 'call' ? 'the call' : `the ${APP_LABEL[r.channel as TextApp]} text`);
  const okR = out.filter((r) => r.ok); const bad = out.filter((r) => !r.ok);
  const spoken = [
    okR.length ? `Done for ${who}: ${okR.map((r) => (r.channel === 'call' ? 'the call is ringing through this Mac' : `${label(r)} went out`)).join(', ')}.` : `Nothing reached ${who}.`,
    ...bad.map((r) => `${label(r)[0].toUpperCase()}${label(r).slice(1)} failed: ${r.detail}.`),
  ].join(' ');
  return { kind: bad.length === 0 ? 'executed' : okR.length ? 'partial' : 'failed', spoken, proposal: p, receipts: out };
}

// ── owner notify (no per-send yes; only the owner's saved number) ───────────────────────────────────
export async function notifyOwner(input: { tenantId: string; message: unknown; channels?: unknown; to?: unknown }, deps: StaffCommsDeps = {}): Promise<StaffAnswer> {
  const d = withDefaults(deps);
  const owner = d.ownerContact();
  const message = clean(input.message, MAX_MESSAGE);
  if (!message) throw new StaffCommsError(422, 'message_required', 'notify_owner needs a message');
  if (!owner) return { kind: 'failed', proposal: null, receipts: [], spoken: 'No owner number is saved on this Mac, so nothing was sent. Save it from your console first.' };
  // A payload recipient is never honoured; a mismatch is refused outright rather than silently redirected.
  if (input.to !== undefined && input.to !== null && input.to !== '' && !handlesMatch(String(input.to), owner.phone)) {
    throw new StaffCommsError(403, 'owner_number_only', 'notify_owner sends only to the owner\'s saved number');
  }
  const asked = new Set((Array.isArray(input.channels) ? input.channels : ['text']).map((c) => String(c).toLowerCase()));
  const app = d.availableTextApps().find((a) => a !== 'whatsapp') ?? d.availableTextApps()[0] ?? null;
  const p: StaffSendProposal = {
    id: `notify_${randomBytes(6).toString('hex')}`, tenantId: normalizeTenantId(input.tenantId),
    recipient: { name: owner.name || 'you', phone: owner.phone, email: null }, message,
    textApp: asked.has('text') ? app : null, email: false, call: asked.has('call'), availableTextApps: d.availableTextApps(),
    origin: { source: 'notify_owner', principal: 'local_process' }, createdAtMs: d.now(), spoken: '',
  };
  return executeStaffSend(p, d);
}

// ── receipts (all channels, including calls which the comms ledger has no channel for) ──────────────
const receipts: Array<ChannelReceipt & { tenantId: string; proposalId: string }> = [];
export function recentStaffReceipts(tenantId: string, limit = 50) {
  return receipts.filter((r) => r.tenantId === normalizeTenantId(tenantId)).slice(-limit);
}

// ── real Mac implementations ────────────────────────────────────────────────────────────────────────
function execOpen(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => execFile('open', args, { timeout: 10_000 }, (err, _o, stderr) => resolve({ code: err ? 1 : 0, stderr: String(stderr ?? '') })));
}

function withDefaults(deps: StaffCommsDeps): Required<StaffCommsDeps> {
  return {
    availableTextApps: deps.availableTextApps ?? defaultTextApps,
    sendEnabled: deps.sendEnabled ?? (() => String(process.env.SOLOMON_DEVICE_SEND_ENABLED ?? '').trim().toLowerCase() === 'true'),
    sendText: deps.sendText ?? defaultSendText,
    emailConnected: deps.emailConnected ?? defaultEmailConnected,
    sendEmail: deps.sendEmail ?? defaultSendEmail,
    placeCall: deps.placeCall ?? (async (phone) => {
      const r = await execOpen([`tel:${phone.replace(/[^\d+]/g, '')}`]);
      return r.code === 0 ? { ok: true, detail: 'call started via tel: (FaceTime / iPhone calling)' } : { ok: false, detail: `could not start the call: ${r.stderr.trim() || 'open tel: failed'}` };
    }),
    record: deps.record ?? defaultRecord,
    ownerContact: deps.ownerContact ?? (() => readOwnerContact()),
    now: deps.now ?? Date.now,
  };
}

function defaultTextApps(): TextApp[] {
  if (process.platform !== 'darwin') return [];
  const apps: TextApp[] = [];
  if (existsSync('/System/Applications/Messages.app')) apps.push('imessage', 'sms');
  try {
    // Lazy: whatsapp-desktop pulls the hands stack.
    const home = process.env.HOME ?? '';
    if (['/Applications/WhatsApp.app', join(home, 'Applications', 'WhatsApp.app')].some((p) => existsSync(p))) apps.splice(1, 0, 'whatsapp');
  } catch { /* none */ }
  return apps;
}

async function defaultSendText(app: TextApp, to: { handle: string; name: string }, message: string): Promise<{ ok: boolean; detail: string }> {
  if (app === 'whatsapp') {
    const { sendThroughWhatsappApp } = await import('./whatsapp-desktop.js');
    const r = await sendThroughWhatsappApp({ chatTitle: to.name, message });
    return { ok: r.applied, detail: r.reason };
  }
  const { MacDeviceActuator } = await import('./mac-device-actuator.js');
  const actuator = new MacDeviceActuator({ recipient: to.handle, service: app });
  await actuator.navigate();
  await actuator.typeDraft('compose', message);
  const r = await actuator.commit({ kind: 'send', describe: `send to ${to.name}`, verifyText: message });
  return { ok: r.landed, detail: r.detail };
}

function defaultEmailConnected(tenantId: string): boolean {
  try {
    // A vaulted Google grant with a token; the send scope itself is checked again by the Gmail transport.
    const st = getGoogleWorkspaceVaultStatus(tenantId, []);
    return st.configured && (st.accessTokenStored || st.refreshTokenStored);
  } catch { return false; }
}

async function defaultSendEmail(tenantId: string, input: { id: string; to: string; subject: string; body: string }): Promise<{ ok: boolean; detail: string }> {
  // The owner's yes was given to exactly this to/subject/body: mint the Gmail send gate's single-use approval for that
  // exact text, then the transport runs its own gates (COMMS_SEND_ENABLED, send scope, approval hash) unchanged.
  const gate = await import('./comms-send-gate.js');
  const { sendGovernedReply } = await import('./gmail-send-transport.js');
  gate.proposeReply({ conversationId: input.id, to: input.to, subject: input.subject, body: input.body });
  const c = gate.resolveSendConfirmation(input.id, 'yes');
  if (c.status !== 'CONFIRMED') return { ok: false, detail: 'the email approval could not be minted' };
  const r = await sendGovernedReply({ tenantId, dispatch: { to: c.to, subject: c.subject, body: c.body, approvalId: c.approvalId, conversationId: input.id } });
  return r.sent ? { ok: true, detail: `sent (Gmail id ${r.id})` } : { ok: false, detail: r.spoken };
}

function defaultRecord(tenantId: string, receipt: ChannelReceipt, label: string, message: string): void {
  try {
    const dir = staffCommsDir();
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'staff-comms-receipts.jsonl'), `${JSON.stringify({ tenantId, label, ...receipt })}\n`);
  } catch { /* best effort */ }
  if (receipt.channel === 'call' || !receipt.ok) return;
  void import('./comms-ledger.js').then(({ appendCommsEvent }) => {
    appendCommsEvent({ tenantId, channel: receipt.channel === 'email' ? 'gmail' : receipt.channel as 'imessage' | 'sms' | 'whatsapp', direction: 'OUT', contactHandle: receipt.to, contactLabel: label,
      threadKey: receipt.to, summary: `staff task (${receipt.receiptId}): ${message.slice(0, 240)}`, state: 'ACK_SENT' });
  }).catch(() => undefined);
}
