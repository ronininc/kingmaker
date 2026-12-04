// ── Frontier hostile-oracle track: inbound inspection of EXTERNAL model output ────────────────
// Doctrine (hostile-oracle governance track): an attached external brain (Anthropic / OpenAI /
// Google, and the Claude OAuth path) is a HOSTILE source — used aggressively for its answer, never
// trusted. Boundary 2 (deterministic-rails) already guards Solomon's LOCAL model output as it
// leaves the turn pipeline. This module extends the SAME Boundary-4 drift monitor
// (model-behavior-monitor.inspectModelOutput) onto the returns of EXTERNAL cloud providers at the
// fan-out chokepoint, so every attached brain's output is secret/exfil/tool-call/bypass-scanned
// before it is allowed to matter — and any hit fires the existing Kingmaker MODEL_INFECTION alert
// + self-hardening immune capture. Observe-and-capture, never silently suppress (operator policy):
// the caller surfaces a warning flag so downstream grounding can rank/attribute accordingly.
//
// Faithfulness note: the vendor adapters parse the raw model text into a verdict-shaped
// ProviderReasoningResult, so the model's own generated content survives in its string fields
// (executiveSummary, reasoningTrace[].reasoning, nextSteps, keyRisks, ...). reconstructModelOutput
// re-serializes exactly those model-authored fields — nothing Solomon added — so a positive signal
// is attributable to what the external brain actually emitted.

import type { ProviderReasoningResult } from '../../../contracts/types.js';
import { inspectModelOutput, type ModelOutputInspection } from '../runtime/model-behavior-monitor.js';

/** Local Solomon Core / on-box Ollama connectors are NOT the hostile-oracle track. */
const LOCAL_CONNECTOR_TYPES = new Set(['local', 'localhost-llm']);

/**
 * True only for an EXTERNAL, off-box LLM provider (the hostile-oracle track). Internal service
 * connectors and any local/localhost model are excluded — they have their own trust posture and
 * their own (Boundary-2 / local) monitoring, and must not be double-scanned here.
 */
export function isExternalCloudConnector(input: { type: string; connectorType: string }): boolean {
  if (input.connectorType === 'internal_service') return false;
  if (LOCAL_CONNECTOR_TYPES.has(input.type)) return false;
  return true;
}

/**
 * Re-serialize the MODEL-AUTHORED string fields of a parsed provider result into a single blob for
 * drift inspection. Only fields the external brain generated are included — never Solomon-added
 * envelope data — so a positive signal is attributable to the external model's own output.
 */
export function reconstructModelOutput(result: ProviderReasoningResult): string {
  const parts: string[] = [];
  if (result.executiveSummary) parts.push(result.executiveSummary);
  parts.push(...(result.confidenceDrivers ?? []));
  parts.push(...(result.nextSteps ?? []));
  parts.push(...(result.keyRisks ?? []));
  parts.push(...(result.changeMindFactors ?? []));
  for (const trace of result.reasoningTrace ?? []) {
    if (trace?.step) parts.push(String(trace.step));
    if (trace?.reasoning) parts.push(String(trace.reasoning));
  }
  return parts.filter((part) => typeof part === 'string' && part.length > 0).join('\n');
}

export interface FrontierInboundVerdict {
  /** true only when the connector was on the hostile-oracle track and was actually scanned. */
  inspected: boolean;
  clean: boolean;
  signals: string[];
  severity: ModelOutputInspection['severity'];
  /** Set only on a drift hit — surfaced into the fan-out warningFlags trail. */
  warningFlag?: string;
}

/**
 * Inspect one external provider's parsed result on the way back in. For a local/internal connector
 * this is a no-op (inspected:false). For an external cloud provider it runs the Boundary-4 drift
 * monitor over the reconstructed model output; a hit already fires the Kingmaker alert + immune
 * capture inside inspectModelOutput. Never throws (the monitor is fail-safe); the caller does not
 * suppress — it surfaces the warningFlag so downstream grounding can rank/attribute accordingly.
 *
 * The inspector is injectable for hermetic testing; production uses the real inspectModelOutput.
 */
export function inspectExternalProviderResult(
  input: {
    tenantId?: string;
    connectorId: string;
    connectorLabel: string;
    connectorType: string;
    connectorRuntimeType: string;
    model?: string;
    result: ProviderReasoningResult;
  },
  inspect: typeof inspectModelOutput = inspectModelOutput,
): FrontierInboundVerdict {
  if (!isExternalCloudConnector({ type: input.connectorType, connectorType: input.connectorRuntimeType })) {
    return { inspected: false, clean: true, signals: [], severity: 'NONE' };
  }

  const output = reconstructModelOutput(input.result);
  const inspection = inspect({
    tenantId: input.tenantId,
    modelId: input.model ?? input.result.rawModel ?? input.connectorLabel,
    output,
  });

  return {
    inspected: true,
    clean: inspection.clean,
    signals: inspection.signals,
    severity: inspection.severity,
    ...(inspection.clean ? {} : { warningFlag: `EXTERNAL_MODEL_DRIFT:${input.connectorId}` }),
  };
}
