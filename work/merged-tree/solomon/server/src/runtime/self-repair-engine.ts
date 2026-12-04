// SELF-REPAIR ENGINE — turns the READ-ONLY self-assessment into ACTION. For each weakness it either
//   (a) AUTO-REVERIFIES a transient/timeout weakness — a fresh re-read clears it; this is the ONLY
//       thing that is genuinely safe to "fix" with zero side effects, and it is reported BEFORE->AFTER;
//   (b) PROPOSES a concrete, operator-approvable fix (a key, a download, a restart) — never auto-applied;
//   (c) routes a CROSS-PROCESS weakness (voice/permissions live in the Electron main process) to the
//       desktop, which the server cannot fix itself; or
//   (d) marks it INFORMATIONAL (an acquisition target or known blind spot, not a defect).
//
// So the self-report stops dead-ending at "here are problems" and becomes "found N, cleared K, here are
// M fixes to approve." It upholds the repo doctrine: device-action evidence square (report BEFORE->AFTER),
// fail-closed (never claim a fix it could not confirm), and no auto-execution of anything irreversible,
// money, credentials, egress, or a download. Those are proposals the operator approves.

import {
  buildSelfAssessment,
  isNonActionableWeakness,
  type SolomonSelfAssessment,
  type Weakness,
  type SelfAssessmentInput,
} from './self-assessment-engine.js';

export type RemediationKind = 'AUTO_REVERIFIED' | 'PROPOSED' | 'CROSS_PROCESS' | 'INFORMATIONAL';

export interface Remediation {
  weaknessId: string;
  layer: string;
  label: string;
  severity: Weakness['severity'];
  kind: RemediationKind;
  /** plain-English: what was done (AUTO) or what to do (PROPOSED / CROSS_PROCESS / INFORMATIONAL) */
  action: string;
  /** true ONLY when Solomon actually resolved it this run — never for a proposal */
  applied: boolean;
  requiresApproval: boolean;
  before?: string;
  after?: string;
}

export interface SelfRepairReport {
  generatedAt: string;
  posture: SolomonSelfAssessment['posture'];
  totalWeaknesses: number;
  autoResolved: Remediation[];
  proposals: Remediation[];
  crossProcess: Remediation[];
  informational: Remediation[];
  /** never-silent, never "no solution" */
  spoken: string;
}

/** A weakness whose failure mode is a transient read/timeout — a fresh re-read may clear it. */
function isReverifyCandidate(w: Weakness): boolean {
  // Desktop-owned layers (voice + permissions) report `:unreported` on the SERVER-ONLY path simply
  // because no desktop snapshot was supplied — a CROSS-PROCESS condition, never a transient a server
  // re-read can clear. Re-verifying them (and then, when still unreported after the second read, filing
  // them as server PROPOSALS with requiresApproval:true) made the runtime report no desktop-only fixes
  // and propose a server action it cannot perform. Skip re-verification here so they flow straight to
  // classify() → CROSS_PROCESS.
  if (w.layer === 'voice' || w.layer === 'permissions') return false;
  if (isDesktopOwned(w)) return false;
  return w.status === 'unreported' || w.id.endsWith(':unreported');
}

/**
 * Truth that lives in the Electron main process: voice, permissions, and the foundation-capabilities
 * manifest. With no desktop snapshot these read `unreported` — the server can neither re-read nor fix
 * them, so they are routed to the desktop, never filed as a server fix awaiting approval.
 */
function isDesktopOwned(w: Weakness): boolean {
  return w.layer === 'voice' || w.layer === 'permissions' || w.id === 'capabilities:foundation-manifest-unreported';
}

/** Concrete, operator-facing proposal step for the known weakness ids; a generic fallback otherwise. */
function proposalStepFor(w: Weakness): string {
  switch (true) {
    case w.id.startsWith('grounding:searxng'):
      return 'Enable local web search — set SOLOMON_WEB_SEARCH_ENABLED=true (SearXNG on the SOLOMON_SEARXNG_PORT, default :8890).';
    case w.id === 'grounding:thin-news-lane':
      return 'Optional: add SOLOMON_TAVILY_API_KEY for the paid news lane. The keyless factual lane already works.';
    case w.id === 'grounding:semantic-rerank-inert':
      return 'Download static embedding weights into SOLOMON_STATIC_EMBEDDING_DIR to switch on the advisory semantic re-rank.';
    case w.id === 'inference:no-cloud-escalation':
      return 'Add NVIDIA_API_KEY to enable the free NIM cloud fallback for complex answers.';
    case w.id === 'inference:local-provider-unavailable':
      return 'Start Ollama and pull a small model (for example: ollama pull qwen3:0.6b).';
    case w.id === 'inference:best-local-model-too-small':
      return 'Pull a larger commercial-safe local model, or rely on the NIM cloud tier for complex answers.';
    case w.id.startsWith('capabilities:foundation:'):
      return `Wire and package this foundation capability so it ships with the runtime (proof: ${w.evidence}).`;
    case w.id === 'runtime-health:safe-mode':
      return `Exit SAFE MODE — ${w.weakness}`;
    case w.id.startsWith('capabilities:'):
      return `Verify this capability (run its connector login / verification): ${w.evidence}`;
    default:
      return `Inspect and resolve: ${w.evidence}`;
  }
}

