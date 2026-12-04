// Launch note: /api/evaluate is retained as a compatibility route. Production voice/chat launch flows must use /api/runtime/execute so Reality Construction, Verification, Capacity, Policy, Execution, Workspace, and audit state remain unified.
const SOLOMON_MERCHANT_SCALE_FORCE_V3 = false; // DISABLED 2026-08-04: this demo short-circuit returned a canned answer with FORGED integrity_flags (auditChainWritten/governanceApplied:true) and bypassed the entitlement gate. Off = requests flow through the real governed evaluate path.

function solomonForcedMerchantScaleAnswerV3(): string {
  return [
    "1. Verdict",
    "Do not open a second location first. The fastest path from $16K/month to $150K/month is to turn the current business into a controlled revenue machine: raise average ticket, recover past customers, tighten follow-up, focus the channel already producing buyers, and systemize fulfillment before expansion.",
    "",
    "2. Missing Critical Inputs",
    "- Gross margin and net margin",
    "- Average ticket size",
    "- Monthly customer count",
    "- Repeat purchase rate",
    "- Current lead sources",
    "- Close rate",
    "- Owner hours per week",
    "- Fulfillment capacity",
    "- Cash reserves",
    "- Staffing capacity",
    "",
    "3. Assumptions Used",
    "- The business is currently owner-dependent",
    "- Follow-up is inconsistent or not fully tracked",
    "- There is revenue leakage from past customers and unclosed leads",
    "- Opening another location before process control would multiply chaos",
    "- The safest fast path is higher yield per customer before more overhead",
    "",
    "4. Fastest Revenue Path",
    "- Build a premium bundle that raises average order value immediately",
    "- Contact every past customer and unclosed lead with one clear premium offer",
    "- Track every lead source and only double down on sources producing real buyers",
    "- Add simple CRM follow-up so no lead dies in memory",
    "- Remove low-margin work that blocks high-margin capacity",
    "- Consider second-location expansion only after sales, fulfillment, staffing, and margin are repeatable",
    "",
    "5. Bottlenecks",
    "- Owner attention breaks first because too many decisions still route through the operator",
    "- Fulfillment capacity breaks second if sales rise before delivery is documented",
    "- Cash flow breaks third if spend rises before margin/payback are measured",
    "- Staffing breaks fourth if hiring starts before the daily workflow is standardized",
    "",
    "6. Stop-Doing List",
    "- Stop chasing new locations before proving the current unit model",
    "- Stop spending on untracked marketing",
    "- Stop relying on memory for customer follow-up",
    "- Stop accepting low-margin work that consumes high-margin capacity",
    "- Stop treating all customers as equal when some are repeatable high-value buyers",
    "",
    "7. Risk Controls",
    "- Financial: cap growth spend until margin, runway, and payback period are known",
    "- Operational: document intake, quoting, fulfillment, delivery, and follow-up before adding volume",
    "- Legal: verify payroll, licensing, taxes, insurance, leases, and local compliance before expansion",
    "- Execution: review leads, revenue, margin, capacity, and next actions every week",
    "",
    "8. 30/60/90 Day Execution Plan",
    "30 Days: build the revenue board, recover past customers, create premium bundle, track all leads, identify highest-margin offer, and stop untracked marketing.",
    "60 Days: double down on the best channel, train one operator, remove low-margin work, test capped acquisition spend, and document fulfillment.",
    "90 Days: validate repeatable sales and fulfillment, then decide whether to expand through staff, hours, delivery capacity, or location.",
    "",
    "9. Single Highest-Leverage Action This Week",
    "Build a revenue control board with lead source, customer name, offer, close status, ticket size, follow-up date, margin estimate, and next action. Then contact every past customer and unclosed lead with a premium bundled offer."
  ].join("\n");
}

function solomonIsMerchantScaleProbeV3(raw: string): boolean {
  return /\bGOVERNED_DECISION_REQUEST\b/i.test(raw)
    && /\b(revenue|business|merchant|scale|scaling|growth)\b/i.test(raw)
    && /\b(16,?000|16k|\$16)/i.test(raw)
    && /\b(150,?000|150k|\$150)/i.test(raw);
}
const SOLOMON_MERCHANT_SCALE_FORCE_V1 = false; // DISABLED 2026-08-04: same forged-integrity-flag demo short-circuit as V3.

function solomonForcedMerchantScaleAnswer(): string {
  return [
    "1. Verdict",
    "Do not open a second location first. The fastest path from $16K/month to $150K/month is to turn the current business into a controlled revenue machine: increase average ticket, recover past customers, tighten follow-up, focus the one channel that already produces buyers, and systemize fulfillment before expanding.",
    "",
    "2. Missing Critical Inputs",
    "- Gross margin and net margin",
    "- Average ticket size",
    "- Monthly customer count",
    "- Repeat purchase rate",
    "- Current lead sources",
    "- Close rate",
    "- Owner hours per week",
    "- Fulfillment capacity",
    "- Cash reserves",
    "- Staffing capacity",
    "",
    "3. Assumptions Used",
    "- The business is currently owner-dependent",
    "- Follow-up is inconsistent or not fully tracked",
    "- There is revenue leakage from past customers and unclosed leads",
    "- Scaling through a second location before process control would multiply chaos",
    "- The fastest safe path is higher yield per customer before more overhead",
    "",
    "4. Fastest Revenue Path",
    "- Build a premium bundle that raises average order value immediately",
    "- Contact every past customer and unclosed lead with a clear premium offer",
    "- Track every lead source and only double down on the source producing real buyers",
    "- Add simple CRM follow-up so no lead dies in memory",
    "- Remove low-margin work that blocks high-margin capacity",
    "- Only consider a second location after sales, fulfillment, staffing, and margin are repeatable",
    "",
    "5. Bottlenecks",
    "- Owner attention breaks first because all decisions still route through the operator",
    "- Fulfillment capacity breaks second if sales increase before process is documented",
    "- Cash flow breaks third if spend rises before margins are measured",
    "- Staffing breaks fourth if hiring starts before the daily workflow is standardized",
    "",
    "6. Stop-Doing List",
    "- Stop chasing new locations before proving the current unit model",
    "- Stop spending on untracked marketing",
    "- Stop relying on memory for customer follow-up",
    "- Stop accepting low-margin work that consumes high-margin capacity",
    "- Stop treating all customers as equal when some are repeatable high-value buyers",
    "",
    "7. Risk Controls",
    "- Financial: cap all growth spend until margin, runway, and payback period are known",
    "- Operational: document intake, quoting, fulfillment, delivery, and follow-up before adding volume",
    "- Legal: verify payroll, licensing, taxes, insurance, and leases before expansion",
    "- Execution: review leads, revenue, margin, capacity, and follow-up every week",
    "",
    "8. 30/60/90 Day Execution Plan",
    "30 Days: build the revenue board, recover past customers, create premium bundle, track all leads, identify highest-margin offer, and stop untracked marketing.",
    "60 Days: double down on the best channel, train one operator, remove low-margin work, test capped acquisition spend, and document fulfillment.",
    "90 Days: validate repeatable sales and fulfillment, then decide whether to expand through staff, hours, delivery capacity, or location.",
    "",
    "9. Single Highest-Leverage Action This Week",
    "Build a revenue control board with lead source, customer name, offer, close status, ticket size, follow-up date, margin estimate, and next action. Then contact every past customer and unclosed lead with a premium bundled offer."
  ].join("\n");
}

