// KINGMAKER LIFECYCLE JOIN — the North Star governed lifecycle as ONE connected, executable path.
//
//   Request → Review → Risk Class → Founder Table if RED → Build Queue if GREEN / approved YELLOW
//           → Validation → Vault → Release → Hall of Fame / public telemetry
//
// (SOLOMON_NORTH_STAR_LOCK.md "Current Build Path".) Each stage already had a fragment; this module is the
// join that carries ONE lifecycle record through all of them. It owns no governance of its own — every
// decision is delegated to the governed primitive that already enforces it:
//
//   risk class        kingmaker-risk-classifier.classifyKingmakerRiskClass (deterministic)
//   RED               a PARKED founder-review item ("Founder Review Pending") — no build, no estimate,
//                     no commitment; decided only through kingmaker-queue-join.transitionFounderReview
//   YELLOW            a research / scope / estimate BRIEF, approved into the build queue only by an
//                     authenticated approver who is NOT the requester (decideApproval)
//   GREEN             straight into the build queue (a CAPABILITY_BUILD program)
//   build + validate  build-program-queue-runtime.transitionBuildProgram (COMPLETE needs a passing receipt)
//   vault             capability-vault promote → approve → canonize (canCanonize, JV rule) → release,
//                     approve/release by a distinct identity
//   release           software-release-lane.createReleaseFromVaultEntry (both watermarks, price delta 0)
//   hall of fame      the drawn idea marked RELEASED with contributor credit (durable transition record)
//
// Every stage change and every refusal is appended to the governed audit chain under the lifecycle's
// tenant, and the public telemetry here is COMPUTED from those audit events — never a stored counter.

