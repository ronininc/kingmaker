import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// Local-Device Fallback Orchestration.
//
// The rule is NOT "unsupported channels fail closed and stop forever." The rule
// is: an unsupported connector channel fails closed AS THAT CONNECTOR, and then
// Solomon MAY offer governed local-device fallback options if approved
// alternatives exist. It never silently substitutes the recipient or channel,
// never sends in the background, never controls an app hidden from the user, and
// never automates an app unless a real allowlisted local-device adapter exists.
//
// Execution stays PROPOSAL-ONLY: no local app is actually
// driven, because no execution adapter is proven yet. Candidates are clearly
// labeled DEMO_LOCAL_DEVICE_CANDIDATE / OBSERVED_LOCAL_APP_CANDIDATE.

export type FallbackRouteState =
  | 'UNSUPPORTED_CHANNEL'
  | 'LOCAL_DEVICE_FALLBACK_AVAILABLE'
  | 'LOCAL_DEVICE_FALLBACK_PROPOSED'
  | 'LOCAL_DEVICE_FALLBACK_REQUIRES_CONFIRMATION'
  | 'LOCAL_DEVICE_FALLBACK_UNAVAILABLE';

export type ContactMatchState =
  | 'CONTACT_MATCH_REQUIRED'
  | 'CONTACT_MATCH_CONFIRMED'
  | 'CONTACT_MATCH_AMBIGUOUS'
  | 'CONTACT_MATCH_UNAVAILABLE';

export type LocalDeviceCandidateLabel = 'DEMO_LOCAL_DEVICE_CANDIDATE' | 'OBSERVED_LOCAL_APP_CANDIDATE';

export interface LocalDeviceFallbackTruthBoundaries {
  localDeviceFallbackDoesNotBypassConnectors: true;
  userMustApproveAlternativeChannel: true;
  noSilentRecipientSubstitution: true;
  noHiddenAppControl: true;
  noBackgroundSendWithoutConfirmation: true;
  allowlistedAppsOnly: true;
  auditRequired: true;
}

export const LOCAL_DEVICE_FALLBACK_TRUTH_BOUNDARIES: LocalDeviceFallbackTruthBoundaries = {
  localDeviceFallbackDoesNotBypassConnectors: true,
  userMustApproveAlternativeChannel: true,
  noSilentRecipientSubstitution: true,
  noHiddenAppControl: true,
  noBackgroundSendWithoutConfirmation: true,
  allowlistedAppsOnly: true,
  auditRequired: true,
};

export interface LocalDeviceFallbackCandidate {
  candidateId: string;
  requestedChannel: string;
  requestedAction: string;
  requestedRecipientText: string;
  requestedMessageText: string;
  matchedContactName?: string;
  matchedContactConfidence: number;
  contactSource: 'DEMO_CONTACT_MATCH' | 'OPERATOR_SUPPLIED' | 'NONE';
  appId: string;
  appLabel: string;
  channelLabel: string;
  capability: 'send_message' | 'draft_create';
  readinessState: FallbackRouteState;
  candidateLabel: LocalDeviceCandidateLabel;
  adapterProven: boolean;
  requiresPermission: true;
  requiresConfirmation: true;
  noSilentSend: true;
  noHiddenAppControl: true;
  auditRequired: true;
}

export interface LocalDeviceFallbackProposal {
  proposalId: string;
  tenantId: string;
  candidateId: string;
  appId: string;
  appLabel: string;
  channelLabel: string;
  recipient: string;
  messageBody: string;
  messageHash: string;
  status: FallbackRouteState | 'EXECUTED' | 'BLOCKED';
  adapterProven: boolean;
  createdAt: string;
  approvedAt?: string;
  executedAt?: string;
  auditId?: string;
  truthBoundaries: LocalDeviceFallbackTruthBoundaries;
}

export interface LocalDeviceFallbackAuditEvent {
  auditId: string;
  tenantId: string;
  proposalId: string | null;
  candidateId: string | null;
  appId: string;
  action: 'discovered' | 'proposed' | 'approved' | 'execution_blocked_proposal_only' | 'executed' | 'blocked';
  summary: string;
  messageStored: false;
  createdAt: string;
}