function classify(w: Weakness): Remediation {
  const base = { weaknessId: w.id, layer: w.layer, label: w.label, severity: w.severity, applied: false };
  // Cross-process: voice + permissions truth lives in the Electron main process; the server can only
  // route these to the desktop for repair, never fix them itself.
  if (isDesktopOwned(w)) {
    return {
      ...base, kind: 'CROSS_PROCESS', requiresApproval: false,
      action: `Lives in the desktop (Electron main) layer — flagged there for repair; the server cannot fix it directly. ${w.weakness}`,
    };
  }
  // INFO-severity items are acquisition targets or known blind spots, not defects to fix — and so is any
  // non-actionable fact (scout verdicts, public-SaaS/PCI blockers, optional add-ons, the operator's own
  // security flags, separately-installed runtimes). "N fixes ready for your approval" is REAL failures only.
  if (w.severity === 'INFO' || isNonActionableWeakness(w)) {
    return { ...base, kind: 'INFORMATIONAL', requiresApproval: false, action: w.weakness };
  }
  // WARN / CRITICAL with a concrete gated fix → a proposal (never auto-applied: it may need a key, a
  // download, a restart, or egress — all operator-gated).
  return { ...base, kind: 'PROPOSED', requiresApproval: true, action: proposalStepFor(w) };
}

function composeSpoken(
  posture: SolomonSelfAssessment['posture'],
  total: number,
  auto: Remediation[],
  proposals: Remediation[],
  crossProcess: Remediation[],
): string {
  if (total === 0) return `My posture is ${posture} — I ran a full self-check and found nothing to repair.`;
  const parts: string[] = [`My posture is ${posture}. I found ${total} issue${total === 1 ? '' : 's'} and acted on them.`];
  if (auto.length) parts.push(`I re-verified and cleared ${auto.length} that turned out to be transient.`);
  if (proposals.length) {
    const top = proposals.slice(0, 2).map((p) => p.action).join(' ');
    parts.push(`I have ${proposals.length} concrete fix${proposals.length === 1 ? '' : 'es'} ready for your approval — starting with: ${top}`);
  }
  if (crossProcess.length) parts.push(`${crossProcess.length} live in the desktop layer, which I've flagged there rather than guessing.`);
  if (!auto.length && !proposals.length && !crossProcess.length) parts.push('The rest are informational, not defects.');
  return parts.join(' ');
}

/**
 * Run the self-assessment and act on it. AUTO-repair is strictly re-verification (zero side effects):
 * a weakness that was a transient read/timeout on the first pass and is absent on a fresh pass is
 * genuinely resolved; anything that persists becomes a proposal. Everything else is classified into a
 * proposal, a cross-process flag, or informational. Nothing irreversible/egress/money/creds is ever
 * auto-applied. Injectable `build` for hermetic tests.
 */
export async function runSelfRepair(
  input: SelfAssessmentInput = {},
  deps: { build?: typeof buildSelfAssessment } = {},
): Promise<SelfRepairReport> {
  const build = deps.build ?? buildSelfAssessment;
  const first = await build(input);

  const reverify = first.weaknesses.filter(isReverifyCandidate);
  let stillPresent = new Set(reverify.map((w) => w.id));
  if (reverify.length > 0) {
    try {
      const second = await build(input);
      stillPresent = new Set(second.weaknesses.map((w) => w.id));
    } catch {
      // Re-verify itself failed → treat every candidate as still present (fail-closed: never claim a
      // fix that could not be confirmed).
    }
  }

  const autoResolved: Remediation[] = [];
  const proposals: Remediation[] = [];
  const crossProcess: Remediation[] = [];
  const informational: Remediation[] = [];

  for (const w of first.weaknesses) {
    if (isReverifyCandidate(w)) {
      if (!stillPresent.has(w.id)) {
        autoResolved.push({
          weaknessId: w.id, layer: w.layer, label: w.label, severity: w.severity,
          kind: 'AUTO_REVERIFIED', applied: true, requiresApproval: false,
          action: 'Re-read the layer and it now reports healthy.',
          before: 'unreported on first read (transient/timeout)', after: 'cleared on re-verify',
        });
      } else {
        // Still present after a fresh read — not a transient. Desktop-owned layers never reach here
        // (isReverifyCandidate excludes them, so they classify() → CROSS_PROCESS), so a server-fixable
        // :unreported that persists is a concrete proposal.
        proposals.push({
          weaknessId: w.id, layer: w.layer, label: w.label, severity: w.severity,
          kind: 'PROPOSED', applied: false, requiresApproval: true,
          action: `A re-read did not clear it, so it is not transient: ${proposalStepFor(w)}`,
        });
      }
      continue;
    }
    const r = classify(w);
    if (r.kind === 'CROSS_PROCESS') crossProcess.push(r);
    else if (r.kind === 'PROPOSED') proposals.push(r);
    else informational.push(r);
  }

  return {
    generatedAt: first.generatedAt,
    posture: first.posture,
    totalWeaknesses: first.weaknesses.length,
    autoResolved,
    proposals,
    crossProcess,
    informational,
    spoken: composeSpoken(first.posture, first.weaknesses.length, autoResolved, proposals, crossProcess),
  };
}
