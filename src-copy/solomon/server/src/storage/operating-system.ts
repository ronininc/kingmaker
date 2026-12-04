import { getGovernanceStorage } from './db.js';
import { generateId } from '../utils/ids.js';

export type OperatingSurface = 'SOLOMON_CUSTOMER' | 'KINGMAKER_INTERNAL';
export type OperatingStatus = 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'ARCHIVED' | 'BLOCKED';
export type TaskPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type FounderReviewStatus = 'PARKED' | 'QUEUED' | 'AUTO_APPROVED_BUILD' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED' | 'CLOSED';

type SqlRow = Record<string, unknown>;

export interface OperatingProject {
  projectId: string;
  tenantId: string;
  surface: OperatingSurface;
  title: string;
  summary: string;
  status: OperatingStatus;
  healthScore: number;
  createdAt: string;
  updatedAt: string;
}

export interface OperatingObjective {
  objectiveId: string;
  projectId: string;
  tenantId: string;
  title: string;
  currentState: string;
  targetState: string;
  status: OperatingStatus;
  progressPercent: number;
  confidence: number;
  expansionOptionsJson: string;
  createdAt: string;
  updatedAt: string;
}

export interface OperatingTask {
  taskId: string;
  projectId: string;
  objectiveId: string | null;
  tenantId: string;
  title: string;
  summary: string;
  priority: TaskPriority;
  status: OperatingStatus;
  expectedImpact: string;
  requiresApproval: number;
  createdAt: string;
  updatedAt: string;
}

export interface FounderReviewItem {
  reviewId: string;
  tenantId: string;
  requesterUserId: string;
  requestClass: string;
  requestPlain: string;
  customerFacingPlain: string;
  kingmakerFacingPlain: string;
  status: FounderReviewStatus;
  createdAt: string;
  updatedAt: string;
}

export interface OperatingState {
  tenantId: string;
  projects: OperatingProject[];
  objectives: OperatingObjective[];
  tasks: OperatingTask[];
  founderReviews: FounderReviewItem[];
}

function nowIso(): string {
  return new Date().toISOString();
}

function boundedPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function normalizeTenantId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('FAIL_CLOSED: tenantId is required for operating system storage operations.');
  return raw;
}

function normalizeSurface(value: unknown): OperatingSurface {
  return value === 'KINGMAKER_INTERNAL' ? 'KINGMAKER_INTERNAL' : 'SOLOMON_CUSTOMER';
}

function normalizePriority(value: unknown): TaskPriority {
  if (value === 'CRITICAL' || value === 'HIGH' || value === 'MEDIUM' || value === 'LOW') return value;
  return 'MEDIUM';
}

function normalizeStatus(value: unknown): OperatingStatus {
  if (value === 'ACTIVE' || value === 'PAUSED' || value === 'COMPLETED' || value === 'ARCHIVED' || value === 'BLOCKED') return value;
  return 'ACTIVE';
}

function normalizeFounderReviewStatus(value: unknown): FounderReviewStatus {
  if (
    value === 'PARKED' ||
    value === 'QUEUED' ||
    value === 'AUTO_APPROVED_BUILD' ||
    value === 'UNDER_REVIEW' ||
    value === 'APPROVED' ||
    value === 'REJECTED' ||
    value === 'CLOSED'
  ) return value;
  return 'PARKED';
}

function text(row: SqlRow, key: string, fallback = ''): string {
  const value = row[key];
  return typeof value === 'string' ? value : fallback;
}