import { appendAuditEvent, getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';
import { classifyKingmakerRiskClass, type KingmakerRiskClass, type KingmakerRiskClassification } from './kingmaker-risk-classifier.js';
import { createFounderReviewItem, getFounderReviewItem } from '../storage/operating-system.js';
import {
  createBuildProgram,
  getBuildProgram,
  getBuildValidationReceipt,
  listBuildPrograms,
  transitionBuildProgram,
  type BuildProgramRecord,
  type BuildProgramTransitionResult,
} from './build-program-queue-runtime.js';
import { transitionFounderReview, type FounderReviewDecision, type FounderReviewTransitionResult } from './kingmaker-queue-join.js';
import { decideApproval, buildAttribution, type ApprovalIdentity, type ApprovalRefusalCode, type ApprovalSubject } from '../execution/execution-approval-gate.js';
import {
  approveVaultEntry,
  canonizeVaultEntry,
  canChargeAdditionalPriceForVaultContribution,
  promoteToVault,
  reconcileOwnership,
  releaseVaultEntry,
  VaultPromotionError,
  type VaultEntry,
  type VaultStore,
  type VaultTransitionResult,
} from './capability-vault.js';
import { createReleaseFromVaultEntry, type ProductTier, type Release } from './software-release-lane.js';
import {
  canEnterWeeklyIdeaPot,
  markIdeaDrawn,
  markIdeaReleased,
  openDevDataDir,
  overlayIdeaTransitions,
  readIdeaTransitions,
  recordIdeaTransition,
  releaseAnnouncement,
  drawAnnouncement,
  type Idea,
  type OpenDevLedger,
} from './open-dev-hall-of-fame.js';
import {
  computeKingmakerEstimate,
  gatherKingmakerEstimateInputs,
  inferCapabilityComplexity,
  type CapabilityComplexity,
  type KingmakerEstimate,
} from './kingmaker-estimate.js';

export const FOUNDER_REVIEW_PENDING = 'Founder Review Pending' as const;
export const LIFECYCLE_SOURCE_PREFIX = 'kingmaker_lifecycle:';

export type KingmakerLifecycleStage =
  | 'FOUNDER_REVIEW_PENDING'
  | 'SCOPE_BRIEF_PENDING_APPROVAL'
  | 'BUILD_QUEUED'
  | 'VALIDATED'
  | 'VAULTED'
  | 'RELEASED'
  | 'REJECTED';

export interface KingmakerLifecycleRecord {
  lifecycleId: string;
  tenantId: string;
  title: string;
  requestPlain: string;
  riskClass: KingmakerRiskClass;
  riskReasons: string[];
  stage: KingmakerLifecycleStage;
  /** Public wording: "Founder Review Pending" for RED, otherwise the stage in plain words. */
  publicStatusPlain: string;
  requesterUserId: string;
  founderReviewId: string;
  briefId: string;
  programId: string;
  validationReceiptId: string;
  vaultId: string;
  releaseProductId: string;
  releaseVersion: string;
  ideaId: string;
  contributorWatermark: string;
  estimate: KingmakerEstimate | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScopeBriefRecord {
  briefId: string;
  tenantId: string;
  lifecycleId: string;
  requesterUserId: string;
  requestPlain: string;
  researchPlain: string;
  scopePlain: string;
  estimate: KingmakerEstimate | null;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
  programId: string;
  decidedBy: string;
  createdAt: string;
  updatedAt: string;
}

type SqlRow = Record<string, unknown>;
const nowIso = (): string => new Date().toISOString();
const str = (row: SqlRow, key: string): string => (typeof row[key] === 'string' ? (row[key] as string) : '');

function requireTenant(value: unknown): string {
  const tenantId = typeof value === 'string' ? value.trim() : '';
  if (!tenantId) throw new Error('FAIL_CLOSED: tenantId is required for Kingmaker lifecycle operations.');
  return tenantId;
}

function parseJson<T>(raw: string, fallback: T): T {
  try { return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
}

export function ensureKingmakerLifecycleSchema(): void {
  getGovernanceStorage().write('ensureKingmakerLifecycleSchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_kingmaker_lifecycle (
        lifecycleId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        title TEXT NOT NULL,
        requestPlain TEXT NOT NULL,
        riskClass TEXT NOT NULL,
        riskReasonsJson TEXT NOT NULL DEFAULT '[]',
        stage TEXT NOT NULL,
        requesterUserId TEXT NOT NULL,
        founderReviewId TEXT NOT NULL DEFAULT '',
        briefId TEXT NOT NULL DEFAULT '',
        programId TEXT NOT NULL DEFAULT '',
        validationReceiptId TEXT NOT NULL DEFAULT '',
        vaultId TEXT NOT NULL DEFAULT '',
        releaseProductId TEXT NOT NULL DEFAULT '',
        releaseVersion TEXT NOT NULL DEFAULT '',
        ideaId TEXT NOT NULL DEFAULT '',
        contributorWatermark TEXT NOT NULL DEFAULT '',
        estimateJson TEXT NOT NULL DEFAULT '',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_kingmaker_lifecycle_tenant ON solomon_kingmaker_lifecycle(tenantId, stage, updatedAt DESC)');
    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_kingmaker_scope_briefs (
        briefId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        lifecycleId TEXT NOT NULL,
        requesterUserId TEXT NOT NULL,
        requestPlain TEXT NOT NULL,
        researchPlain TEXT NOT NULL,
        scopePlain TEXT NOT NULL,
        estimateJson TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        programId TEXT NOT NULL DEFAULT '',
        decidedBy TEXT NOT NULL DEFAULT '',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_kingmaker_releases (
        releaseKey TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        lifecycleId TEXT NOT NULL,
        vaultId TEXT NOT NULL,
        releaseJson TEXT NOT NULL,
        createdAt TEXT NOT NULL
      )
    `);
  });
}

function publicStatusFor(stage: KingmakerLifecycleStage): string {
  switch (stage) {
    case 'FOUNDER_REVIEW_PENDING': return FOUNDER_REVIEW_PENDING;
    case 'SCOPE_BRIEF_PENDING_APPROVAL': return 'Researching and scoping';
    case 'BUILD_QUEUED': return 'In the build queue';
    case 'VALIDATED': return 'Validated';
    case 'VAULTED': return 'In the Vault';
    case 'RELEASED': return 'Released';
    case 'REJECTED': return 'Not proceeding';
    default: return String(stage);
  }
}

function mapLifecycle(row: SqlRow): KingmakerLifecycleRecord {
  const stage = str(row, 'stage') as KingmakerLifecycleStage;
  return {
    lifecycleId: str(row, 'lifecycleId'),
    tenantId: str(row, 'tenantId'),
    title: str(row, 'title'),
    requestPlain: str(row, 'requestPlain'),
    riskClass: str(row, 'riskClass') as KingmakerRiskClass,
    riskReasons: parseJson<string[]>(str(row, 'riskReasonsJson'), []),
    stage,
    publicStatusPlain: publicStatusFor(stage),
    requesterUserId: str(row, 'requesterUserId'),
    founderReviewId: str(row, 'founderReviewId'),
    briefId: str(row, 'briefId'),
    programId: str(row, 'programId'),
    validationReceiptId: str(row, 'validationReceiptId'),
    vaultId: str(row, 'vaultId'),
    releaseProductId: str(row, 'releaseProductId'),
    releaseVersion: str(row, 'releaseVersion'),
    ideaId: str(row, 'ideaId'),
    contributorWatermark: str(row, 'contributorWatermark'),
    estimate: parseJson<KingmakerEstimate | null>(str(row, 'estimateJson'), null),
    createdAt: str(row, 'createdAt'),
    updatedAt: str(row, 'updatedAt'),
  };
}

function mapBrief(row: SqlRow): ScopeBriefRecord {
  return {
    briefId: str(row, 'briefId'),
    tenantId: str(row, 'tenantId'),
    lifecycleId: str(row, 'lifecycleId'),
    requesterUserId: str(row, 'requesterUserId'),
    requestPlain: str(row, 'requestPlain'),
    researchPlain: str(row, 'researchPlain'),
    scopePlain: str(row, 'scopePlain'),
    estimate: parseJson<KingmakerEstimate | null>(str(row, 'estimateJson'), null),
    status: str(row, 'status') as ScopeBriefRecord['status'],
    programId: str(row, 'programId'),
    decidedBy: str(row, 'decidedBy'),
    createdAt: str(row, 'createdAt'),
    updatedAt: str(row, 'updatedAt'),
  };
}

export function getKingmakerLifecycle(input: { tenantId: string; lifecycleId: string }): KingmakerLifecycleRecord | undefined {
  ensureKingmakerLifecycleSchema();
  const tenantId = requireTenant(input.tenantId);
  const row = getGovernanceStorage().read('getKingmakerLifecycle', (db) => db.prepare(
    'SELECT * FROM solomon_kingmaker_lifecycle WHERE tenantId = ? AND lifecycleId = ?',
  ).get(tenantId, input.lifecycleId) as SqlRow | undefined);
  return row ? mapLifecycle(row) : undefined;
}

/** The lifecycle a build program belongs to (tenant-scoped), if any — used by the build worker. */
export function findKingmakerLifecycleByProgram(input: { tenantId: string; programId: string }): KingmakerLifecycleRecord | undefined {
  ensureKingmakerLifecycleSchema();
  const tenantId = requireTenant(input.tenantId);
  const programId = String(input.programId ?? '').trim();
  if (!programId) return undefined;
  const row = getGovernanceStorage().read('findKingmakerLifecycleByProgram', (db) => db.prepare(
    'SELECT * FROM solomon_kingmaker_lifecycle WHERE tenantId = ? AND programId = ? ORDER BY createdAt ASC LIMIT 1',
  ).get(tenantId, programId) as SqlRow | undefined);
  return row ? mapLifecycle(row) : undefined;
}

export function listKingmakerLifecycles(tenantIdInput: string): KingmakerLifecycleRecord[] {
  ensureKingmakerLifecycleSchema();
  const tenantId = requireTenant(tenantIdInput);
  reconcileFounderReviewedLifecycles(tenantId);
  return getGovernanceStorage().read('listKingmakerLifecycles', (db) => (db.prepare(
    'SELECT * FROM solomon_kingmaker_lifecycle WHERE tenantId = ? ORDER BY createdAt ASC',
  ).all(tenantId) as SqlRow[]).map(mapLifecycle));
}

export function getScopeBrief(input: { tenantId: string; briefId: string }): ScopeBriefRecord | undefined {
  ensureKingmakerLifecycleSchema();
  const tenantId = requireTenant(input.tenantId);
  const row = getGovernanceStorage().read('getScopeBrief', (db) => db.prepare(
    'SELECT * FROM solomon_kingmaker_scope_briefs WHERE tenantId = ? AND briefId = ?',
  ).get(tenantId, input.briefId) as SqlRow | undefined);
  return row ? mapBrief(row) : undefined;
}

type LifecyclePatch = Partial<Pick<KingmakerLifecycleRecord,
  'stage' | 'founderReviewId' | 'briefId' | 'programId' | 'validationReceiptId' | 'vaultId' | 'releaseProductId' | 'releaseVersion'>>;

function patchLifecycle(tenantId: string, lifecycleId: string, patch: LifecyclePatch): void {
  const keys = Object.keys(patch) as Array<keyof LifecyclePatch>;
  if (keys.length === 0) return;
  const sets = [...keys.map((k) => `${k} = ?`), 'updatedAt = ?'].join(', ');
  getGovernanceStorage().write('patchKingmakerLifecycle', (db) => {
    db.prepare(`UPDATE solomon_kingmaker_lifecycle SET ${sets} WHERE tenantId = ? AND lifecycleId = ?`)
      .run(...keys.map((k) => String(patch[k] ?? '')), nowIso(), tenantId, lifecycleId);
  });
}

function audit(tenantId: string, userId: string, event: string, lifecycleId: string, payload: Record<string, unknown>): string {
  return appendAuditEvent({
    tenantId,
    userId: userId || 'kingmaker-lifecycle',
    mutationType: `kingmaker_lifecycle.${event}`,
    entityType: 'kingmaker_lifecycle',
    entityId: lifecycleId,
    operation: `kingmaker_lifecycle.${event}`,
    payload,
  }).eventId;
}

function enqueueLifecycleProgram(lifecycle: { tenantId: string; lifecycleId: string; title: string; requestPlain: string }): BuildProgramRecord {
  return createBuildProgram({
    tenantId: lifecycle.tenantId,
    projectName: lifecycle.title,
    brief: lifecycle.requestPlain,
    source: `${LIFECYCLE_SOURCE_PREFIX}${lifecycle.lifecycleId}`,
    blueprint: 'CAPABILITY_BUILD',
  }).program;
}

function estimateFor(tenantId: string, riskClass: KingmakerRiskClass, complexity: CapabilityComplexity, dependenciesRemaining: number, excludeProgramId?: string): KingmakerEstimate {
  return computeKingmakerEstimate(gatherKingmakerEstimateInputs({ tenantId, riskClass, complexity, dependenciesRemaining, excludeProgramId }));
}

// ── 1. REQUEST → REVIEW → RISK CLASS → (Founder Table | Scope Brief | Build Queue) ──

export interface EnterKingmakerLifecycleInput {
  tenantId: string;
  title: string;
  requestPlain: string;
  /** Who raised it — the requester side of every later separation-of-duties check. */
  requesterUserId: string;
  /** Transformation domain, when known (KINGMAKER_IMPROVEMENT is RED by rule; RESEARCH is YELLOW). */
  domain?: string;
  contributorWatermark?: string;
  ideaId?: string;
  complexity?: CapabilityComplexity;
  dependenciesRemaining?: number;
  /** Founder-review copy, when the caller (transformation engine) has its own wording. */
  founderReviewCopy?: { requestClass: string; customerFacingPlain: string; kingmakerFacingPlain: string };
  /**
   * A risk class the caller derived from STRUCTURED fields (licence class, open advisories, archived,
   * sensitive wiring) — never from third-party text. It is a floor: the request-text class can raise the
   * item above it but never lower it below. Used where the request describes an external resource whose
   * own wording must not decide its class.
   */
  structuredRiskFloor?: { riskClass: KingmakerRiskClass; reasons: string[] };
}

export interface EnterKingmakerLifecycleResult {
  lifecycle: KingmakerLifecycleRecord;
  riskClass: KingmakerRiskClass;
  founderReviewId?: string;
  brief?: ScopeBriefRecord;
  program?: BuildProgramRecord;
  estimate: KingmakerEstimate;
  auditEventId: string;
}

const RISK_RANK: Record<KingmakerRiskClass, number> = { GREEN: 0, YELLOW: 1, RED: 2 };
const ROUTE_FOR: Record<KingmakerRiskClass, KingmakerRiskClassification['route']> = {
  GREEN: 'BUILD_QUEUE',
  YELLOW: 'RESEARCH_SCOPE_BRIEF',
  RED: 'FOUNDER_REVIEW_PENDING',
};

/** The stricter of the text class and the caller's structured floor. A floor never lowers a class. */
export function applyStructuredRiskFloor(
  text: KingmakerRiskClassification,
  floor: EnterKingmakerLifecycleInput['structuredRiskFloor'],
): KingmakerRiskClassification {
  if (!floor || RISK_RANK[floor.riskClass] <= RISK_RANK[text.riskClass]) return text;
  return {
    riskClass: floor.riskClass,
    route: ROUTE_FOR[floor.riskClass],
    reasons: [...floor.reasons.map((reason) => `structured field: ${reason}`), ...text.reasons],
  };
}

export function enterKingmakerLifecycle(input: EnterKingmakerLifecycleInput): EnterKingmakerLifecycleResult {
  ensureKingmakerLifecycleSchema();
  const tenantId = requireTenant(input.tenantId);
  const title = (input.title ?? '').trim();
  const requestPlain = (input.requestPlain ?? '').trim();
  const requesterUserId = (input.requesterUserId ?? '').trim();
  if (!title) throw new Error('FAIL_CLOSED: a lifecycle title is required.');
  if (!requestPlain) throw new Error('FAIL_CLOSED: a lifecycle request is required.');
  if (!requesterUserId) throw new Error('FAIL_CLOSED: requesterUserId is required — every lifecycle has an accountable requester.');

  // REVIEW + RISK CLASS: the deterministic Founder Escalation Law classifier.
  // Classified on the request text alone (the same input the transformation engine classifies), so the
  // lifecycle and the plan can never disagree about the class.
  const textClassification = classifyKingmakerRiskClass({ domain: input.domain ?? 'GENERAL', requestText: requestPlain });
  const classification = applyStructuredRiskFloor(textClassification, input.structuredRiskFloor);
  const riskClass = classification.riskClass;
  const complexity = input.complexity ?? inferCapabilityComplexity(requestPlain);
  const dependenciesRemaining = Math.max(0, Math.floor(input.dependenciesRemaining ?? 0));
  const lifecycleId = generateId('kml');
  const createdAt = nowIso();

  let stage: KingmakerLifecycleStage;
  let founderReviewId = '';
  let program: BuildProgramRecord | undefined;
  let briefId = '';

  if (riskClass === 'RED') {
    // FOUNDER TABLE. Parked; nothing is built, estimated, or committed until a distinct approver decides.
    const review = createFounderReviewItem({
      tenantId,
      requesterUserId,
      requestClass: input.founderReviewCopy?.requestClass ?? (input.domain ?? 'KINGMAKER_LIFECYCLE'),
      requestPlain,
      customerFacingPlain: input.founderReviewCopy?.customerFacingPlain ?? `${FOUNDER_REVIEW_PENDING}.`,
      kingmakerFacingPlain: input.founderReviewCopy?.kingmakerFacingPlain ?? 'This idea touched founder-level risk. No build, release, estimate, or commitment until reviewed.',
      status: 'PARKED',
    });
    founderReviewId = review.reviewId;
    stage = 'FOUNDER_REVIEW_PENDING';
  } else if (riskClass === 'YELLOW') {
    briefId = generateId('ksb');
    stage = 'SCOPE_BRIEF_PENDING_APPROVAL';
  } else {
    stage = 'BUILD_QUEUED';
  }

  // Estimate — RED is never estimated (computeKingmakerEstimate refuses it with Founder Review Pending).
  const estimate = estimateFor(tenantId, riskClass, complexity, dependenciesRemaining);

  getGovernanceStorage().write('insertKingmakerLifecycle', (db) => {
    db.prepare(`
      INSERT INTO solomon_kingmaker_lifecycle
        (lifecycleId, tenantId, title, requestPlain, riskClass, riskReasonsJson, stage, requesterUserId, founderReviewId, briefId,
         programId, validationReceiptId, vaultId, releaseProductId, releaseVersion, ideaId, contributorWatermark, estimateJson, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '', '', '', ?, ?, ?, ?, ?)
    `).run(lifecycleId, tenantId, title, requestPlain, riskClass, JSON.stringify(classification.reasons), stage, requesterUserId, founderReviewId, briefId,
      input.ideaId ?? '', input.contributorWatermark ?? '', JSON.stringify(estimate), createdAt, createdAt);
  });

  let brief: ScopeBriefRecord | undefined;
  if (riskClass === 'YELLOW') {
    // YELLOW: researched, scoped, estimated, briefed — then it WAITS for a distinct approver.
    brief = {
      briefId,
      tenantId,
      lifecycleId,
      requesterUserId,
      requestPlain,
      researchPlain: `Research required before build: ${classification.reasons.join('; ')}.`,
      scopePlain: `Scope "${title}" as a ${complexity}-complexity capability with ${dependenciesRemaining} dependenc${dependenciesRemaining === 1 ? 'y' : 'ies'} remaining. Build only after approval; acceptance proof required before the Vault.`,
      estimate,
      status: 'PENDING_APPROVAL',
      programId: '',
      decidedBy: '',
      createdAt,
      updatedAt: createdAt,
    };
    const b = brief;
    getGovernanceStorage().write('insertScopeBrief', (db) => {
      db.prepare(`
        INSERT INTO solomon_kingmaker_scope_briefs
          (briefId, tenantId, lifecycleId, requesterUserId, requestPlain, researchPlain, scopePlain, estimateJson, status, programId, decidedBy, createdAt, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?)
      `).run(b.briefId, tenantId, lifecycleId, requesterUserId, requestPlain, b.researchPlain, b.scopePlain, JSON.stringify(estimate), b.status, createdAt, createdAt);
    });
  } else if (riskClass === 'GREEN') {
    // GREEN: moves through Kingmaker autonomously — straight into the build queue.
    program = enqueueLifecycleProgram({ tenantId, lifecycleId, title, requestPlain });
    patchLifecycle(tenantId, lifecycleId, { programId: program.programId });
  }

  const auditEventId = audit(tenantId, requesterUserId, 'entered', lifecycleId, {
    riskClass,
    route: classification.route,
    reasons: classification.reasons,
    stage,
    founderReviewId: founderReviewId || null,
    briefId: briefId || null,
    programId: program?.programId ?? null,
    ideaId: input.ideaId ?? null,
    estimate: estimate.estimated ? { rangePlain: estimate.rangePlain, basis: estimate.basis } : { publicStatusPlain: estimate.publicStatusPlain },
  });

  return {
    lifecycle: getKingmakerLifecycle({ tenantId, lifecycleId })!,
    riskClass,
    founderReviewId: founderReviewId || undefined,
    brief,
    program,
    estimate,
    auditEventId,
  };
}

// ── 2a. YELLOW approval: brief → build queue, by a DISTINCT approver ─────────

export type ScopeBriefDecisionResult =
  | { ok: true; decision: 'APPROVE'; brief: ScopeBriefRecord; program: BuildProgramRecord; auditEventId: string }
  | { ok: true; decision: 'REJECT'; brief: ScopeBriefRecord; program: null; auditEventId: string }
  | { ok: false; refusalCode: ApprovalRefusalCode; reason: string; auditEventId: string };

export function decideScopeBrief(input: {
  tenantId: string;
  briefId: string;
  decision: FounderReviewDecision;
  /** Resolved from an authenticated session — never from a request body. */
  approver: ApprovalIdentity | null;
  note?: string;
}): ScopeBriefDecisionResult {
  const tenantId = requireTenant(input.tenantId);
  if (input.decision !== 'APPROVE' && input.decision !== 'REJECT') throw new Error('FAIL_CLOSED: decision must be APPROVE or REJECT.');
  const brief = getScopeBrief({ tenantId, briefId: (input.briefId ?? '').trim() });
  const subject: ApprovalSubject | null = brief ? {
    // Same mapping as the founder join: a decided brief is ALREADY_DECIDED (durable), never re-decidable.
    actionState: brief.status === 'REJECTED' ? 'Rejected' : 'PendingApproval',
    requestedBy: brief.requesterUserId,
    capacityDecision: 'proceed',
    policyDecision: 'requires_approval',
    approvalState: brief.status === 'PENDING_APPROVAL' ? 'pending' : brief.status === 'REJECTED' ? 'rejected' : 'approved',
  } : null;
  const gate = decideApproval({ identity: input.approver, subject });
  if (!gate.permitted) {
    const auditEventId = audit(tenantId, input.approver?.approverId?.trim() || 'unauthenticated', 'scope_brief_refused', brief?.lifecycleId ?? (input.briefId || 'unknown'), {
      briefId: input.briefId, decision: input.decision, refusalCode: gate.code, reason: gate.reason, requesterUserId: brief?.requesterUserId ?? null,
    });
    return { ok: false, refusalCode: gate.code, reason: gate.reason, auditEventId };
  }
  const approver = input.approver as ApprovalIdentity;
  const b = brief as ScopeBriefRecord;
  const attribution = buildAttribution(approver, subject as ApprovalSubject, gate);
  const at = nowIso();

  if (input.decision === 'REJECT') {
    getGovernanceStorage().write('rejectScopeBrief', (db) => {
      db.prepare('UPDATE solomon_kingmaker_scope_briefs SET status = ?, decidedBy = ?, updatedAt = ? WHERE tenantId = ? AND briefId = ?')
        .run('REJECTED', approver.approverId, at, tenantId, b.briefId);
    });
    patchLifecycle(tenantId, b.lifecycleId, { stage: 'REJECTED' });
    const auditEventId = audit(tenantId, approver.approverId, 'scope_brief_rejected', b.lifecycleId, { briefId: b.briefId, attribution, note: input.note ?? null, programId: null });
    return { ok: true, decision: 'REJECT', brief: getScopeBrief({ tenantId, briefId: b.briefId })!, program: null, auditEventId };
  }

  const lifecycle = getKingmakerLifecycle({ tenantId, lifecycleId: b.lifecycleId })!;
  const program = enqueueLifecycleProgram(lifecycle);
  getGovernanceStorage().write('approveScopeBrief', (db) => {
    db.prepare('UPDATE solomon_kingmaker_scope_briefs SET status = ?, decidedBy = ?, programId = ?, updatedAt = ? WHERE tenantId = ? AND briefId = ?')
      .run('APPROVED', approver.approverId, program.programId, at, tenantId, b.briefId);
  });
  patchLifecycle(tenantId, b.lifecycleId, { stage: 'BUILD_QUEUED', programId: program.programId });
  const auditEventId = audit(tenantId, approver.approverId, 'scope_brief_approved', b.lifecycleId, { briefId: b.briefId, attribution, note: input.note ?? null, programId: program.programId });
  return { ok: true, decision: 'APPROVE', brief: getScopeBrief({ tenantId, briefId: b.briefId })!, program, auditEventId };
}

// ── 2b. RED: the founder decision, carried back into the lifecycle ────────────

/**
 * A founder decision may be made through the operating route (transitionFounderReview) without knowing about
 * the lifecycle. This reconciles: a FOUNDER_REVIEW_PENDING lifecycle whose review was APPROVED is linked to the
 * program the approval enqueued; a REJECTED one is marked REJECTED. Idempotent.
 */
export function reconcileFounderReviewedLifecycles(tenantIdInput: string): number {
  ensureKingmakerLifecycleSchema();
  const tenantId = requireTenant(tenantIdInput);
  const pending = getGovernanceStorage().read('pendingFounderLifecycles', (db) => (db.prepare(
    "SELECT * FROM solomon_kingmaker_lifecycle WHERE tenantId = ? AND stage = 'FOUNDER_REVIEW_PENDING'",
  ).all(tenantId) as SqlRow[]).map(mapLifecycle));
  let changed = 0;
  for (const lifecycle of pending) {
    const review = getFounderReviewItem({ tenantId, reviewId: lifecycle.founderReviewId });
    if (!review) continue;
    if (review.status === 'APPROVED') {
      const program = listBuildPrograms(tenantId).find((p) => p.source === `founder_review:${review.reviewId}`);
      if (!program) continue;
      patchLifecycle(tenantId, lifecycle.lifecycleId, { stage: 'BUILD_QUEUED', programId: program.programId });
      audit(tenantId, 'kingmaker-lifecycle', 'founder_approved_linked', lifecycle.lifecycleId, { founderReviewId: review.reviewId, programId: program.programId });
      changed += 1;
    } else if (review.status === 'REJECTED') {
      patchLifecycle(tenantId, lifecycle.lifecycleId, { stage: 'REJECTED' });
      audit(tenantId, 'kingmaker-lifecycle', 'founder_rejected_linked', lifecycle.lifecycleId, { founderReviewId: review.reviewId });
      changed += 1;
    }
  }
  return changed;
}

export function decideFounderReviewForLifecycle(input: {
  tenantId: string;
  lifecycleId: string;
  decision: FounderReviewDecision;
  approver: ApprovalIdentity | null;
  note?: string;
}): FounderReviewTransitionResult {
  const tenantId = requireTenant(input.tenantId);
  const lifecycle = getKingmakerLifecycle({ tenantId, lifecycleId: input.lifecycleId });
  if (!lifecycle || !lifecycle.founderReviewId) throw new Error(`FAIL_CLOSED: lifecycle "${input.lifecycleId}" has no founder review.`);
  const result = transitionFounderReview({ tenantId, reviewId: lifecycle.founderReviewId, decision: input.decision, approver: input.approver, note: input.note });
  if (result.ok) reconcileFounderReviewedLifecycles(tenantId);
  return result;
}

// ── 3. BUILD → VALIDATION ───────────────────────────────────────────────────

/**
 * Finish the build: COMPLETE through the governed transition (which refuses without a passing validation
 * receipt), then mark the lifecycle VALIDATED with that receipt.
 */
export function completeLifecycleBuild(input: { tenantId: string; lifecycleId: string; actorId: string; validationReceiptId: string }): BuildProgramTransitionResult {
  const tenantId = requireTenant(input.tenantId);
  const lifecycle = getKingmakerLifecycle({ tenantId, lifecycleId: input.lifecycleId });
  if (!lifecycle || !lifecycle.programId) throw new Error(`FAIL_CLOSED: lifecycle "${input.lifecycleId}" has no build program.`);
  const result = transitionBuildProgram({ tenantId, programId: lifecycle.programId, toStatus: 'COMPLETE', actorId: input.actorId, validationReceiptId: input.validationReceiptId, reason: 'lifecycle validation' });
  if (result.ok) {
    patchLifecycle(tenantId, lifecycle.lifecycleId, { stage: 'VALIDATED', validationReceiptId: result.validationReceipt!.receiptId });
    audit(tenantId, input.actorId, 'validated', lifecycle.lifecycleId, { programId: lifecycle.programId, validationReceiptId: result.validationReceipt!.receiptId, proofs: result.validationReceipt!.proofs.map((p) => p.name) });
  }
  return result;
}

// ── 4. VALIDATION → VAULT ───────────────────────────────────────────────────

export function lifecycleCapabilityId(lifecycle: Pick<KingmakerLifecycleRecord, 'title' | 'lifecycleId'>): string {
  const slug = lifecycle.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'capability';
  return `kingmaker.${slug}.${lifecycle.lifecycleId.slice(-8)}`;
}

export type PromoteLifecycleResult =
  | { ok: true; entry: VaultEntry; idempotent: boolean; auditEventId: string }
  | { ok: false; reason: string; auditEventId: string };

/**
 * Promote a VALIDATED lifecycle's capability into the Vault (STAGED), carrying the programId + receipt. The
 * validation receipt is the graduation evidence: it is re-read and re-checked here (program COMPLETE, receipt
 * belongs to the program, every proof passed) — never trusted from the caller. The Vault entry carries only
 * capability metadata; the customer's request text is NOT copied into it (customer data never enters the Vault,
 * and promoteToVault refuses a field that looks like customer data).
 */
export function promoteLifecycleToVault(input: {
  tenantId: string;
  lifecycleId: string;
  vault: VaultStore;
  promotedBy: string;
  displayName?: string;
  descriptionPlain?: string;
}): PromoteLifecycleResult {
  const tenantId = requireTenant(input.tenantId);
  const promotedBy = (input.promotedBy ?? '').trim();
  const lifecycle = getKingmakerLifecycle({ tenantId, lifecycleId: input.lifecycleId });
  const refuse = (reason: string): PromoteLifecycleResult => ({ ok: false, reason, auditEventId: audit(tenantId, promotedBy || 'unidentified', 'vault_promotion_refused', input.lifecycleId, { reason }) });
  if (!promotedBy) return refuse('promotedBy is required.');
  if (!lifecycle) return refuse('lifecycle not found');
  if (lifecycle.vaultId) {
    const existing = input.vault.get(lifecycle.vaultId);
    // The entry's lifecycle link must name THIS tenant's lifecycle — the link is the tenant record on a global store.
    if (existing && (existing.lifecycle?.tenantId !== tenantId || existing.lifecycle?.lifecycleId !== lifecycle.lifecycleId)) {
      return refuse(`Vault entry ${existing.vaultId} is not linked to this tenant's lifecycle; refusing to reuse it.`);
    }
    if (existing) return { ok: true, entry: existing, idempotent: true, auditEventId: audit(tenantId, promotedBy, 'vault_promotion_idempotent', lifecycle.lifecycleId, { vaultId: existing.vaultId }) };
  }
  if (lifecycle.stage !== 'VALIDATED') return refuse(`lifecycle is ${lifecycle.stage}; only a VALIDATED lifecycle may be promoted to the Vault.`);
  const program = getBuildProgram({ tenantId, programId: lifecycle.programId });
  if (!program || program.status !== 'COMPLETE') return refuse('build program is not COMPLETE.');
  const receipt = getBuildValidationReceipt({ tenantId, receiptId: lifecycle.validationReceiptId });
  if (!receipt || receipt.programId !== program.programId || !receipt.allPassed) return refuse('no passing validation receipt for this program — no fake PASS.');

  let entry: VaultEntry;
  try {
    entry = promoteToVault({
      capabilityId: lifecycleCapabilityId(lifecycle),
      displayName: (input.displayName ?? lifecycle.title).trim(),
      descriptionPlain: input.descriptionPlain ?? `Kingmaker lifecycle capability "${lifecycle.title}" (${lifecycle.riskClass}); build program ${program.programId} validated by ${receipt.proofs.length} proof(s).`,
      origin: lifecycle.contributorWatermark ? 'CUSTOMER_CREATED_USING_SOLOMON' : 'SOLOMON_ACQUIRED',
      graduated: true,
      contributorWatermark: lifecycle.contributorWatermark || undefined,
      lifecycle: { tenantId, lifecycleId: lifecycle.lifecycleId, programId: program.programId, validationReceiptId: receipt.receiptId },
      promotedBy,
    });
  } catch (error) {
    if (error instanceof VaultPromotionError) return refuse(error.message);
    throw error;
  }
  input.vault.add(entry);
  patchLifecycle(tenantId, lifecycle.lifecycleId, { stage: 'VAULTED', vaultId: entry.vaultId });
  const auditEventId = audit(tenantId, promotedBy, 'vaulted', lifecycle.lifecycleId, {
    vaultId: entry.vaultId, capabilityId: entry.capabilityId, programId: program.programId, validationReceiptId: receipt.receiptId,
    status: entry.status, customerDataIncluded: entry.customerDataIncluded, noPriceIncreaseFromContribution: entry.noPriceIncreaseFromContribution,
  });
  return { ok: true, entry, idempotent: false, auditEventId };
}

// ── 5. VAULT TRANSITIONS (approve / reconcile / canonize / release) ──────────

export type VaultAction = 'approve' | 'reconcile' | 'canonize' | 'release';

export interface VaultTransitionOutcome {
  result: VaultTransitionResult;
  auditEventId: string;
  /** Present only on a successful release of a lifecycle-linked entry. */
  release?: Release;
  idea?: Idea;
  announcementPlain?: string;
}

/**
 * Apply one governed Vault transition, persist it, and audit it (refusals included). A RELEASE of a
 * lifecycle-linked entry continues the lifecycle: a software Release linked to the entry is recorded, and
 * the originating Hall of Fame idea (if any) is marked RELEASED with its contributor credit.
 */
export function transitionLifecycleVaultEntry(input: {
  vault: VaultStore;
  vaultId: string;
  action: VaultAction;
  identity: ApprovalIdentity | null;
  reconcile?: { keepWithCompany: boolean; notePlain: string };
  openDev?: OpenDevLedger;
  openDevDir?: string;
  tier?: ProductTier;
  /** Audit tenant for entries with no lifecycle link (e.g. acquisition-loop entries). */
  fallbackTenantId?: string;
  /**
   * The tenant the caller is authenticated in (a route passes the session's own tenant). When given, a
   * lifecycle-linked entry is refused TENANT_MISMATCH unless its link names this tenant: the Vault is global,
   * but the lifecycle a release continues (and the idea it credits) belongs to exactly one tenant.
   */
  actingTenantId?: string;
}): VaultTransitionOutcome {
  const entry = input.vault.get(input.vaultId);
  const tenantId = entry?.lifecycle?.tenantId ?? (input.fallbackTenantId?.trim() || 'primary');
  const actorId = input.identity?.approverId?.trim() || 'unauthenticated';
  const lifecycleId = entry?.lifecycle?.lifecycleId ?? input.vaultId;
  const auditVault = (event: string, payload: Record<string, unknown>) => appendAuditEvent({
    tenantId, userId: actorId, mutationType: `vault.${event}`, entityType: 'vault_entry', entityId: input.vaultId, operation: `vault.${event}`, payload: { lifecycleId, ...payload },
  }).eventId;

  if (!entry) {
    const result: VaultTransitionResult = { ok: false, code: 'GRAPH_NOT_FOUND', reason: `Vault entry "${input.vaultId}" not found.` };
    return { result, auditEventId: auditVault('transition_refused', { action: input.action, code: result.code, reason: result.reason }) };
  }

  const acting = input.actingTenantId?.trim();
  if (acting && entry.lifecycle && entry.lifecycle.tenantId !== acting) {
    // Audited in the ACTING tenant's chain: the attempt is that tenant's act, and the owning tenant's chain is
    // not written by a foreign caller.
    const result: VaultTransitionResult = { ok: false, code: 'TENANT_MISMATCH', reason: `Vault entry "${entry.vaultId}" belongs to another tenant's lifecycle; it can only be moved from that tenant.` };
    const auditEventId = appendAuditEvent({
      tenantId: acting, userId: actorId, mutationType: 'vault.transition_refused', entityType: 'vault_entry', entityId: input.vaultId, operation: 'vault.transition_refused',
      payload: { action: input.action, code: result.code, reason: result.reason },
    }).eventId;
    return { result, auditEventId };
  }

  let result: VaultTransitionResult;
  if (input.action === 'approve') result = approveVaultEntry(entry, input.identity);
  else if (input.action === 'canonize') result = canonizeVaultEntry(entry, input.identity);
  else if (input.action === 'release') result = releaseVaultEntry(entry, input.identity);
  else if (input.action === 'reconcile') {
    if (!input.identity?.approverId?.trim()) result = { ok: false, code: 'APPROVER_NOT_AUTHENTICATED', reason: 'JV ownership reconciliation requires an authenticated identity.' };
    else if (!input.reconcile || typeof input.reconcile.keepWithCompany !== 'boolean' || !input.reconcile.notePlain?.trim()) result = { ok: false, code: 'NOT_PENDING', reason: 'reconcile requires { keepWithCompany: boolean, notePlain }.' };
    else if (entry.status !== 'STAGED' && entry.status !== 'APPROVED') result = { ok: false, code: 'ILLEGAL_TRANSITION', reason: `Ownership is reconciled before canon; entry is ${entry.status}.` };
    else result = { ok: true, fromStatus: entry.status, gateReason: `JV ownership reconciled by ${input.identity.approverId}`, entry: reconcileOwnership(entry, input.reconcile) };
  } else {
    result = { ok: false, code: 'ILLEGAL_TRANSITION', reason: `unknown vault action "${String(input.action)}"` };
  }

  if (!result.ok) {
    return { result, auditEventId: auditVault('transition_refused', { action: input.action, code: result.code, reason: result.reason, blockers: result.blockers ?? [] }) };
  }

  input.vault.update(result.entry);
  const next = result.entry;
  const eventName: Record<VaultAction, string> = { approve: 'approved', reconcile: 'ownership_reconciled', canonize: 'canonized', release: 'released' };
  const auditEventId = auditVault(eventName[input.action], {
    action: input.action, fromStatus: result.fromStatus, toStatus: next.status, gateReason: result.gateReason,
    ownership: next.ownership, customerDataIncluded: next.customerDataIncluded,
  });

  if (input.action !== 'release' || !next.lifecycle) return { result, auditEventId };

  // ── 6. VAULT RELEASED → RELEASE → HALL OF FAME ──
  const outcome = completeLifecycleRelease({ entry: next, actorId, openDev: input.openDev, openDevDir: input.openDevDir, tier: input.tier });
  return { result, auditEventId, ...outcome };
}

function completeLifecycleRelease(input: { entry: VaultEntry; actorId: string; openDev?: OpenDevLedger; openDevDir?: string; tier?: ProductTier }): { release?: Release; idea?: Idea; announcementPlain?: string } {
  const link = input.entry.lifecycle!;
  const tenantId = link.tenantId;
  const lifecycle = getKingmakerLifecycle({ tenantId, lifecycleId: link.lifecycleId });
  if (!lifecycle) return {};

  const release = createReleaseFromVaultEntry({ entry: input.entry, tier: input.tier ?? 'TOOL', publishedAt: input.entry.releasedAt });
  if ('refused' in release) {
    audit(tenantId, input.actorId, 'release_refused', lifecycle.lifecycleId, { vaultId: input.entry.vaultId, reason: release.reason });
    return {};
  }
  // Contribution never raises price: the release price is the tier's standard price, and the Vault entry
  // itself refuses any contribution surcharge. Asserted at runtime, not just documented.
  if (release.vaultLink?.priceDeltaFromContributionCents !== 0 || canChargeAdditionalPriceForVaultContribution(input.entry) !== false) {
    throw new Error('FAIL_CLOSED: a Vault contribution may never raise price.');
  }
  getGovernanceStorage().write('recordKingmakerRelease', (db) => {
    db.prepare(`
      INSERT OR IGNORE INTO solomon_kingmaker_releases (releaseKey, tenantId, lifecycleId, vaultId, releaseJson, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(`${release.productId}@${release.version}`, tenantId, lifecycle.lifecycleId, input.entry.vaultId, JSON.stringify(release), nowIso());
  });
  patchLifecycle(tenantId, lifecycle.lifecycleId, { stage: 'RELEASED', releaseProductId: release.productId, releaseVersion: release.version });

  let idea: Idea | undefined;
  let announcementPlain: string | undefined;
  if (lifecycle.ideaId && input.openDev) {
    const dir = input.openDevDir ?? openDevDataDir();
    const current = overlayIdeaTransitions(input.openDev.ideas(), readIdeaTransitions(dir)).find((i) => i.ideaId === lifecycle.ideaId);
    if (current && current.status === 'DRAWN') {
      idea = markIdeaReleased(current, input.entry.releasedAt ?? nowIso());
      recordIdeaTransition(idea, { lifecycleId: lifecycle.lifecycleId, vaultId: input.entry.vaultId, releaseProductId: release.productId }, dir);
      announcementPlain = releaseAnnouncement(idea);
    } else if (current?.status === 'RELEASED') {
      idea = current;
    }
  }

  audit(tenantId, input.actorId, 'released', lifecycle.lifecycleId, {
    vaultId: input.entry.vaultId,
    capabilityId: input.entry.capabilityId,
    programId: link.programId,
    productId: release.productId,
    version: release.version,
    priceCents: release.priceCents,
    priceDeltaFromContributionCents: 0,
    roninWatermark: 'Ronin Inc.',
    contributorWatermark: input.entry.watermark.contributorWatermark ?? null,
    creditPlain: input.entry.watermark.creditPlain,
    ideaId: lifecycle.ideaId || null,
    releasedAt: input.entry.releasedAt ?? null,
  });
  return { release, idea, announcementPlain };
}

export function listKingmakerReleases(tenantIdInput: string): Release[] {
  ensureKingmakerLifecycleSchema();
  const tenantId = requireTenant(tenantIdInput);
  return getGovernanceStorage().read('listKingmakerReleases', (db) => (db.prepare(
    'SELECT releaseJson FROM solomon_kingmaker_releases WHERE tenantId = ? ORDER BY createdAt ASC',
  ).all(tenantId) as SqlRow[]).map((row) => parseJson<Release>(str(row, 'releaseJson'), null as unknown as Release)).filter(Boolean));
}

// ── HALL OF FAME DRAW → LIFECYCLE ENTRY (with the operational estimate) ──────

export interface DrawIdeaResult {
  idea: Idea;
  entered: EnterKingmakerLifecycleResult;
  announcementPlain: string;
}

/**
 * Kingmaker draws a public idea: the idea becomes a lifecycle request (risk-classed like any other), and the
 * estimate computed from the real build queue is recorded on the DRAWN transition for public telemetry. A RED
 * idea is drawn but parked — its public status is "Founder Review Pending" and it carries no estimate.
 */
export function drawIdeaIntoKingmakerLifecycle(input: {
  tenantId: string;
  idea: Idea;
  drawnBy: string;
  openDevDir?: string;
  complexity?: CapabilityComplexity;
  dependenciesRemaining?: number;
}): DrawIdeaResult {
  const tenantId = requireTenant(input.tenantId);
  const drawnBy = (input.drawnBy ?? '').trim();
  if (!drawnBy) throw new Error('FAIL_CLOSED: drawnBy is required.');
  const dir = input.openDevDir ?? openDevDataDir();
  const current = overlayIdeaTransitions([input.idea], readIdeaTransitions(dir))[0]!;
  if (!canEnterWeeklyIdeaPot(current)) throw new Error(`FAIL_CLOSED: idea ${current.ideaId} is ${current.status} and cannot be drawn.`);

  const entered = enterKingmakerLifecycle({
    tenantId,
    title: current.title,
    requestPlain: current.descriptionPlain ? `${current.title}\n${current.descriptionPlain}` : current.title,
    requesterUserId: `open-dev:${current.contributorId}`,
    contributorWatermark: current.contributorWatermark,
    ideaId: current.ideaId,
    complexity: input.complexity,
    dependenciesRemaining: input.dependenciesRemaining,
  });
  const drawn = markIdeaDrawn(current);
  recordIdeaTransition(drawn, {
    lifecycleId: entered.lifecycle.lifecycleId,
    estimate: entered.estimate,
    publicNotePlain: entered.riskClass === 'RED' ? FOUNDER_REVIEW_PENDING : undefined,
  }, dir);
  audit(tenantId, drawnBy, 'idea_drawn', entered.lifecycle.lifecycleId, { ideaId: current.ideaId, riskClass: entered.riskClass });
  return { idea: drawn, entered, announcementPlain: entered.riskClass === 'RED' ? `${drawAnnouncement(drawn)} Status: ${FOUNDER_REVIEW_PENDING}.` : drawAnnouncement(drawn) };
}

// ── PUBLIC TELEMETRY — computed from the governed audit, never a stored counter ──

export interface KingmakerLifecycleTelemetry {
  auditEventsCounted: number;
  enteredByClass: Record<KingmakerRiskClass, number>;
  releasedCount: number;
  lastReleasedAt?: string;
  founderReviewPendingCount: number;
  basisPlain: string;
}

export function kingmakerLifecycleTelemetry(tenantIdInput: string): KingmakerLifecycleTelemetry {
  const tenantId = requireTenant(tenantIdInput);
  const rows = getGovernanceStorage().read('kingmakerLifecycleTelemetry', (db) => db.prepare(`
    SELECT mutationType, entityId, timestamp, payloadJson FROM governed_mutation_events
    WHERE tenantId = ? AND mutationType LIKE 'kingmaker_lifecycle.%'
    ORDER BY sequence ASC
  `).all(tenantId) as Array<{ mutationType: string; entityId: string; timestamp: string; payloadJson: string }>);
  const enteredByClass: Record<KingmakerRiskClass, number> = { GREEN: 0, YELLOW: 0, RED: 0 };
  const redEntered = new Set<string>();
  const founderDecided = new Set<string>();
  let releasedCount = 0;
  let lastReleasedAt: string | undefined;
  for (const row of rows) {
    const payload = parseJson<Record<string, unknown>>(row.payloadJson, {});
    if (row.mutationType === 'kingmaker_lifecycle.entered') {
      const cls = payload.riskClass as KingmakerRiskClass;
      if (cls in enteredByClass) enteredByClass[cls] += 1;
      if (cls === 'RED') redEntered.add(row.entityId);
    } else if (row.mutationType === 'kingmaker_lifecycle.founder_approved_linked' || row.mutationType === 'kingmaker_lifecycle.founder_rejected_linked') {
      founderDecided.add(row.entityId);
    } else if (row.mutationType === 'kingmaker_lifecycle.released') {
      releasedCount += 1;
      const at = typeof payload.releasedAt === 'string' ? payload.releasedAt : row.timestamp;
      if (!lastReleasedAt || at > lastReleasedAt) lastReleasedAt = at;
    }
  }
  return {
    auditEventsCounted: rows.length,
    enteredByClass,
    releasedCount,
    lastReleasedAt,
    founderReviewPendingCount: [...redEntered].filter((id) => !founderDecided.has(id)).length,
    basisPlain: `computed from ${rows.length} governed audit event(s) for tenant ${tenantId}; never a stored counter`,
  };
}
