import { listBuildPrograms, listBuildWorkstreams } from './build-program-queue-runtime.js';
import { analyzeDependencyImpact, listDependencyNodes } from './dependency-graph-runtime.js';
import { listFounderMemories } from './founder-memory-runtime.js';

export type ObjectiveCompletionVerdict = 'NOT_STARTED' | 'IN_PROGRESS' | 'READY_FOR_REVIEW' | 'COMPLETE' | 'EXPANDING_BEYOND_SCOPE' | 'UNKNOWN';
export type ObjectiveCompletionConfidence = 'LOW' | 'MEDIUM' | 'HIGH';

export interface ObjectiveCompletionInput {
  tenantId?: string;
  objectiveTitle: string;
  currentDiscussion?: string;
}

export interface ObjectiveCompletionReport {
  tenantId: string;
  objectiveTitle: string;
  verdict: ObjectiveCompletionVerdict;
  confidence: ObjectiveCompletionConfidence;
  completionPercent: number;
  matchedProgramIds: string[];
  matchedMemoryIds: string[];
  blockers: string[];
  readyForReview: string[];
  expansionSignals: string[];
  recommendedAction: string;
  responsePlain: string;
}

function normalizeTenantId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('FAIL_CLOSED: tenantId is required for objective completion operations.');
  return raw;
}

function boundedPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function terms(value: string): string[] {
  return value.toLowerCase().split(/\s+/).map((term) => term.replace(/[^a-z0-9_-]/g, '').trim()).filter((term) => term.length >= 3);
}

function matchScore(query: string, target: string): number {
  const queryTerms = terms(query);
  const normalizedTarget = target.toLowerCase();
  if (!queryTerms.length) return 0;
  return queryTerms.reduce((score, term) => score + (normalizedTarget.includes(term) ? 1 : 0), 0);
}

function confidence(score: number): ObjectiveCompletionConfidence {
  if (score >= 5) return 'HIGH';
  if (score >= 2) return 'MEDIUM';
  return 'LOW';
}

function discussionExpansionSignals(objectiveTitle: string, currentDiscussion?: string): string[] {
  if (!currentDiscussion?.trim()) return [];
  const objectiveTerms = new Set(terms(objectiveTitle));
  const discussionTerms = terms(currentDiscussion);
  const unfamiliar = discussionTerms.filter((term) => !objectiveTerms.has(term));
  const expansionKeywords = ['marketing', 'pricing', 'sales', 'distribution', 'fabrication', 'vehicle', 'patch', 'release', 'crm', 'supplier', 'customer', 'outreach'];
  return Array.from(new Set(unfamiliar.filter((term) => expansionKeywords.includes(term))));
}

