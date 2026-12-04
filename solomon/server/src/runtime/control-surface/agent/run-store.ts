// In-memory agent run store (WP2): a run waiting on the owner's confirmation lives here for 10 minutes, keyed by
// tenant + runId. Nothing here is persisted or logged; the raw utterance stays in process memory only (it is
// needed to keep planning and to taint-check later arguments) and every external view is a masked preview + hash.
import type { AgentStatus, AgentStepRecord, GoalSummary, PlannerSource, Principal, RiskTier, ToolCall, ToolObservation } from '../contracts.js';
import type { UntrustedText, TaintResult } from './untrusted.js';
import type { VerifyOutcome } from './verifier.js';

export const RUN_TTL_MS = 10 * 60_000;
export const MAX_RUNS = 500;

export interface StepOutcome { toolId: string; tier: RiskTier; status: 'EXECUTED' | 'PROPOSED' | 'FAILED' | 'REFUSED' | 'NEEDS_OWNER'; verified: boolean; outcome: VerifyOutcome | null; past: string; proposalId: string | null }
export interface PendingStep { call: ToolCall; proposalId: string; argsHash: string; plannerSource: PlannerSource; tier: RiskTier; taint: TaintResult }

export interface AgentRun {
  runId: string;
  tenantId: string;
  userId: string;
  conversationId: string | null;
  mode: 'voice' | 'text';
  utterance: string;
  utteranceSha256: string;
  utterancePreview: string;
  requester: Principal;
  status: AgentStatus | 'RUNNING';
  plannerSource: PlannerSource | 'none';
  plannerModel: string | null;
  planMode: 'grammar' | 'llm' | 'retrieval' | null;
  queue: Array<{ call: ToolCall; plannerSource: PlannerSource }>;
  steps: AgentStepRecord[];
  outcomes: StepOutcome[];
  llmCalls: number;
  seenCalls: string[];
  observations: UntrustedText[];
  lastObservation: ToolObservation | null;
  pending: PendingStep | null;
  resumedProposalIds: string[];
  goals: GoalSummary[];
  /** Active planning time already spent (waiting for the owner's confirmation does not count). */
  elapsedMs: number;
  segmentStartedAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface RunView {
  runId: string; status: string; plannerSource: string; plannerModel: string | null; utteranceSha256: string; utterancePreview: string;
  steps: Array<{ toolId: string; tier: string; status: string; verified: boolean; outcome: string | null; proposalId: string | null }>;
  pendingProposalId: string | null; llmCalls: number; createdAt: string; updatedAt: string;
}

export class AgentRunStore {
  private runs = new Map<string, AgentRun>();
  constructor(private opts: { now?: () => number; ttlMs?: number } = {}) {}
  private now(): number { return this.opts.now?.() ?? Date.now(); }
  private key(tenantId: string, runId: string): string { return `${tenantId}\u0000${runId}`; }
  private sweep(): void {
    const cutoff = this.now() - (this.opts.ttlMs ?? RUN_TTL_MS);
    for (const [k, r] of this.runs) if (r.updatedAt < cutoff) this.runs.delete(k);
    while (this.runs.size > MAX_RUNS) { const oldest = this.runs.keys().next().value; if (oldest === undefined) break; this.runs.delete(oldest); }
  }
  save(run: AgentRun): void {
    run.updatedAt = this.now();
    this.runs.delete(this.key(run.tenantId, run.runId));
    this.runs.set(this.key(run.tenantId, run.runId), run);
    this.sweep();
  }
  /** Tenant-scoped: a run id from another tenant is simply not found. */
  get(tenantId: string, runId: string | null | undefined): AgentRun | null {
    if (!runId) return null;
    this.sweep();
    return this.runs.get(this.key(tenantId, runId)) ?? null;
  }
  view(run: AgentRun): RunView {
    return {
      runId: run.runId, status: run.status, plannerSource: run.plannerSource, plannerModel: run.plannerModel,
      utteranceSha256: run.utteranceSha256, utterancePreview: run.utterancePreview,
      steps: run.outcomes.map((o) => ({ toolId: o.toolId, tier: o.tier, status: o.status, verified: o.verified, outcome: o.outcome, proposalId: o.proposalId })),
      pendingProposalId: run.pending?.proposalId ?? null, llmCalls: run.llmCalls,
      createdAt: new Date(run.createdAt).toISOString(), updatedAt: new Date(run.updatedAt).toISOString(),
    };
  }
}