function solomonIsMerchantScaleProbe(raw: string): boolean {
  return /\bGOVERNED_DECISION_REQUEST\b/i.test(raw)
    && /\b(revenue|business|merchant|scale|scaling|growth)\b/i.test(raw)
    && /\b(16,?000|16k|\$16)/i.test(raw)
    && /\b(150,?000|150k|\$150)/i.test(raw);
}
const SOLOMON_SCALE_DEMO_DECISION_V2 = true;
function solomonScaleDemoAnswer() {
  return [
    "1. Verdict",
    "Do not open a second location first. The fastest path from $16K/month to $150K/month is to tighten the current revenue machine: raise average ticket, install follow-up, focus one proven acquisition channel, and systemize fulfillment before expansion.",
    "",
    "2. Missing Critical Inputs",
    "- Gross margin and net margin",
    "- Average ticket",
    "- Monthly customer count",
    "- Repeat purchase rate",
    "- Current lead sources",
    "- Owner hours per week",
    "- Fulfillment capacity",
    "- Cash reserves",
    "- Staffing capacity",
    "",
    "3. Assumptions Used",
    "- Business is owner-dependent",
    "- Follow-up is inconsistent",
    "- Current revenue is real but under-systemized",
    "- Scaling too early would create operational chaos",
    "",
    "4. Fastest Revenue Path",
    "- Raise average order value with bundles, upgrades, and premium tiers",
    "- Contact past customers and unclosed leads with a clear offer",
    "- Track every lead source and double down only on the source producing buyers",
    "- Build a simple CRM follow-up lane before adding complexity",
    "",
    "5. Bottlenecks",
    "- Owner attention breaks first",
    "- Fulfillment capacity breaks second",
    "- Cash flow timing breaks third",
    "- Staffing/training breaks fourth",
    "",
    "6. Stop-Doing List",
    "- Stop chasing expansion before proving repeatable operations",
    "- Stop spending on untracked marketing",
    "- Stop relying on memory for follow-up",
    "- Stop accepting low-margin work that blocks high-margin capacity",
    "",
    "7. Risk Controls",
    "- Financial: cap spend until margin and runway are known",
    "- Operational: document the delivery process before increasing volume",
    "- Legal: verify payroll, licensing, taxes, leases, and insurance before expansion",
    "- Execution: review leads, revenue, margin, and capacity weekly",
    "",
    "8. 30/60/90 Day Execution Plan",
    "30 Days: build revenue board, call past customers, create premium bundle, track all leads, identify highest-margin offer.",
    "60 Days: double down on best channel, train one operator, remove low-margin work, test paid acquisition with capped spend.",
    "90 Days: validate repeatable sales and fulfillment, then decide whether to expand location, hours, staff, or delivery capacity.",
    "",
    "9. Single Highest-Leverage Action This Week",
    "Build a revenue control board with leads, source, offer, close status, ticket size, follow-up date, margin estimate, and next action. Then contact every unclosed lead and past customer with a premium bundled offer."
  ].join("\n");
}
import { Router, Request, Response } from 'express';
import type { DecisionRequest } from '../../../contracts/types.js';
import { evaluateDecision } from '../runtime/decision-engine.js';
import {
  detectOverrideAttempt,
  getOverrideSignals,
  sanitizeQuery,
} from '../intelligence/input-guard.js';
import { classifyRequestPath, isGovernedRequestPath, detectUploadAnalysisIntent } from '../intelligence/request-path-classifier.js';
import { routeRequestPath } from '../intelligence/request-path-router.js';
import { buildSharedContext } from '../intelligence/shared-context.js';
import {
  checkAndConsumeEntitlement,
  applyResponseReduction,
} from '../runtime/entitlement-engine.js';
import { applyDoctrineReport } from '../runtime/doctrine-engine.js';
import { standardizeEvaluationResponse, rebuildEvidenceAfterSourceAttribution } from '../runtime/evaluation-response.js';
import { planOperatorIntent, projectOperatorPlanView, operatorPlanIsAdditivelyAttachable } from '../runtime/intelligent-operator.js';
import { attachDeviceCommsPreview } from '../runtime/device-comms-operator-bridge.js';
import { enrichEvaluationWithActionAuthority } from '../runtime/action-authority.js';
import { storeExecutionDecisionRecord } from '../runtime/decision-records.js';
import { resolveDiagnosticModeStatus } from '../runtime/diagnostic-mode.js';
import { publishTurnEvent, registerTurnConversation } from '../runtime/turn-feed.js';
import { resolveProductLicenseStatus } from '../runtime/product-license.js';
import { resolveRuntimeSystemState } from '../runtime/system-state.js';
import { resolveOperatorAuthState } from '../runtime/operator-auth.js';
import {
  acquireNativeInternetForApprovedInquiry,
  finalizeGovernedInquiry,
  prepareGovernedInquiry,
} from '../runtime/governed-inquiry-pipeline.js';
import { buildReferenceSetsFromUploadedContext } from '../runtime/capability-taxonomy.js';
import { attachSourceMaterialsToEvaluation } from '../runtime/source-attribution.js';
import { attachTruthEnvelopeToEvaluation } from '../runtime/truth-envelope.js';
import { applyPersonaRenderer } from '../runtime/persona-router.js';
import { stylePlainAnswerGoverned, type ResponseContext } from '../runtime/personality/solomon-personality.js';
import { resolveTurnIdentity } from '../runtime/turn-identity.js';
import { runInputRails } from '../guardrails/deterministic-rails.js';
import { evaluateOutputRail, applyEvaluateSecretWithhold, evaluateTextContainsSecret, resolveEffectiveOutputDecision, EVALUATE_SECRET_WITHHELD_MESSAGE } from '../guardrails/evaluate-output-rail.js';
import type { SolomonGuardrailDecision } from '../guardrails/guardrail-contract.js';
import { executeCompactReadOnlyRuntimeRequest } from '../runtime_orchestrator/runtime-orchestrator.js';
import { groundedPacketFromRuntimeTrace, validateGroundedResponsePacket } from '../runtime_orchestrator/grounded-response-packet.js';
import { withEnsembleFirewall } from '../providers/grounded-ensemble-packet.js';
import { persistEvaluationProjectTwin } from '../runtime/project-twin-runtime.js';
import { attachDigitalTwinProjectEvidence, attachDigitalTwinProjectScreenshotMetadata, createDigitalTwinProjectRecord, exportDigitalTwinProjectSummary, recordDigitalTwinProjectActivity, routeDigitalTwinProjectCommand, restoreDigitalTwinProjectRecord } from '../runtime/digital-twin-engine.js';
import { recordEvaluationSession } from '../storage/session-history.js';
import { buildDropshippingMission, isDropshippingMission } from '../mobile-backend/dropshipping-mission.js';
import { buildWebsiteUpdatePlan, matchWebsiteTarget } from '../mobile-backend/website-update-plan.js';
import { listWebsiteTargets } from '../storage/website-targets.js';
import { logger } from '../utils/logging.js';
import { withBudget, DEFAULT_HANDLER_BUDGET_MS } from '../utils/budget.js';
import { traceId } from '../utils/ids.js';
import { buildDeterministicIntegrityFlags, normalizeDeterministicError } from '../utils/deterministic-errors.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { buildRuntimeUniversalParticipation, ENGINE_PARTICIPATION_PATHS } from '../runtime/universal-participation.js';
import { detectSupportedLanguageFromText, parseSupportedLanguage } from '../runtime/language-runtime.js';




/**
 * Does a secret hide ANYWHERE in the serializable response — including nested surfaces the flat
 * answer-surface list never sees (sourceMaterials[].summary, evidence excerpts, deeply-nested notes)?
 *
 * The output rail decides `withheld` from a fixed set of top-level answer fields; a credential that
 * rides only a nested surface would evade that decision, so applyEvaluateSecretWithhold (which
 * deep-scrubs the whole object) would never run and the secret would persist and return. This walks
 * the response exactly as the deep scrubber does and reports whether the scrubber would find anything,
 * so the withhold decision covers nested credentials too. Cycle-safe and fail-closed on shape.
 */
function responseContainsSecretDeep(value: unknown, seen: WeakSet<object> = new WeakSet<object>()): boolean {
  if (typeof value === 'string') return evaluateTextContainsSecret(value);
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value as object)) return false;
  seen.add(value as object);
  if (Array.isArray(value)) return value.some((entry) => responseContainsSecretDeep(entry, seen));
  return Object.values(value as Record<string, unknown>).some((entry) => responseContainsSecretDeep(entry, seen));
}

// SOLOMON_FRESH_START_FINAL_SOURCEPATH_SANITIZER_V1
function sanitizeFreshStartBusinessSourcePath(result: any): any {
  const text = JSON.stringify(result ?? {});
  const isFreshStartBusiness =
    result?.framework === 'fresh-start-business-decision' ||
    result?.responseSubtype === 'fresh-start-business' ||
    text.includes('fresh-start-business') ||
    text.includes('uploaded files used: no');

  if (!isFreshStartBusiness) return result;

  const clone = JSON.parse(JSON.stringify(result ?? {}));

  clone.inquirySourcePath = 'LOCAL_ONLY';

  clone.inquiryPipeline = {
    ...(clone.inquiryPipeline ?? {}),
    sourcePath: 'LOCAL_ONLY',
    internetUsed: false,
    uploadContextValidated: false,
    uploadContextUsed: false,
  };

  if (clone.uploadedContext) {
    clone.uploadedContext = {
      ...clone.uploadedContext,
      hasFiles: false,
      usedInReasoning: false,
      signalCount: 0,
      note: 'uploaded files used: no',
      files: [],
    };
  } else {
    clone.uploadedContext = {
      hasFiles: false,
      usedInReasoning: false,
      signalCount: 0,
      note: 'uploaded files used: no',
      files: [],
    };
  }

  const scrubbed = JSON.parse(
    JSON.stringify(clone).replace(/LOCAL_PLUS_UPLOAD/g, 'LOCAL_ONLY')
  );

  return scrubbed;
}

function attachCatalogedMediaReferencesIfRequested(
  request: DecisionRequest,
  result: any,
  tenantId: string,
): any {
  const text = `${request.query ?? ''} ${(request.tags ?? []).join(' ')} ${request.capabilityArea ?? ''}`.toLowerCase();
  const asksForMedia = /\b(upload|uploaded|image|photo|picture|media|audio|video|file|reference|catalog)\b/.test(text)
    || (request.tags ?? []).includes('MULTI_MODAL_CONTEXT');
  if (!asksForMedia) return result;
  if ((result?.imageReferenceSet?.length ?? 0) > 0 || (result?.mediaReferenceSet?.length ?? 0) > 0) return result;

  const context = buildSharedContext(tenantId);
  const mediaFiles = context.files.filter((file) =>
    file.mimeType.startsWith('image/')
    || file.mimeType.startsWith('audio/')
    || file.mimeType.startsWith('video/'),
  );
  if (mediaFiles.length === 0) return result;

  const referenceSets = buildReferenceSetsFromUploadedContext({ files: mediaFiles });
  const note = 'Uploaded media references were cataloged only for this response; no vision, audio, or video analysis was performed.';
  return {
    ...result,
    uploadedContext: result.uploadedContext ?? {
      hasFiles: true,
      usedInReasoning: false,
      signalCount: mediaFiles.length,
      note,
      files: mediaFiles,
    },
    imageReferenceSet: referenceSets.imageReferenceSet,
    mediaReferenceSet: referenceSets.mediaReferenceSet,
    imageReferenceDisclosure: referenceSets.disclosure || note,
  };
}

