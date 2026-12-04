import type { FounderReviewItem, OperatingObjective, OperatingProject, OperatingState, OperatingTask } from '../storage/operating-system.js';

export type AttackOrderCategory =
  | 'FOUNDER_REVIEW'
  | 'CRITICAL_TASK'
  | 'BLOCKER_REMOVAL'
  | 'REVENUE_LEVER'
  | 'RISK_REDUCTION'
  | 'EXECUTION_PROGRESS'
  | 'MAINTENANCE';

export interface AttackOrderItem {
  rank: number;
  itemId: string;
  itemType: 'TASK' | 'OBJECTIVE' | 'FOUNDER_REVIEW' | 'PROJECT';
  category: AttackOrderCategory;
  title: string;
  summary: string;
  score: number;
  impactScore: number;
  urgencyScore: number;
  revenueScore: number;
  riskReductionScore: number;
  dependencyUnlockScore: number;
  effortScore: number;
  reasonPlain: string;
  nextActionPlain: string;
  linkedProjectId?: string;
  linkedObjectiveId?: string;
}

export interface AttackOrderReport {
  tenantId: string;
  generatedAt: string;
  topItems: AttackOrderItem[];
  blockedCount: number;
  founderReviewCount: number;
  activeTaskCount: number;
  summaryPlain: string;
}

const DEFAULT_ATTACK_ORDER_LIMIT = 12;
const MAX_ATTACK_ORDER_LIMIT = 100;

function normalizeAttackOrderLimit(limit: number): number {
  if (!Number.isFinite(limit)) return DEFAULT_ATTACK_ORDER_LIMIT;
  return Math.max(1, Math.min(MAX_ATTACK_ORDER_LIMIT, Math.trunc(limit)));
}

