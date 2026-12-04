import { appendAuditEvent, getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';
import { publishSystemEvent } from './control-plane/event-bus.js';

// ── CLAIMABLE EVENT — the queue says when there is work; nothing polls for it ────────────────────
//
// Operator rule: surfaces react to EVENTS, never timers or polling. Whenever a program becomes QUEUED — a
// GREEN lifecycle entry or founder approval creating it, a YELLOW brief approval enqueuing it, or an operator
// moving it BLOCKED → QUEUED — one `build_program.claimable` event is published on the in-process control-plane
// event bus (control-plane/event-bus.ts, persisted as a meta system event). The Kingmaker build worker
// subscribes to it (kingmaker-build-worker.installKingmakerBuildWorkerAutorun) and runs ONE iteration per
// event. The queue itself never runs a build; it only announces that one may be claimable.
//
// An announcement is not an authorization. The build worker's routes (run-once, spec, runs) admit only a ROOT
// operator acting in their OWN tenant (a tenant named by header/body/query that is not the session's home tenant
// is refused ROOT_IN_TENANT_REQUIRED), so an operator unblock/requeue carries the mover's VERIFIED session binding
// (actorAuthority) and the worker autoruns it only under that same authority. The HTTP transition itself requires
// ROOT in their own tenant. Internal runtime transitions remain available to the worker; without verified ROOT
// authority their claimable events are declined, leaving the program for the tenant's ROOT run-once route.
export const BUILD_PROGRAM_CLAIMABLE_EVENT = 'build_program.claimable' as const;
export type BuildProgramClaimableCause = 'created' | 'unblocked' | 'requeued' | 'gate_satisfied';

/**
 * WHO moved a program into QUEUED, as the AUTHENTICATED SESSION established it — never a body field or a header.
 * The route that performs an operator transition resolves it from the session (approval-identity.
 * resolveApprovalTenant) and passes it through; it is carried on the claimable event so the build worker can
 * tell a ROOT operator acting in their own tenant (autorun) from any other authenticated caller (no autorun).
 * An operator unblock/requeue WITHOUT it — a runtime caller, or a route that did not resolve a session — is never
 * autorun: the program just waits QUEUED for the ROOT run-once route.
 */
export interface BuildProgramActorAuthority {
  /** The account role of the authenticated session (ROOT, OWNER, SUPPORT, …). */
  role: string;
  /** The tenant that authenticated account belongs to (its home tenant), not the tenant it named. */
  homeTenantId: string;
}

function emitBuildProgramClaimable(program: { tenantId: string; programId: string; source: string }, cause: BuildProgramClaimableCause, actorId: string, actorAuthority?: BuildProgramActorAuthority): void {
  // Announcing is best-effort: the queue row is the source of truth. If the event log is unavailable the program
  // stays QUEUED (the ROOT run-once route still drains it) and the lost announcement is itself audited, so a
  // missing autorun is visible rather than silent.
  const lost = (error: unknown): void => {
    try {
      appendAuditEvent({
        tenantId: program.tenantId, userId: actorId || 'build-queue', mutationType: 'build_program.claimable_event_failed', entityType: 'build_program',
        entityId: program.programId, operation: 'build_program.claimable_event_failed', payload: { cause, error: error instanceof Error ? error.message : String(error) },
      });
    } catch { /* the audit chain is unavailable too; nothing further can be recorded */ }
  };
  try {
    void publishSystemEvent({
      tenantId: program.tenantId,
      userId: actorId || 'build-queue',
      eventType: BUILD_PROGRAM_CLAIMABLE_EVENT,
      payload: {
        programId: program.programId, cause, source: program.source,
        // Server-built from the verified session binding (or null). The worker's autorun reads THIS, never the
        // event's userId, to decide whether an operator unblock may start a build.
        actorAuthority: actorAuthority
          ? { role: String(actorAuthority.role ?? '').trim(), homeTenantId: String(actorAuthority.homeTenantId ?? '').trim() }
          : null,
      },
      idempotencyKey: `${BUILD_PROGRAM_CLAIMABLE_EVENT}:${program.programId}:${generateId('bpe')}`,
    }).catch(lost);
  } catch (error) { lost(error); }
}

export type BuildProgramStatus = 'DRAFT' | 'QUEUED' | 'IN_PROGRESS' | 'READY_FOR_REVIEW' | 'BLOCKED' | 'COMPLETE';
export type BuildWorkstreamKind =
  | 'PRODUCT_BUILD'
  | 'PRICING_REVIEW'
  | 'PUBLIC_LISTING_DRAFT'
  | 'OUTREACH_DRAFT'
  | 'PREVIEW_PLAN'
  | 'TRIAL_PLAN'
  | 'CONVERSION_PLAN'
  | 'FEEDBACK_REVIEW'
  | 'RESEARCH'
  | 'PART_SOURCING_REVIEW'
  | 'CUSTOM';
export type BuildGateKind = 'NONE' | 'FOUNDER_REVIEW' | 'PURCHASE_REVIEW' | 'PUBLIC_RELEASE_REVIEW' | 'CUSTOMER_DATA_REVIEW' | 'PAYMENT_REVIEW';

export interface CreateBuildProgramInput {
  tenantId?: string;
  projectName: string;
  brief: string;
  targetAudience?: string;
  trialDays?: number;
  testPrice?: string;
  finalPrice?: string;
  source?: string;
  /**
   * Which workstream blueprint to lay down. PRODUCT_LAUNCH (default) is the original sell-a-product
   * program; CAPABILITY_BUILD is the Kingmaker lifecycle blueprint (build → validate → vault), whose
   * public release is gated later at the Vault, not here.
   */
  blueprint?: BuildProgramBlueprint;
  /**
   * Gates ALREADY satisfied by the governed decision that enqueued this program — e.g. a founder
   * approval (FOUNDER_REVIEW) recorded by kingmaker-queue-join. Only an enqueuing join passes this;
   * it never comes from a request body.
   */
  satisfiedGates?: BuildGateKind[];
}

export type BuildProgramBlueprint = 'PRODUCT_LAUNCH' | 'CAPABILITY_BUILD';

export interface BuildProgramRecord {
  programId: string;
  tenantId: string;
  projectName: string;
  brief: string;
  targetAudience: string;
  trialDays: number;
  testPrice: string;
  finalPrice: string;
  status: BuildProgramStatus;
  source: string;
  createdAt: string;
  updatedAt: string;
}

export interface BuildWorkstreamRecord {
  workstreamId: string;
  programId: string;
  tenantId: string;
  kind: BuildWorkstreamKind;
  title: string;
  summary: string;
  percentComplete: number;
  status: BuildProgramStatus;
  gateKind: BuildGateKind;
  gateSatisfied: number;
  readyForReview: number;
  createdAt: string;
  updatedAt: string;
}

export interface BuildProgramPlan {
  program: BuildProgramRecord;
  workstreams: BuildWorkstreamRecord[];
  responsePlain: string;
}

type SqlRow = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeTenantId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('FAIL_CLOSED: tenantId is required for build program queue operations.');
  return raw;
}

