// CONNECTOR STATUS REPORT — "tell me what connectors I still need and where to find them".
//
// Records before tools: a question about Solomon's OWN connectors is answered from the connector readiness
// registry (routes/connector-capability-readiness.ts, the same server truth Settings ▸ Connectors & accounts
// shows), never the web. Live 2026-10-06 that question went to web research and answered "Live research did not
// settle quickly enough" while GET /api/connector-capability-readiness/capabilities listed all 11 capabilities.
//
// Read-only and deterministic: no probe runs and no model narrates, so it cannot claim more than the registry
// records. Configuration is not readiness: a sealed credential no probe has passed is "set up, not verified".
// Where each connector is set up is the app's real surface: the spoken key handoff for GitHub, Stripe and the
// Ronin CRM (api-key-handoff-catalog.ts), and the cards in Settings ▸ Connectors & accounts. Never .env.
// Nothing credential-derived is read here (no fingerprint, no merchant id): only states and their rationale.

import type { CapabilityReadinessSnapshot, CapabilityReadinessState } from '../connectors/capability-readiness.js';
import { listApiKeyHandoffProviders } from '../connectors/api-key-handoff-catalog.js';

export const CONNECTOR_SETTINGS_PATH = 'Settings ▸ Connectors & accounts';

export type ConnectorStanding = 'not-set-up' | 'failing' | 'unverified' | 'built-in' | 'working' | 'demo';

const STANDING_LABEL: Record<ConnectorStanding, string> = {
  'not-set-up': 'not set up',
  failing: 'set up, failing its live check',
  unverified: 'set up, not verified by a live probe yet',
  'built-in': 'built in, not probed yet',
  working: 'working',
  demo: 'demo fixture only',
};

// Worst first: a connector reads as its worst capability (Stripe read verified + write never configured = not set up).
const STANDING_ORDER: ConnectorStanding[] = ['not-set-up', 'failing', 'unverified', 'built-in', 'demo', 'working'];

function standingOf(state: CapabilityReadinessState): Exclude<ConnectorStanding, 'built-in'> {
  switch (state) {
    case 'NOT_CONFIGURED': return 'not-set-up';
    case 'BLOCKED': case 'ERROR': case 'DEGRADED': return 'failing';
    case 'VERIFIED_READ': case 'VERIFIED_WRITE_GATED': case 'WRITE_GATED_UNPROVEN': return 'working';
    case 'DEMO_FIXTURE': return 'demo';
    default: return 'unverified'; // CONFIGURED_UNVERIFIED, VERIFYING, STALE
  }
}

interface ConnectorSetup {
  label: string;
  /** Words that name this connector in a question ("where do I set up Stripe"). */
  aliases: RegExp;
  /** Always present on this machine (no account to connect). */
  builtIn?: boolean;
  /** What it takes, in a few words, for the overall answer: "API token and merchant ID". */
  needs?: string;
  /** The Settings surface that sets it up, as an instruction: "paste a read token on the GitHub card in …". */
  settings?: string;
  /** Connectors set up by one action together (one Google sign-in covers all three). */
  group?: { id: string; label: string; needs: string; aliases: RegExp };
}