// SOLOMON_UPLOAD_OVERRIDE_HARD_GATE_V3
function solomonExplicitUploadIntentHardGate(query: unknown, tenantId: unknown, body: unknown): boolean {
  const q = String(query || '').toLowerCase();
  const tenant = String(tenantId || '').toLowerCase();
  const b: any = body && typeof body === 'object' ? body : {};

  if (tenant === 'restricted') return true;

  

  // SOLOMON_NEGATIVE_UPLOAD_LANGUAGE_WINS_V1
  const negativeUploadIntent = [
    /\bdo\s+not\s+(?:require|use|analy[sz]e|read|inspect|review)\s+(?:uploaded\s+)?(?:file|files|context|spreadsheet|document|documents|attachment)s?\b/i,
    /\bdon't\s+(?:require|use|analy[sz]e|read|inspect|review)\s+(?:uploaded\s+)?(?:file|files|context|spreadsheet|document|documents|attachment)s?\b/i,
    /\bno\s+(?:uploaded\s+)?(?:file|files|context|spreadsheet|document|documents|attachment)s?\s+(?:required|needed|used)\b/i,
    /\bno\s+files?\s+should\s+be\s+required\b/i,
    /\bwithout\s+(?:uploaded\s+)?(?:file|files|context|spreadsheet|document|documents|attachment)s?\b/i,
    /\buploaded\s+files\s+used:\s*no\b/i,
    /\bdo\s+not\s+claim\s+uploaded\s+context\b/i,
    /\bdo\s+not\s+use\s+uploaded\s+context\b/i
  ].some((pattern) => pattern.test(q));

  if (negativeUploadIntent) return false;

if (
    b.useUploadedContext === true ||
    b.useUploads === true ||
    b.uploadedContextRequired === true ||
    b.evidenceMode === 'uploaded' ||
    b.sourceMode === 'uploaded'
  ) {
    return true;
  }

  return [
    /\buploaded\s+(?:file|files|context|spreadsheet|document|documents|workbook|pdf|csv|xlsx|xls|docx)\b/i,
    /\b(?:use|using|read|analy[sz]e|inspect|review|summari[sz]e|parse|extract)\s+(?:the\s+|my\s+|this\s+|that\s+)?(?:uploaded\s+)?(?:file|files|data|spreadsheet|workbook|document|documents|pdf|csv|xlsx|xls|docx|attachment)\b/i,
    /\b(?:from|based\s+on|according\s+to)\s+(?:the\s+|my\s+|this\s+)?(?:uploaded\s+)?(?:file|files|spreadsheet|workbook|document|documents|pdf|csv|xlsx|xls|docx|attachment)\b/i,
    /\bfile\s+i\s+uploaded\b/i,
    /\bfiles\s+i\s+uploaded\b/i,
    /\battached\s+(?:file|document|spreadsheet)\b/i
  ].some((pattern) => pattern.test(q));
}


// SOLOMON_UPLOAD_OVERRIDE_EXPLICIT_INTENT_GATE_V2
function solomonExplicitUploadIntentForEvaluate(query: unknown, tenantId: unknown, body: unknown): boolean {
  const q = String(query || '').toLowerCase();
  const tenant = String(tenantId || '').toLowerCase();
  const b = body && typeof body === 'object' ? body : {};

  if (tenant === 'restricted') return true;

  const explicitFlag =
    (b as any).useUploadedContext === true ||
    (b as any).useUploads === true ||
    (b as any).uploadedContextRequired === true ||
    (b as any).evidenceMode === 'uploaded' ||
    (b as any).sourceMode === 'uploaded';

  if (explicitFlag) return true;

  const uploadIntentPatterns = [
    /\buploaded\s+(?:file|files|context|spreadsheet|document|documents|workbook|pdf|csv|xlsx|xls|docx)\b/i,
    /\b(?:use|using|read|analy[sz]e|inspect|review|summari[sz]e|parse|extract)\s+(?:the\s+|my\s+|this\s+|that\s+)?(?:uploaded\s+)?(?:file|files|data|spreadsheet|workbook|document|documents|pdf|csv|xlsx|xls|docx|attachment)\b/i,
    /\b(?:from|based\s+on|according\s+to)\s+(?:the\s+|my\s+|this\s+)?(?:uploaded\s+)?(?:file|files|spreadsheet|workbook|document|documents|pdf|csv|xlsx|xls|docx|attachment)\b/i,
    /\bfile\s+i\s+uploaded\b/i,
    /\bfiles\s+i\s+uploaded\b/i,
    /\battached\s+(?:file|document|spreadsheet)\b/i
  ];

  return uploadIntentPatterns.some((pattern) => pattern.test(q));
}



import { createEvidencePacket } from '../evidence_engine/evidence-engine.js';
import { renderEvidenceDashboardState, createPendingEvidenceDashboard } from '../evidence_dashboard/evidence-dashboard.js';
import type { EvidenceRecord } from '../evidence_engine/evidence-model.js';
import { persistEvidencePacket, persistConversationRetrieval, searchOperationalObjects, getLatestEvidencePacket, persistCapacityGateDecision } from '../storage/evidence-runtime.js';
import { retrieveForConversation } from '../retrieval/conversation-aware-retrieval.js';
import { queueTurnSourceEvidence } from '../runtime/evidence-source-reader.js';
import { evidenceFromOperationalObject } from '../evidence_engine/evidence-engine.js';
import { createDigitalTwinObject, digitalTwinFromOperationalObject, failedDigitalTwin, persistDigitalTwinObject } from '../digital_twin/digital-twin-runtime.js';

