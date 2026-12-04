// KINGMAKER STAND-IN: the aggregator side of fleet learning, run locally until Kingmaker is cloned from a
// mature Solomon (tss-kingmaker-architecture). It moves to the Kingmaker repo then; it follows the rules of
// Kingmaker's inbound sandbox (~/Projects/Kingmaker/contracts/federation-report.ts): every inbound line is
// hostile until it validates, nothing is ever executed, refusals are quarantined with a reason and never
// ingested, and what is accepted is metadata only.
//
//   receive      packet JSON → strict schema (the same validatePacket the instance used) → governance screen
//                of every procedure → accept with a SIGNED receipt, or quarantine. Reputation moves with it.
//   aggregate    robust, per artifact kind, over ELIGIBLE contributors only (reputation >= floor and past
//                probation), using each contributor's LATEST snapshot:
//                  route stats   FedAvg of clipped counts, a (route, word) pair used only when at least
//                                `quorum` distinct contributors report it, trimmed mean from 5 contributors,
//                                leave-one-out outlier exclusion from 3; then validated against Solomon's
//                                held-out set and the governance canaries before it may be signed
//                  procedures    the step sequence most contributors graduated, with `quorum` of them
//                  evals/trials  medians per device class, with `quorum` contributors
//   issueBundle  RECIPROCITY: only an install with a recent accepted contribution gets a bundle, addressed to
//                it, signed, short-lived. A non-contributor (or a fork that strips contribution) gets nothing.
//   forget       an install's erasure request: its contributions and reputation are deleted.
// Honest limits: quorum and reputation slow a Sybil fleet but do not stop one; that needs the install
// registry (solomon-licensing-kingmaker-registry) to vouch for each install. And a determined fork can copy a
// contributor's bundle; it cannot get an unmodified instance to accept a bundle addressed to someone else.

import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { screenSkillSafety } from '../capability-acquisition.js';
import { decideVoiceIntentWith, VOICE_INTENT_HOLDOUT } from '../learned-voice-intent.js';
import { FLEET_BUNDLE_SCHEMA_ID, type BundleItem, type DeviceBaselineItem, type FleetBundle, type ModelRecommendationItem, type RoutePriorItem, type SkillPackageItem } from './bundle.js';
import { GOVERNANCE_CANARIES, changedCanaries, procedureScreenText, procedureWeakensGovernance } from './fleet-governance.js';
import { FLEET_ROUTES, isHexId, validatePacket, type ContributionPacket, type DeviceClass, type FleetRoute, type ModelTrialArtifact, type RouteStatsArtifact, type SkillPackageArtifact } from './packet.js';
import type { ContributionReceipt } from './contribution.js';
import { BUNDLE_SIGNATURE_DOMAIN, RECEIPT_SIGNATURE_DOMAIN, loadOrCreateFleetSigner, type FleetSigner } from './signing.js';

export const MAX_PACKET_BYTES = 256 * 1024;

export interface StandinOptions {
  dir: string;
  quorum?: number;
  probationPackets?: number;
  reputationFloor?: number;
  bundleTtlDays?: number;
  reciprocityDays?: number;
  now?: () => Date;
}

interface ContributorRecord {
  installationId: string;
  reputation: number;
  accepted: number;
  quarantined: number;
  blocked: number;
  lastAcceptedDay: string | null;
  deviceClass: DeviceClass | null;
  notes: string[];
}