// The connectors the registry carries today, and the app's real surface for each (Settings ▸ Connectors &
// accounts: ConnectorCapabilityBoard's cards + ConnectorSettingsBoard's Google Workspace wizard). An id not listed
// here still answers (label = id, the Settings path), so a connector added to the registry is never dropped.
const GOOGLE_GROUP = { id: 'google', label: 'Google', needs: 'one Google sign-in covers Workspace, Drive and Calendar', aliases: /\bgoogle\b(?!\s+(?:workspace|drive|calendar)\b)/i };
const GOOGLE_SETTINGS = `sign in once in the Google Workspace section of ${CONNECTOR_SETTINGS_PATH}; one sign-in covers Gmail, Drive and Calendar reads, and it needs an OAuth client from console.cloud.google.com/auth/clients`;
const SETUP: Record<string, ConnectorSetup> = {
  github: { label: 'GitHub', aliases: /\bgit\s*hub\b/i, needs: 'a read token', settings: `paste a read token on the GitHub card in ${CONNECTOR_SETTINGS_PATH}` },
  stripe: { label: 'Stripe', aliases: /\bstripe\b/i, needs: 'a restricted read key', settings: `paste a restricted read key on the Stripe card in ${CONNECTOR_SETTINGS_PATH}` },
  // Key handoff only: the token goes from the CRM admin (Connections ▸ Solomon & Kingmaker) into the vault.
  'ronin-crm': { label: 'Ronin CRM', aliases: /\b(?:ronin(?:\s*inc)?\s+)?crm\b/i, needs: 'a Solomon token from the CRM admin', settings: `use the Ronin CRM card in ${CONNECTOR_SETTINGS_PATH}; the token comes from the CRM admin's Connections page, Solomon & Kingmaker` },
  'ronin-approver': { label: 'Kingmaker approver', aliases: /\b(?:kingmaker\s+)?approver\b/i, needs: 'a Kingmaker approver token from the CRM admin', settings: 'type :key ronin-approver in the Kingmaker console; the token comes from the CRM admin\'s Connections page, Solomon & Kingmaker, Issue Kingmaker approver token' },
  'ronin-seeker': { label: 'Seeker', aliases: /\bseeker\b/i, needs: 'a Seeker token from the CRM admin', settings: 'type :key ronin-seeker in the Kingmaker console; the token comes from the CRM admin\'s Connections page, Solomon & Kingmaker, Issue a Seeker token' },
  'ronin-local': { label: 'Kingmaker local', aliases: /\bkingmaker\s+local\b/i, needs: 'a Kingmaker local token from the CRM admin', settings: 'type :key ronin-local in the Kingmaker console; the token comes from the CRM admin\'s Connections page, Solomon & Kingmaker, Issue a Kingmaker local token' },
  clover: { label: 'Clover', aliases: /\bclover\b/i, needs: 'API token and merchant ID', settings: `enter the API token, merchant ID and sandbox or production on the Clover card in ${CONNECTOR_SETTINGS_PATH}; the token comes from the Clover Developer Dashboard` },
  'google-workspace': { label: 'Google Workspace', aliases: /\b(?:gmail|g\s*suite|google\s+workspace)\b/i, group: GOOGLE_GROUP, settings: GOOGLE_SETTINGS },
  google_drive: { label: 'Google Drive', aliases: /\bgoogle\s+drive\b/i, group: GOOGLE_GROUP, settings: GOOGLE_SETTINGS },
  google_calendar: { label: 'Google Calendar', aliases: /\bgoogle\s+calendar\b/i, group: GOOGLE_GROUP, settings: GOOGLE_SETTINGS },
  'local-evidence': { label: 'local evidence', aliases: /\blocal\s+evidence\b/i, builtIn: true },
  'ollama-local': { label: 'Ollama', aliases: /\bollama\b/i, builtIn: true },
};

export interface ConnectorStatus {
  connectorId: string;
  label: string;
  standing: ConnectorStanding;
  capabilities: Array<{ capabilityId: string; kind: string; state: CapabilityReadinessState; checkedAt: string | null; rationale: string }>;
  /** Where to set it up (or verify it), in Solomon's words. */
  where: string;
  /** The spoken key-handoff phrase, when this connector has one. */
  sayPhrase: string | null;
}

export type ConnectorAskFocus = 'missing' | 'connected' | 'setup';

export interface ConnectorStatusReport {
  spoken: string;
  focus: ConnectorAskFocus;
  /** The connectors the question named ([] = it asked about all of them). */
  named: string[];
  connectors: ConnectorStatus[];
  counts: Partial<Record<ConnectorStanding, number>>;
  sources: Array<{ title: string; url: string; domain: string; relevantPassage: string; proofId: string; origin: 'local' }>;
}

export interface ConnectorStatusReportInput {
  tenantId: string;
  transcript: string;
  deps?: {
    /** The registry read; default = the readiness router's listConnectorCapabilityReadiness. */
    capabilities?: (tenantId: string) => CapabilityReadinessSnapshot[] | Promise<CapabilityReadinessSnapshot[]>;
    timeZone?: string;
  };
}

