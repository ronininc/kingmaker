import { listBuildPrograms, listBuildWorkstreams } from './build-program-queue-runtime.js';
import { listDependencyNodes, analyzeDependencyImpact } from './dependency-graph-runtime.js';
import { evaluateObjectiveCompletion } from './objective-completion-runtime.js';

export type OpportunityCategory =
  | 'REVENUE'
  | 'EFFICIENCY'
  | 'RISK_REDUCTION'
  | 'PROJECT_ACCELERATION'
  | 'PRODUCT'
  | 'CUSTOMER'
  | 'OPERATIONS';

export type OpportunityImpact = 'LOW' | 'MEDIUM' | 'HIGH' | 'TRANSFORMATIVE';
export type OpportunityEffort = 'LOW' | 'MEDIUM' | 'HIGH';
export type OpportunityStatus = 'DETECTED' | 'READY_FOR_REVIEW' | 'ACCEPTED' | 'REJECTED' | 'ARCHIVED';

export interface OpportunityScanInput {
  tenantId?: string;
  focus?: string;
  maxOpportunities?: number;
}

export interface OpportunityPacket {
  opportunityId: string;
  tenantId: string;
  title: string;
  description: string;
  category: OpportunityCategory;
  confidence: number;
  impact: OpportunityImpact;
  effort: OpportunityEffort;
  status: OpportunityStatus;
  source: string;
  relatedProjectIds: string[];
  relatedNodeIds: string[];
  reason: string;
  recommendedAction: string;
  createdAt: string;
}

export interface OpportunityScanResult {
  tenantId: string;
  generatedAt: string;
  focus: string;
  opportunities: OpportunityPacket[];
  topOpportunity: OpportunityPacket | null;
  responsePlain: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeTenantId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('FAIL_CLOSED: tenantId is required for opportunity engine operations.');
  return raw;
}

function boundedConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function stableId(seed: string): string {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = ((hash << 5) - hash + seed.charCodeAt(index)) | 0;
  }
  return `opp_${Math.abs(hash).toString(36)}`;
}

function impactRank(impact: OpportunityImpact): number {
  if (impact === 'TRANSFORMATIVE') return 4;
  if (impact === 'HIGH') return 3;
  if (impact === 'MEDIUM') return 2;
  return 1;
}

function effortPenalty(effort: OpportunityEffort): number {
  if (effort === 'HIGH') return 18;
  if (effort === 'MEDIUM') return 8;
  return 0;
}

function opportunityScore(opportunity: OpportunityPacket): number {
  return opportunity.confidence + impactRank(opportunity.impact) * 20 - effortPenalty(opportunity.effort);
}

function createPacket(input: Omit<OpportunityPacket, 'opportunityId' | 'createdAt' | 'status'>): OpportunityPacket {
  const seed = `${input.tenantId}:${input.title}:${input.source}:${input.relatedProjectIds.join(',')}:${input.relatedNodeIds.join(',')}`;
  return {
    ...input,
    opportunityId: stableId(seed),
    confidence: boundedConfidence(input.confidence),
    status: 'DETECTED',
    createdAt: nowIso(),
  };
}

function includesFocus(text: string, focus: string): boolean {
  if (!focus.trim()) return true;
  return text.toLowerCase().includes(focus.toLowerCase());
}