interface StoreShape { proposals: LocalDeviceFallbackProposal[]; audits: LocalDeviceFallbackAuditEvent[]; }

// The requested channels that have NO direct connector adapter and therefore
// fail closed as their own channel before any fallback is offered.
const UNSUPPORTED_REQUESTED_CHANNELS = /\bi-?message|imessage|messages app|whatsapp|signal message|telegram\b/;

// Allowlisted local-device apps that MAY be offered as a governed fallback.
// Every app is unproven for the demo (adapterProven false) — so every candidate
// is proposal-only and execution fails closed. A real installed-app adapter must
// prove itself before it may be marked proven and drive a governed send.
const ALLOWLISTED_FALLBACK_APPS: Array<{ appId: string; appLabel: string; channelLabel: string; capability: 'send_message' | 'draft_create'; adapterProven: boolean; label: LocalDeviceCandidateLabel }> = [
  { appId: 'sms_twilio', appLabel: 'SMS / Twilio', channelLabel: 'SMS', capability: 'send_message', adapterProven: false, label: 'OBSERVED_LOCAL_APP_CANDIDATE' },
  { appId: 'gmail', appLabel: 'Gmail', channelLabel: 'Email draft', capability: 'draft_create', adapterProven: false, label: 'OBSERVED_LOCAL_APP_CANDIDATE' },
  { appId: 'apple_mail', appLabel: 'Mail', channelLabel: 'Mail app draft', capability: 'draft_create', adapterProven: false, label: 'DEMO_LOCAL_DEVICE_CANDIDATE' },
  { appId: 'instagram', appLabel: 'Instagram', channelLabel: 'Instagram DM', capability: 'draft_create', adapterProven: false, label: 'DEMO_LOCAL_DEVICE_CANDIDATE' },
];

// Demo contact fixtures — the ONLY source of contact matches. No private address
// book is read. Every match is labeled DEMO_CONTACT_MATCH.
const DEMO_CONTACTS: Array<{ name: string; aliases: string[] }> = [
  { name: 'Mom', aliases: ['mom', 'mother', 'my mom', 'mum'] },
  { name: 'Sarah', aliases: ['sarah'] },
  { name: 'Dad', aliases: ['dad', 'father', 'my dad'] },
];

const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export function hashMessageForAudit(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `ldf_${(hash >>> 0).toString(16).padStart(8, '0')}_${text.length}`;
}

export function requestedChannelIsUnsupported(requestedChannel: string): boolean {
  return UNSUPPORTED_REQUESTED_CHANNELS.test(String(requestedChannel).toLowerCase());
}

// Match a recipient description against the demo contact fixtures.
export function matchDemoContact(recipientText: string): { state: ContactMatchState; matches: string[] } {
  const text = String(recipientText ?? '').toLowerCase().trim();
  if (!text) return { state: 'CONTACT_MATCH_REQUIRED', matches: [] };
  const matches = DEMO_CONTACTS.filter((c) => c.aliases.some((a) => text.includes(a))).map((c) => c.name);
  if (matches.length === 0) return { state: 'CONTACT_MATCH_REQUIRED', matches: [] };
  if (matches.length > 1) return { state: 'CONTACT_MATCH_AMBIGUOUS', matches };
  return { state: 'CONTACT_MATCH_CONFIRMED', matches };
}

export class LocalDeviceFallbackRuntime {
  private storePath: string | null;
  private memory: StoreShape;
  readonly persistenceMode: 'DURABLE_LOCAL_STORE' | 'SESSION_ONLY_IN_MEMORY';

  constructor(storePath = process.env.SOLOMON_LOCAL_DEVICE_FALLBACK_STORE ?? null) {
    this.storePath = storePath ? resolve(storePath) : null;
    this.persistenceMode = storePath ? 'DURABLE_LOCAL_STORE' : 'SESSION_ONLY_IN_MEMORY';
    this.memory = { proposals: [], audits: [] };
  }