/** The key-handoff phrase per connector, read from the catalog so the spoken phrase never drifts from the lane. */
function handoffPhrases(): Map<string, string> {
  const capabilityToConnector: Record<string, string> = { 'github.read': 'github', 'saas.stripe.read': 'stripe', 'ronin.crm.read': 'ronin-crm', 'ronin.approver.read': 'ronin-approver', 'ronin.seeker.read': 'ronin-seeker', 'ronin.local.capital': 'ronin-local' };
  const out = new Map<string, string>();
  for (const p of listApiKeyHandoffProviders()) {
    const connectorId = capabilityToConnector[p.capabilityId] ?? p.id;
    out.set(connectorId, p.startPhrase);
  }
  return out;
}

function setupFor(connectorId: string): ConnectorSetup {
  return SETUP[connectorId] ?? { label: connectorId.replace(/[-_]+/g, ' '), aliases: new RegExp(`\\b${connectorId.replace(/[-_]+/g, '[\\s_-]*')}\\b`, 'i') };
}

function whereFor(connectorId: string, standing: ConnectorStanding, sayPhrase: string | null): string {
  const s = setupFor(connectorId);
  if (s.builtIn) {
    return standing === 'failing'
      ? `It runs on this machine; ${connectorId === 'ollama-local' ? 'start the Ollama app, then ' : ''}press Probe on its card in ${CONNECTOR_SETTINGS_PATH}.`
      : `Built in; press Probe on its card in ${CONNECTOR_SETTINGS_PATH} to verify it.`;
  }
  if (standing === 'unverified' || standing === 'working') {
    return `Press Probe on the ${s.label} card in ${CONNECTOR_SETTINGS_PATH} to ${standing === 'working' ? 're-check' : 'verify'} it.`;
  }
  const settings = s.settings ?? `set it up in ${CONNECTOR_SETTINGS_PATH}`;
  if (sayPhrase) return `Say "${sayPhrase}" and I'll open the key page in my browser, or ${settings}.`;
  return `${settings[0]!.toUpperCase()}${settings.slice(1)}.`;
}

/** Which question this is: what's missing (default), what's connected, or where/how to set one up. */
export function connectorAskFocus(transcript: string): ConnectorAskFocus {
  const s = String(transcript || '').toLowerCase();
  if (/\b(?:where|how)\b/.test(s) && /\b(?:set\s*up|connect|configure|hook\s+up|link|add|plug\s+in|attach|find|key|sign\s+in|log\s*in|authori[sz]e)\b/.test(s) && !/\b(?:what|which)\s+(?:connectors?|integrations?)\b/.test(s)) return 'setup';
  if (/\b(?:need|missing|left|remaining|outstanding|not\s+(?:yet\s+)?(?:set\s*up|configured|connected|verified|working)|isn'?t|aren'?t|un(?:configured|verified)|to\s+(?:set\s*up|connect|configure))\b/.test(s)) return 'missing';
  if (/\b(?:connected|hooked\s+up|linked|set\s*up|configured|working|live|on|enabled|active|verified|plugged\s+in)\b/.test(s)) return 'connected';
  return 'missing';
}

/** A line may open with a lower-case label ("local evidence …"); a spoken sentence never does. */
function sentenceCase(line: string): string {
  return line ? `${line[0]!.toUpperCase()}${line.slice(1)}` : line;
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function timeLabel(iso: string | null, timeZone?: string): string {
  if (!iso) return '';
  try { return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) }); } catch { return iso.slice(11, 16); }
}

async function defaultCapabilities(tenantId: string): Promise<CapabilityReadinessSnapshot[]> {
  // Lazy: the router module registers the key-handoff probe and owns the registry; the server has already loaded it.
  const { listConnectorCapabilityReadiness } = await import('../routes/connector-capability-readiness.js');
  return listConnectorCapabilityReadiness(tenantId);
}

