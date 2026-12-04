// Solomon — Returning User Continuity Contracts
// Phase 1B.3 tracks unfinished obligations and recommends the next best resume action.

export type ResumePriority = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type ResumeCategory =
  | 'PENDING_BUILD_AUTHORIZATION'
  | 'PENDING_FINAL_REVIEW'
  | 'PENDING_RELEASE_APPROVAL'
  | 'UNFINISHED_DRAFT'
  | 'PENDING_CAMPAIGN_SEND'
  | 'PENDING_CODEGEN_REVIEW'
  | 'PENDING_FABRICATION_REVIEW'
  | 'UNRESOLVED_CONTINUITY_EVENT'
  | 'OVERDUE_CUSTOMER_FOLLOW_UP'
  | 'STALLING_WEBSITE_OR_MENU_UPDATE'
  | 'UNRESOLVED_LABOR_REVIEW'
  | 'TRAINING_OR_TASK_REMINDER'
  | 'LOW_PRIORITY_POLISH';

export type ResumeBlockingLevel = 'NONE' | 'USER_INPUT_REQUIRED' | 'MANAGEMENT_APPROVAL_REQUIRED' | 'CORPORATE_APPROVAL_REQUIRED' | 'SAFETY_REVIEW_REQUIRED';

export interface ResumeItem {
  id: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
  category: ResumeCategory;
  priority: ResumePriority;
  blockingLevel: ResumeBlockingLevel;
  createdAt: string;
  updatedAt: string;
  dueAt?: string | null;
  summaryPlain: string;
  recommendedNextAction: string;
  riskIfIgnored: string;
  revenueImpactPlain?: string | null;
  customerFacing: boolean;
}

export interface ResumeWorkspaceSummary {
  workspaceId: string;
  workspaceName: string;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  customerFacingCount: number;
  blockedCount: number;
  topItem: ResumeItem | null;
}

export interface ResumeRecommendation {
  itemId: string | null;
  workspaceId: string | null;
  priority: ResumePriority | 'NONE';
  actionPlain: string;
  reasonPlain: string;
}

export interface ReturningUserContinuitySnapshot {
  userId: string;
  generatedAt: string;
  totalUnfinishedItems: number;
  items: ResumeItem[];
  workspaces: ResumeWorkspaceSummary[];
  recommendation: ResumeRecommendation;
  summaryPlain: string;
}

export const RESUME_PRIORITY_WEIGHT: Record<ResumePriority, number> = {
  CRITICAL: 400,
  HIGH: 300,
  MEDIUM: 200,
  LOW: 100,
};

export const RESUME_CATEGORY_WEIGHT: Record<ResumeCategory, number> = {
  PENDING_RELEASE_APPROVAL: 90,
  UNRESOLVED_CONTINUITY_EVENT: 85,
  OVERDUE_CUSTOMER_FOLLOW_UP: 80,
  PENDING_CAMPAIGN_SEND: 75,
  PENDING_FINAL_REVIEW: 70,
  PENDING_BUILD_AUTHORIZATION: 65,
  UNRESOLVED_LABOR_REVIEW: 60,
  STALLING_WEBSITE_OR_MENU_UPDATE: 55,
  PENDING_CODEGEN_REVIEW: 45,
  PENDING_FABRICATION_REVIEW: 45,
  UNFINISHED_DRAFT: 35,
  TRAINING_OR_TASK_REMINDER: 20,
  LOW_PRIORITY_POLISH: 10,
};

export function scoreResumeItem(item: ResumeItem): number {
  let score = RESUME_PRIORITY_WEIGHT[item.priority] + RESUME_CATEGORY_WEIGHT[item.category];
  if (item.customerFacing) score += 25;
  if (item.blockingLevel !== 'NONE') score += 20;
  if (item.revenueImpactPlain) score += 15;
  return score;
}

export function sortResumeItems(items: ResumeItem[]): ResumeItem[] {
  return [...items].sort((a, b) => {
    const scoreDelta = scoreResumeItem(b) - scoreResumeItem(a);
    if (scoreDelta !== 0) return scoreDelta;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function createResumeRecommendation(items: ResumeItem[]): ResumeRecommendation {
  const [topItem] = sortResumeItems(items);
  if (!topItem) {
    return {
      itemId: null,
      workspaceId: null,
      priority: 'NONE',
      actionPlain: 'No unfinished obligations require attention right now.',
      reasonPlain: 'No pending product, approval, release, continuity, or follow-up item was found.',
    };
  }

  return {
    itemId: topItem.id,
    workspaceId: topItem.workspaceId,
    priority: topItem.priority,
    actionPlain: topItem.recommendedNextAction,
    reasonPlain: `${topItem.title} is the highest-ranked unfinished obligation because it is ${topItem.priority} priority and categorized as ${topItem.category}.`,
  };
}