function numberValue(row: SqlRow, key: string, fallback = 0): number {
  const value = row[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nullableText(row: SqlRow, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' && value.trim() ? value : null;
}

function mapProject(row: SqlRow): OperatingProject {
  return {
    projectId: text(row, 'projectId'),
    tenantId: text(row, 'tenantId'),
    surface: normalizeSurface(row.surface),
    title: text(row, 'title'),
    summary: text(row, 'summary'),
    status: normalizeStatus(row.status),
    healthScore: boundedPercent(numberValue(row, 'healthScore')),
    createdAt: text(row, 'createdAt'),
    updatedAt: text(row, 'updatedAt'),
  };
}

function mapObjective(row: SqlRow): OperatingObjective {
  return {
    objectiveId: text(row, 'objectiveId'),
    projectId: text(row, 'projectId'),
    tenantId: text(row, 'tenantId'),
    title: text(row, 'title'),
    currentState: text(row, 'currentState'),
    targetState: text(row, 'targetState'),
    status: normalizeStatus(row.status),
    progressPercent: boundedPercent(numberValue(row, 'progressPercent')),
    confidence: boundedPercent(numberValue(row, 'confidence')),
    expansionOptionsJson: text(row, 'expansionOptionsJson', '[]'),
    createdAt: text(row, 'createdAt'),
    updatedAt: text(row, 'updatedAt'),
  };
}

function mapTask(row: SqlRow): OperatingTask {
  return {
    taskId: text(row, 'taskId'),
    projectId: text(row, 'projectId'),
    objectiveId: nullableText(row, 'objectiveId'),
    tenantId: text(row, 'tenantId'),
    title: text(row, 'title'),
    summary: text(row, 'summary'),
    priority: normalizePriority(row.priority),
    status: normalizeStatus(row.status),
    expectedImpact: text(row, 'expectedImpact'),
    requiresApproval: numberValue(row, 'requiresApproval'),
    createdAt: text(row, 'createdAt'),
    updatedAt: text(row, 'updatedAt'),
  };
}

function mapFounderReview(row: SqlRow): FounderReviewItem {
  return {
    reviewId: text(row, 'reviewId'),
    tenantId: text(row, 'tenantId'),
    requesterUserId: text(row, 'requesterUserId'),
    requestClass: text(row, 'requestClass'),
    requestPlain: text(row, 'requestPlain'),
    customerFacingPlain: text(row, 'customerFacingPlain'),
    kingmakerFacingPlain: text(row, 'kingmakerFacingPlain'),
    status: normalizeFounderReviewStatus(row.status),
    createdAt: text(row, 'createdAt'),
    updatedAt: text(row, 'updatedAt'),
  };
}

export function ensureOperatingSystemSchema(): void {
  getGovernanceStorage().write('ensureOperatingSystemSchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_operating_projects (
        projectId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        surface TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        status TEXT NOT NULL,
        healthScore INTEGER NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_operating_projects_tenant ON solomon_operating_projects(tenantId, updatedAt DESC)');

    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_operating_objectives (
        objectiveId TEXT PRIMARY KEY,
        projectId TEXT NOT NULL,
        tenantId TEXT NOT NULL,
        title TEXT NOT NULL,
        currentState TEXT NOT NULL,
        targetState TEXT NOT NULL,
        status TEXT NOT NULL,
        progressPercent INTEGER NOT NULL,
        confidence INTEGER NOT NULL,
        expansionOptionsJson TEXT NOT NULL DEFAULT '[]',
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_operating_objectives_project ON solomon_operating_objectives(projectId, updatedAt DESC)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_operating_objectives_tenant ON solomon_operating_objectives(tenantId, status, updatedAt DESC)');

    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_operating_tasks (
        taskId TEXT PRIMARY KEY,
        projectId TEXT NOT NULL,
        objectiveId TEXT,
        tenantId TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        priority TEXT NOT NULL,
        status TEXT NOT NULL,
        expectedImpact TEXT NOT NULL,
        requiresApproval INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_operating_tasks_tenant ON solomon_operating_tasks(tenantId, status, priority, updatedAt DESC)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_operating_tasks_project ON solomon_operating_tasks(projectId, updatedAt DESC)');

    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_founder_review_items (
        reviewId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        requesterUserId TEXT NOT NULL,
        requestClass TEXT NOT NULL,
        requestPlain TEXT NOT NULL,
        customerFacingPlain TEXT NOT NULL,
        kingmakerFacingPlain TEXT NOT NULL,
        status TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_founder_review_items_tenant ON solomon_founder_review_items(tenantId, status, updatedAt DESC)');
  });
}

export function createOperatingProject(input: {
  tenantId?: string;
  surface?: OperatingSurface;
  title: string;
  summary?: string;
  healthScore?: number;
}): OperatingProject {
  ensureOperatingSystemSchema();
  const timestamp = nowIso();
  const project: OperatingProject = {
    projectId: generateId('prj'),
    tenantId: normalizeTenantId(input.tenantId),
    surface: normalizeSurface(input.surface),
    title: input.title.trim(),
    summary: (input.summary ?? '').trim() || 'Governed Solomon operating project.',
    status: 'ACTIVE',
    healthScore: boundedPercent(input.healthScore ?? 75),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  if (!project.title) throw new Error('FAIL_CLOSED: Project title is required.');

  getGovernanceStorage().transaction('createOperatingProject', (db) => {
    db.prepare(`
      INSERT INTO solomon_operating_projects
        (projectId, tenantId, surface, title, summary, status, healthScore, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(project.projectId, project.tenantId, project.surface, project.title, project.summary, project.status, project.healthScore, project.createdAt, project.updatedAt);
  });
  return project;
}

export function createOperatingObjective(input: {
  tenantId?: string;
  projectId: string;
  title: string;
  currentState?: string;
  targetState?: string;
  confidence?: number;
  expansionOptions?: string[];
}): OperatingObjective {
  ensureOperatingSystemSchema();
  const timestamp = nowIso();
  const objective: OperatingObjective = {
    objectiveId: generateId('obj'),
    projectId: input.projectId,
    tenantId: normalizeTenantId(input.tenantId),
    title: input.title.trim(),
    currentState: (input.currentState ?? 'Not yet measured.').trim(),
    targetState: (input.targetState ?? 'A measurable improved state.').trim(),
    status: 'ACTIVE',
    progressPercent: 0,
    confidence: boundedPercent(input.confidence ?? 65),
    expansionOptionsJson: JSON.stringify(input.expansionOptions ?? []),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  if (!objective.projectId.trim()) throw new Error('FAIL_CLOSED: Objective project ID is required.');
  if (!objective.title) throw new Error('FAIL_CLOSED: Objective title is required.');

  getGovernanceStorage().transaction('createOperatingObjective', (db) => {
    db.prepare(`
      INSERT INTO solomon_operating_objectives
        (objectiveId, projectId, tenantId, title, currentState, targetState, status, progressPercent, confidence, expansionOptionsJson, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      objective.objectiveId,
      objective.projectId,
      objective.tenantId,
      objective.title,
      objective.currentState,
      objective.targetState,
      objective.status,
      objective.progressPercent,
      objective.confidence,
      objective.expansionOptionsJson,
      objective.createdAt,
      objective.updatedAt,
    );
  });
  return objective;
}

export function createOperatingTask(input: {
  tenantId?: string;
  projectId: string;
  objectiveId?: string | null;
  title: string;
  summary?: string;
  priority?: TaskPriority;
  expectedImpact?: string;
  requiresApproval?: boolean;
}): OperatingTask {
  ensureOperatingSystemSchema();
  const timestamp = nowIso();
  const task: OperatingTask = {
    taskId: generateId('tsk'),
    projectId: input.projectId,
    objectiveId: input.objectiveId ?? null,
    tenantId: normalizeTenantId(input.tenantId),
    title: input.title.trim(),
    summary: (input.summary ?? '').trim() || 'Governed operating task.',
    priority: normalizePriority(input.priority),
    status: 'ACTIVE',
    expectedImpact: (input.expectedImpact ?? 'Improves current objective movement.').trim(),
    requiresApproval: input.requiresApproval ? 1 : 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  if (!task.projectId.trim()) throw new Error('FAIL_CLOSED: Task project ID is required.');
  if (!task.title) throw new Error('FAIL_CLOSED: Task title is required.');

  getGovernanceStorage().transaction('createOperatingTask', (db) => {
    db.prepare(`
      INSERT INTO solomon_operating_tasks
        (taskId, projectId, objectiveId, tenantId, title, summary, priority, status, expectedImpact, requiresApproval, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      task.taskId,
      task.projectId,
      task.objectiveId,
      task.tenantId,
      task.title,
      task.summary,
      task.priority,
      task.status,
      task.expectedImpact,
      task.requiresApproval,
      task.createdAt,
      task.updatedAt,
    );
  });
  return task;
}

export function createFounderReviewItem(input: {
  tenantId?: string;
  requesterUserId?: string;
  requestClass: string;
  requestPlain: string;
  customerFacingPlain: string;
  kingmakerFacingPlain: string;
  status?: FounderReviewStatus;
}): FounderReviewItem {
  ensureOperatingSystemSchema();
  const timestamp = nowIso();
  const review: FounderReviewItem = {
    reviewId: generateId('fdr'),
    tenantId: normalizeTenantId(input.tenantId),
    requesterUserId: (input.requesterUserId ?? 'unknown-user').trim() || 'unknown-user',
    requestClass: input.requestClass.trim(),
    requestPlain: input.requestPlain.trim(),
    customerFacingPlain: input.customerFacingPlain.trim(),
    kingmakerFacingPlain: input.kingmakerFacingPlain.trim(),
    status: input.status ?? 'PARKED',
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  if (!review.requestClass || !review.requestPlain) throw new Error('FAIL_CLOSED: Founder review request class and request are required.');

  getGovernanceStorage().transaction('createFounderReviewItem', (db) => {
    db.prepare(`
      INSERT INTO solomon_founder_review_items
        (reviewId, tenantId, requesterUserId, requestClass, requestPlain, customerFacingPlain, kingmakerFacingPlain, status, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      review.reviewId,
      review.tenantId,
      review.requesterUserId,
      review.requestClass,
      review.requestPlain,
      review.customerFacingPlain,
      review.kingmakerFacingPlain,
      review.status,
      review.createdAt,
      review.updatedAt,
    );
  });
  return review;
}

export function getFounderReviewItem(input: { tenantId?: string; reviewId: string }): FounderReviewItem | undefined {
  ensureOperatingSystemSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  const reviewId = (input.reviewId ?? '').trim();
  if (!reviewId) throw new Error('FAIL_CLOSED: reviewId is required to read a founder review item.');
  return getGovernanceStorage().read('getFounderReviewItem', (db) => {
    const row = db.prepare(`
      SELECT * FROM solomon_founder_review_items
      WHERE tenantId = ? AND reviewId = ?
      LIMIT 1
    `).get(tenantId, reviewId) as SqlRow | undefined;
    return row ? mapFounderReview(row) : undefined;
  });
}

/**
 * Persist a founder-review status transition. This is the durable half of the
 * governed approve/reject join — the AUTHORITY decision (who may move it, and the
 * ban on self-approval) is made upstream in the queue-join runtime; this function
 * only writes a decision that has already been permitted. It fails closed if the
 * item does not exist so a caller can never silently approve a phantom review.
 */
export function updateFounderReviewStatus(input: {
  tenantId?: string;
  reviewId: string;
  status: FounderReviewStatus;
}): FounderReviewItem {
  ensureOperatingSystemSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  const reviewId = (input.reviewId ?? '').trim();
  if (!reviewId) throw new Error('FAIL_CLOSED: reviewId is required to transition a founder review item.');
  const status = normalizeFounderReviewStatus(input.status);
  const timestamp = nowIso();

  const existing = getFounderReviewItem({ tenantId, reviewId });
  if (!existing) throw new Error(`FAIL_CLOSED: Founder review item "${reviewId}" was not found for tenant "${tenantId}".`);

  getGovernanceStorage().transaction('updateFounderReviewStatus', (db) => {
    db.prepare(`
      UPDATE solomon_founder_review_items
      SET status = ?, updatedAt = ?
      WHERE tenantId = ? AND reviewId = ?
    `).run(status, timestamp, tenantId, reviewId);
  });

  return { ...existing, status, updatedAt: timestamp };
}

export function listOperatingState(tenantIdInput?: string): OperatingState {
  ensureOperatingSystemSchema();
  const tenantId = normalizeTenantId(tenantIdInput);
  return getGovernanceStorage().read('listOperatingState', (db) => {
    const projects = (db.prepare(`
      SELECT * FROM solomon_operating_projects
      WHERE tenantId = ?
      ORDER BY updatedAt DESC
      LIMIT 50
    `).all(tenantId) as SqlRow[]).map(mapProject);

    const objectives = (db.prepare(`
      SELECT * FROM solomon_operating_objectives
      WHERE tenantId = ?
      ORDER BY updatedAt DESC
      LIMIT 100
    `).all(tenantId) as SqlRow[]).map(mapObjective);

    const tasks = (db.prepare(`
      SELECT * FROM solomon_operating_tasks
      WHERE tenantId = ?
      ORDER BY CASE priority WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END, updatedAt DESC
      LIMIT 100
    `).all(tenantId) as SqlRow[]).map(mapTask);

    const founderReviews = (db.prepare(`
      SELECT * FROM solomon_founder_review_items
      WHERE tenantId = ?
      ORDER BY updatedAt DESC
      LIMIT 100
    `).all(tenantId) as SqlRow[]).map(mapFounderReview);

    return { tenantId, projects, objectives, tasks, founderReviews };
  });
}

export function findOrCreateDefaultProject(input: { tenantId?: string; surface?: OperatingSurface }): OperatingProject {
  ensureOperatingSystemSchema();
  const tenantId = normalizeTenantId(input.tenantId);
  const surface = normalizeSurface(input.surface);
  const existing = getGovernanceStorage().read('findDefaultOperatingProject', (db) => {
    const row = db.prepare(`
      SELECT * FROM solomon_operating_projects
      WHERE tenantId = ? AND surface = ? AND status = 'ACTIVE'
      ORDER BY updatedAt DESC
      LIMIT 1
    `).get(tenantId, surface) as SqlRow | undefined;
    return row ? mapProject(row) : undefined;
  });
  if (existing) return existing;
  return createOperatingProject({
    tenantId,
    surface,
    title: surface === 'KINGMAKER_INTERNAL' ? 'Ronin Command Project' : 'Solomon Launch Project',
    summary: surface === 'KINGMAKER_INTERNAL'
      ? 'Internal Ronin Inc. command project for founder operations and product improvement.'
      : 'Default customer-facing Solomon operating project.',
    healthScore: 75,
  });
}