export async function buildConnectorStatusReport(input: ConnectorStatusReportInput): Promise<ConnectorStatusReport> {
  const snapshots = await (input.deps?.capabilities ?? defaultCapabilities)(input.tenantId);
  const phrases = handoffPhrases();
  const timeZone = input.deps?.timeZone;

  // One status per connector, in registry order.
  const byConnector = new Map<string, CapabilityReadinessSnapshot[]>();
  for (const snap of snapshots) byConnector.set(snap.connectorId, [...(byConnector.get(snap.connectorId) ?? []), snap]);
  const connectors: ConnectorStatus[] = [...byConnector.entries()].map(([connectorId, caps]) => {
    const setup = setupFor(connectorId);
    let standing: ConnectorStanding = caps.map((c) => standingOf(c.state)).sort((a, b) => STANDING_ORDER.indexOf(a) - STANDING_ORDER.indexOf(b))[0] ?? 'not-set-up';
    if (setup.builtIn && standing === 'unverified') standing = 'built-in';
    const sayPhrase = phrases.get(connectorId) ?? null;
    return {
      connectorId,
      label: setup.label,
      standing,
      capabilities: caps.map((c) => ({ capabilityId: c.capabilityId, kind: c.kind, state: c.state, checkedAt: c.checkedAt, rationale: c.rationale })),
      where: whereFor(connectorId, standing, sayPhrase),
      sayPhrase,
    };
  });

  const focus = connectorAskFocus(input.transcript);
  // "Google" alone names the whole sign-in group; "Google Drive" names just Drive.
  const named = connectors.filter((c) => {
    const s = setupFor(c.connectorId);
    return s.aliases.test(input.transcript) || Boolean(s.group?.aliases.test(input.transcript));
  }).map((c) => c.connectorId);
  const subject = named.length ? connectors.filter((c) => named.includes(c.connectorId)) : connectors;
  const counts: Partial<Record<ConnectorStanding, number>> = {};
  for (const c of connectors) counts[c.standing] = (counts[c.standing] ?? 0) + 1;

  const spoken = named.length ? namedSpoken(subject, timeZone) : overallSpoken(connectors, focus);

  const ranked = [...subject].sort((a, b) => STANDING_ORDER.indexOf(a.standing) - STANDING_ORDER.indexOf(b.standing));
  const sources: ConnectorStatusReport['sources'] = ranked.map((c) => ({
    title: sentenceCase(`${c.label} · ${STANDING_LABEL[c.standing]}`),
    url: '',
    domain: 'solomon:connector-readiness',
    relevantPassage: [
      c.capabilities.map((cap) => `${cap.capabilityId} ${cap.state}${cap.checkedAt ? ` (probed ${timeLabel(cap.checkedAt, timeZone)})` : ''}`).join('; '),
      [...new Set(c.capabilities.map((cap) => cap.rationale.trim()).filter(Boolean))].join(' '),
      `Where: ${c.where}`,
    ].filter(Boolean).join(' · '),
    proofId: `connector:${c.connectorId}`,
    origin: 'local' as const,
  }));

  return { spoken, focus, named, connectors, counts, sources };
}

/** The connectors needing an account, grouped by how each is set up (one Google sign-in = one line). */
function setupClauses(needing: ConnectorStatus[]): string[] {
  const say = needing.filter((c) => c.sayPhrase);
  const settings = needing.filter((c) => !c.sayPhrase);
  const clauses: string[] = [];
  if (say.length) {
    clauses.push(`say ${joinList(say.map((c) => `"${c.sayPhrase}"`)).replace(/ and "/, ' or "')} and I'll open ${say.length === 1 ? 'that' : 'the'} key page in my browser`);
  }
  const seenGroups = new Set<string>();
  const parts: string[] = [];
  for (const c of settings) {
    const s = setupFor(c.connectorId);
    if (s.group) {
      if (seenGroups.has(s.group.id)) continue;
      seenGroups.add(s.group.id);
      parts.push(`${s.group.label} (${s.group.needs})`);
    } else {
      parts.push(s.needs ? `${s.label} (${s.needs})` : s.label);
    }
  }
  if (parts.length) clauses.push(`${joinList(parts)} ${parts.length === 1 && !seenGroups.size ? 'is' : 'are'} set up in ${CONNECTOR_SETTINGS_PATH}`);
  return clauses;
}

