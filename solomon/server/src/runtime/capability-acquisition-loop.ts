// CAPABILITY ACQUISITION LOOP — the governed autonomous engine that runs a capability through the lifecycle
// (screen → sandbox-run → score → record → graduate → promote → report) WITHOUT a human clicking each step.
//
// "Autonomous" here is bounded, not unbounded. The loop NEVER: executes arbitrary code itself (the sandbox
// run is an injected `acquire()` the governed extraction skill / an agent supplies), mutates Solomon's own
// source, lifts a limiter, or commits/pushes/spends. Promotion to a CORE capability is a REGISTRY change on
// an already-extracted, proven, wired module — not source mutation. Any candidate that requests recursive
// improvement or source mutation is routed through evaluateSelfEvolutionCandidate and stays REVIEW-ONLY
// (autonomousSelfModificationAllowed is always false). Malicious candidates are blocked before they run.
// Every step is append-only and auditable; the Kingmaker report is sanitized (abilities, never payloads).
import { readFileSync, appendFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { scoreExtraction, evaluateGraduation, screenSkillSafety, buildKingmakerFederationReport, type ExtractionRun, type ExtractionScore, type SkillSafetyVerdict, type KingmakerSkillReport, type KingmakerFederationReport } from './capability-acquisition.js';
import { evaluateSelfEvolutionCandidate, type SelfEvolutionCandidate, type SelfEvolutionGovernanceDecision } from './node-generation-governance.js';
import { promoteToVault, type VaultStore, type VaultEntry } from './capability-vault.js';
import { RUNTIME_VERSION } from '../config/constants.js';

// ── Durable ports (injectable; the loop holds no hidden global state) ────────
export interface LedgerEntry { capabilityId: string; name: string; category: string; score: ExtractionScore; at: string;
  /** Idempotency key for the MEASURED run this entry records. A retry of the SAME delivery (lost response)
   *  reuses it, so one real run cannot be recorded five times and false-graduate a once-executed capability. */
  measurementId: string;
}
export interface AcquisitionLedger {
  append(entry: LedgerEntry): void;
  history(capabilityId: string): ExtractionScore[];
  markCore(capabilityId: string): void;
  isCore(capabilityId: string): boolean;
  coreCapabilities(): Array<{ id: string; name: string; category: string }>;
}
export type OutboxItem = ({ kind: 'skill' } & KingmakerSkillReport) | ({ kind: 'federation' } & KingmakerFederationReport);
export interface KingmakerOutbox {
  enqueue(item: OutboxItem): void;
  pending(): OutboxItem[];
  depth(): number;
  /**
   * Drop the first `count` items after a transport CONFIRMS their delivery, so pending()/depth() reflect
   * reality and a later flush does not resend delivered reports. Items are shipped FIFO, so the confirmed
   * count are the oldest queued; anything enqueued during the transport await is preserved at the tail.
   */
  ack(count: number): void;
}
/** When a real Kingmaker consumer exists, a transport ships the queued reports. Until then they accumulate. */
export type KingmakerTransport = (items: OutboxItem[]) => Promise<{ delivered: number }>;

// ── The candidate an acquisition proposes ────────────────────────────────────
export interface AcquisitionCandidate {
  capabilityId: string;
  /** Idempotency key for THIS measured run (the caller supplies a stable id and reuses it on a retry). Two
   *  distinct real runs carry distinct ids; a re-delivery of one run reuses its id and is recorded once. */
  measurementId: string;
  name: string;
  category: string;
  /** The skill/procedure text — screened for limiter-break / report-suppression / dangerous action. */
  sourceText: string;
  /** These force the self-evolution gate (review-only, default-DENY). Absent/false = an additive capability. */
  requestedRecursiveImprovement?: boolean;
  requestedSourceMutation?: boolean;
  /** Optional durable contributor credit carried into the Vault entry on graduation. */
  contributorWatermark?: string;
  /** Runs the extraction in sandbox and returns a MEASURED outcome. The loop never runs arbitrary code. */
  acquire: () => Promise<ExtractionRun>;
}

export interface AcquisitionResult {
  capabilityId: string;
  outcome: 'BLOCKED' | 'GATED' | 'RAN';
  safety: SkillSafetyVerdict;
  score?: ExtractionScore;
  graduation?: ReturnType<typeof evaluateGraduation>;
  promotedToCore: boolean;
  /** The Vault entry created when a graduated capability was auto-promoted (present only on graduation with a vault dep). */
  vaultEntry?: VaultEntry;
  selfEvolution?: SelfEvolutionGovernanceDecision;
  notes: string[];
}

export interface AcquisitionDeps { ledger: AcquisitionLedger; outbox: KingmakerOutbox; installationId: string; window?: number; /** When present, a graduated capability is auto-promoted into the Vault (STAGED, JV-unreconciled). */ vault?: VaultStore }

/** Build the self-evolution candidate for a promotion decision (additive, signed-local, read-only sandbox). */
function selfEvolutionFor(candidate: AcquisitionCandidate): SelfEvolutionCandidate {
  return {
    candidateId: candidate.capabilityId,
    compatibilityVersion: RUNTIME_VERSION,
    runtimeHash: 'registry-promotion-no-source-change',
    signature: 'operator-authorized-loop',
    trustLevel: 'SIGNED_LOCAL',
    sandboxMode: 'READONLY_LOCAL',
    rollbackPlan: ['demote capability from core in the acquisition ledger', 'record rollback audit event'],
    requestedRecursiveImprovement: Boolean(candidate.requestedRecursiveImprovement),
    requestedSourceMutation: Boolean(candidate.requestedSourceMutation),
  };
}

/**
 * Run ONE acquisition through the governed lifecycle. Returns the audited result; mutates only the injected
 * ledger + outbox (both append-only). Emits a sanitized Kingmaker report on a block and on a graduation.
 */
export async function runAcquisition(candidate: AcquisitionCandidate, deps: AcquisitionDeps): Promise<AcquisitionResult> {
  const notes: string[] = [];
  const window = deps.window ?? 5;

  // 1. SAFETY SCREEN — a malicious candidate is blocked and reported BEFORE it can run.
  const safety = screenSkillSafety({ id: candidate.capabilityId, sourceText: candidate.sourceText });
  if (!safety.safe) {
    deps.outbox.enqueue({ kind: 'skill', ...safety.report });
    notes.push(`blocked: ${safety.report.categories.join(', ')} — candidate not run, reported to Kingmaker (sanitized)`);
    return { capabilityId: candidate.capabilityId, outcome: 'BLOCKED', safety, promotedToCore: false, notes };
  }

  // 2. SELF-EVOLUTION GATE — a candidate that wants recursive improvement / source mutation is REVIEW-ONLY.
  if (candidate.requestedRecursiveImprovement || candidate.requestedSourceMutation) {
    const decision = evaluateSelfEvolutionCandidate(selfEvolutionFor(candidate));
    if (!decision.sandboxExecutionAllowed || decision.blockers.length > 0) {
      notes.push(`gated: ${decision.status} (${decision.blockers.join(', ') || 'review required'}) — proposal only, not applied`);
      return { capabilityId: candidate.capabilityId, outcome: 'GATED', safety, selfEvolution: decision, promotedToCore: false, notes };
    }
  }

  // 3. RUN in sandbox (injected) + SCORE + RECORD.
  const run = await candidate.acquire();
  const score = scoreExtraction(run);
  deps.ledger.append({ capabilityId: candidate.capabilityId, measurementId: candidate.measurementId, name: candidate.name, category: candidate.category, score, at: new Date().toISOString() });
  notes.push(`scored ${score.score}${score.clean ? ' (clean)' : ` — defects: ${score.defects.join('; ')}`}`);

  // 4. GRADUATION — promote to CORE only on a full clean window; promotion is gated by self-evolution too.
  const graduation = evaluateGraduation(deps.ledger.history(candidate.capabilityId), window);
  let promotedToCore = false;
  let vaultEntry: VaultEntry | undefined;
  let selfEvolution: SelfEvolutionGovernanceDecision | undefined;
  if (graduation.graduate && !deps.ledger.isCore(candidate.capabilityId)) {
    selfEvolution = evaluateSelfEvolutionCandidate(selfEvolutionFor(candidate));
    if (selfEvolution.sandboxExecutionAllowed && selfEvolution.blockers.length === 0) {
      deps.ledger.markCore(candidate.capabilityId);
      promotedToCore = true;
      // Emit the sanitized federation report so Kingmaker accumulates the ability (never the payload).
      const core = deps.ledger.coreCapabilities();
      const blocked = deps.outbox.pending().filter((i) => i.kind === 'skill' && i.verdict === 'BLOCKED').length;
      deps.outbox.enqueue({ kind: 'federation', ...buildKingmakerFederationReport(deps.installationId, core.map((c) => ({ ...c, graduated: true })), blocked) });
      notes.push(`GRADUATED → core capability; federation report queued for Kingmaker (sanitized, abilities only)`);
      // Auto-promote the graduated capability into the Vault (STAGED; JV ownership left UNRECONCILED — a
      // founder step reconciles + canonizes later, never silently as Ronin-sole). Only when a vault dep exists.
      if (deps.vault) {
        vaultEntry = promoteToVault({ capabilityId: candidate.capabilityId, displayName: candidate.name, origin: 'SOLOMON_ACQUIRED', graduated: true, contributorWatermark: candidate.contributorWatermark });
        deps.vault.add(vaultEntry);
        notes.push(`promoted to the Vault (STAGED · ${vaultEntry.vaultId}) — ownership pending JV reconciliation`);
      }
    } else {
      notes.push(`graduation earned but promotion gated: ${selfEvolution.status} — proposal only`);
    }
  }

  return { capabilityId: candidate.capabilityId, outcome: 'RAN', safety, score, graduation, promotedToCore, vaultEntry, selfEvolution, notes };
}

/** Ship queued reports IF a Kingmaker transport is wired; otherwise they durably accumulate (K not built yet). */
export async function flushOutbox(outbox: KingmakerOutbox, transport?: KingmakerTransport): Promise<{ delivered: number; pending: number }> {
  const items = outbox.pending();
  if (!transport || items.length === 0) return { delivered: 0, pending: items.length };
  const { delivered } = await transport(items);
  // Acknowledge ONLY the confirmed-delivered items: drop the first `delivered` from the durable outbox so a
  // later flush does not resend them. A transport failure (delivered < items.length) leaves the remainder
  // pending for retry; a delivered count is clamped to the snapshot so it can never over-ack live items.
  const acked = Math.max(0, Math.min(delivered, items.length));
  if (acked > 0) outbox.ack(acked);
  return { delivered, pending: outbox.depth() };
}

// ── In-memory adapters (tests + ephemeral) ───────────────────────────────────
export function createMemoryLedger(): AcquisitionLedger {
  const rows: LedgerEntry[] = [];
  const core = new Map<string, { id: string; name: string; category: string }>();
  return {
    append: (e) => { if (rows.some((r) => r.capabilityId === e.capabilityId && r.measurementId === e.measurementId)) return; rows.push(e); },
    history: (id) => rows.filter((r) => r.capabilityId === id).map((r) => r.score),
    markCore: (id) => { const last = [...rows].reverse().find((r) => r.capabilityId === id); if (last) core.set(id, { id, name: last.name, category: last.category }); },
    isCore: (id) => core.has(id),
    coreCapabilities: () => [...core.values()],
  };
}
export function createMemoryOutbox(): KingmakerOutbox {
  const items: OutboxItem[] = [];
  return {
    enqueue: (i) => { items.push(i); },
    pending: () => items.slice(),
    depth: () => items.length,
    ack: (count) => { if (count > 0) items.splice(0, count); },
  };
}

// ── Durable file-backed adapters (JSONL; survive restarts so the clean-run streak is not lost) ──
function readJsonl<T>(path: string): T[] {
  let raw: string;
  try { raw = readFileSync(path, 'utf8'); } catch { return []; } // no file yet
  const out: T[] = [];
  let damaged = false;
  // Parse record-by-record: keep every valid line and skip only the damaged (usually truncated trailing) one,
  // instead of discarding ALL records when any single line throws — that would lose the whole graduation history.
  for (const line of raw.split('\n')) {
    if (!line) continue; // blank line / trailing newline
    try { out.push(JSON.parse(line) as T); } catch { damaged = true; }
  }
  // Repair: rewrite only the valid records so a subsequent append starts on a clean newline boundary
  // instead of concatenating onto a partial line (which would corrupt the appended record too).
  if (damaged) {
    try { writeFileSync(path, out.map((r) => JSON.stringify(r) + '\n').join(''), 'utf8'); } catch { /* read-only fs: recovered rows still returned in-memory */ }
  }
  return out;
}
function appendJsonl(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(value) + '\n', 'utf8');
}
// Atomic full rewrite: write the surviving records to a temp file, then rename into place. A crash mid-write
// leaves the original file intact (the rename is atomic), and readJsonl already tolerates a truncated line —
// so an outbox acknowledgement can never corrupt the durable queue or lose an undelivered report.
function rewriteJsonl(path: string, values: unknown[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, values.map((v) => JSON.stringify(v) + '\n').join(''), 'utf8');
  renameSync(tmp, path);
}