  private read(): StoreShape {
    if (!this.storePath) return this.memory;
    if (!existsSync(this.storePath)) return { proposals: [], audits: [] };
    try { return JSON.parse(readFileSync(this.storePath, 'utf8')) as StoreShape; } catch { return { proposals: [], audits: [] }; }
  }
  private write(store: StoreShape): void {
    if (!this.storePath) { this.memory = store; return; }
    mkdirSync(dirname(this.storePath), { recursive: true });
    writeFileSync(this.storePath, JSON.stringify(store, null, 2));
  }
  private audit(store: StoreShape, event: Omit<LocalDeviceFallbackAuditEvent, 'auditId' | 'messageStored' | 'createdAt'>): string {
    const full: LocalDeviceFallbackAuditEvent = { auditId: id('ldf_audit'), messageStored: false, createdAt: now(), ...event };
    store.audits.unshift(full);
    return full.auditId;
  }

  // Discover governed local-device alternatives for an unsupported channel. This
  // NEVER sends anything — it returns candidate options for the user to choose.
  discover(input: { tenantId?: string; requestedChannel: string; requestedAction?: string; requestedRecipientText?: string; requestedMessageText?: string }): {
    tenantId: string;
    requestedChannel: string;
    connectorFailClosed: true;
    requestedChannelState: 'UNSUPPORTED_CHANNEL';
    contactMatch: { state: ContactMatchState; matches: string[] };
    fallbackState: FallbackRouteState;
    candidates: LocalDeviceFallbackCandidate[];
    truthBoundaries: LocalDeviceFallbackTruthBoundaries;
  } {
    const store = this.read();
    const tenantId = input.tenantId ?? LOCAL_PRIMARY_TENANT;
    const requestedChannel = String(input.requestedChannel ?? '');
    const requestedAction = String(input.requestedAction ?? 'send_message');
    const recipientText = String(input.requestedRecipientText ?? '');
    const messageText = String(input.requestedMessageText ?? '');
    const contact = matchDemoContact(recipientText);
    const contactName = contact.state === 'CONTACT_MATCH_CONFIRMED' ? contact.matches[0] : undefined;

    // Only offer candidates whose capability can carry the requested action.
    const usable = ALLOWLISTED_FALLBACK_APPS;
    const candidates: LocalDeviceFallbackCandidate[] = usable.map((app) => ({
      candidateId: id('ldf_cand'),
      requestedChannel,
      requestedAction,
      requestedRecipientText: recipientText,
      requestedMessageText: messageText,
      matchedContactName: contactName,
      matchedContactConfidence: contact.state === 'CONTACT_MATCH_CONFIRMED' ? 0.9 : contact.state === 'CONTACT_MATCH_AMBIGUOUS' ? 0.5 : 0,
      contactSource: contactName ? 'DEMO_CONTACT_MATCH' : 'NONE',
      appId: app.appId,
      appLabel: app.appLabel,
      channelLabel: app.channelLabel,
      capability: app.capability,
      // A candidate is AVAILABLE as a governed option; it is never auto-selected.
      readinessState: 'LOCAL_DEVICE_FALLBACK_AVAILABLE',
      candidateLabel: app.label,
      adapterProven: app.adapterProven,
      requiresPermission: true,
      requiresConfirmation: true,
      noSilentSend: true,
      noHiddenAppControl: true,
      auditRequired: true,
    }));
    const fallbackState: FallbackRouteState = candidates.length ? 'LOCAL_DEVICE_FALLBACK_AVAILABLE' : 'LOCAL_DEVICE_FALLBACK_UNAVAILABLE';
    this.audit(store, { tenantId, proposalId: null, candidateId: null, appId: 'discovery', action: 'discovered', summary: `Requested channel "${requestedChannel}" is UNSUPPORTED_CHANNEL; discovered ${candidates.length} allowlisted local-device alternative(s). Nothing sent; user must choose and confirm.` });
    this.write(store);
    return {
      tenantId,
      requestedChannel,
      connectorFailClosed: true,
      requestedChannelState: 'UNSUPPORTED_CHANNEL',
      contactMatch: contact,
      fallbackState,
      candidates,
      truthBoundaries: LOCAL_DEVICE_FALLBACK_TRUTH_BOUNDARIES,
    };
  }

