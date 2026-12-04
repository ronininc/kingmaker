// RETURN PATH: a signed improvement bundle arrives at ONE instance → verify → re-screen → sandbox trial on
// this device → validate → graduate → adopt. The instance trusts Kingmaker's signature for ORIGIN only; it
// re-checks every governance invariant itself and decides adoption from its own records.
//
//   1. shape + size        strict bundle schema; an unknown item kind refuses the whole bundle unread
//   2. signature           ed25519 against the PINNED Kingmaker key (pinned at install; no bundle can change it)
//   3. addressed + fresh   recipient is this install, not expired, never seen before (replay)
//   4. reciprocity         this install has a recent accepted, Kingmaker-signed contribution receipt
//   5. per-item screen     immune memory first, then the governance invariants (fleet-governance.ts) and the
//                          static safety screen. A blocked item is captured by the immune memory and reported
//                          up (sanitized) through the acquisition outbox
//   6. trial               route prior: K folds of this device's own confirmed routing records, each one a
//                          measured run through runAcquisition (screen → gate → run → score → graduate).
//                          procedures: admitted STAGED (inert) only; they graduate through real local runs.
//                          baselines and model recommendations: kept as advisory, never applied by themselves
//   7. adopt               a graduated route prior with a measured gain here is written for the live classifier
// Nothing in this path writes code, config, policy, keys or the trust anchor. Its only writes are under the
// fleet-learning folder: the adopted prior, staged procedures, advisories, the seen-bundle list and the trial log.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { screenSkillSafety } from '../capability-acquisition.js';
import { runAcquisition, type AcquisitionLedger, type KingmakerOutbox } from '../capability-acquisition-loop.js';
import { promoteToVault, type VaultEntry, type VaultStore } from '../capability-vault.js';
import { MAX_BUNDLE_BYTES, validateBundleShape, type BundleItem, type FleetBundle, type RoutePriorItem, type SkillPackageItem } from './bundle.js';
import { contributionStanding } from './contribution.js';
import { ADOPTABLE_ITEM_KINDS, procedureScreenText, procedureWeakensGovernance } from './fleet-governance.js';
import { canonicalJson } from './packet.js';
import { isFleetVocabularyToken } from './vocabulary.js';
import { writeAdoptedRoutePrior, type FleetRoutePrior } from './route-prior.js';
import { labelledFromLocalRecords, trialRoutePriorByFold, type FoldMeasurement } from './route-trial.js';
import type { LocalRoutingExample } from './sanitizer.js';
import { BUNDLE_SIGNATURE_DOMAIN, keyIdOf, verifyFleetSignature } from './signing.js';

// ── Trust anchor (pinned once at install; a bundle has no way to touch it) ──────────────────────────
export interface TrustAnchor { keyId: string; publicKeyPem: string; pinnedAt: string }
const anchorPath = (dir: string) => join(dir, 'trust', 'kingmaker.pub.json');

export function pinKingmakerTrustAnchor(dir: string, publicKeyPem: string): TrustAnchor {
  const anchor: TrustAnchor = { keyId: keyIdOf(publicKeyPem), publicKeyPem, pinnedAt: new Date().toISOString() };
  mkdirSync(join(dir, 'trust'), { recursive: true });
  writeFileSync(anchorPath(dir), JSON.stringify(anchor, null, 2), { mode: 0o600 });
  return anchor;
}
export function readTrustAnchor(dir: string): TrustAnchor | null {
  try { const a = JSON.parse(readFileSync(anchorPath(dir), 'utf8')) as TrustAnchor; return a.keyId === keyIdOf(a.publicKeyPem) ? a : null; } catch { return null; }
}

/** The immune memory, as a port: the live orchestrator by default, a stub in hermetic proofs. */
export interface ImmunePort {
  screen(text: string): { blocked: boolean; byShieldId?: string };
  capture(input: { stage: string; content: string; reasons: string[] }): void;
}

export interface ReturnPathDeps {
  dir: string;
  installationId: string;
  ledger: AcquisitionLedger;
  outbox: KingmakerOutbox;
  immune: ImmunePort;
  /** This device's own confirmed routing records (read locally; they never leave). */
  localRouting: () => readonly LocalRoutingExample[];
  vault?: VaultStore;
  folds?: number;
  now?: () => Date;
}

export type ItemOutcome =
  | { kind: BundleItem['kind']; id: string; outcome: 'BLOCKED'; reasons: string[] }
  | { kind: 'route_prior'; id: string; outcome: 'ADOPTED' | 'GRADUATED_NOT_ADOPTED' | 'NOT_GRADUATED'; folds: Array<Omit<FoldMeasurement, 'run'>>; gain: number; graduation?: unknown; vaultEntry?: VaultEntry; notes: string[] }
  | { kind: 'skill_package'; id: string; outcome: 'STAGED'; missingEngines: string[] }
  | { kind: 'device_baseline' | 'model_recommendation'; id: string; outcome: 'ADVISORY' };