function text(row: SqlRow, key: string, fallback = ''): string {
  const value = row[key];
  return typeof value === 'string' ? value : fallback;
}

function numberValue(row: SqlRow, key: string, fallback = 0): number {
  const value = row[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function boundedPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function mapProgram(row: SqlRow): BuildProgramRecord {
  return {
    programId: text(row, 'programId'),
    tenantId: text(row, 'tenantId'),
    projectName: text(row, 'projectName'),
    brief: text(row, 'brief'),
    targetAudience: text(row, 'targetAudience'),
    trialDays: numberValue(row, 'trialDays'),
    testPrice: text(row, 'testPrice'),
    finalPrice: text(row, 'finalPrice'),
    status: text(row, 'status', 'DRAFT') as BuildProgramStatus,
    source: text(row, 'source'),
    createdAt: text(row, 'createdAt'),
    updatedAt: text(row, 'updatedAt'),
  };
}

function mapWorkstream(row: SqlRow): BuildWorkstreamRecord {
  return {
    workstreamId: text(row, 'workstreamId'),
    programId: text(row, 'programId'),
    tenantId: text(row, 'tenantId'),
    kind: text(row, 'kind', 'CUSTOM') as BuildWorkstreamKind,
    title: text(row, 'title'),
    summary: text(row, 'summary'),
    percentComplete: numberValue(row, 'percentComplete'),
    status: text(row, 'status', 'DRAFT') as BuildProgramStatus,
    gateKind: text(row, 'gateKind', 'NONE') as BuildGateKind,
    gateSatisfied: numberValue(row, 'gateSatisfied'),
    readyForReview: numberValue(row, 'readyForReview'),
    createdAt: text(row, 'createdAt'),
    updatedAt: text(row, 'updatedAt'),
  };
}

export function ensureBuildProgramQueueSchema(): void {
  getGovernanceStorage().write('ensureBuildProgramQueueSchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_build_programs (
        programId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        projectName TEXT NOT NULL,
        brief TEXT NOT NULL,
        targetAudience TEXT NOT NULL DEFAULT '',
        trialDays INTEGER NOT NULL DEFAULT 0,
        testPrice TEXT NOT NULL DEFAULT '',
        finalPrice TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT '',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_build_programs_tenant ON solomon_build_programs(tenantId, status, updatedAt DESC)');

    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_build_workstreams (
        workstreamId TEXT PRIMARY KEY,
        programId TEXT NOT NULL,
        tenantId TEXT NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        percentComplete INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        gateKind TEXT NOT NULL DEFAULT 'NONE',
        gateSatisfied INTEGER NOT NULL DEFAULT 1,
        readyForReview INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_build_workstreams_program ON solomon_build_workstreams(programId, status, updatedAt DESC)');
  });
}

function blueprint(input: CreateBuildProgramInput): Array<{ kind: BuildWorkstreamKind; title: string; summary: string; gateKind: BuildGateKind; percentComplete: number }> {
  if (input.blueprint === 'CAPABILITY_BUILD') {
    // The Kingmaker lifecycle blueprint: scope, build, prove, prepare the Vault packet. No outreach /
    // payment / public-listing workstreams — the public release gate lives at the Vault
    // (releaseVaultEntry, distinct approver), so it is not duplicated here as a dead gate.
    return [
      { kind: 'RESEARCH', title: `Scope ${input.projectName}`, summary: 'Confirm dependencies, reuse of registered capability, and the acceptance proof the build must pass.', gateKind: 'NONE', percentComplete: 0 },
      // A founder-authorised (RED → APPROVED) build carries its FOUNDER_REVIEW gate on the build
      // workstream, recorded as satisfied by the approval that enqueued it — the authority stays visible.
      { kind: 'PRODUCT_BUILD', title: `Build ${input.projectName}`, summary: 'Implement the capability against the governed spine interfaces. No self-modification of governance.', gateKind: (input.satisfiedGates ?? []).includes('FOUNDER_REVIEW') ? 'FOUNDER_REVIEW' : 'NONE', percentComplete: 0 },
      { kind: 'CUSTOM', title: `Validate ${input.projectName}`, summary: 'Run the acceptance proof and record a validation receipt. COMPLETE is refused without a passing receipt.', gateKind: 'NONE', percentComplete: 0 },
      { kind: 'FEEDBACK_REVIEW', title: `Prepare Vault packet for ${input.projectName}`, summary: 'Prepare the Vault promotion packet: watermarks, contributor credit, no customer data, no price change.', gateKind: 'NONE', percentComplete: 0 },
    ];
  }
  const hasPricing = Boolean(input.testPrice?.trim() || input.finalPrice?.trim());
  return [
    { kind: 'PRODUCT_BUILD', title: `Build ${input.projectName}`, summary: 'Prepare product architecture, feature scope, proof path, and implementation plan.', gateKind: 'FOUNDER_REVIEW', percentComplete: 0 },
    { kind: 'PRICING_REVIEW', title: `Price ${input.projectName}`, summary: `Prepare pricing review using test price ${input.testPrice ?? 'TBD'}, final price ${input.finalPrice ?? 'TBD'}, and trial duration ${input.trialDays ?? 0} days.`, gateKind: 'FOUNDER_REVIEW', percentComplete: hasPricing ? 50 : 0 },
    { kind: 'PUBLIC_LISTING_DRAFT', title: `Draft public listing for ${input.projectName}`, summary: 'Prepare site copy, offer framing, preview call-to-action, and review packet. No publish action is executed here.', gateKind: 'PUBLIC_RELEASE_REVIEW', percentComplete: 0 },
    { kind: 'OUTREACH_DRAFT', title: `Draft opted-in outreach for ${input.projectName}`, summary: 'Prepare outreach copy and segmentation review packet. No send action is executed here.', gateKind: 'CUSTOMER_DATA_REVIEW', percentComplete: 0 },
    { kind: 'PREVIEW_PLAN', title: `Prepare preview plan for ${input.projectName}`, summary: 'Prepare preview access rules, eligibility, audit requirements, and review packet.', gateKind: 'CUSTOMER_DATA_REVIEW', percentComplete: 0 },
    { kind: 'TRIAL_PLAN', title: `Prepare trial plan for ${input.projectName}`, summary: 'Prepare trial period workflow, engagement tracking, support plan, and review checkpoints.', gateKind: 'NONE', percentComplete: 0 },
    { kind: 'CONVERSION_PLAN', title: `Prepare retention conversion plan for ${input.projectName}`, summary: 'Prepare paid conversion workflow and payment review packet. No charge action is executed here.', gateKind: 'PAYMENT_REVIEW', percentComplete: 0 },
    { kind: 'FEEDBACK_REVIEW', title: `Prepare feedback loop for ${input.projectName}`, summary: 'Prepare preview/trial feedback collection and product update queue rules.', gateKind: 'NONE', percentComplete: 0 },
  ];
}

export function createBuildProgram(input: CreateBuildProgramInput): BuildProgramPlan {
  ensureBuildProgramQueueSchema();
  const timestamp = nowIso();
  const tenantId = normalizeTenantId(input.tenantId);
  const projectName = input.projectName.trim();
  const brief = input.brief.trim();
  if (!projectName) throw new Error('FAIL_CLOSED: Project name is required.');
  if (!brief) throw new Error('FAIL_CLOSED: Build brief is required.');

  const program: BuildProgramRecord = {
    programId: generateId('bpg'),
    tenantId,
    projectName,
    brief,
    targetAudience: input.targetAudience ?? 'review-defined audience',
    trialDays: input.trialDays ?? 0,
    testPrice: input.testPrice ?? '',
    finalPrice: input.finalPrice ?? '',
    status: 'QUEUED',
    source: input.source ?? 'voice_or_text_command',
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  getGovernanceStorage().write('createBuildProgram', (db) => {
    db.prepare(`
      INSERT INTO solomon_build_programs
        (programId, tenantId, projectName, brief, targetAudience, trialDays, testPrice, finalPrice, status, source, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(program.programId, program.tenantId, program.projectName, program.brief, program.targetAudience, program.trialDays, program.testPrice, program.finalPrice, program.status, program.source, program.createdAt, program.updatedAt);
  });

  const workstreams: BuildWorkstreamRecord[] = [];
  for (const item of blueprint(input)) {
    const workstream: BuildWorkstreamRecord = {
      workstreamId: generateId('bws'),
      programId: program.programId,
      tenantId,
      kind: item.kind,
      title: item.title,
      summary: item.summary,
      percentComplete: boundedPercent(item.percentComplete),
      status: item.percentComplete > 0 ? 'IN_PROGRESS' : 'QUEUED',
      gateKind: item.gateKind,
      gateSatisfied: item.gateKind === 'NONE' || (input.satisfiedGates ?? []).includes(item.gateKind) ? 1 : 0,
      readyForReview: item.percentComplete >= 100 ? 1 : 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    workstreams.push(workstream);
    getGovernanceStorage().write('createBuildWorkstream', (db) => {
      db.prepare(`
        INSERT INTO solomon_build_workstreams
          (workstreamId, programId, tenantId, kind, title, summary, percentComplete, status, gateKind, gateSatisfied, readyForReview, createdAt, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(workstream.workstreamId, workstream.programId, workstream.tenantId, workstream.kind, workstream.title, workstream.summary, workstream.percentComplete, workstream.status, workstream.gateKind, workstream.gateSatisfied, workstream.readyForReview, workstream.createdAt, workstream.updatedAt);
    });
  }
  // Announced only after every workstream (and its gates) is written, so a subscriber sees the whole program.
  emitBuildProgramClaimable(program, 'created', program.source);

  return {
    program,
    workstreams,
    responsePlain: [
      `Build program queued: ${program.projectName}`,
      `Workstreams: ${workstreams.length}`,
      `Gated review packets: ${workstreams.filter((workstream) => workstream.gateKind !== 'NONE').length}`,
      'No public release, outreach, customer-data, purchase, or payment action is executed by this queue.',
    ].join('\n'),
  };
}

export function listBuildPrograms(tenantIdInput?: string): BuildProgramRecord[] {
  ensureBuildProgramQueueSchema();
  const tenantId = normalizeTenantId(tenantIdInput);
  return getGovernanceStorage().read('listBuildPrograms', (db) => (db.prepare(`
    SELECT * FROM solomon_build_programs
    WHERE tenantId = ?
    ORDER BY updatedAt DESC
    LIMIT 100
  `).all(tenantId) as SqlRow[]).map(mapProgram));
}

export function listBuildWorkstreams(programId: string): BuildWorkstreamRecord[] {
  ensureBuildProgramQueueSchema();
  return getGovernanceStorage().read('listBuildWorkstreams', (db) => (db.prepare(`
    SELECT * FROM solomon_build_workstreams
    WHERE programId = ?
    ORDER BY createdAt ASC
  `).all(programId) as SqlRow[]).map(mapWorkstream));
}

export function getBuildProgram(input: { tenantId: string; programId: string }): BuildProgramRecord | undefined {
  ensureBuildProgramQueueSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  const row = getGovernanceStorage().read('getBuildProgram', (db) => db.prepare(`
    SELECT * FROM solomon_build_programs WHERE tenantId = ? AND programId = ?
  `).get(tenantId, input.programId) as SqlRow | undefined);
  return row ? mapProgram(row) : undefined;
}

// ── BUILD PROGRAM TRANSITIONS — the queue finally moves ──────────────────────
//
// A program used to be written QUEUED and then sit there forever: statuses existed, nothing moved
// them, and nothing consumed the queue. This is the governed state machine:
//
//   DRAFT → QUEUED → IN_PROGRESS → READY_FOR_REVIEW → COMPLETE
//   READY_FOR_REVIEW → IN_PROGRESS (rework);  any non-terminal → BLOCKED;  BLOCKED → QUEUED (unblock)
//
// Gate checks:
//   * → IN_PROGRESS requires every FOUNDER_REVIEW gate on the program to be satisfied. A program that
//     needs founder authority cannot be started by a worker claiming it.
//   * → COMPLETE requires EVERY gate satisfied AND a validation receipt for THIS program whose proofs
//     all passed (at least one proof, each with evidence). No receipt, or a receipt with a failure, is a
//     refusal — never a fake PASS.
//   * COMPLETE is terminal. Anything not in the table is an ILLEGAL_TRANSITION refusal.
// Every outcome — permitted or refused — is appended to the governed audit chain.

export type BuildProgramTransitionRefusal =
  | 'PROGRAM_NOT_FOUND'
  | 'ACTOR_REQUIRED'
  | 'ILLEGAL_TRANSITION'
  | 'GATE_UNSATISFIED'
  | 'VALIDATION_RECEIPT_REQUIRED'
  | 'VALIDATION_FAILED'
  /** Another actor moved the program between this transition's read and its write (compare-and-swap lost). */
  | 'CONCURRENT_TRANSITION';

const LEGAL_BUILD_TRANSITIONS: Record<BuildProgramStatus, BuildProgramStatus[]> = {
  DRAFT: ['QUEUED', 'BLOCKED'],
  QUEUED: ['IN_PROGRESS', 'BLOCKED'],
  IN_PROGRESS: ['READY_FOR_REVIEW', 'BLOCKED'],
  READY_FOR_REVIEW: ['COMPLETE', 'IN_PROGRESS', 'BLOCKED'],
  BLOCKED: ['QUEUED'],
  COMPLETE: [],
};

export function isLegalBuildProgramTransition(from: BuildProgramStatus, to: BuildProgramStatus): boolean {
  return (LEGAL_BUILD_TRANSITIONS[from] ?? []).includes(to);
}

export interface BuildValidationProof {
  /** The proof that ran, e.g. "tests/my-capability/run.ts". */
  name: string;
  passed: boolean;
  /** What was observed — a pass count, an exit code, an artifact hash. A proof with no evidence is a claim, not a pass. */
  evidence: string;
}

export interface BuildValidationReceipt {
  receiptId: string;
  programId: string;
  tenantId: string;
  validatorId: string;
  proofs: BuildValidationProof[];
  allPassed: boolean;
  createdAt: string;
}

function ensureValidationReceiptSchema(): void {
  ensureBuildProgramQueueSchema();
  getGovernanceStorage().write('ensureBuildValidationReceiptSchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_build_validation_receipts (
        receiptId TEXT PRIMARY KEY,
        programId TEXT NOT NULL,
        tenantId TEXT NOT NULL,
        validatorId TEXT NOT NULL,
        proofsJson TEXT NOT NULL,
        allPassed INTEGER NOT NULL,
        createdAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_build_validation_program ON solomon_build_validation_receipts(tenantId, programId, createdAt DESC)');
  });
}

function mapReceipt(row: SqlRow): BuildValidationReceipt {
  let proofs: BuildValidationProof[] = [];
  try { proofs = JSON.parse(text(row, 'proofsJson', '[]')) as BuildValidationProof[]; } catch { proofs = []; }
  return {
    receiptId: text(row, 'receiptId'),
    programId: text(row, 'programId'),
    tenantId: text(row, 'tenantId'),
    validatorId: text(row, 'validatorId'),
    proofs,
    allPassed: numberValue(row, 'allPassed') === 1,
    createdAt: text(row, 'createdAt'),
  };
}

/**
 * Record the VALIDATION stage's evidence for a build program. The receipt is stored exactly as reported —
 * a failed proof is recorded as failed (allPassed=false) so the refusal to COMPLETE is itself evidenced.
 * allPassed is DERIVED from the proofs here; a caller cannot assert it.
 */
export function recordBuildValidationReceipt(input: {
  tenantId: string;
  programId: string;
  validatorId: string;
  proofs: BuildValidationProof[];
}): BuildValidationReceipt {
  ensureValidationReceiptSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  const validatorId = (input.validatorId ?? '').trim();
  if (!validatorId) throw new Error('FAIL_CLOSED: validatorId is required to record a validation receipt.');
  const program = getBuildProgram({ tenantId, programId: input.programId });
  if (!program) throw new Error(`FAIL_CLOSED: build program "${input.programId}" not found for tenant "${tenantId}".`);
  // A proof with no name or no evidence cannot count as a pass.
  const proofs: BuildValidationProof[] = (input.proofs ?? []).map((proof) => {
    const name = String(proof?.name ?? '').trim();
    const evidence = String(proof?.evidence ?? '').trim();
    return { name, evidence, passed: proof?.passed === true && Boolean(name) && Boolean(evidence) };
  });
  const receipt: BuildValidationReceipt = {
    receiptId: generateId('bvr'),
    programId: program.programId,
    tenantId,
    validatorId,
    proofs,
    allPassed: proofs.length > 0 && proofs.every((proof) => proof.passed),
    createdAt: nowIso(),
  };
  getGovernanceStorage().write('recordBuildValidationReceipt', (db) => {
    db.prepare(`
      INSERT INTO solomon_build_validation_receipts (receiptId, programId, tenantId, validatorId, proofsJson, allPassed, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(receipt.receiptId, receipt.programId, receipt.tenantId, receipt.validatorId, JSON.stringify(receipt.proofs), receipt.allPassed ? 1 : 0, receipt.createdAt);
  });
  appendAuditEvent({
    tenantId,
    userId: validatorId,
    mutationType: 'build_program.validation_recorded',
    entityType: 'build_program',
    entityId: program.programId,
    operation: 'build_program.validation_recorded',
    payload: {
      receiptId: receipt.receiptId,
      allPassed: receipt.allPassed,
      proofCount: receipt.proofs.length,
      failed: receipt.proofs.filter((proof) => !proof.passed).map((proof) => proof.name),
    },
  });
  return receipt;
}

export function getBuildValidationReceipt(input: { tenantId: string; receiptId: string }): BuildValidationReceipt | undefined {
  ensureValidationReceiptSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  const row = getGovernanceStorage().read('getBuildValidationReceipt', (db) => db.prepare(`
    SELECT * FROM solomon_build_validation_receipts WHERE tenantId = ? AND receiptId = ?
  `).get(tenantId, input.receiptId) as SqlRow | undefined);
  return row ? mapReceipt(row) : undefined;
}

/** Mark every workstream of a given gate kind satisfied — for use by a governed approval join only. Audited. */
export function satisfyBuildProgramGate(input: { tenantId: string; programId: string; gateKind: BuildGateKind; actorId: string; reason: string }): number {
  ensureBuildProgramQueueSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  const actorId = (input.actorId ?? '').trim();
  if (!actorId) throw new Error('FAIL_CLOSED: actorId is required to satisfy a build gate.');
  const timestamp = nowIso();
  const changed = getGovernanceStorage().write('satisfyBuildProgramGate', (db) => Number(db.prepare(`
    UPDATE solomon_build_workstreams SET gateSatisfied = 1, updatedAt = ?
    WHERE tenantId = ? AND programId = ? AND gateKind = ? AND gateSatisfied = 0
  `).run(timestamp, tenantId, input.programId, input.gateKind).changes ?? 0));
  appendAuditEvent({
    tenantId,
    userId: actorId,
    mutationType: 'build_program.gate_satisfied',
    entityType: 'build_program',
    entityId: input.programId,
    operation: 'build_program.gate_satisfied',
    payload: { gateKind: input.gateKind, workstreams: changed, reason: input.reason },
  });
  if (changed > 0) {
    const program = getBuildProgram({ tenantId, programId: input.programId });
    if (program?.status === 'QUEUED') emitBuildProgramClaimable(program, 'gate_satisfied', actorId);
  }
  return changed;
}

export interface BuildProgramTransitionInput {
  tenantId: string;
  programId: string;
  toStatus: BuildProgramStatus;
  /** The worker / operator identity moving the program. Required — an anonymous transition is refused. */
  actorId: string;
  reason?: string;
  /** Required for → COMPLETE: a receipt from recordBuildValidationReceipt for THIS program. */
  validationReceiptId?: string;
  /**
   * → QUEUED only: do not announce the program as claimable. The build worker's own memory-pressure requeue
   * sets this, so a deferral is not retried in a hot loop by the event it would otherwise emit.
   */
  suppressClaimableEvent?: boolean;
  /**
   * → QUEUED only: the authenticated session binding of actorId (role + home tenant), resolved by the ROUTE from
   * the session. Carried on the claimable event; the build worker autoruns an operator unblock/requeue ONLY when
   * it names a ROOT operator whose home tenant is the program's tenant. Absent → the program is queued but never
   * autorun (the ROOT run-once route drains it).
   */
  actorAuthority?: BuildProgramActorAuthority;
}

export type BuildProgramTransitionResult =
  | { ok: true; program: BuildProgramRecord; fromStatus: BuildProgramStatus; auditEventId: string; validationReceipt?: BuildValidationReceipt }
  | { ok: false; refusalCode: BuildProgramTransitionRefusal; reason: string; auditEventId: string };

export function transitionBuildProgram(input: BuildProgramTransitionInput): BuildProgramTransitionResult {
  ensureValidationReceiptSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  const programId = (input.programId ?? '').trim();
  const actorId = (input.actorId ?? '').trim();

  const refuse = (refusalCode: BuildProgramTransitionRefusal, reason: string, extra: Record<string, unknown> = {}): BuildProgramTransitionResult => {
    const proof = appendAuditEvent({
      tenantId,
      userId: actorId || 'unidentified',
      mutationType: 'build_program.transition_refused',
      entityType: 'build_program',
      entityId: programId || 'unknown',
      operation: 'build_program.transition_refused',
      payload: { toStatus: input.toStatus, refusalCode, reason, ...extra },
    });
    return { ok: false, refusalCode, reason, auditEventId: proof.eventId };
  };

  if (!actorId) return refuse('ACTOR_REQUIRED', 'A build-program transition requires an identified actor.');
  const program = programId ? getBuildProgram({ tenantId, programId }) : undefined;
  if (!program) return refuse('PROGRAM_NOT_FOUND', `Build program "${programId}" was not found for tenant "${tenantId}".`);
  const from = program.status;
  const to = input.toStatus;
  if (!isLegalBuildProgramTransition(from, to)) {
    return refuse('ILLEGAL_TRANSITION', `A build program cannot move from ${from} to ${to}.`, { fromStatus: from });
  }

  const workstreams = listBuildWorkstreams(program.programId);
  if (to === 'IN_PROGRESS') {
    const founderGates = workstreams.filter((ws) => ws.gateKind === 'FOUNDER_REVIEW' && ws.gateSatisfied !== 1);
    if (founderGates.length > 0) {
      return refuse('GATE_UNSATISFIED', `${founderGates.length} FOUNDER_REVIEW gate(s) unsatisfied — Founder Review Pending; this program cannot be started.`, { fromStatus: from, unsatisfied: founderGates.map((ws) => ws.kind) });
    }
  }

  let validationReceipt: BuildValidationReceipt | undefined;
  if (to === 'COMPLETE') {
    const open = workstreams.filter((ws) => ws.gateKind !== 'NONE' && ws.gateSatisfied !== 1);
    if (open.length > 0) {
      return refuse('GATE_UNSATISFIED', `${open.length} gated workstream(s) unsatisfied: ${[...new Set(open.map((ws) => ws.gateKind))].join(', ')}.`, { fromStatus: from, unsatisfied: open.map((ws) => ws.kind) });
    }
    const receiptId = (input.validationReceiptId ?? '').trim();
    validationReceipt = receiptId ? getBuildValidationReceipt({ tenantId, receiptId }) : undefined;
    if (!validationReceipt || validationReceipt.programId !== program.programId) {
      return refuse('VALIDATION_RECEIPT_REQUIRED', 'COMPLETE requires a validation receipt recorded for this program. No receipt, no completion.', { fromStatus: from, validationReceiptId: receiptId || null });
    }
    if (!validationReceipt.allPassed) {
      return refuse('VALIDATION_FAILED', `Validation receipt ${validationReceipt.receiptId} did not pass (${validationReceipt.proofs.filter((p) => !p.passed).map((p) => p.name || '(unnamed)').join(', ') || 'no proofs recorded'}). A failed proof is never reported as complete.`, { fromStatus: from, validationReceiptId: validationReceipt.receiptId });
    }
  }

  const timestamp = nowIso();
  // Compare-and-swap on the status that was READ: two workers racing to claim the same QUEUED program (or any
  // two actors moving it at once, even from separate processes on the same WAL database) cannot both win — the
  // loser's UPDATE matches no row and is refused, audited, as CONCURRENT_TRANSITION.
  const swapped = getGovernanceStorage().write('transitionBuildProgram', (db) => {
    const changed = Number(db.prepare('UPDATE solomon_build_programs SET status = ?, updatedAt = ? WHERE tenantId = ? AND programId = ? AND status = ?')
      .run(to, timestamp, tenantId, program.programId, from).changes ?? 0);
    if (changed === 0) return false;
    if (to === 'COMPLETE') {
      db.prepare('UPDATE solomon_build_workstreams SET status = ?, percentComplete = 100, readyForReview = 1, updatedAt = ? WHERE programId = ?')
        .run('COMPLETE', timestamp, program.programId);
    } else {
      db.prepare('UPDATE solomon_build_workstreams SET status = ?, readyForReview = ?, updatedAt = ? WHERE programId = ? AND status != ?')
        .run(to, to === 'READY_FOR_REVIEW' ? 1 : 0, timestamp, program.programId, 'COMPLETE');
    }
    return true;
  });
  if (!swapped) {
    return refuse('CONCURRENT_TRANSITION', `Build program "${program.programId}" is no longer ${from}; another actor moved it first.`, { fromStatus: from });
  }
  const proof = appendAuditEvent({
    tenantId,
    userId: actorId,
    mutationType: 'build_program.transitioned',
    entityType: 'build_program',
    entityId: program.programId,
    operation: 'build_program.transitioned',
    payload: {
      fromStatus: from,
      toStatus: to,
      reason: input.reason ?? null,
      validationReceiptId: validationReceipt?.receiptId ?? null,
      source: program.source,
    },
  });
  if (to === 'QUEUED' && input.suppressClaimableEvent !== true) {
    emitBuildProgramClaimable(program, from === 'BLOCKED' ? 'unblocked' : 'requeued', actorId, input.actorAuthority);
  }
  return {
    ok: true,
    program: { ...program, status: to, updatedAt: timestamp },
    fromStatus: from,
    auditEventId: proof.eventId,
    validationReceipt,
  };
}

/** Every QUEUED program in the tenant, oldest first — the order the ROOT run-once route drains (no LIMIT). */
export function listQueuedBuildPrograms(tenantIdInput: string): BuildProgramRecord[] {
  ensureBuildProgramQueueSchema();
  const tenantId = normalizeTenantId(tenantIdInput);
  return getGovernanceStorage().read('listQueuedBuildPrograms', (db) => (db.prepare(`
    SELECT * FROM solomon_build_programs WHERE tenantId = ? AND status = 'QUEUED' ORDER BY createdAt ASC, programId ASC
  `).all(tenantId) as SqlRow[]).map(mapProgram));
}

/**
 * The queue CONSUMER. A worker claims the oldest QUEUED program for a tenant and moves it to IN_PROGRESS
 * through the governed transition. Programs still behind an unsatisfied founder gate are skipped, not
 * started. Returns null when nothing claimable is queued. A parked RED item never appears here — it is
 * never written to this queue — so the non-red queue keeps moving while RED waits at the Founder Table.
 */
export function claimNextQueuedBuildProgram(input: {
  tenantId: string;
  workerId: string;
  /** Extra eligibility (e.g. the build worker never claims a founder-gated / RED program). Skipped candidates stay QUEUED. */
  eligible?: (program: BuildProgramRecord, workstreams: BuildWorkstreamRecord[]) => boolean;
}): { program: BuildProgramRecord; auditEventId: string } | null {
  const tenantId = normalizeTenantId(input.tenantId);
  const queued = listQueuedBuildPrograms(tenantId);
  for (const candidate of queued) {
    const workstreams = listBuildWorkstreams(candidate.programId);
    if (workstreams.some((ws) => ws.gateKind === 'FOUNDER_REVIEW' && ws.gateSatisfied !== 1)) continue;
    if (input.eligible && !input.eligible(candidate, workstreams)) continue;
    const result = transitionBuildProgram({ tenantId, programId: candidate.programId, toStatus: 'IN_PROGRESS', actorId: input.workerId, reason: 'claimed from build queue' });
    if (result.ok) return { program: result.program, auditEventId: result.auditEventId };
  }
  return null;
}
