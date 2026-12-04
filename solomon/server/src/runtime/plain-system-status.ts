import { listServiceConnections } from './service-connections.js';
import { listCapabilityReadiness, LIVE_VERIFIED_STATES } from '../connectors/capability-readiness.js';

// PLAIN-LANGUAGE SYSTEM STATUS — what Solomon SAYS when asked how it's doing. Not the
// technical diagnostic (that stays on the screen / in the audit): a line a five-year-old
// could follow — "all your connectors are on except X; all the engines are working except
// Y, which is turned off on purpose." Short, no jargon.

export interface PlainConnector { name: string; on: boolean; }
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
  const off = connectors.filter((c) => !c.on).map((c) => c.name);
  const notFiring = engines.filter((e) => !e.firing);
  const allConnectorsOn = connectors.length > 0 && off.length === 0;
  const allEnginesOn = engines.length > 0 && notFiring.length === 0;

  if (allConnectorsOn && allEnginesOn) return "Everything's good. All your connectors are on and all the engines are working.";

  const parts: string[] = [];
  if (connectors.length === 0) parts.push('No connectors are set up yet.');
  else if (off.length === 0) parts.push('All your connectors are on.');
  else parts.push(`Your connectors are all on except ${joinPlain(off)}.`);

  if (engines.length > 0) {
    if (notFiring.length === 0) parts.push('All the engines are working.');
    else parts.push(`All the engines are working except ${joinPlain(notFiring.map((e) => e.barred ? `${e.name}, which is turned off on purpose` : `${e.name}, which isn't working right now`))}.`);
  }
  return parts.join(' ');
}

const STATUS_QUESTION = /\b(?:status|are you (?:ok|okay|working|good|alright|running)|how are you|how('?s| is) everything|everything (?:ok|okay|good|working|running|firing)|what('?s| is)(?: not| all)? working|what('?s| is)(?: turned)? (?:on|off)|anything (?:down|broken|off|wrong)|is anything (?:down|broken|off)|all good|system check|are the (?:engines|connectors))\b/i;

/** True when the operator is asking how the system is doing (route to the plain summary,
 *  NOT to the technical diagnostic). */
export function isSystemStatusQuestion(transcript: string): boolean {
  return STATUS_QUESTION.test(String(transcript || '').trim());
}

function prettifyCapability(capabilityId: string): string {
  return String(capabilityId || 'a capability').replace(/[._-]+/g, ' ').trim();
}

/** Map the REAL connector + engine state to the plain spoken line. */
export async function buildPlainSystemStatus(tenantId: string): Promise<string> {
  let connectors: PlainConnector[] = [];
  try { connectors = (await listServiceConnections(tenantId)).map((c) => ({ name: c.displayName, on: c.active === true })); } catch { /* leave empty */ }

  let engines: PlainEngine[] = [];
  try {
    const seen = new Set<string>();
    engines = listCapabilityReadiness(tenantId)
      .map((s) => ({ name: prettifyCapability(s.capabilityId), firing: LIVE_VERIFIED_STATES.has(s.state), barred: s.state === 'BLOCKED' }))
      .filter((e) => (seen.has(e.name) ? false : (seen.add(e.name), true)));
  } catch { /* leave empty */ }

  return plainSystemStatusLine(connectors, engines);
}