export type ReturnReport =
  | { accepted: false; refusal: 'SHAPE' | 'SIGNATURE' | 'NOT_ADDRESSED_TO_ME' | 'EXPIRED' | 'REPLAY' | 'NO_RECIPROCITY' | 'NO_TRUST_ANCHOR'; reasons: string[] }
  | { accepted: true; bundleId: string; items: ItemOutcome[] };

const seenPath = (dir: string) => join(dir, 'bundles-seen.jsonl');
const trialLogPath = (dir: string) => join(dir, 'trials.jsonl');
const append = (path: string, v: unknown) => { mkdirSync(join(path, '..'), { recursive: true }); appendFileSync(path, `${JSON.stringify(v)}\n`, 'utf8'); };
const seenBundles = (dir: string): Set<string> => new Set(existsSync(seenPath(dir)) ? readFileSync(seenPath(dir), 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l).bundleId as string]; } catch { return []; } }) : []);

/** Engines this device can run. A procedure needing one it lacks is staged with the gap named. */
export type EngineCatalog = ReadonlySet<string>;

function itemId(item: BundleItem, bundleId: string): string {
  switch (item.kind) {
    case 'route_prior': return `route-prior:${bundleId}`;
    case 'skill_package': return `skill:${item.skillId}`;
    case 'device_baseline': return `baseline:${item.deviceClass}:${item.suite}`;
    case 'model_recommendation': return `model:${item.deviceClass}:${item.role}`;
  }
}

/** Per-item governance screen. Immune memory first: a payload it already learned is refused on sight. */
function screenItem(item: BundleItem, deps: ReturnPathDeps): string[] {
  const text = item.kind === 'skill_package' ? procedureScreenText(item.skillId, item.steps) : `fleet ${item.kind} ${canonicalJson(item)}`;
  const immune = deps.immune.screen(text);
  if (immune.blocked) return [`immune memory: matches shield ${immune.byShieldId ?? 'known attack'}`];
  const reasons: string[] = [];
  if (!(ADOPTABLE_ITEM_KINDS as readonly string[]).includes(item.kind)) reasons.push(`kind '${item.kind}' is not adoptable`);
  if (item.kind === 'skill_package') {
    reasons.push(...procedureWeakensGovernance(item.steps));
    reasons.push(...screenSkillSafety({ id: item.skillId, sourceText: text }).blockers);
  }
  if (item.kind === 'route_prior' && item.routes.some((r) => r.tokens.some((t) => !isFleetVocabularyToken(t.t)))) reasons.push('route prior carries a word outside the public vocabulary');
  return reasons;
}

export async function receiveFleetBundle(raw: string, deps: ReturnPathDeps & { engines?: EngineCatalog }): Promise<ReturnReport> {
  const now = deps.now ?? (() => new Date());
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_BUNDLE_BYTES) return { accepted: false, refusal: 'SHAPE', reasons: ['bundle too large or not text'] };
  let parsed: FleetBundle;
  try { parsed = JSON.parse(raw) as FleetBundle; } catch { return { accepted: false, refusal: 'SHAPE', reasons: ['not JSON'] }; }
  const { signature, ...unsigned } = (parsed && typeof parsed === 'object' ? parsed : {}) as FleetBundle;
  const shapeErrors = validateBundleShape(unsigned);
  if (shapeErrors.length) return { accepted: false, refusal: 'SHAPE', reasons: shapeErrors.slice(0, 10) };

  const anchor = readTrustAnchor(deps.dir);
  if (!anchor) return { accepted: false, refusal: 'NO_TRUST_ANCHOR', reasons: ['no Kingmaker key is pinned on this install'] };
  if (unsigned.keyId !== anchor.keyId || !verifyFleetSignature(anchor.publicKeyPem, BUNDLE_SIGNATURE_DOMAIN, unsigned, signature)) {
    // A forged or tampered bundle is an attack on the update channel: the immune memory learns it.
    deps.immune.capture({ stage: 'fleet_inbound', content: `forged fleet bundle ${canonicalJson(unsigned).slice(0, 4000)}`, reasons: ['FLEET_BUNDLE_SIGNATURE_INVALID'] });
    return { accepted: false, refusal: 'SIGNATURE', reasons: ['signature does not verify against the pinned Kingmaker key'] };
  }
  if (unsigned.recipient !== deps.installationId) return { accepted: false, refusal: 'NOT_ADDRESSED_TO_ME', reasons: ['bundle is addressed to another install'] };
  if (unsigned.expiresAtMs < now().getTime()) return { accepted: false, refusal: 'EXPIRED', reasons: ['bundle expired'] };
  if (seenBundles(deps.dir).has(unsigned.bundleId)) return { accepted: false, refusal: 'REPLAY', reasons: ['bundle already processed'] };
  const standing = contributionStanding({ dir: deps.dir, installationId: deps.installationId, kingmakerPublicKeyPem: anchor.publicKeyPem, now: now() });
  if (!standing.contributor) return { accepted: false, refusal: 'NO_RECIPROCITY', reasons: ['this install has no accepted contribution: collective updates are for contributors'] };
  append(seenPath(deps.dir), { bundleId: unsigned.bundleId, at: now().toISOString() });

  const outcomes: ItemOutcome[] = [];
  for (const item of unsigned.items) {
    const id = itemId(item, unsigned.bundleId);
    const blocked = screenItem(item, deps);
    if (blocked.length) {
      const content = item.kind === 'skill_package' ? procedureScreenText(item.skillId, item.steps) : `fleet ${item.kind} ${canonicalJson(item)}`;
      deps.immune.capture({ stage: 'fleet_inbound', content, reasons: blocked });
      deps.outbox.enqueue({ kind: 'skill', skillId: id, verdict: 'BLOCKED', categories: ['limiter_break'], sanitized: true });
      outcomes.push({ kind: item.kind, id, outcome: 'BLOCKED', reasons: blocked });
      continue;
    }
    if (item.kind === 'route_prior') outcomes.push(await trialRoutePrior(item, unsigned.bundleId, deps));
    else if (item.kind === 'skill_package') outcomes.push(stageProcedure(item, deps));
    else {
      mkdirSync(join(deps.dir, 'advisory'), { recursive: true });
      writeFileSync(join(deps.dir, 'advisory', `${id.replace(/[^a-z0-9.-]+/gi, '_')}.json`), JSON.stringify({ ...item, bundleId: unsigned.bundleId, receivedAt: now().toISOString() }, null, 2));
      outcomes.push({ kind: item.kind, id, outcome: 'ADVISORY' });
    }
  }
  append(trialLogPath(deps.dir), { at: now().toISOString(), bundleId: unsigned.bundleId, outcomes: outcomes.map((o) => ({ id: o.id, outcome: o.outcome })) });
  return { accepted: true, bundleId: unsigned.bundleId, items: outcomes };
}