function bounded(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function textScore(text: string, terms: string[], score: number): number {
  const lower = text.toLowerCase();
  return terms.some((term) => lower.includes(term)) ? score : 0;
}

function priorityScore(priority: OperatingTask['priority']): number {
  if (priority === 'CRITICAL') return 100;
  if (priority === 'HIGH') return 78;
  if (priority === 'MEDIUM') return 48;
  return 24;
}

function statusPenalty(status: string): number {
  if (status === 'COMPLETED' || status === 'ARCHIVED') return 100;
  if (status === 'PAUSED') return 18;
  return 0;
}

function effortFromTitle(title: string, summary: string): number {
  const combined = `${title} ${summary}`.toLowerCase();
  if (/\b(simple|quick|small|single|first|draft|define|review|classify)\b/.test(combined)) return 85;
  if (/\b(build|implement|integrate|generate|deploy|connect)\b/.test(combined)) return 55;
  if (/\b(migrate|rewrite|full|advanced|fabrication|vehicle|projection)\b/.test(combined)) return 25;
  return 60;
}

function scoreTask(task: OperatingTask, project?: OperatingProject, objective?: OperatingObjective): AttackOrderItem | null {
  if (statusPenalty(task.status) >= 100) return null;

  const combined = `${task.title} ${task.summary} ${task.expectedImpact}`;
  const impactScore = bounded(priorityScore(task.priority) * 0.7 + textScore(combined, ['execute', 'materialize', 'customer', 'launch', 'proof', 'operating package'], 30));
  const urgencyScore = bounded(priorityScore(task.priority) + (task.requiresApproval ? 8 : 0) - statusPenalty(task.status));
  const revenueScore = bounded(textScore(combined, ['revenue', 'merchant', 'customer', 'sale', 'lead', 'pricing', 'conversion'], 85));
  const riskReductionScore = bounded(textScore(combined, ['risk', 'governance', 'approval', 'security', 'audit', 'proof', 'validation', 'blocked'], 82));
  const dependencyUnlockScore = bounded(textScore(combined, ['schema', 'api', 'route', 'integration', 'bootstrap', 'foundation', 'package'], 76));
  const effortScore = effortFromTitle(task.title, task.summary);

  const score = bounded(
    impactScore * 0.28 +
    urgencyScore * 0.22 +
    revenueScore * 0.18 +
    riskReductionScore * 0.14 +
    dependencyUnlockScore * 0.12 +
    effortScore * 0.06,
  );

  const category: AttackOrderCategory = task.status === 'BLOCKED'
    ? 'BLOCKER_REMOVAL'
    : task.priority === 'CRITICAL'
      ? 'CRITICAL_TASK'
      : revenueScore >= 70
        ? 'REVENUE_LEVER'
        : riskReductionScore >= 70
          ? 'RISK_REDUCTION'
          : 'EXECUTION_PROGRESS';

  return {
    rank: 0,
    itemId: task.taskId,
    itemType: 'TASK',
    category,
    title: task.title,
    summary: task.summary,
    score,
    impactScore,
    urgencyScore,
    revenueScore,
    riskReductionScore,
    dependencyUnlockScore,
    effortScore,
    reasonPlain: `Task ranked by priority ${task.priority}, expected impact, governance value, and dependency unlock potential.`,
    nextActionPlain: task.requiresApproval ? 'Review and approve before execution.' : 'Execute or assign this task next.',
    linkedProjectId: project?.projectId ?? task.projectId,
    linkedObjectiveId: objective?.objectiveId ?? task.objectiveId ?? undefined,
  };
}

function scoreFounderReview(review: FounderReviewItem): AttackOrderItem | null {
  if (review.status === 'CLOSED' || review.status === 'REJECTED' || review.status === 'APPROVED') return null;
  const combined = `${review.requestClass} ${review.requestPlain} ${review.kingmakerFacingPlain}`;
  const riskReductionScore = bounded(82 + textScore(combined, ['governance', 'security', 'private', 'alter', 'capability'], 18));
  const urgencyScore = review.status === 'PARKED' || review.status === 'QUEUED' ? 86 : 68;
  const impactScore = bounded(70 + textScore(combined, ['kingmaker', 'solomon', 'runtime', 'product'], 20));
  const revenueScore = bounded(textScore(combined, ['merchant', 'revenue', 'customer', 'launch'], 55));
  const dependencyUnlockScore = bounded(textScore(combined, ['blocked', 'approval', 'review', 'alteration'], 88));
  const effortScore = 75;

  const score = bounded(
    impactScore * 0.22 +
    urgencyScore * 0.22 +
    revenueScore * 0.12 +
    riskReductionScore * 0.22 +
    dependencyUnlockScore * 0.16 +
    effortScore * 0.06,
  );

  return {
    rank: 0,
    itemId: review.reviewId,
    itemType: 'FOUNDER_REVIEW',
    category: 'FOUNDER_REVIEW',
    title: `${review.requestClass}: founder review required`,
    summary: review.requestPlain,
    score,
    impactScore,
    urgencyScore,
    revenueScore,
    riskReductionScore,
    dependencyUnlockScore,
    effortScore,
    reasonPlain: 'Founder review unlocks protected work while preserving authority and governance boundaries.',
    nextActionPlain: 'Founder should approve, reject, or request more context.',
  };
}

function scoreObjective(objective: OperatingObjective, project?: OperatingProject): AttackOrderItem | null {
  if (statusPenalty(objective.status) >= 100) return null;
  const remainingProgress = 100 - bounded(objective.progressPercent);
  const combined = `${objective.title} ${objective.currentState} ${objective.targetState}`;
  const impactScore = bounded(remainingProgress * 0.45 + textScore(combined, ['launch', 'customer', 'merchant', 'execution', 'existence'], 45));
  const urgencyScore = bounded(objective.status === 'BLOCKED' ? 90 : 54);
  const revenueScore = bounded(textScore(combined, ['revenue', 'merchant', 'sale', 'lead', 'customer'], 78));
  const riskReductionScore = bounded(textScore(combined, ['risk', 'governance', 'proof', 'safety'], 62));
  const dependencyUnlockScore = bounded(textScore(combined, ['foundation', 'runtime', 'api', 'operating', 'transformation'], 80));
  const effortScore = bounded(100 - Math.min(80, remainingProgress));

  const score = bounded(
    impactScore * 0.24 +
    urgencyScore * 0.18 +
    revenueScore * 0.18 +
    riskReductionScore * 0.12 +
    dependencyUnlockScore * 0.18 +
    effortScore * 0.10,
  );

  return {
    rank: 0,
    itemId: objective.objectiveId,
    itemType: 'OBJECTIVE',
    category: objective.status === 'BLOCKED' ? 'BLOCKER_REMOVAL' : 'EXECUTION_PROGRESS',
    title: objective.title,
    summary: objective.targetState,
    score,
    impactScore,
    urgencyScore,
    revenueScore,
    riskReductionScore,
    dependencyUnlockScore,
    effortScore,
    reasonPlain: 'Objective ranked because completing it moves a project toward a measurable state change.',
    nextActionPlain: 'Create or execute the next task attached to this objective.',
    linkedProjectId: project?.projectId ?? objective.projectId,
    linkedObjectiveId: objective.objectiveId,
  };
}

export function buildAttackOrder(state: OperatingState, limit = DEFAULT_ATTACK_ORDER_LIMIT): AttackOrderReport {
  const projectsById = new Map(state.projects.map((project) => [project.projectId, project]));
  const objectivesById = new Map(state.objectives.map((objective) => [objective.objectiveId, objective]));

  const items: AttackOrderItem[] = [];

  for (const review of state.founderReviews) {
    const item = scoreFounderReview(review);
    if (item) items.push(item);
  }

  for (const task of state.tasks) {
    const item = scoreTask(task, projectsById.get(task.projectId), task.objectiveId ? objectivesById.get(task.objectiveId) : undefined);
    if (item) items.push(item);
  }

  for (const objective of state.objectives) {
    const item = scoreObjective(objective, projectsById.get(objective.projectId));
    if (item) items.push(item);
  }

  const topItems = items
    .sort((a, b) => b.score - a.score || b.urgencyScore - a.urgencyScore || b.impactScore - a.impactScore)
    .slice(0, normalizeAttackOrderLimit(limit))
    .map((item, index) => ({ ...item, rank: index + 1 }));

  const blockedCount = state.tasks.filter((task) => task.status === 'BLOCKED').length + state.objectives.filter((objective) => objective.status === 'BLOCKED').length;
  const founderReviewCount = state.founderReviews.filter((review) => !['CLOSED', 'REJECTED', 'APPROVED'].includes(review.status)).length;
  const activeTaskCount = state.tasks.filter((task) => task.status === 'ACTIVE' || task.status === 'BLOCKED').length;

  const summaryPlain = topItems.length
    ? `Attack order generated with ${topItems.length} ranked items. Top priority: ${topItems[0].title}.`
    : 'No active attack-order items found. Create or materialize a transformation plan first.';

  return {
    tenantId: state.tenantId,
    generatedAt: new Date().toISOString(),
    topItems,
    blockedCount,
    founderReviewCount,
    activeTaskCount,
    summaryPlain,
  };
}