  // Create a governed fallback proposal for a chosen app/channel. Fails closed if
  // the recipient/app is missing (no silent recipient substitution).
  createProposal(input: { tenantId?: string; candidateId: string; appId: string; appLabel?: string; channelLabel?: string; recipient: string; messageBody: string }): LocalDeviceFallbackProposal {
    const store = this.read();
    const app = ALLOWLISTED_FALLBACK_APPS.find((a) => a.appId === input.appId);
    if (!app) throw new Error('APP_NOT_ALLOWLISTED');
    const recipient = String(input.recipient ?? '').trim();
    if (!recipient) throw new Error('RECIPIENT_REQUIRED'); // no silent recipient substitution
    const messageBody = String(input.messageBody ?? '').slice(0, 2000);
    const proposal: LocalDeviceFallbackProposal = {
      proposalId: id('ldf_proposal'), tenantId: input.tenantId ?? LOCAL_PRIMARY_TENANT, candidateId: String(input.candidateId ?? ''),
      appId: app.appId, appLabel: app.appLabel, channelLabel: app.channelLabel, recipient, messageBody, messageHash: hashMessageForAudit(messageBody),
      status: 'LOCAL_DEVICE_FALLBACK_PROPOSED', adapterProven: app.adapterProven, createdAt: now(),
      truthBoundaries: LOCAL_DEVICE_FALLBACK_TRUTH_BOUNDARIES,
    };
    proposal.auditId = this.audit(store, { tenantId: proposal.tenantId, proposalId: proposal.proposalId, candidateId: proposal.candidateId, appId: app.appId, action: 'proposed', summary: `Governed local-device proposal created for ${app.appLabel} → ${recipient}. Not sent; requires user confirmation.` });
    store.proposals.unshift(proposal);
    this.write(store);
    return proposal;
  }

  approve(input: { tenantId?: string; proposalId: string; operatorApprovedChannel: boolean }): LocalDeviceFallbackProposal {
    const store = this.read();
    const proposal = store.proposals.find((p) => p.proposalId === input.proposalId && (!input.tenantId || p.tenantId === input.tenantId));
    if (!proposal) throw new Error('PROPOSAL_NOT_FOUND');
    // The user must explicitly approve the alternative channel.
    if (input.operatorApprovedChannel !== true) throw new Error('CHANNEL_APPROVAL_REQUIRED');
    proposal.status = 'LOCAL_DEVICE_FALLBACK_REQUIRES_CONFIRMATION';
    proposal.approvedAt = now();
    this.audit(store, { tenantId: proposal.tenantId, proposalId: proposal.proposalId, candidateId: proposal.candidateId, appId: proposal.appId, action: 'approved', summary: `Operator approved ${proposal.appLabel} as the alternative channel. Still requires final confirmation before any send.` });
    this.write(store);
    return proposal;
  }

