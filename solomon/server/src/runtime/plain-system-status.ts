import { listServiceConnections } from './service-connections.js';
import { listCapabilityReadiness, LIVE_VERIFIED_STATES } from '../connectors/capability-readiness.js';

// PLAIN-LANGUAGE SYSTEM STATUS — what Solomon SAYS when asked how it's doing. Not the
// technical diagnostic (that stays on the screen / in the audit): a line a five-year-old
// could follow — "all your connectors are on except X; all the engines are working except
// Y, which is turned off on purpose." Short, no jargon.

export interface PlainConnector {
  name: string;
  on: boolean;
  /** The product the operator knows it as ("Google", "texting"); off connectors are spoken per group. */
  group?: string;
  /** Plumbing the operator never set up (provider adapters, config holds, placeholders): never spoken. */
  internal?: boolean;
}

// Live 2026-10-09 (Orosolu CRM → Ask Mia): "Your connectors are all on except Clover, G-Mail, Google Calendar, Google
// Contacts, Google Drive, Google Docs, Google Sheets, Google Chat, Messages, SMS, External Provider Config Hold, OpenAI
// Adapter, and …". The answer is an outcome, grouped by the product he knows, never an inventory of internals.
const INTERNAL_NAME_RX = /\b(?:adapter|config(?:uration)?\s+hold|placeholder|provider\s+config|external\s+provider|stub|internal)\b/i;
const TEXTING_RX = /^(?:messages|imessage|sms|texts?|texting|mms)\b/i;

/** Map a raw service row to what is spoken about it. Pure. */
export function plainConnectorOf(row: { serviceId?: string; displayName: string; category?: string; active?: boolean }): PlainConnector {
  const name = String(row.displayName || row.serviceId || '').trim();
  const internal = row.category === 'Optional AI' || INTERNAL_NAME_RX.test(name) || INTERNAL_NAME_RX.test(String(row.serviceId ?? '').replace(/[._-]+/g, ' '));
  const group = row.category === 'Google Workspace' || /^(?:google\b|g-?mail\b)/i.test(name) ? 'Google'
    : TEXTING_RX.test(name) ? 'texting' : undefined;
  return { name, on: row.active === true, ...(group ? { group } : {}), ...(internal ? { internal: true } : {}) };
}

/** The off connectors as spoken: one name per product group, in first-seen order, internals dropped. */
export function offConnectorNames(connectors: PlainConnector[]): string[] {
  const out: string[] = [];
  for (const c of connectors) {
    if (c.internal || c.on) continue;
    const name = c.group ?? c.name;
    if (!out.includes(name)) out.push(name);
  }
  return out;
}
export interface PlainEngine { name: string; firing: boolean; barred?: boolean; }

/** "a" | "a and b" | "a, b, and c" */
export function joinPlain(items: string[]): string {
  const list = items.filter((s) => s && s.trim().length > 0);
  if (list.length === 0) return '';
  if (list.length === 1) return list[0];
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(', ')}, and ${list[list.length - 1]}`;
}

/** The spoken line. Pure — the caller supplies on/off + firing/barred already mapped. */
export function plainSystemStatusLine(connectors: PlainConnector[], engines: PlainEngine[]): string {
  connectors = connectors.filter((c) => !c.internal);
  const off = offConnectorNames(connectors);
  const notFiring = engines.filter((e) => !e.firing);
  const allConnectorsOn = connectors.length > 0 && off.length === 0;
  const allEnginesOn = engines.length > 0 && notFiring.length === 0;

  if (allConnectorsOn && allEnginesOn) return "Everything's good. All your connectors are on and all the engines are working.";

  const parts: string[] = [];
  if (connectors.length === 0) parts.push('No connectors are set up yet.');
  else if (off.length === 0) parts.push('All your connectors are on.');
  else if (off.length === connectors.length) parts.push(`None of your connectors are on yet.`);
  else parts.push(`Everything's connected except ${joinPlain(off)}.`);

  if (engines.length > 0) {
    if (notFiring.length === 0) parts.push('All the engines are working.');
    else parts.push(`All the engines are working except ${joinPlain(notFiring.map((e) => e.barred ? `${e.name}, which is turned off on purpose` : `${e.name}, which isn't working right now`))}.`);
  }
  return parts.join(' ');
}

const STATUS_QUESTION = /\b(?:status|are you (?:ok|okay|working|good|alright|running)|how are you|how('?s| is) everything|everything (?:ok|okay|good|working|running|firing)|what('?s| is)(?: not| all)? working|what('?s| is)(?: turned)? (?:on|off)|anything (?:down|broken|off|wrong)|is anything (?:down|broken|off)|all good|system check|are the (?:engines|connectors))\b/i;

// operatorUtterance / isFramedTurn live in a dependency-free module so the guardrail rails can import them
// without pulling in connector state; re-exported here for existing callers.
export { operatorUtterance, isFramedTurn } from './operator-utterance.js';
import { operatorUtterance } from './operator-utterance.js';

/** True when the operator is asking how the system is doing (route to the plain summary,
 *  NOT to the technical diagnostic). */
export function isSystemStatusQuestion(transcript: string): boolean {
  return STATUS_QUESTION.test(operatorUtterance(String(transcript || '')).trim());
}

function prettifyCapability(capabilityId: string): string {
  return String(capabilityId || 'a capability').replace(/[._-]+/g, ' ').trim();
}

/** Map the REAL connector + engine state to the plain spoken line. */
export async function buildPlainSystemStatus(tenantId: string): Promise<string> {
  let connectors: PlainConnector[] = [];
  try { connectors = (await listServiceConnections(tenantId)).map(plainConnectorOf); } catch { /* leave empty */ }

  let engines: PlainEngine[] = [];
  try {
    const seen = new Set<string>();
    engines = listCapabilityReadiness(tenantId)
      .map((s) => ({ name: prettifyCapability(s.capabilityId), firing: LIVE_VERIFIED_STATES.has(s.state), barred: s.state === 'BLOCKED' }))
      .filter((e) => (seen.has(e.name) ? false : (seen.add(e.name), true)));
  } catch { /* leave empty */ }

  return plainSystemStatusLine(connectors, engines);
}