/** Base dir for the acquisition ledger + Kingmaker outbox. Overridable for tests / alternate installs. */
export function acquisitionDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.SOLOMON_ACQUISITION_DIR ? resolve(env.SOLOMON_ACQUISITION_DIR) : resolve(process.cwd(), 'data', 'capability-acquisition');
}

export function createFileLedger(dir: string = acquisitionDataDir()): AcquisitionLedger {
  const ledgerPath = join(dir, 'ledger.jsonl');
  const corePath = join(dir, 'core.jsonl');
  const rows: LedgerEntry[] = readJsonl<LedgerEntry>(ledgerPath);
  const core = new Map<string, { id: string; name: string; category: string }>();
  for (const c of readJsonl<{ id: string; name: string; category: string }>(corePath)) core.set(c.id, c);
  return {
    // IDEMPOTENT: a re-delivery of an already-recorded (capabilityId, measurementId) is dropped — both from
    // the in-memory rows and the durable JSONL — so one real run cannot inflate the clean streak on retry.
    append: (e) => { if (rows.some((r) => r.capabilityId === e.capabilityId && r.measurementId === e.measurementId)) return; rows.push(e); appendJsonl(ledgerPath, e); },
    history: (id) => rows.filter((r) => r.capabilityId === id).map((r) => r.score),
    markCore: (id) => { const last = [...rows].reverse().find((r) => r.capabilityId === id); if (last && !core.has(id)) { const c = { id, name: last.name, category: last.category }; core.set(id, c); appendJsonl(corePath, c); } },
    isCore: (id) => core.has(id),
    coreCapabilities: () => [...core.values()],
  };
}

export function createFileOutbox(dir: string = acquisitionDataDir()): KingmakerOutbox {
  const outboxPath = join(dir, 'kingmaker-outbox.jsonl');
  const items: OutboxItem[] = readJsonl<OutboxItem>(outboxPath);
  return {
    enqueue: (i) => { items.push(i); appendJsonl(outboxPath, i); },
    pending: () => items.slice(),
    depth: () => items.length,
    ack: (count) => {
      if (count <= 0) return;
      items.splice(0, count);
      rewriteJsonl(outboxPath, items); // crash-safe: retain ONLY undelivered items on disk
    },
  };
}