function overallSpoken(all: ConnectorStatus[], focus: ConnectorAskFocus): string {
  const of = (standing: ConnectorStanding) => all.filter((c) => c.standing === standing);
  const notSetUp = of('not-set-up');
  const failing = of('failing');
  const unverified = of('unverified');
  const builtIn = of('built-in');
  const working = of('working');
  const needing = [...notSetUp, ...failing.filter((c) => !setupFor(c.connectorId).builtIn)];

  const missingLine = notSetUp.length
    ? `${notSetUp.length} connector${notSetUp.length === 1 ? '' : 's'} still need${notSetUp.length === 1 ? 's' : ''} setting up: ${joinList(notSetUp.map((c) => c.label))}.`
    : 'Every connector I carry has been set up.';
  const failingLine = failing.length ? `${joinList(failing.map((c) => c.label))} ${failing.length === 1 ? 'is' : 'are'} set up but failing ${failing.length === 1 ? 'its' : 'their'} live check.` : '';
  const haveParts = [
    working.length ? `${joinList(working.map((c) => c.label))} ${working.length === 1 ? 'is' : 'are'} working` : '',
    unverified.length ? `${joinList(unverified.map((c) => c.label))} ${unverified.length === 1 ? 'is' : 'are'} set up but no live probe has verified ${unverified.length === 1 ? 'it' : 'them'} yet` : '',
    builtIn.length ? `${joinList(builtIn.map((c) => c.label))} ${builtIn.length === 1 ? 'is' : 'are'} built in` : '',
  ].filter(Boolean);
  const haveLine = haveParts.length ? `${haveParts.join('; ')}.` : '';
  const nothingLive = focus === 'connected' && working.length === 0 ? 'Nothing is verified live yet. ' : '';

  const clauses = setupClauses(needing);
  const verifyTail = unverified.length || builtIn.length || failing.length ? `; Probe on each card there verifies the rest` : '';
  const whereLine = clauses.length
    ? `Where: ${clauses.join('; ')}${verifyTail}.`
    : unverified.length || builtIn.length || failing.length ? `Press Probe on each card in ${CONNECTOR_SETTINGS_PATH} to verify them.` : '';

  const lines = focus === 'connected'
    ? [`${nothingLive}${haveLine}`.trim(), failingLine, missingLine, whereLine]
    : [missingLine, failingLine, haveLine, whereLine];
  return lines.filter(Boolean).map(sentenceCase).join(' ');
}

function namedSpoken(subject: ConnectorStatus[], timeZone?: string): string {
  // Connectors in the same state with the same setup step are said once ("Google Workspace, Google Drive and
  // Google Calendar aren't set up … sign in once …"); failing and working ones carry their own reason or time.
  const groups: ConnectorStatus[][] = [];
  for (const c of subject) {
    const shared = c.standing !== 'failing' && c.standing !== 'working'
      ? groups.find((g) => g[0]!.standing === c.standing && g[0]!.where === c.where)
      : undefined;
    if (shared) shared.push(c); else groups.push([c]);
  }
  return groups.map((g) => {
    const c = g[0]!;
    const many = g.length > 1;
    const names = joinList(g.map((x) => x.label));
    const latest = c.capabilities.map((cap) => cap.checkedAt).filter(Boolean).sort().pop() ?? null;
    switch (c.standing) {
      case 'not-set-up': return `${names} ${many ? "aren't" : "isn't"} set up — no credential is sealed in my vault for ${many ? 'them' : 'it'}. ${c.where}`;
      case 'failing': {
        const why = c.capabilities.find((cap) => standingOf(cap.state) === 'failing')?.rationale ?? '';
        return `${names} is set up but failing its live check${why ? `: ${why.replace(/\.$/, '')}` : ''}. ${c.where}`;
      }
      case 'unverified': return `${names} ${many ? 'are' : 'is'} set up, but no live probe has verified ${many ? 'them' : 'it'} yet. ${c.where}`;
      case 'built-in': return `${names} ${many ? 'are' : 'is'} built in and ${many ? 'have' : 'has'} not been probed yet. ${c.where}`;
      case 'working': return `${names} is working${latest ? `: its live probe passed at ${timeLabel(latest, timeZone)}` : ''}.`;
      default: return `${names} ${many ? 'are demo fixtures' : 'is a demo fixture'} only, not a live connection.`;
    }
  }).map(sentenceCase).join(' ');
}