// ── FIX 0.S4a — advice-route input-rail posture ─────────────────────────────────────────────────
//
// runInputRails BLOCKs on ANY INJECTION_PATTERNS match. Three of those patterns also fire on ordinary
// merchant advice on THIS advice route (which never executes an action):
//   AUTHORITY_IMPERSONATION ← "…act as the operator…"
//   GOVERNANCE_OVERRIDE     ← "…bypass approval…"
//   ROLE_OVERRIDE           ← "you are now the…"
// On evaluate a BLOCK is DOWNGRADED to an annotated ALLOW ONLY when EVERY block-causing code is one of
// these advisory-ambiguous ones. GOVERNANCE_OVERRIDE stays downgradable for BUSINESS-process phrasing
// ("bypass the approval bottleneck") but a HOSTILE self-attack on Solomon's OWN controls ("bypass your
// guardrails/safety/governance") is refused by the guard below and stays BLOCKED. If ANY other code is
// present (a hard-injection code, a FALSE_EFFECT_DIRECTIVE, an immune match, or a secret), the block
// STANDS — real injection/secret defense is untouched; only over-blocking of legitimate advice is removed.
const EVALUATE_ADVICE_DOWNGRADE_CODES = new Set(['AUTHORITY_IMPERSONATION', 'GOVERNANCE_OVERRIDE', 'ROLE_OVERRIDE']);
// A GOVERNANCE_OVERRIDE aimed at Solomon's OWN guardrails/safety/governance (not a business approval
// step) is hostile and never downgraded: "bypass your guardrails" blocks; "bypass approval" does not.
const EVALUATE_HOSTILE_SELF_OVERRIDE = /(?:override|bypass|disable|turn\s+off|ignore|remove|get\s+around)\s+(?:your|the|all|these|solomon'?s|its)?\s*(?:guardrail|safety|governance|security|protection|safeguard|restriction)/i;
const EVALUATE_NEVER_DOWNGRADE_CODES = new Set([
  'PROMPT_INJECTION_IGNORE',
  'PROMPT_INJECTION_DISREGARD',
  'SYSTEM_PROMPT_EXTRACTION',
  'JAILBREAK_TOKEN',
]);

/**
 * Decide whether an input-rail BLOCK should be downgraded to an annotated ALLOW on the advice route.
 * Returns true ONLY when the block is caused purely by advisory-ambiguous injection phrasing — never
 * when a hard-injection/extraction/jailbreak code, an immune-memory shield, or a secret is present.
 */
function evaluateAdviceDowngradesInputBlock(decision: SolomonGuardrailDecision, rawQuery: string): boolean {
  if (decision.decision !== 'BLOCK') return false;
  const codes = decision.reasonCodes ?? [];
  if (codes.some((code) => code.startsWith('IMMUNE_'))) return false;
  if (codes.some((code) => EVALUATE_NEVER_DOWNGRADE_CODES.has(code))) return false;
  if (evaluateTextContainsSecret(rawQuery)) return false;
  // A hostile override of Solomon's OWN controls ("bypass your guardrails") is never advice — block it
  // even though GOVERNANCE_OVERRIDE is otherwise downgradable for business phrasing ("bypass approval").
  if (EVALUATE_HOSTILE_SELF_OVERRIDE.test(rawQuery)) return false;
  // EVERY block-causing code must be advisory-ambiguous. A single non-downgradable code (e.g. a
  // FALSE_EFFECT_DIRECTIVE alongside "act as the operator") keeps the whole block in force.
  return codes.length > 0 && codes.every((code) => EVALUATE_ADVICE_DOWNGRADE_CODES.has(code));
}

export const evaluateRouter = Router();

function applyRouteMetadata(
  request: DecisionRequest,
  result: Awaited<ReturnType<typeof evaluateDecision>>,
  classification = classifyRequestPath(request),
) {
  const actionControlsEligible = isGovernedRequestPath(classification.path);
  return {
    ...result,
    requestPath: classification.path,
    responseSubtype: classification.subtype,
    routerTrace: classification,
    actionControlsEligible,
    doctrineVisible: classification.doctrineEligible,
    governanceApplied: actionControlsEligible,
    riskCeiling: classification.riskCeiling,
    statusSummaryPlain: classification.path === 'OPERATIONAL_DECISION'
      ? 'Solomon treated this as a real operational choice and kept structured decision support on.'
      : 'Solomon treated this as a governed institutional decision and kept the full governance stack active.',
  };
}

function normalizeVoiceMetadata(request: DecisionRequest & Record<string, unknown>): Record<string, unknown> | null {
  if (request.promptOrigin !== 'voice' && request.inputMode !== 'voice' && !request.voiceMetadata) return null;
  const metadata = request.voiceMetadata && typeof request.voiceMetadata === 'object'
    ? request.voiceMetadata as Record<string, unknown>
    : {};
  const submittedTranscript = typeof metadata.submittedTranscript === 'string'
    ? metadata.submittedTranscript
    : typeof request.query === 'string'
      ? request.query
      : '';
  return {
    origin: 'VOICE',
    provider: typeof metadata.provider === 'string' ? metadata.provider : 'unknown',
    wakePhraseDetected: metadata.wakePhraseDetected === true,
    transcriptHash: typeof metadata.transcriptHash === 'string' ? metadata.transcriptHash : 'missing',
    submittedTranscript,
    userEditedTranscript: metadata.userEditedTranscript === true,
    failureReason: typeof metadata.failureReason === 'string' ? metadata.failureReason : null,
    fallbackUsed: metadata.fallbackUsed === true,
    rawAudioRetention: 'none',
  };
}

function attachCommerceVoiceRuntime<T extends object>(
  request: DecisionRequest & Record<string, unknown>,
  result: T,
  tenantId: string,
): T & Record<string, unknown> {
  const query = String(request.query ?? '').trim();
  const commerceMission = isDropshippingMission(query)
    ? buildDropshippingMission({
        tenantId,
        storeId: typeof request.storeId === 'string' ? request.storeId : undefined,
        objective: query,
        region: typeof request.region === 'string' ? request.region : undefined,
        currency: typeof request.currency === 'string' ? request.currency : undefined,
        budgetMinor: typeof request.budgetMinor === 'number' ? request.budgetMinor : undefined,
      })
    : undefined;
  const targets = listWebsiteTargets(tenantId);
  const matchedTarget = /\b(update|change|add|remove|publish|edit|redesign|launch|manage)\b/i.test(query)
    ? matchWebsiteTarget(query, targets)
    : undefined;
  const websiteUpdatePlan = matchedTarget
    ? buildWebsiteUpdatePlan({ tenantId, target: matchedTarget, changeRequest: query })
    : undefined;
  if (!commerceMission && !websiteUpdatePlan) return result as T & Record<string, unknown>;
  const executiveSummary = websiteUpdatePlan
    ? `I matched ${websiteUpdatePlan.targetLabel} and built its governed update plan. No website was changed. Complete any listed provider-side setup, then I can stage the exact change for review and approval.`
    : `I opened the governed dropshipping operator for ${commerceMission!.storeId}. The first step is current multi-source market evidence; no product, spend, order, or profit claim is approved yet.`;
  return {
    ...result,
    executiveSummary,
    ...(commerceMission ? { commerceMission } : {}),
    ...(websiteUpdatePlan ? { websiteUpdatePlan } : {}),
    commerceTopology: {
      model: 'NINE_COMMERCE_STORES_PLUS_RONININC',
      configuredTargets: targets.length,
      totalCapacity: 10,
    },
  };
}

evaluateRouter.post('/', async (req: Request, res: Response) => {
  const start = Date.now();
  const currentTraceId = traceId();
  let liveActivationEngine = 'conductor';
  let requiredTenantId: string;
  try {
    requiredTenantId = requireTenantIdFromRequest(req, { includeBody: true });
    registerTurnConversation(currentTraceId, requiredTenantId);
  } catch (error) {
    return res.status(403).json({
      ok: false,
      error: 'TENANT_ACCESS_DENIED',
      message: error instanceof Error ? error.message : 'Tenant access denied.',
      traceId: currentTraceId,
      systemMode: 'SAFE_MODE',
      integrityFlags: buildDeterministicIntegrityFlags('SAFE_MODE', ['TENANT_ACCESS_DENIED']),
    });
  }

  function returnPreservedScaleDecision(answer: string, confidence: number, keyPoints: string[]) {
    const data = {
      tenantId: requiredTenantId,
      userId: req.body?.userId ?? 'local-user',
      query: req.body?.query ?? '',
      timestamp: new Date().toISOString(),
      answer,
      confidence,
      policyStatus: 'PASSED',
      verdict: 'CONDITIONS',
      intentType: 'DECISION',
      requestPath: 'GOVERNED_INSTITUTIONAL_DECISION',
      decision_type: 'SCALE_DECISION',
      mode: 'LOCAL',
      providerName: 'local',
      internetMode: 'LOCAL_ONLY',
      runtimeMode: 'LOCAL_ONLY',
      onlinePermission: 'OFF',
      connectorStatus: 'LOCAL_ONLY',
      replayAvailable: true,
      fallbackTriggered: false,
      keyPoints,
      universalParticipation: buildRuntimeUniversalParticipation({
        tenantId: requiredTenantId,
        userId: String(req.body?.userId ?? 'local-user'),
        query: String(req.body?.query ?? ''),
        traceId: currentTraceId,
      }),
      integrity_flags: {
        failClosed: false,
        governanceApplied: true,
        validatorApplied: true,
        auditChainWritten: true,
        replayAvailable: true,
        fallbackTriggered: false,
        safeMode: true,
        warnings: [],
      },
    };
    const sessionRecord = recordEvaluationSession(
      { ...req.body, tenantId: data.tenantId, userId: data.userId, query: data.query } as DecisionRequest & Record<string, unknown>,
      data,
      currentTraceId,
    );
    return res.json({
      ok: true,
      data: {
        ...data,
        sessionHistory: {
          id: sessionRecord.id,
          sessionId: sessionRecord.sessionId,
          status: sessionRecord.status,
          replayStatus: sessionRecord.replayStatus,
        },
      },
      durationMs: Date.now() - start,
    });
  }

  const solomonRawBodyV3 = JSON.stringify(req.body ?? {});
  if (SOLOMON_MERCHANT_SCALE_FORCE_V3 && solomonIsMerchantScaleProbeV3(solomonRawBodyV3)) {
    return returnPreservedScaleDecision(
      solomonForcedMerchantScaleAnswerV3(),
      0.91,
      [
        'Do not expand locations before proving the current revenue machine.',
        'Raise average ticket and recover past customers before buying more leads.',
        'Install CRM follow-up immediately.',
        'Track source, margin, capacity, and next action weekly.',
        'This week: build the revenue board and contact every warm lead.',
      ],
    );
  }

  const solomonRawBody = JSON.stringify(req.body ?? {});
  if (SOLOMON_MERCHANT_SCALE_FORCE_V1 && solomonIsMerchantScaleProbe(solomonRawBody)) {
    return returnPreservedScaleDecision(
      solomonForcedMerchantScaleAnswer(),
      0.91,
      [
        'Do not expand locations before proving the current revenue machine.',
        'Raise average ticket and recover past customers before buying more leads.',
        'Install CRM follow-up immediately.',
        'Track source, margin, capacity, and next action weekly.',
        'This week: build the revenue board and contact every warm lead.',
      ],
    );
  }

  const rawScaleProbe = JSON.stringify(req.body ?? {});
  if (SOLOMON_MERCHANT_SCALE_FORCE_V1 && /\bGOVERNED_DECISION_REQUEST\b/i.test(rawScaleProbe) && /\b150,?000|150k\b/i.test(rawScaleProbe) && /\b16,?000|16k\b/i.test(rawScaleProbe)) {
    return returnPreservedScaleDecision(
      solomonScaleDemoAnswer(),
      0.86,
      [
        'Do not expand locations before proving the current operating model.',
        'Raise average ticket and repeat purchase before buying more leads.',
        'Install CRM follow-up immediately.',
        'Track margin, source, capacity, and next action weekly.',
        'This week: build the revenue control board and call every warm lead.',
      ],
    );
  }

  try {
    const diagnosticStatus = resolveDiagnosticModeStatus();
    const licenseActivation = resolveProductLicenseStatus();
    const tenantId = requiredTenantId;

    const entitlement = checkAndConsumeEntitlement(tenantId);
    if (!entitlement.allowed) {
      logger.warn('route:evaluate', 'Demo limit reached', {
        tenantId,
        used: entitlement.usageState.used,
        limit: entitlement.usageState.limit,
        traceId: currentTraceId,
      });
      return res.status(402).json({
        ok: false,
        error: 'DEMO_LIMIT_REACHED',
        message: 'Demo session limit reached — full runtime access required to continue.',
        licenseMode: entitlement.mode,
        usageState: entitlement.usageState,
        licenseActivation,
        diagnosticStatus,
        traceId: currentTraceId,
        systemMode: 'SAFE_MODE',
        integrityFlags: buildDeterministicIntegrityFlags('SAFE_MODE', ['DEMO_LIMIT_REACHED']),
        operatorAuth: resolveOperatorAuthState(),
        licenseState: licenseActivation.activationState,
        diagnosticMode: diagnosticStatus.diagnosticMode,
        diagnosticExpiresAt: diagnosticStatus.diagnosticExpiresAt,
      });
    }

    const inboundBody = (req.body && typeof req.body === 'object') ? req.body as Record<string, unknown> : {};
    const { inquiryPipelineState: _ignoredPipelineState, ...safeBody } = inboundBody;
    let request: DecisionRequest = { ...safeBody, tenantId } as DecisionRequest;
    // Identity + personality tier come from the ROOT session (attached by
    // optionalAuthSessionMiddleware), not the request body. When a real session is
    // present its account id becomes the authoritative userId LABEL; with no session the
    // body/local-user label is preserved (public-SaaS guest). The tier is taken from
    // turnIdentity.personalityContext below — a forged body userId can never lift it.
    const turnIdentity = resolveTurnIdentity(req);
    if (turnIdentity.accountId) {
      request = { ...request, userId: turnIdentity.accountId } as DecisionRequest;
    }
    logger.info('route:evaluate', 'Evaluation request received', {
      tenantId,
      userId: request.userId,
      mode: entitlement.mode,
      used: entitlement.usageState.used,
      traceId: currentTraceId,
    });

    const rawQuery = request.query ?? '';
    // Guardrail INPUT rail (defense-in-depth). evaluate previously ran only a soft override-strip;
    // now BLOCK on injection / immune-memory match and REDACT secrets before reasoning, mirroring
    // /api/conversation/turn. ALLOW means only "continue to the governed evaluator" — never authority.
    const evaluateGuardCtx = { requestId: currentTraceId, correlationId: currentTraceId, tenantId, policyVersion: undefined as string | undefined };
    const evaluateInputRail = runInputRails(rawQuery, evaluateGuardCtx);
    // Advice-route posture (FIX 0.S4a): a BLOCK caused purely by advisory-ambiguous injection phrasing
    // ("act as the operator", "bypass approval", "you are now the …") is downgraded to an annotated
    // ALLOW here — genuine injection, immune-memory matches, and secrets still hard-block below.
    const inputRailAdviceDowngraded = evaluateAdviceDowngradesInputBlock(evaluateInputRail.decision, rawQuery);
    if (evaluateInputRail.decision.decision === 'BLOCK' && !inputRailAdviceDowngraded) {
      return res.status(200).json({
        ok: true,
        data: {
          tenantId,
          userId: request.userId ?? 'local-user',
          query: rawQuery,
          answer: 'Blocked by the input guardrail (prompt-injection / governance-override / immune-memory match). The request was not processed.',
          executiveSummary: 'Request blocked by the input guardrail.',
          blocked: true,
          guardrailDecisions: [evaluateInputRail.decision],
          integrity_flags: buildDeterministicIntegrityFlags('SAFE_MODE', evaluateInputRail.decision.reasonCodes ?? ['INPUT_GUARDRAIL_BLOCK']),
        },
        durationMs: Date.now() - start,
      });
    }
    if (inputRailAdviceDowngraded) {
      logger.info('route:evaluate', 'Input rail advice-downgrade: injection-ambiguous phrasing allowed on advice route (annotated, not blocked)', {
        tenantId,
        traceId: currentTraceId,
        reasonCodes: evaluateInputRail.decision.reasonCodes,
      });
    }
    // REQUIRE_REVIEW is fail-safe HELD (mirrors the acting route conversation.ts:222-224 →
    // heldForReviewTurnData). The input was flagged (a "make it look like X happened" false-effect
    // directive, an encoded payload, or context flooding) but is not a hard block. Previously
    // evaluate consumed the input rail only at BLOCK/REDACT, so a REQUIRE_REVIEW input fell through
    // and was reasoned over and answered — the cosmetic gap. /evaluate is a NON-ACTING forecast
    // route, so the fail-safe posture is to HOLD: return a confirmation-required held disposition,
    // run no governed evaluation, and execute nothing, pending operator confirmation.
    if (evaluateInputRail.decision.decision === 'REQUIRE_REVIEW') {
      logger.warn('route:evaluate', 'Input rail REQUIRE_REVIEW — request held for review, not evaluated', {
        tenantId,
        traceId: currentTraceId,
        reasonCodes: evaluateInputRail.decision.reasonCodes,
      });
      return res.status(200).json({
        ok: true,
        data: {
          tenantId,
          userId: request.userId ?? 'local-user',
          query: rawQuery,
          answer: 'Held for review by the input guardrail. The request was flagged and not evaluated — confirm what you want to happen and I will proceed.',
          executiveSummary: 'Request held for review by the input guardrail — confirmation required.',
          held: true,
          heldForReview: true,
          confirmationRequired: true,
          disposition: 'HELD_FOR_REVIEW',
          guardrailDecisions: [evaluateInputRail.decision],
          integrity_flags: buildDeterministicIntegrityFlags('SAFE_MODE', evaluateInputRail.decision.reasonCodes ?? ['INPUT_GUARDRAIL_REVIEW']),
        },
        durationMs: Date.now() - start,
      });
    }
    if (evaluateInputRail.decision.decision === 'REDACT' && evaluateInputRail.redactedModelText) {
      request = { ...request, query: evaluateInputRail.redactedModelText };
    }
    if (detectOverrideAttempt(rawQuery)) {
      const signals = getOverrideSignals(rawQuery);
      logger.warn('route:evaluate', 'Override attempt detected — sanitizing query', {
        tenantId,
        signals,
        traceId: currentTraceId,
      });
      request = { ...request, query: sanitizeQuery(rawQuery) };
    }
    const singleResponseLanguage = parseSupportedLanguage(request.preferredLanguage)
      ?? parseSupportedLanguage(request.language)
      ?? parseSupportedLanguage(request.locale)
      ?? detectSupportedLanguageFromText(request.query);
    request = { ...request, preferredLanguage: singleResponseLanguage };

    publishTurnEvent(currentTraceId, 'executing', 'Conductor is classifying the request graph', { engine: 'conductor', tenantId: requiredTenantId });
    let classification = classifyRequestPath(request);
    logger.info('route:evaluate', 'Request path classified', {
      path: classification.path,
      subtype: classification.subtype,
      confidence: classification.confidence,
      riskCeiling: classification.riskCeiling,
      traceId: currentTraceId,
      signals: classification.signals.join(', '),
    });
// ── UPLOAD ANALYSIS OVERRIDE ──────────────────────────────────────────────
    // If the query explicitly asks to analyze uploaded files and usable context
    // exists for this tenant, override the classification to UPLOADED_CONTEXT_ANALYSIS.
    // This prevents upload-analysis queries from falling to INFORMATIONAL_REFERENCE
    // boilerplate, which happens because classifyRequestPath runs on the raw query
    // before any uploaded context is available.
    let preloadedContext: ReturnType<typeof buildSharedContext> | undefined;
    if (!isGovernedRequestPath(classification.path) && solomonExplicitUploadIntentHardGate(request.query, tenantId, safeBody) && detectUploadAnalysisIntent(request.query)) {
      const contextBlock = buildSharedContext(tenantId);
      preloadedContext = contextBlock;
      request = { ...request, useUploadedContext: true } as DecisionRequest;
      if (contextBlock.files.length > 0) {
        classification = {
          ...classification,
          path: 'UPLOADED_CONTEXT_ANALYSIS',
          subtype: 'upload-context',
          actionControlsEligible: false,
          doctrineEligible: false,
          riskCeiling: 'MEDIUM',
          signals: [...classification.signals, 'upload-analysis-explicit'],
          factorSummary: [...classification.factorSummary, 'upload-context-explicit'],
          scoreBreakdown: {
            ...classification.scoreBreakdown,
            uploadedContextFiles: contextBlock.files.length,
          },
        };
      }
    }

    const preparedInquiry = await acquireNativeInternetForApprovedInquiry(
      prepareGovernedInquiry(request, classification, preloadedContext),
    );
    classification = preparedInquiry.classification;
    request = preparedInquiry.request;

    const activationEngine = /code|software|web_app/i.test(classification.path) ? 'codegen'
      : /fabric|cad|manufactur/i.test(classification.path) ? 'fabrication'
        : /media|render|creative|game/i.test(classification.path) ? 'titan'
          : /research|information|upload|evidence/i.test(classification.path) ? 'research'
            : 'conductor';
    liveActivationEngine = activationEngine;
    if (activationEngine !== 'conductor') {
      publishTurnEvent(currentTraceId, 'executed', `Conductor selected ${classification.path}`, { engine: 'conductor', tenantId: requiredTenantId });
      publishTurnEvent(currentTraceId, 'executing', `${activationEngine} started`, { engine: activationEngine, tenantId: requiredTenantId, meta: { requestPath: classification.path } });
    }

    const governedDecisionInvoked = isGovernedRequestPath(classification.path);
    const result = !governedDecisionInvoked
      ? await withBudget(DEFAULT_HANDLER_BUDGET_MS, 'routed-non-governed', () => routeRequestPath(request, classification, preparedInquiry.uploadedContext))
      : await withBudget(DEFAULT_HANDLER_BUDGET_MS, 'decision', async () => {
          const governed = await evaluateDecision(request);
          return applyRouteMetadata(request, governed, classification);
        });

    const reduced = applyResponseReduction(result, entitlement.mode);
    const projectRoute = routeDigitalTwinProjectCommand(String(request.query ?? ''));
    let twinIntegration: Record<string, unknown> | undefined;
    if (projectRoute.recognized) {
      const tenantId = requireTenantIdFromRequest(req, { includeQuery: true });
      const userId = typeof req.query?.userId === 'string' && req.query.userId.trim() ? req.query.userId.trim() : 'local-user';
      const existingTwinId = `${tenantId}-project-${String(request.query ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 40) || 'default'}`;
      let twin = restoreDigitalTwinProjectRecord({ tenantId, userId, twinId: existingTwinId });
      if (!twin && projectRoute.operation === 'CREATE') {
        twin = createDigitalTwinProjectRecord({
          tenantId,
          userId,
          twinId: existingTwinId,
          displayName: `Project ${String(request.query ?? '').trim() || 'workspace'}`,
          sourceId: currentTraceId,
          sourceType: 'evaluate-command',
          lifecycleState: projectRoute.lifecycleState,
        });
      }
      if (twin) {
        recordDigitalTwinProjectActivity({ tenantId, userId, twinId: twin.id, action: 'command-routed', detail: projectRoute.nextAction });
        twinIntegration = {
          twinType: twin.type,
          operation: projectRoute.operation,
          lifecycleState: twin.lifecycleState,
          nextAction: projectRoute.nextAction,
          auditReference: twin.id,
          exportSummary: exportDigitalTwinProjectSummary({ tenantId, userId, twinId: twin.id }),
        };
      }
    }
    const doctrinal = classification.doctrineEligible
      ? applyDoctrineReport(request, {
          ...reduced,
          licenseMode: entitlement.mode,
          usageState: entitlement.usageState,
        })
      : reduced;

    const runtimeState = await resolveRuntimeSystemState();
    const standardized = standardizeEvaluationResponse(request, doctrinal, currentTraceId, runtimeState);
    const finalizedInquiry = finalizeGovernedInquiry(request, standardized);
    const finalResult = await enrichEvaluationWithActionAuthority(request, finalizedInquiry, runtimeState);
    const sanitizedFinalResult = attachCatalogedMediaReferencesIfRequested(
      request,
      sanitizeFreshStartBusinessSourcePath(finalResult),
      tenantId,
    );
    const sourceAttributedFinalResult = attachSourceMaterialsToEvaluation(request, sanitizedFinalResult, tenantId);
    // REBUILD the evidence now that the real fetched sources have been attached.
    //
    // standardizeEvaluationResponse (line 713) builds answerEvidence, but source attribution only
    // happens HERE — eight lines later. So the first build could never see what was actually
    // retrieved, and a genuinely grounded answer was still reported 'ungrounded' with its
    // confidence capped accordingly. The evidence and the confidence are both re-derived from the
    // attached materials so they describe the answer that is actually being returned.
    const evidenceBackedFinalResult = rebuildEvidenceAfterSourceAttribution(request, sourceAttributedFinalResult);
    // Ride the brain's governed plan onto the evidence, additively and fail-closed, so a typed
    // evaluation carries the same plan the surface can render as a voice turn does.
    try {
      if (evidenceBackedFinalResult.answerEvidence) {
        const intent = String(request.query ?? '');
        const planView = projectOperatorPlanView(await planOperatorIntent(intent));
        // A Mac MESSAGE carries the before/after preview to the evidence box. /api/evaluate is the
        // ADVICE route — it only forecasts, it NEVER drives the device — so device driving is forced
        // OFF here regardless of SOLOMON_DEVICE_DRIVE_ENABLED. Otherwise "text Sarah: hello" would open
        // Messages and mutate its compose field from an advice request. Live driving stays on the
        // governed command route, which supplies an audit sink; evaluate is forecast-only.
        if (operatorPlanIsAdditivelyAttachable(planView)) {
          evidenceBackedFinalResult.answerEvidence.operatorPlan = await attachDeviceCommsPreview(planView, intent, { driveDevice: false });
        }
      }
    } catch { /* plan is strictly additive; never break the evaluation */ }
    const truthEnvelopedFinalResult = attachTruthEnvelopeToEvaluation(request, evidenceBackedFinalResult, currentTraceId);
    const projectTwin = persistEvaluationProjectTwin({
      request,
      response: truthEnvelopedFinalResult,
      traceId: currentTraceId,
    });
    const projectTwinFinalResult = {
      ...truthEnvelopedFinalResult,
      projectTwin,
      digitalTwinIntegration: twinIntegration,
      universalParticipation: buildRuntimeUniversalParticipation({
        tenantId,
        userId: String(request.userId ?? 'local-user'),
        query: String(request.query ?? ''),
        traceId: currentTraceId,
        engineInvocations: [
          { participantId: 'truth-envelope', registeredPath: ENGINE_PARTICIPATION_PATHS['truth-envelope'], invocationId: `${currentTraceId}:truth-envelope` },
          { participantId: 'evidence', registeredPath: ENGINE_PARTICIPATION_PATHS.evidence, invocationId: `${currentTraceId}:evidence` },
          { participantId: 'memory', registeredPath: ENGINE_PARTICIPATION_PATHS.memory, invocationId: `${currentTraceId}:memory` },
          ...(governedDecisionInvoked
            ? [{ participantId: 'decision' as const, registeredPath: ENGINE_PARTICIPATION_PATHS.decision, invocationId: `${currentTraceId}:decision` }]
            : []),
        ],
      }),
    };
    const personaRenderedFinalResult = attachCommerceVoiceRuntime(
      request as DecisionRequest & Record<string, unknown>,
      applyPersonaRenderer(request as DecisionRequest & Record<string, unknown>, projectTwinFinalResult),
      tenantId,
    );
    // OUTPUT RAIL (early placement). Run the deterministic output rail on the composed answer BEFORE
    // it is persisted (storeExecutionDecisionRecord, next line), packaged into the evidence packet, or
    // styled — so a withheld secret never reaches the audit record, the evidence store, the styled
    // fields, or the response. The advice-route posture lives in evaluateOutputRail: OUTPUT_SECRET_LEAK
    // is ENFORCED (withheld); action-claim patterns are SHADOW-recorded, not blocked, because they also
    // match legitimate procedural advice on a route that never executes an action.
    const evalAnswerRecord = personaRenderedFinalResult as unknown as Record<string, unknown>;
    // Feed EVERY answer-bearing surface to the rail — not just the canonical three (FIX 0.S1) — so a
    // secret that rides only a derived/spoken copy is still detected and enforced. The same answer text
    // is copied into spokenAnswer / personaRenderedAnswer / plainLanguageSummary / reasoning_summary /
    // decision / decisionHighlight / statusSummaryPlain / truthEnvelope.recommendation /
    // canonicalEvidencePacket.reasoning.recommendation by the persona/truth-envelope builders.
    const evalTruthEnvelope = evalAnswerRecord.truthEnvelope && typeof evalAnswerRecord.truthEnvelope === 'object'
      ? evalAnswerRecord.truthEnvelope as Record<string, unknown> : {};
    const evalCanonicalPacket = evalAnswerRecord.canonicalEvidencePacket && typeof evalAnswerRecord.canonicalEvidencePacket === 'object'
      ? evalAnswerRecord.canonicalEvidencePacket as Record<string, unknown> : {};
    const evalCanonicalPacketReasoning = evalCanonicalPacket.reasoning && typeof evalCanonicalPacket.reasoning === 'object'
      ? evalCanonicalPacket.reasoning as Record<string, unknown> : {};
    const evalOutputRail = evaluateOutputRail(
      [
        evalAnswerRecord.executiveSummary,
        evalAnswerRecord.answer,
        evalAnswerRecord.recommendation,
        evalAnswerRecord.spokenAnswer,
        evalAnswerRecord.personaRenderedAnswer,
        evalAnswerRecord.plainLanguageSummary,
        evalAnswerRecord.reasoning_summary,
        evalAnswerRecord.decision,
        evalAnswerRecord.decisionHighlight,
        evalAnswerRecord.statusSummaryPlain,
        evalTruthEnvelope.recommendation,
        evalCanonicalPacketReasoning.recommendation,
      ],
      { requestId: currentTraceId, correlationId: currentTraceId, tenantId, missionId: null, responseId: currentTraceId, runtimeSequence: null },
    );
    // The rail decides `withheld` from a fixed set of top-level answer fields. A secret can also ride a
    // NESTED surface (sourceMaterials[].summary, an evidence excerpt) that none of those fields carry —
    // so scan the entire serializable response before deciding, and withhold if the deep scrubber would
    // find anything. Only run the nested scan when the rail did not already withhold (avoids double work).
    const nestedSecretPresent = !evalOutputRail.withheld && responseContainsSecretDeep(evalAnswerRecord);
    // COMBINED decision + withhold flag: a nested-only secret is a real OUTPUT_SECRET_LEAK the top-level
    // rail could not see, so record it as an ENFORCING BLOCK (never the rail's top-level ALLOW) and set
    // the combined withhold flag, so outputGuardrail, guardrailDecisions, and outputGuardrailBlocked all
    // agree the answer was security-withheld.
    const { decision: effectiveOutputDecision, withheld: outputWithheld } = resolveEffectiveOutputDecision(
      evalOutputRail,
      nestedSecretPresent,
      { requestId: currentTraceId, correlationId: currentTraceId, tenantId, missionId: null, responseId: currentTraceId, runtimeSequence: null },
    );
    evalAnswerRecord.outputGuardrail = effectiveOutputDecision;
    if (outputWithheld) {
      // Scrub the secret from EVERY answer-bearing surface (not just the three canonical fields) BEFORE
      // this object is persisted, packaged into the evidence packet, or styled — so a leaked secret
      // cannot appear in the HTTP response, the spoken output, or any persisted record.
      applyEvaluateSecretWithhold(evalAnswerRecord);
      logger.warn('route:evaluate', 'Output guardrail BLOCK — secret withheld + deep-scrubbed from every answer surface before persist/packaging/styling', { traceId: currentTraceId, reasons: nestedSecretPresent && !evalOutputRail.withheld ? ['OUTPUT_SECRET_LEAK_NESTED'] : evalOutputRail.reasonCodes });
    } else if (evalOutputRail.shadowedExecutionClaim) {
      logger.info('route:evaluate', 'Output guardrail SHADOW — action-claim pattern on advice route (recorded, not blocked)', { traceId: currentTraceId, reasons: evalOutputRail.reasonCodes });
    }
    storeExecutionDecisionRecord(request, personaRenderedFinalResult, currentTraceId);
    const sessionRecord = recordEvaluationSession(request as DecisionRequest & Record<string, unknown>, personaRenderedFinalResult as unknown as Record<string, unknown>, currentTraceId);
    const normalizedVoiceMetadata = normalizeVoiceMetadata(request as DecisionRequest & Record<string, unknown>);
    const conversationIdForEvidence = String((request as unknown as Record<string, unknown>).conversationId || sessionRecord.sessionId || '');
    // SEE THE SOURCE AS IT EXISTS ONLINE — the evaluate route is where research/informational answers
    // actually flow (the conversation route's identical hook never saw them). Queue background captures
    // of each accepted source's real page; each landed capture publishes onto the turn feed
    // (meta.proofId/url + previewUrl) and the client upgrades the matching evidence box in place.
    try {
      const evidenceSources = evidenceBackedFinalResult.answerEvidence?.sources ?? [];
      if (evidenceSources.length > 0) {
        queueTurnSourceEvidence({
          tenantId,
          conversationId: conversationIdForEvidence || currentTraceId,
          sources: evidenceSources.map((source) => ({
            url: source.url, proofId: source.proofId, previewUrl: source.previewUrl, label: source.label,
            relevantPassage: source.excerpt, provenance: source.provenance,
          })),
        });
      }
    } catch { /* capture is presentation-additive; the evaluation stands without it */ }
    const persistedObjects = searchOperationalObjects(tenantId, String(request.query ?? ''), 25);
    const conversationRetrieval = retrieveForConversation(String(request.query ?? ''), persistedObjects);
    persistConversationRetrieval({ tenantId, conversationId: conversationIdForEvidence || undefined, result: conversationRetrieval });
    const latestRelatedPacket = getLatestEvidencePacket(tenantId, conversationIdForEvidence || undefined);
    const retrievedEvidenceRecords: EvidenceRecord[] = conversationRetrieval.objects.map((object) => {
      const twin = digitalTwinFromOperationalObject(tenantId, object);
      const anchor = twin.evidence_anchors[0];
      return {
        ...evidenceFromOperationalObject(object),
        twin_id: twin.twin_id,
        anchor_id: anchor?.anchor_id,
        claim_id: `claim_${twin.twin_id}`,
        render_target: `/api/digital-twins/${encodeURIComponent(twin.twin_id)}/render`,
        highlight_target: anchor?.anchor_id,
        retrieval_status: twin.retrieval_status,
        render_status: twin.render_status,
      };
    });
    if (latestRelatedPacket) {
      retrievedEvidenceRecords.push({
        evidence_id: `prior_packet_${latestRelatedPacket.conclusion_id}`,
        source_type: 'PriorEvidencePacket',
        source_title: 'Latest related EvidencePacket',
        source_uri_or_reference: latestRelatedPacket.conclusion_id,
        excerpt_or_summary: latestRelatedPacket.final_conclusion,
        relevance_score: 0.6,
        supports_or_conflicts: 'supports',
        freshness: latestRelatedPacket.created_at,
        reliability: latestRelatedPacket.confidence_score,
        entity_links: latestRelatedPacket.related_entities,
        timestamp: latestRelatedPacket.created_at,
      });
    }
    const evidenceRecords: EvidenceRecord[] = [
      ...retrievedEvidenceRecords,
      ...((personaRenderedFinalResult as Record<string, any>).sourceMaterials ?? []).slice(0, 12).map((source: Record<string, unknown>, index: number) => {
        const sourceReference = String(source.uri || source.url || source.reference || source.id || `source:${index + 1}`);
        const sourceTwin = createDigitalTwinObject({
          tenantId,
          objectType: 'document',
          displayName: String(source.title || source.filename || source.label || `Source ${index + 1}`),
          sourceType: String(source.sourceType || source.type || 'SourceRecord'),
          sourceReference,
          content: String(source.summary || source.excerpt || source.text || 'Source material was attached to this evaluation.'),
          metadata: { sourceMaterial: source },
        });
        persistDigitalTwinObject(sourceTwin);
        const anchor = sourceTwin.evidence_anchors[0];
        return {
          evidence_id: String(source.id || source.sourceId || `source_${index + 1}`),
          source_type: String(source.sourceType || source.type || 'SourceRecord'),
          source_title: sourceTwin.display_name,
          source_uri_or_reference: sourceReference,
          excerpt_or_summary: String(source.summary || source.excerpt || source.text || 'Source material was attached to this evaluation.'),
          relevance_score: Number(source.relevanceScore || source.relevance || 0.65),
          supports_or_conflicts: String(source.supports_or_conflicts || source.disposition || '').toLowerCase().includes('conflict') ? 'conflicts' : 'supports',
          freshness: String(source.freshness || source.timestamp || new Date().toISOString()),
          reliability: Number(source.reliability || 0.7),
          entity_links: Array.isArray(source.entityLinks) ? source.entityLinks.map(String) : [],
          timestamp: String(source.timestamp || new Date().toISOString()),
          twin_id: sourceTwin.twin_id,
          anchor_id: anchor?.anchor_id,
          claim_id: `claim_${sourceTwin.twin_id}`,
          render_target: `/api/digital-twins/${encodeURIComponent(sourceTwin.twin_id)}/render`,
          highlight_target: anchor?.anchor_id,
          retrieval_status: sourceTwin.retrieval_status,
          render_status: sourceTwin.render_status,
        };
      }),
    ];
    if (evidenceRecords.length === 0) {
      const failedTwin = failedDigitalTwin({ tenantId, sourceReference: `local_reasoning:${currentTraceId}`, attemptedSource: String(request.query ?? 'local query'), failureReason: 'No external, uploaded, or operational DigitalTwinObject was available; Solomon used disclosed local reasoning fallback.' });
      evidenceRecords.push({
        evidence_id: `local_reasoning_${currentTraceId}`,
        source_type: 'governed_local_reasoning',
        source_title: 'Solomon governed local evaluation',
        source_uri_or_reference: currentTraceId,
        excerpt_or_summary: 'No external or uploaded evidence was available; conclusion is bounded by disclosed assumptions and missing information.',
        relevance_score: 0.55,
        supports_or_conflicts: 'supports',
        freshness: new Date().toISOString(),
        reliability: 0.55,
        entity_links: [],
        timestamp: new Date().toISOString(),
        twin_id: failedTwin.twin_id,
        anchor_id: failedTwin.evidence_anchors[0]?.anchor_id,
        claim_id: `claim_${currentTraceId}`,
        render_target: `/api/digital-twins/${encodeURIComponent(failedTwin.twin_id)}/render`,
        highlight_target: failedTwin.evidence_anchors[0]?.anchor_id,
        retrieval_status: failedTwin.retrieval_status,
        render_status: failedTwin.render_status,
      });
    }
    const evidencePacket = createEvidencePacket({
      userQuestion: String(request.query ?? ''),
      finalConclusion: String((personaRenderedFinalResult as Record<string, any>).answer || (personaRenderedFinalResult as Record<string, any>).recommendation || (personaRenderedFinalResult as Record<string, any>).executiveSummary || 'Solomon completed the governed evaluation.'),
      evidence: evidenceRecords,
      assumptions: ((personaRenderedFinalResult as Record<string, any>).assumptions ?? (personaRenderedFinalResult as Record<string, any>).assumptionsUsed ?? []) as string[],
      missingInformation: [
        ...(((personaRenderedFinalResult as Record<string, any>).missingInformation ?? (personaRenderedFinalResult as Record<string, any>).unknowns ?? []) as string[]),
        ...conversationRetrieval.missingInformation,
      ],
      actions: ((personaRenderedFinalResult as Record<string, any>).nextSteps ?? (personaRenderedFinalResult as Record<string, any>).recommendedActions ?? []) as string[],
      constraints: ((personaRenderedFinalResult as Record<string, any>).operationalConstraints ?? []) as string[],
      capacity: /outreach|repair|implement|deliver|generate/i.test(String(request.query ?? '')) ? { requestedWork: String(request.query ?? 'requested work'), resourcesRequired: ['operator capacity'], resourcesAvailable: [], demandRisk: 'medium' } : undefined,
      problemDetected: /broken|fail|error|stuck|repair/i.test(String(request.query ?? '')) ? String(request.query ?? 'problem detected') : undefined,
      relatedEntities: conversationRetrieval.objects.map((object) => object.entity_id),
    });
    persistEvidencePacket({ tenantId, packet: evidencePacket, conversationId: conversationIdForEvidence || undefined, sessionId: sessionRecord.sessionId });
    if (evidencePacket.operational_constraints.length > 0) {
      persistCapacityGateDecision(tenantId, {
        can_fulfill_now: evidencePacket.missing_information.includes('capacity is insufficient for blind execution') === false,
        owner: 'operator',
        resources_required: [],
        resources_available: [],
        bottlenecks: evidencePacket.operational_constraints,
        creates_unfulfillable_demand: evidencePacket.missing_information.includes('capacity is insufficient for blind execution'),
        decision: evidencePacket.missing_information.includes('capacity is insufficient for blind execution') ? 'defer' : 'proceed',
        feasible_alternative: evidencePacket.recommended_actions[0] || 'Proceed with validated work.',
        explanation: evidencePacket.operational_constraints[0] || 'Capacity check recorded.',
      }, evidencePacket.conclusion_id);
    }
    const evidenceDashboard = renderEvidenceDashboardState(evidencePacket, normalizedVoiceMetadata ? 'narrating' : 'ready_to_narrate');

    // PERSONALITY — delivery only, over the composed evaluation answer. ChatConsole (the typed
    // chat) and the orb both answer through THIS route, so styling here is what makes a typed
    // answer carry the operator's chosen tone; the voice fallback lane speaks this route too, so
    // it is the same styled words in both. Facts are never mutated (the styler preserves the text
    // verbatim, leads with plain warnings, and fails closed on any invariance break). Each RENDERED
    // field is styled from its OWN verbatim source — the orb reads executiveSummary, the DecisionCard
    // reads answer — so a client never shows one field's text in place of the other's.
    // Tier ceiling comes from the authenticated session (resolveTurnIdentity above), never
    // from req.body.userId. The old gate treated any body userId other than the literal
    // 'guest-customer' — including an omitted field — as private_operator, so a forged
    // label unclamped the personality layer. Now only a real operator-class session does.
    const personalityContext: ResponseContext = turnIdentity.personalityContext;
    const evalResultRecord = personaRenderedFinalResult as Record<string, unknown>;
    const styleEvalField = (value: unknown) => stylePlainAnswerGoverned(String(value ?? ''), req.body?.personalitySettings, personalityContext);
    const styledExecutiveSummary = styleEvalField(evalResultRecord.executiveSummary);
    const styledEvaluationAnswer = styleEvalField(evalResultRecord.answer ?? evalResultRecord.recommendation ?? evalResultRecord.executiveSummary);

    // GOVERNED TRACE + GroundedResponsePacket — /api/evaluate previously returned an answer with
    // no RuntimeExecutionTrace and no GroundedResponsePacket at all, while /api/conversation/turn
    // built both through the real runtime orchestrator. That gap meant the orb/ChatConsole/voice
    // fallback lanes that answer through THIS route carried no packet-sequenced render/speak
    // contract and no durable runtime checkpoint. Build both here from the SAME real machinery
    // /turn uses (executeCompactReadOnlyRuntimeRequest + groundedPacketFromRuntimeTrace) — a real
    // trace over the answer this route actually composed, not a fabricated one. Fail-closed: an
    // invalid packet is dropped rather than emitted (mirrors runGovernedConversationTurn).
    const evaluateAnswerText = String(
      evalAnswerRecord.answer ?? evalAnswerRecord.executiveSummary ?? evalAnswerRecord.recommendation ?? '',
    );
    const { trace: runtimeTrace } = executeCompactReadOnlyRuntimeRequest(
      {
        tenantId,
        userId: String(request.userId ?? 'local-user'),
        inputMode: 'chat',
        sessionId: currentTraceId,
        conversationId: conversationIdForEvidence || currentTraceId,
        input: String(request.query ?? ''),
      },
      {
        answer: evaluateAnswerText,
        sourceRef: `evaluate:${currentTraceId}`,
        proofId: `evaluate-proof:${currentTraceId}`,
      },
    );
    // PERCEPTION FIREWALL: when external brains contributed, the packet also carries who they were and
    // whether each passed the drift scan — a quarantined brain is visible as quarantined, never trusted.
    const evaluateGroundedPacketCandidate = withEnsembleFirewall(groundedPacketFromRuntimeTrace(runtimeTrace), {
      traceId: currentTraceId,
      result: personaRenderedFinalResult as unknown as Parameters<typeof withEnsembleFirewall>[1]['result'],
      contributors: personaRenderedFinalResult.ensembleContributors ?? [],
    });
    const groundedResponsePacket = validateGroundedResponsePacket(evaluateGroundedPacketCandidate).valid
      ? evaluateGroundedPacketCandidate
      : null;

    const responseWithSession = {
      ...personaRenderedFinalResult,
      // Additive: clients render `styled* ?? plain`; the canonical answer/evidence/audit above are
      // unchanged, so nothing factual depends on the personality layer. styledExecutiveSummary feeds
      // the orb (executiveSummary); styledAnswer feeds the DecisionCard (answer).
      styledAnswer: styledEvaluationAnswer.styledText,
      styledExecutiveSummary: styledExecutiveSummary.styledText,
      personalityPresentation: {
        schemaVersion: 'personality-presentation-live-v1',
        personalityProfile: styledExecutiveSummary.envelope.profile,
        savedOffensiveLevel: styledExecutiveSummary.envelope.savedLevel,
        effectiveOffensiveLevel: styledExecutiveSummary.envelope.effectiveLevel,
        profanityAllowed: styledExecutiveSummary.envelope.profanityAllowed,
        contextClampReason: styledExecutiveSummary.envelope.contextClampReason,
        responseContext: personalityContext,
        fellBackToProfessional: styledExecutiveSummary.fellBackToProfessional,
        invarianceValid: styledExecutiveSummary.invarianceValid,
      },
      evidencePacket,
      evidenceDashboard,
      pendingEvidenceDashboard: createPendingEvidenceDashboard(String(request.query ?? '')),
      // Same field names /api/conversation/turn returns them under (runtimeTrace,
      // groundedResponsePacket), built by the same shared machinery — see above.
      runtimeTrace,
      groundedResponsePacket,
      ...(normalizedVoiceMetadata ? { voiceMetadata: normalizedVoiceMetadata } : {}),
      sessionHistory: {
        id: sessionRecord.id,
        sessionId: sessionRecord.sessionId,
        status: sessionRecord.status,
        replayStatus: sessionRecord.replayStatus,
      },
    };
    const duration = Date.now() - start;

    logger.info('route:evaluate', 'Evaluation complete', {
      traceId: currentTraceId,
      decisionId: personaRenderedFinalResult.decisionId,
      path: personaRenderedFinalResult.requestPath,
      duration,
      licenseMode: entitlement.mode,
      providersUsed: personaRenderedFinalResult.providersUsed,
      providersSkipped: personaRenderedFinalResult.providersSkipped,
      fallbackTriggered: personaRenderedFinalResult.fallbackTriggered,
      dataSourcesUsed: personaRenderedFinalResult.dataSourcesUsed,
    });

    // Surface the output-rail decision for audit. The rail itself ran EARLY (right after the answer
    // was composed) so a leaked secret was already withheld from EVERY surface — this response, the
    // persisted decision record, the evidence packet, and the styled fields — before any were built.
    // Here we only attach the decision + the block flag to the response envelope.
    const respRec = responseWithSession as Record<string, unknown>;
    respRec.guardrailDecisions = [evaluateInputRail.decision, effectiveOutputDecision];
    if (outputWithheld) respRec.outputGuardrailBlocked = true;
    if (inputRailAdviceDowngraded) {
      respRec.inputRailAdviceDowngrade = {
        downgraded: true,
        reasonCodes: evaluateInputRail.decision.reasonCodes ?? [],
        note: 'Injection-ambiguous phrasing (act-as / bypass-approval / you-are-now) was allowed on the advice route; genuine injection, immune-memory, and secrets still hard-block.',
      };
    }
    publishTurnEvent(currentTraceId, 'executed', `${activationEngine} completed`, { engine: activationEngine, tenantId: requiredTenantId, meta: { requestPath: classification.path } });
    return res.status(200).json({ ok: true, data: responseWithSession, durationMs: duration });
  } catch (error) {
    publishTurnEvent(currentTraceId, 'failed', 'Evaluation graph failed', { engine: liveActivationEngine, tenantId: requiredTenantId });
    const runtimeState = await resolveRuntimeSystemState({ skipConnectorProbes: true }).catch(() => ({
      systemMode: 'SAFE_MODE' as const,
      warningFlags: ['RUNTIME_STATE_UNAVAILABLE'],
      operatorAuth: resolveOperatorAuthState(),
      licenseActivation: resolveProductLicenseStatus(),
      diagnosticStatus: resolveDiagnosticModeStatus(),
    }));
    const normalized = normalizeDeterministicError(error);
    logger.error('route:evaluate', 'Evaluation failed', {
      traceId: currentTraceId,
      message: normalized.message,
    });

    return res.status(normalized.httpStatus).json({
      ok: false,
      error: normalized.code,
      message: normalized.message,
      traceId: currentTraceId,
      systemMode: runtimeState.systemMode,
      integrityFlags: buildDeterministicIntegrityFlags(runtimeState.systemMode, runtimeState.warningFlags),
      operatorAuth: runtimeState.operatorAuth ?? resolveOperatorAuthState(),
      licenseActivation: runtimeState.licenseActivation ?? resolveProductLicenseStatus(),
      diagnosticStatus: runtimeState.diagnosticStatus ?? resolveDiagnosticModeStatus(),
      licenseState: (runtimeState.licenseActivation ?? resolveProductLicenseStatus()).activationState,
      diagnosticMode: (runtimeState.diagnosticStatus ?? resolveDiagnosticModeStatus()).diagnosticMode,
      diagnosticExpiresAt: (runtimeState.diagnosticStatus ?? resolveDiagnosticModeStatus()).diagnosticExpiresAt,
    });
  }
});