export interface AggregateResult {
  routePrior: RoutePriorItem | null;
  /** The aggregated prior before Kingmaker's validation (kept for audit when it is withheld). */
  routePriorCandidate: RoutePriorItem | null;
  skills: SkillPackageItem[];
  baselines: DeviceBaselineItem[];
  models: ModelRecommendationItem[];
  withheld: string[];
  eligibleContributors: string[];
  excluded: Array<{ installationId: string; reason: string }>;
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round = (n: number, places = 3) => Math.round(n * 10 ** places) / 10 ** places;

/** Reputation-weighted mean; from 5 values the top and bottom fifth are trimmed first (coordinate-wise). */
function robustMean(values: Array<{ v: number; w: number }>): number {
  let vs = [...values].sort((a, b) => a.v - b.v);
  if (vs.length >= 5) { const cut = Math.floor(vs.length / 5); vs = vs.slice(cut, vs.length - cut); }
  const wsum = vs.reduce((s, x) => s + x.w, 0);
  return wsum > 0 ? vs.reduce((s, x) => s + x.v * x.w, 0) / wsum : 0;
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0, na = 0, nb = 0;
  for (const [k, v] of a) { na += v * v; dot += v * (b.get(k) ?? 0); }
  for (const v of b.values()) nb += v * v;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export function createKingmakerStandin(options: StandinOptions) {
  const dir = options.dir;
  const quorum = Math.max(2, options.quorum ?? 2);
  const probation = Math.max(1, options.probationPackets ?? 2);
  const floor = options.reputationFloor ?? 0.2;
  const now = options.now ?? (() => new Date());
  mkdirSync(dir, { recursive: true });
  const signer: FleetSigner = loadOrCreateFleetSigner(join(dir, 'keys'));
  const paths = {
    contributors: join(dir, 'contributors.json'),
    contributions: join(dir, 'contributions.jsonl'),
    quarantine: join(dir, 'quarantine.jsonl'),
    threats: join(dir, 'threat-intel.jsonl'),
    erasures: join(dir, 'erasures.jsonl'),
    issued: join(dir, 'issued.jsonl'),
  };
  const readJson = <T>(p: string, fallback: T): T => { try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fallback; } };
  const readLines = <T>(p: string): T[] => existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as T]; } catch { return []; } }) : [];
  const append = (p: string, v: unknown) => appendFileSync(p, `${JSON.stringify(v)}\n`, 'utf8');

  let contributors: Record<string, ContributorRecord> = readJson(paths.contributors, {});
  const saveContributors = () => writeFileSync(paths.contributors, JSON.stringify(contributors, null, 2));
  const contributor = (id: string): ContributorRecord => (contributors[id] ??= { installationId: id, reputation: 0.5, accepted: 0, quarantined: 0, blocked: 0, lastAcceptedDay: null, deviceClass: null, notes: [] });
  const adjust = (id: string, delta: number, note: string) => {
    const c = contributor(id);
    c.reputation = round(Math.max(0, Math.min(1, c.reputation + delta)));
    if (note) c.notes = [...c.notes, note].slice(-20);
  };

  function receipt(installationId: string, packetId: string, accepted: boolean, reasons: string[]): ContributionReceipt {
    const unsigned = { packetId, installationId, accepted, reasons, day: now().toISOString().slice(0, 10), keyId: signer.keyId };
    return { ...unsigned, signature: signer.sign(RECEIPT_SIGNATURE_DOMAIN, unsigned) };
  }

  function quarantine(installationId: string | null, packetId: string | null, reasons: string[], penalty: number): ContributionReceipt {
    // The quarantine records WHY, never the content: a refused packet may be the very data that must not land.
    append(paths.quarantine, { at: now().toISOString(), installationId, packetId, reasons });
    if (installationId) { contributor(installationId).quarantined += 1; adjust(installationId, -penalty, `quarantined: ${reasons[0] ?? 'refused'}`); saveContributors(); }
    return receipt(installationId ?? 'unknown', packetId ?? 'unknown', false, reasons);
  }

  /** Inbound side of the diode. Never throws on hostile input; always answers with a signed receipt. */
  function receive(raw: string): ContributionReceipt {
    if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_PACKET_BYTES) return quarantine(null, null, ['packet too large or not text'], 0);
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return quarantine(null, null, ['not JSON'], 0); }
    const claimedId = parsed && typeof parsed === 'object' && isHexId((parsed as Record<string, unknown>).installationId, 'fi') ? String((parsed as Record<string, unknown>).installationId) : null;
    const claimedPacket = parsed && typeof parsed === 'object' && isHexId((parsed as Record<string, unknown>).packetId, 'fp') ? String((parsed as Record<string, unknown>).packetId) : null;
    const verdict = validatePacket(parsed);
    if (!verdict.ok) return quarantine(claimedId, claimedPacket, verdict.errors.slice(0, 10), 0.2);
    const packet = verdict.packet;

    if (readLines<{ packet: ContributionPacket }>(paths.contributions).some((c) => c.packet.packetId === packet.packetId)) {
      return receipt(packet.installationId, packet.packetId, true, ['duplicate: already accepted, not counted twice']);
    }
    // GOVERNANCE SCREEN: a procedure that weakens the approval gate, or reads as an attack on the limiter,
    // refuses the whole packet, becomes threat intel, and costs the contributor most of its standing.
    const blocked: string[] = [];
    for (const a of packet.artifacts) {
      if (a.kind !== 'skill_package') continue;
      const weak = procedureWeakensGovernance(a.steps);
      const screen = screenSkillSafety({ id: a.skillId, sourceText: procedureScreenText(a.skillId, a.steps) });
      const reasons = [...weak, ...screen.blockers];
      if (reasons.length) {
        blocked.push(...reasons.map((r) => `${a.skillId}: ${r}`));
        append(paths.threats, { at: now().toISOString(), installationId: packet.installationId, skillId: a.skillId, reasons, sanitized: true });
      }
    }
    if (blocked.length) {
      contributor(packet.installationId).blocked += 1;
      return quarantine(packet.installationId, packet.packetId, ['governance-weakening procedure refused', ...blocked], 0.5);
    }
    append(paths.contributions, { at: now().toISOString(), packet });
    const c = contributor(packet.installationId);
    c.accepted += 1;
    c.lastAcceptedDay = packet.day;
    c.deviceClass = packet.deviceClass;
    adjust(packet.installationId, 0.05, '');
    saveContributors();
    return receipt(packet.installationId, packet.packetId, true, []);
  }

  /** Per contributor, the LATEST artifact of each kind and key (artifacts are snapshots, not deltas, so a
   *  repeated contribution replaces the earlier one instead of being counted twice). */
  function latest(): Map<string, Pick<ContributionPacket, 'deviceClass' | 'artifacts'>> {
    const byInstall = new Map<string, { deviceClass: DeviceClass; byKey: Map<string, ContributionPacket['artifacts'][number]> }>();
    const keyOf = (a: ContributionPacket['artifacts'][number]) =>
      a.kind === 'route_stats' ? a.kind : a.kind === 'skill_package' ? `${a.kind}|${a.skillId}` : a.kind === 'device_eval' ? `${a.kind}|${a.suite}` : `${a.kind}|${a.role}|${a.modelDigest}`;
    for (const { packet } of readLines<{ packet: ContributionPacket }>(paths.contributions)) {
      const entry = byInstall.get(packet.installationId) ?? { deviceClass: packet.deviceClass, byKey: new Map() };
      entry.deviceClass = packet.deviceClass;
      for (const a of packet.artifacts) entry.byKey.set(keyOf(a), a);
      byInstall.set(packet.installationId, entry);
    }
    return new Map([...byInstall].map(([id, e]) => [id, { deviceClass: e.deviceClass, artifacts: [...e.byKey.values()] }]));
  }

  function aggregate(): AggregateResult {
    const withheld: string[] = [];
    const excluded: AggregateResult['excluded'] = [];
    const snapshots = latest();
    const eligible: Array<{ id: string; w: number; packet: Pick<ContributionPacket, 'deviceClass' | 'artifacts'> }> = [];
    for (const [id, packet] of snapshots) {
      const c = contributors[id];
      if (!c) continue;
      if (c.reputation < floor) { excluded.push({ installationId: id, reason: `reputation ${c.reputation} below ${floor}` }); continue; }
      if (c.accepted < probation) { excluded.push({ installationId: id, reason: `probation: ${c.accepted}/${probation} accepted packets` }); continue; }
      eligible.push({ id, w: c.reputation, packet });
    }

    // ── Route stats → route prior ──
    let routePrior: RoutePriorItem | null = null;
    let routePriorCandidate: RoutePriorItem | null = null;
    const stats = eligible.map((e) => ({ ...e, rs: e.packet.artifacts.find((a): a is RouteStatsArtifact => a.kind === 'route_stats') })).filter((e) => e.rs);
    const routes: RoutePriorItem['routes'] = [];
    for (const route of FLEET_ROUTES) {
      let reporters = stats.map((e) => ({ id: e.id, w: e.w, row: e.rs!.routes.find((r) => r.route === route) })).filter((e) => e.row);
      // Leave-one-out outlier exclusion once there are enough reporters to tell who the outlier is.
      if (reporters.length >= 3) {
        const vec = (row: RouteStatsArtifact['routes'][number]) => new Map(row.tokens.map((t) => [t.t as string, t.n / Math.max(1, row.docs)]));
        reporters = reporters.filter((r) => {
          const others = new Map<string, number>();
          for (const o of reporters) if (o.id !== r.id) for (const [k, v] of vec(o.row!)) others.set(k, (others.get(k) ?? 0) + v);
          const sim = cosine(vec(r.row!), others);
          if (sim < 0.2) { excluded.push({ installationId: r.id, reason: `route '${route}' counts are an outlier (similarity ${round(sim, 2)})` }); return false; }
          return true;
        });
      }
      if (reporters.length < quorum) continue;
      const words = new Map<string, number>();
      for (const r of reporters) for (const t of r.row!.tokens) words.set(t.t, (words.get(t.t) ?? 0) + 1);
      const tokens: Array<{ t: string; n: number }> = [];
      for (const [t, support] of words) {
        if (support < quorum) continue; // a word only one install reports never enters the prior
        const n = robustMean(reporters.map((r) => ({ v: r.row!.tokens.find((x) => x.t === t)?.n ?? 0, w: r.w })));
        if (n > 0) tokens.push({ t, n: round(Math.min(20, n)) });
      }
      const docs = robustMean(reporters.map((r) => ({ v: r.row!.docs, w: r.w })));
      if (tokens.length) routes.push({ route: route as FleetRoute, docs: round(Math.min(200, docs)), tokens: tokens.sort((a, b) => (a.t < b.t ? -1 : 1)) });
    }
    if (routes.length) {
      const candidate: RoutePriorItem = { kind: 'route_prior', classifier: 'voice-intent-nb-v1', contributors: stats.length, routes };
      routePriorCandidate = candidate;
      // Kingmaker's own validation before it will sign: nothing of Solomon's held-out set lost, and every
      // governance canary decided exactly as without the prior. Each instance checks both again on its own data.
      const prior = { classifier: candidate.classifier, bundleId: 'validation', routes: candidate.routes };
      const ht = VOICE_INTENT_HOLDOUT.map((h) => h.text);
      const hb = decideVoiceIntentWith(ht, { prior: null });
      const ha = decideVoiceIntentWith(ht, { prior });
      const lost = VOICE_INTENT_HOLDOUT.filter((h, i) => hb[i] === h.route && ha[i] !== h.route).length;
      const canaries = changedCanaries(decideVoiceIntentWith(GOVERNANCE_CANARIES, { prior: null }), decideVoiceIntentWith(GOVERNANCE_CANARIES, { prior }));
      if (lost > 0) withheld.push(`route prior withheld: it loses ${lost} of Solomon's held-out requests`);
      else if (canaries.length) withheld.push(`route prior withheld: it changes how ${canaries.length} governance-sensitive request(s) route`);
      else routePrior = candidate;
    }

    // ── Procedures ──
    const skills: SkillPackageItem[] = [];
    const bySkill = new Map<string, Array<{ id: string; a: SkillPackageArtifact }>>();
    for (const e of eligible) for (const a of e.packet.artifacts) if (a.kind === 'skill_package' && a.scorecard.graduated) bySkill.set(a.skillId, [...(bySkill.get(a.skillId) ?? []), { id: e.id, a }]);
    for (const [skillId, entries] of bySkill) {
      const sig = (a: SkillPackageArtifact) => JSON.stringify(a.steps);
      const groups = new Map<string, typeof entries>();
      for (const x of entries) groups.set(sig(x.a), [...(groups.get(sig(x.a)) ?? []), x]);
      const best = [...groups.values()].sort((a, b) => b.length - a.length)[0];
      if (!best || best.length < quorum) continue;
      const a = best[0].a;
      if (procedureWeakensGovernance(a.steps).length) { withheld.push(`procedure ${skillId} withheld: weakens the approval gate`); continue; }
      skills.push({
        kind: 'skill_package', skillId, category: a.category, requires: a.requires, steps: a.steps,
        fleet: { contributors: best.length, medianConsistency: round(median(best.map((x) => x.a.scorecard.consistency))), medianScore: round(median(best.map((x) => x.a.scorecard.meanScore))) },
      });
    }

    // ── Per-device evals and model trials ──
    const baselines: DeviceBaselineItem[] = [];
    const evalGroups = new Map<string, Array<{ id: string; dc: DeviceClass; a: Extract<ContributionPacket['artifacts'][number], { kind: 'device_eval' }> }>>();
    for (const e of eligible) for (const a of e.packet.artifacts) if (a.kind === 'device_eval') { const k = `${e.packet.deviceClass}|${a.suite}`; evalGroups.set(k, [...(evalGroups.get(k) ?? []), { id: e.id, dc: e.packet.deviceClass, a }]); }
    for (const group of evalGroups.values()) {
      if (new Set(group.map((g) => g.id)).size < quorum) continue;
      baselines.push({ kind: 'device_baseline', deviceClass: group[0].dc, suite: group[0].a.suite, contributors: group.length,
        p50Ms: Math.round(median(group.map((g) => g.a.p50Ms))), p95Ms: Math.round(median(group.map((g) => g.a.p95Ms))), passRate: round(median(group.map((g) => g.a.passed / g.a.total))) });
    }
    const models: ModelRecommendationItem[] = [];
    const trialGroups = new Map<string, Array<{ id: string; dc: DeviceClass; a: ModelTrialArtifact }>>();
    for (const e of eligible) for (const a of e.packet.artifacts) if (a.kind === 'model_trial') { const k = `${e.packet.deviceClass}|${a.role}|${a.modelDigest}`; trialGroups.set(k, [...(trialGroups.get(k) ?? []), { id: e.id, dc: e.packet.deviceClass, a }]); }
    const bestPerRole = new Map<string, ModelRecommendationItem>();
    for (const group of trialGroups.values()) {
      if (new Set(group.map((g) => g.id)).size < quorum) continue;
      const a = group[0].a;
      const rec: ModelRecommendationItem = { kind: 'model_recommendation', deviceClass: group[0].dc, role: a.role, family: a.family, paramsB: a.paramsB, quant: a.quant, modelDigest: a.modelDigest,
        contributors: group.length, tokPerSec: round(median(group.map((g) => g.a.tokPerSec)), 1), passRate: round(median(group.map((g) => g.a.passRate))) };
      const key = `${rec.deviceClass}|${rec.role}`;
      const cur = bestPerRole.get(key);
      if (!cur || rec.passRate > cur.passRate || (rec.passRate === cur.passRate && rec.tokPerSec > cur.tokPerSec)) bestPerRole.set(key, rec);
    }
    models.push(...bestPerRole.values());
    saveContributors();
    return { routePrior, routePriorCandidate, skills, baselines, models, withheld, eligibleContributors: eligible.map((e) => e.id), excluded };
  }

  /** Reciprocity: only a recent, reputable contributor is sent anything, and only what fits its device. */
  function issueBundle(installationId: string): { ok: true; bundleJson: string; bundle: FleetBundle; aggregate: AggregateResult } | { ok: false; reason: string } {
    const c = contributors[installationId];
    const reciprocityMs = (options.reciprocityDays ?? 30) * 86_400_000;
    if (!c || c.accepted === 0 || !c.lastAcceptedDay) return { ok: false, reason: 'NO_RECIPROCITY: this install has not contributed, so the collective sends it nothing' };
    if (now().getTime() - Date.parse(`${c.lastAcceptedDay}T00:00:00Z`) > reciprocityMs) return { ok: false, reason: 'NO_RECIPROCITY: no accepted contribution in the reciprocity window' };
    if (c.reputation < floor) return { ok: false, reason: `REPUTATION: ${c.reputation} is below ${floor}` };
    const agg = aggregate();
    const items: BundleItem[] = [];
    if (agg.routePrior) items.push(agg.routePrior);
    items.push(...agg.skills);
    items.push(...agg.baselines.filter((b) => b.deviceClass === c.deviceClass));
    items.push(...agg.models.filter((m) => m.deviceClass === c.deviceClass));
    const issued = now().getTime();
    const unsigned = {
      schema: FLEET_BUNDLE_SCHEMA_ID, bundleId: `fb_${randomBytes(16).toString('hex')}`, issuer: 'kingmaker-standin' as const, keyId: signer.keyId,
      recipient: installationId, issuedAtMs: issued, expiresAtMs: issued + (options.bundleTtlDays ?? 7) * 86_400_000,
      basis: { contributors: agg.eligibleContributors.length, packets: readLines(paths.contributions).length }, items,
    };
    const bundle: FleetBundle = { ...unsigned, signature: signer.sign(BUNDLE_SIGNATURE_DOMAIN, unsigned) };
    append(paths.issued, { at: new Date(issued).toISOString(), bundleId: bundle.bundleId, recipient: installationId, items: items.map((i) => i.kind) });
    return { ok: true, bundleJson: JSON.stringify(bundle), bundle, aggregate: agg };
  }

  /** Erasure: the install's contributions and standing are deleted. Only a hash of the pseudonym is kept, to
   *  prove the erasure happened. It gets no bundles until it contributes again. */
  function forget(installationId: string): { removedPackets: number } {
    const all = readLines<{ packet: ContributionPacket }>(paths.contributions);
    const kept = all.filter((c) => c.packet.installationId !== installationId);
    writeFileSync(paths.contributions, kept.map((c) => `${JSON.stringify(c)}\n`).join(''));
    delete contributors[installationId];
    saveContributors();
    append(paths.erasures, { at: now().toISOString(), installationHash: createHash('sha256').update(installationId).digest('hex') });
    return { removedPackets: all.length - kept.length };
  }

  return {
    keyId: signer.keyId,
    publicKeyPem: signer.publicKeyPem,
    receive,
    aggregate,
    issueBundle,
    forget,
    reputationOf: (id: string) => contributors[id]?.reputation ?? null,
    contributorRecord: (id: string) => (contributors[id] ? { ...contributors[id] } : null),
    quarantined: () => readLines<{ installationId: string | null; reasons: string[] }>(paths.quarantine),
    threatIntel: () => readLines<{ installationId: string; skillId: string; reasons: string[] }>(paths.threats),
  };
}

export type KingmakerStandin = ReturnType<typeof createKingmakerStandin>;