export function scanSolomonOpportunities(input: OpportunityScanInput = {}): OpportunityScanResult {
  const tenantId = normalizeTenantId(input.tenantId);
  const focus = input.focus?.trim() ?? '';
  const maxOpportunities = input.maxOpportunities ?? 12;
  const programs = listBuildPrograms(tenantId);
  const nodes = listDependencyNodes({ tenantId });
  const opportunities: OpportunityPacket[] = [];

  for (const program of programs) {
    if (!includesFocus(`${program.projectName} ${program.brief}`, focus)) continue;
    const workstreams = listBuildWorkstreams(program.programId);
    const completion = evaluateObjectiveCompletion({ tenantId, objectiveTitle: program.projectName });
    const blocked = workstreams.filter((workstream) => workstream.status === 'BLOCKED');
    const readyForReview = workstreams.filter((workstream) => workstream.status === 'READY_FOR_REVIEW' || workstream.readyForReview === 1);
    const gated = workstreams.filter((workstream) => workstream.gateKind !== 'NONE' && workstream.gateSatisfied === 0);
    const lowEffortProgress = workstreams.filter((workstream) => workstream.status === 'QUEUED' && workstream.gateKind === 'NONE');

    if (blocked.length) {
      opportunities.push(createPacket({
        tenantId,
        title: `Unblock ${program.projectName}`,
        description: `${blocked.length} blocked workstream(s) are preventing progress.`,
        category: 'PROJECT_ACCELERATION',
        confidence: 86,
        impact: blocked.length >= 2 ? 'HIGH' : 'MEDIUM',
        effort: 'MEDIUM',
        source: 'build_program_queue',
        relatedProjectIds: [program.programId],
        relatedNodeIds: [],
        reason: `Blocked workstreams detected: ${blocked.map((workstream) => workstream.title).join(', ')}.`,
        recommendedAction: `Resolve first blocker: ${blocked[0].title}`,
      }));
    }

    if (readyForReview.length) {
      opportunities.push(createPacket({
        tenantId,
        title: `Review ready work for ${program.projectName}`,
        description: `${readyForReview.length} workstream(s) are ready for review and may unlock execution.`,
        category: 'EFFICIENCY',
        confidence: 82,
        impact: 'MEDIUM',
        effort: 'LOW',
        source: 'build_program_queue',
        relatedProjectIds: [program.programId],
        relatedNodeIds: [],
        reason: `Ready review items exist: ${readyForReview.map((workstream) => workstream.title).join(', ')}.`,
        recommendedAction: `Review: ${readyForReview[0].title}`,
      }));
    }

    if (gated.length) {
      opportunities.push(createPacket({
        tenantId,
        title: `Decide gates for ${program.projectName}`,
        description: `${gated.length} gated workstream(s) need approval, rejection, or revision.`,
        category: 'OPERATIONS',
        confidence: 78,
        impact: 'MEDIUM',
        effort: 'LOW',
        source: 'governed_workstream_gates',
        relatedProjectIds: [program.programId],
        relatedNodeIds: [],
        reason: `Gated decisions are waiting: ${gated.map((workstream) => `${workstream.title} (${workstream.gateKind})`).join(', ')}.`,
        recommendedAction: `Decide gate for: ${gated[0].title}`,
      }));
    }

    if (lowEffortProgress.length && completion.completionPercent < 80) {
      opportunities.push(createPacket({
        tenantId,
        title: `Advance low-friction work on ${program.projectName}`,
        description: 'Queued, ungated workstreams are available and can increase project momentum without external execution.',
        category: 'PROJECT_ACCELERATION',
        confidence: 74,
        impact: 'MEDIUM',
        effort: 'LOW',
        source: 'objective_completion_runtime',
        relatedProjectIds: [program.programId],
        relatedNodeIds: [],
        reason: `Objective completion is ${completion.completionPercent}% with ungated queued work available.`,
        recommendedAction: `Start: ${lowEffortProgress[0].title}`,
      }));
    }

    if (completion.verdict === 'EXPANDING_BEYOND_SCOPE') {
      opportunities.push(createPacket({
        tenantId,
        title: `Split expansion from ${program.projectName}`,
        description: 'The original objective appears complete and current work is expanding beyond scope.',
        category: 'OPERATIONS',
        confidence: 88,
        impact: 'HIGH',
        effort: 'LOW',
        source: 'objective_completion_runtime',
        relatedProjectIds: [program.programId],
        relatedNodeIds: [],
        reason: completion.responsePlain,
        recommendedAction: 'Archive original objective or create a new linked project for the expansion.',
      }));
    }
  }

  for (const node of nodes) {
    if (!includesFocus(`${node.title} ${node.summary}`, focus)) continue;
    try {
      const impact = analyzeDependencyImpact({ tenantId, nodeId: node.nodeId });
      if (impact.impactedNodes.length >= 3) {
        opportunities.push(createPacket({
          tenantId,
          title: `High-leverage dependency: ${node.title}`,
          description: `${node.title} affects ${impact.impactedNodes.length} downstream item(s).`,
          category: 'PROJECT_ACCELERATION',
          confidence: 80,
          impact: impact.criticalCount > 0 ? 'TRANSFORMATIVE' : impact.highCount > 0 ? 'HIGH' : 'MEDIUM',
          effort: node.status === 'READY_FOR_REVIEW' ? 'LOW' : 'MEDIUM',
          source: 'dependency_graph_runtime',
          relatedProjectIds: [],
          relatedNodeIds: [node.nodeId, ...impact.impactedNodes.map((impacted) => impacted.nodeId)],
          reason: impact.responsePlain,
          recommendedAction: node.status === 'READY_FOR_REVIEW' ? `Review ${node.title}` : `Advance ${node.title}`,
        }));
      }
    } catch {
      // Opportunity scans must remain advisory; one malformed graph node should not kill the scan.
    }
  }

  const deduped = Array.from(new Map(opportunities.map((opportunity) => [opportunity.opportunityId, opportunity])).values())
    .sort((a, b) => opportunityScore(b) - opportunityScore(a))
    .slice(0, maxOpportunities);

  const topOpportunity = deduped[0] ?? null;
  const responsePlain = [
    'Solomon Opportunity Scan',
    `Focus: ${focus || 'general'}`,
    `Opportunities detected: ${deduped.length}`,
    topOpportunity ? `Top opportunity: ${topOpportunity.title}` : 'Top opportunity: none',
    topOpportunity ? `Recommended action: ${topOpportunity.recommendedAction}` : 'Recommended action: continue normal execution.',
  ].join('\n');

  return {
    tenantId,
    generatedAt: nowIso(),
    focus,
    opportunities: deduped,
    topOpportunity,
    responsePlain,
  };
}