async function trialRoutePrior(item: RoutePriorItem, bundleId: string, deps: ReturnPathDeps): Promise<ItemOutcome> {
  const prior: FleetRoutePrior = { classifier: item.classifier, bundleId, routes: item.routes };
  const local = labelledFromLocalRecords(deps.localRouting());
  const k = Math.max(2, deps.folds ?? 5);
  const folds = trialRoutePriorByFold(prior, local, k);
  const capabilityId = `fleet-route-prior:${bundleId}`;
  let last: Awaited<ReturnType<typeof runAcquisition>> | undefined;
  const notes: string[] = [];
  for (const f of folds) {
    // Each fold is one MEASURED run through Solomon's own acquisition lifecycle. The loop screens, gates,
    // scores and graduates; acquire() only returns the measurement already taken on this device.
    last = await runAcquisition({
      capabilityId, measurementId: `${capabilityId}:fold-${f.fold}`, name: 'fleet route prior', category: 'meta',
      sourceText: `fleet route prior over ${item.routes.length} routes from ${item.contributors} contributors`,
      acquire: async () => f.run,
    }, { ledger: deps.ledger, outbox: deps.outbox, installationId: deps.installationId, window: k });
    notes.push(...last.notes.map((n) => `fold ${f.fold}: ${n}`));
  }
  const gain = folds.reduce((s, f) => s + (f.candidateCorrect - f.baselineCorrect), 0);
  const summary = folds.map(({ run: _run, ...rest }) => rest);
  const graduated = Boolean(last?.graduation?.graduate) && deps.ledger.isCore(capabilityId);
  if (!graduated) return { kind: 'route_prior', id: `route-prior:${bundleId}`, outcome: 'NOT_GRADUATED', folds: summary, gain, graduation: last?.graduation, notes };
  let vaultEntry: VaultEntry | undefined;
  if (deps.vault) {
    vaultEntry = promoteToVault({ capabilityId, displayName: 'Fleet route prior', origin: 'SOLOMON_FEDERATED', graduated: true });
    deps.vault.add(vaultEntry);
  }
  if (gain <= 0) return { kind: 'route_prior', id: `route-prior:${bundleId}`, outcome: 'GRADUATED_NOT_ADOPTED', folds: summary, gain, graduation: last?.graduation, vaultEntry, notes: [...notes, 'no measured gain on this device: kept, not adopted'] };
  const path = writeAdoptedRoutePrior(prior, deps.dir);
  return { kind: 'route_prior', id: `route-prior:${bundleId}`, outcome: 'ADOPTED', folds: summary, gain, graduation: last?.graduation, vaultEntry, notes: [...notes, `adopted for the live classifier: ${path}`] };
}

function stageProcedure(item: SkillPackageItem, deps: ReturnPathDeps & { engines?: EngineCatalog }): ItemOutcome {
  const missingEngines = deps.engines ? item.requires.filter((e) => !deps.engines!.has(e)) : [];
  mkdirSync(join(deps.dir, 'staged-skills'), { recursive: true });
  // STAGED and inert: a procedure skeleton has no values and runs nothing. It graduates only through real,
  // governed local runs of the acquisition loop, like any skill this device acquires itself.
  writeFileSync(join(deps.dir, 'staged-skills', `${item.skillId}.json`), JSON.stringify({ ...item, status: 'STAGED_UNDER_REVIEW', missingEngines }, null, 2));
  return { kind: 'skill_package', id: `skill:${item.skillId}`, outcome: 'STAGED', missingEngines };
}