export function evaluateObjectiveCompletion(input: ObjectiveCompletionInput): ObjectiveCompletionReport {
  const tenantId = normalizeTenantId(input.tenantId);
  const objectiveTitle = input.objectiveTitle.trim();
  if (!objectiveTitle) throw new Error('FAIL_CLOSED: Objective title is required.');

  const programs = listBuildPrograms(tenantId);
  const memories = listFounderMemories({ tenantId });
  const nodes = listDependencyNodes({ tenantId });

  const matchedPrograms = programs.map((program) => ({
    program,
    score: matchScore(objectiveTitle, `${program.projectName} ${program.brief} ${program.targetAudience}`),
  })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score);

  const matchedMemories = memories.map((memory) => ({
    memory,
    score: matchScore(objectiveTitle, `${memory.title} ${memory.summary} ${memory.entityType}`),
  })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score);

  const matchedNodes = nodes.map((node) => ({
    node,
    score: matchScore(objectiveTitle, `${node.title} ${node.summary} ${node.kind}`),
  })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score);

  const blockers: string[] = [];
  const readyForReview: string[] = [];
  const completionSamples: number[] = [];

  for (const item of matchedPrograms.slice(0, 5)) {
    const workstreams = listBuildWorkstreams(item.program.programId);
    if (workstreams.length) {
      completionSamples.push(workstreams.reduce((sum, workstream) => sum + workstream.percentComplete, 0) / workstreams.length);
    }
    for (const workstream of workstreams) {
      if (workstream.status === 'BLOCKED') blockers.push(workstream.title);
      if (workstream.status === 'READY_FOR_REVIEW' || workstream.readyForReview === 1) readyForReview.push(workstream.title);
    }
  }

  for (const item of matchedNodes.slice(0, 5)) {
    completionSamples.push(item.node.progress);
    if (item.node.status === 'BLOCKED') blockers.push(item.node.title);
    if (item.node.status === 'READY_FOR_REVIEW') readyForReview.push(item.node.title);
    try {
      const impact = analyzeDependencyImpact({ tenantId, nodeId: item.node.nodeId });
      for (const impacted of impact.impactedNodes) {
        if (impacted.status === 'BLOCKED') blockers.push(impacted.title);
        if (impacted.status === 'READY_FOR_REVIEW') readyForReview.push(impacted.title);
      }
    } catch {
      // Dependency graph impact is advisory; objective completion should not fail because impact analysis failed.
    }
  }

  const completionPercent = boundedPercent(completionSamples.length
    ? completionSamples.reduce((sum, value) => sum + value, 0) / completionSamples.length
    : 0);

  const expansionSignals = discussionExpansionSignals(objectiveTitle, input.currentDiscussion);
  const totalScore = (matchedPrograms[0]?.score ?? 0) + (matchedMemories[0]?.score ?? 0) + (matchedNodes[0]?.score ?? 0);

  let verdict: ObjectiveCompletionVerdict = 'UNKNOWN';
  if (!matchedPrograms.length && !matchedMemories.length && !matchedNodes.length) verdict = 'NOT_STARTED';
  else if (blockers.length) verdict = 'IN_PROGRESS';
  else if (readyForReview.length) verdict = 'READY_FOR_REVIEW';
  else if (completionPercent >= 95 && expansionSignals.length) verdict = 'EXPANDING_BEYOND_SCOPE';
  else if (completionPercent >= 95) verdict = 'COMPLETE';
  else if (completionPercent > 0) verdict = 'IN_PROGRESS';

  const recommendedAction = verdict === 'EXPANDING_BEYOND_SCOPE'
    ? 'Archive the original objective as complete or create a new linked project for the expansion.'
    : verdict === 'COMPLETE'
      ? 'Archive objective as complete and record the outcome.'
      : verdict === 'READY_FOR_REVIEW'
        ? `Review: ${readyForReview[0]}`
        : verdict === 'IN_PROGRESS' && blockers.length
          ? `Resolve blocker: ${blockers[0]}`
          : verdict === 'NOT_STARTED'
            ? 'Create a build program or dependency node for this objective.'
            : 'Continue objective execution and add dependency links for better tracking.';

  const responsePlain = [
    `Objective: ${objectiveTitle}`,
    `Verdict: ${verdict}`,
    `Confidence: ${confidence(totalScore)}`,
    `Completion: ${completionPercent}%`,
    blockers.length ? `Blockers: ${Array.from(new Set(blockers)).join(', ')}` : 'Blockers: none detected',
    readyForReview.length ? `Ready for review: ${Array.from(new Set(readyForReview)).join(', ')}` : 'Ready for review: none detected',
    expansionSignals.length ? `Expansion signals: ${expansionSignals.join(', ')}` : 'Expansion signals: none detected',
    `Recommended action: ${recommendedAction}`,
  ].join('\n');

  return {
    tenantId,
    objectiveTitle,
    verdict,
    confidence: confidence(totalScore),
    completionPercent,
    matchedProgramIds: matchedPrograms.slice(0, 5).map((item) => item.program.programId),
    matchedMemoryIds: matchedMemories.slice(0, 5).map((item) => item.memory.memoryId),
    blockers: Array.from(new Set(blockers)),
    readyForReview: Array.from(new Set(readyForReview)),
    expansionSignals,
    recommendedAction,
    responsePlain,
  };
}