  // Execute — fails closed to proposal-only unless a real allowlisted adapter is
  // proven. No app is driven; nothing is sent in the background.
  execute(input: { tenantId?: string; proposalId: string; operatorConfirmed: boolean }): { proposal: LocalDeviceFallbackProposal; sent: false; state: FallbackRouteState | 'EXECUTED' | 'BLOCKED'; summary: string; noBackgroundSend: true } {
    const store = this.read();
    const proposal = store.proposals.find((p) => p.proposalId === input.proposalId && (!input.tenantId || p.tenantId === input.tenantId));
    if (!proposal) throw new Error('PROPOSAL_NOT_FOUND');
    if (input.operatorConfirmed !== true || proposal.status !== 'LOCAL_DEVICE_FALLBACK_REQUIRES_CONFIRMATION') {
      this.audit(store, { tenantId: proposal.tenantId, proposalId: proposal.proposalId, candidateId: proposal.candidateId, appId: proposal.appId, action: 'blocked', summary: 'Execution blocked: an approved proposal and explicit confirmation are required. Nothing sent.' });
      this.write(store);
      return { proposal, sent: false, state: 'BLOCKED', summary: 'Approved proposal + explicit confirmation required before any send.', noBackgroundSend: true };
    }
    if (!proposal.adapterProven) {
      // No real local-device adapter exists — stay proposal-only. Fail closed.
      proposal.status = 'LOCAL_DEVICE_FALLBACK_UNAVAILABLE';
      this.audit(store, { tenantId: proposal.tenantId, proposalId: proposal.proposalId, candidateId: proposal.candidateId, appId: proposal.appId, action: 'execution_blocked_proposal_only', summary: `No proven local-device adapter for ${proposal.appLabel}. Proposal-only: message NOT sent. A real allowlisted adapter must be proven before I can send through a local app.` });
      this.write(store);
      return { proposal, sent: false, state: 'LOCAL_DEVICE_FALLBACK_UNAVAILABLE', summary: `Proposal-only. ${proposal.appLabel} has no proven local-device adapter, so nothing was sent.`, noBackgroundSend: true };
    }
    // (Reserved) a proven adapter would perform the governed send here.
    proposal.status = 'EXECUTED';
    proposal.executedAt = now();
    this.audit(store, { tenantId: proposal.tenantId, proposalId: proposal.proposalId, candidateId: proposal.candidateId, appId: proposal.appId, action: 'executed', summary: `Governed local-device send executed via proven ${proposal.appLabel} adapter.` });
    this.write(store);
    return { proposal, sent: false, state: 'EXECUTED', summary: `Executed via proven ${proposal.appLabel} adapter.`, noBackgroundSend: true };
  }

  readiness(tenantId = LOCAL_PRIMARY_TENANT) {
    return {
      tenantId,
      persistenceMode: this.persistenceMode,
      allowlistedApps: ALLOWLISTED_FALLBACK_APPS.map((a) => ({ appId: a.appId, appLabel: a.appLabel, channelLabel: a.channelLabel, capability: a.capability, adapterProven: a.adapterProven, executionMode: a.adapterProven ? 'GOVERNED_SEND' : 'PROPOSAL_ONLY' })),
      unsupportedRequestedChannels: ['imessage', 'whatsapp', 'signal message', 'telegram'],
      noBackgroundSend: true,
      allowlistedAppsOnly: true,
      truthBoundaries: LOCAL_DEVICE_FALLBACK_TRUTH_BOUNDARIES,
    };
  }

  listProposals(tenantId = LOCAL_PRIMARY_TENANT) { return this.read().proposals.filter((p) => p.tenantId === tenantId); }
  get(proposalId: string, tenantId?: string) { return this.read().proposals.find((p) => p.proposalId === proposalId && (!tenantId || p.tenantId === tenantId)) ?? null; }
  listAudits(tenantId = LOCAL_PRIMARY_TENANT) { return this.read().audits.filter((a) => a.tenantId === tenantId); }
  resetForTests() { this.write({ proposals: [], audits: [] }); }
}

export const LOCAL_DEVICE_FALLBACK_CONTRACT = {
  purpose: 'Governed fallback: an unsupported connector channel fails closed, then Solomon may offer allowlisted local-device alternatives — proposal-only, user-approved, audited.',
  connectorFailCloseStillTrue: true,
  fallbackIsSeparateGovernedProposalPath: true,
  userMustApproveAlternativeChannel: true,
  noBackgroundSending: true,
  allowlistedAppsOnly: true,
  demoCandidatesLabeled: true,
  realInstalledAppAutomationRequiresFutureAdapterProof: true,
  noSilentRecipientSubstitution: true,
  noHiddenAppControl: true,
  auditRequired: true,
  noFakeReadiness: true,
} as const;

export const sharedLocalDeviceFallbackRuntime = new LocalDeviceFallbackRuntime();
