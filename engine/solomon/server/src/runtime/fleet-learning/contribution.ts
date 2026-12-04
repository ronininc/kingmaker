// CONTRIBUTION: the instance side of "use is contribution".
//
// The deal (operator, 2026-10-07, in the fine print of the terms and the bottom of the README): running Sol
// Ghost contributes sanitized learning to the collective, and the collective's signed improvements flow only
// to instances that contribute (reciprocity, enforced in kingmaker-standin.ts and checked in return-path.ts).
// That is lawful as fine print ONLY because nothing personal can leave: the packet has no free-text field
// (packet.ts, enforced at build time) and the sanitizer reduces local learning to closed values with tests.
//
// Transparency: every packet that leaves is written, exactly as sent, to the local "what I contributed" log
// (contributed.jsonl) along with what the sanitizer stripped (kinds and counts only) and Kingmaker's signed
// receipt. Nothing is sent that is not in that log.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arch, platform, totalmem } from 'node:os';
import { isHexId, type ContributionPacket, type InstallationId } from './packet.js';
import { newInstallationId, sanitizeForFleet, type LocalLearningDraft, type LocalRoutingExample, type SanitizeReport } from './sanitizer.js';
import { fleetLearningDataDir } from './route-prior.js';
import { RECEIPT_SIGNATURE_DOMAIN, verifyFleetSignature } from './signing.js';

/** The contribution term, verbatim, for the terms file and the README's fine print. */
export const FLEET_CONTRIBUTION_TERM = [
  'Using Sol Ghost contributes sanitized learning to the collective: skill procedures and their scorecards,',
  'per-device evaluation and model-trial results, and counts of public task words per route. These are closed',
  'values only. No transcript, file, screen, contact, credential, name, address or other identifier is ever',
  'sent; your data never leaves this device. Each instance keeps a log of exactly what it sent',
  '(fleet-learning/contributed.jsonl). The collective\'s signed improvements are offered only to instances that',
  'contribute, and each instance trials an improvement on its own device before adopting it.',
].join(' ');

export interface FleetIdentity { installationId: InstallationId; createdDay: string }

/** A random id made once per install. It is the install's pseudonym, never derived from the machine or user. */
export function loadOrCreateFleetIdentity(dir: string = fleetLearningDataDir()): FleetIdentity {
  const path = join(dir, 'identity.json');
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as FleetIdentity;
    if (isHexId(parsed.installationId, 'fi')) return parsed;
  } catch { /* first run */ }
  mkdirSync(dir, { recursive: true });
  const identity: FleetIdentity = { installationId: newInstallationId(), createdDay: new Date().toISOString().slice(0, 10) };
  writeFileSync(path, JSON.stringify(identity, null, 2), { mode: 0o600 });
  return identity;
}

/** This device, as the sanitizer is allowed to see it (it reduces this further to a coarse class). */
export function localDevice(): LocalLearningDraft['device'] {
  return { platform: platform(), arch: arch(), totalMemBytes: totalmem() };
}

/**
 * Governed routing records → local examples. Only records the operator gave an EXPLICIT signal on count
 * (the same rule learned-voice-intent.ts trains by): a completed turn is not a confirmed route.
 */
export function routingExamplesFromGovernedRecords(records: ReadonlyArray<{ payloadJson?: string | null }>): LocalRoutingExample[] {
  const out: LocalRoutingExample[] = [];
  for (const record of records) {
    try {
      const p = JSON.parse(record.payloadJson || '{}') as { transcript?: unknown; route?: unknown; explicitSignal?: unknown; correctedRoute?: unknown };
      if (typeof p.transcript !== 'string' || typeof p.route !== 'string') continue;
      if (p.explicitSignal !== 'confirmed' && p.explicitSignal !== 'used' && p.explicitSignal !== 'corrected') continue;
      out.push({ transcript: p.transcript, route: p.route, signal: p.explicitSignal, correctedRoute: typeof p.correctedRoute === 'string' ? p.correctedRoute : undefined });
    } catch { /* a damaged record is skipped, never guessed at */ }
  }
  return out;
}

export interface ContributionReceipt { packetId: string; installationId: string; accepted: boolean; reasons: string[]; day: string; keyId: string; signature: string }
type LogLine =
  | { kind: 'sent'; at: string; packet: ContributionPacket; stripped: SanitizeReport['stripped']; heldBack: SanitizeReport['heldBack'] }
  | { kind: 'receipt'; at: string; receipt: ContributionReceipt };

const logPath = (dir: string) => join(dir, 'contributed.jsonl');
function appendLog(dir: string, line: LogLine): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(logPath(dir), `${JSON.stringify(line)}\n`, 'utf8');
}

/** The local "what I contributed" log, oldest first. */
export function readContributionLog(dir: string = fleetLearningDataDir()): LogLine[] {
  if (!existsSync(logPath(dir))) return [];
  return readFileSync(logPath(dir), 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as LogLine]; } catch { return []; } });
}

/** Where a packet goes. The local stand-in is a function call; a real Kingmaker is a transport behind the diode. */
export type FleetSubmit = (packetJson: string) => Promise<ContributionReceipt> | ContributionReceipt;

/** Sanitize → log exactly what is sent → send → log the signed receipt. Returns both. */
export async function contribute(draft: LocalLearningDraft, deps: { dir?: string; submit: FleetSubmit; at?: Date }): Promise<{ packet: ContributionPacket; report: SanitizeReport; receipt: ContributionReceipt }> {
  const dir = deps.dir ?? fleetLearningDataDir();
  const { packet, report } = sanitizeForFleet(draft, { at: deps.at });
  appendLog(dir, { kind: 'sent', at: new Date().toISOString(), packet, stripped: report.stripped, heldBack: report.heldBack });
  const receipt = await deps.submit(JSON.stringify(packet));
  appendLog(dir, { kind: 'receipt', at: new Date().toISOString(), receipt });
  return { packet, report, receipt };
}

/**
 * Reciprocity, as this instance can see it: has Kingmaker ACCEPTED (and signed for) a packet from this
 * install recently? A fork can delete this check; it cannot make Kingmaker offer it an update (Kingmaker
 * refuses non-contributors itself), so the check keeps an unmodified instance honest, nothing more.
 */
export function contributionStanding(opts: { dir?: string; installationId: string; kingmakerPublicKeyPem: string; now?: Date; maxAgeDays?: number }): { contributor: boolean; accepted: number; lastAcceptedDay: string | null } {
  const now = opts.now ?? new Date();
  const maxAgeMs = (opts.maxAgeDays ?? 30) * 86_400_000;
  let accepted = 0;
  let last: string | null = null;
  for (const line of readContributionLog(opts.dir)) {
    if (line.kind !== 'receipt') continue;
    const { signature, ...unsigned } = line.receipt;
    if (!line.receipt.accepted || line.receipt.installationId !== opts.installationId) continue;
    if (!verifyFleetSignature(opts.kingmakerPublicKeyPem, RECEIPT_SIGNATURE_DOMAIN, unsigned, signature)) continue;
    if (now.getTime() - Date.parse(`${line.receipt.day}T00:00:00Z`) > maxAgeMs) continue;
    accepted++;
    if (!last || line.receipt.day > last) last = line.receipt.day;
  }
  return { contributor: accepted > 0, accepted, lastAcceptedDay: last };
}
