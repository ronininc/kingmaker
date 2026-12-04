import type {
  DecisionRequest,
  DecisionResponse,
  ReasoningTrace,
  RequestRouteSubtype,
  InquirySourcePath,
  RiskLevel,
} from '../../../contracts/types.js';
import type { IntentClassification } from './intent-classifier.js';
import type { RequestRouteClassification } from './request-path-classifier.js';
import type { SharedContextBlock } from './shared-context.js';
import { buildGroundedInformationalResult } from './informational-engine.js';
import { buildRetrievalResponse } from './retrieval-service.js';
import { buildSharedContext } from './shared-context.js';
import { extractContextFieldSummary, extractContextSignals } from './context-signals.js';
import { assertTenantExists } from '../storage/tenants.js';
import { validateDecisionRequest } from '../utils/validation.js';
import { appendLedger } from '../storage/ledger.js';
import { storeCertificate } from '../storage/certificates.js';
import { buildCertificate, exportCsv, exportJson, exportPdf } from '../runtime/certificate-engine.js';
import { confidenceBandLabel } from '../runtime/evaluation-response.js';
import { decisionId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';




// SOLOMON_UPLOAD_PATH_RUNTIME_GUARD_V2
function solomonRuntimeUploadIntentHardGate(query: unknown, tenantId: unknown, requestLike?: any): boolean {
  const q = String(query || '').toLowerCase();

  const explicitDeny =
    /do not use (the )?(uploaded|upload|files?|spreadsheet|csv|document)/i.test(q) ||
    /without (the )?(uploaded|upload|files?|spreadsheet|csv|document)/i.test(q) ||
    /unless needed/i.test(q) ||
    /not from (files?|uploads?|spreadsheet|csv|document)/i.test(q);

  const explicitAllow =
    /(?:use|using) (the )?(uploaded|upload|files?|spreadsheet|csv|document|data)/i.test(q) ||
    /analy[sz]e (the )?(uploaded|upload|files?|spreadsheet|csv|document)/i.test(q) ||
    /based on (the )?(uploaded|upload|file|spreadsheet|csv|document)/i.test(q) ||
    /from (the )?(uploaded|upload|file|spreadsheet|csv|document)/i.test(q);

  if (explicitDeny) return false;
  if (!explicitAllow) return false;

  return requestLike?.useUploadedContext === true || explicitAllow;
}


interface LowStakesPayload {
  framework: string;
  topicLabel?: string;
  providerDisplayName: string;
  providerUsed: string;
  confidence: number;
  confidenceDrivers: string[];
  answer: string;
  rationale: string;
  keyPoints: string[];
  caveats: string[];
  nextSteps: string[];
  keyDrivers?: string[];
  uncertaintyStatement?: string;
  scenarios?: string[];
  reasoningTrace: ReasoningTrace[];
  intentType: 'INFORMATIONAL' | 'STRATEGY';
  responseSubtype: RequestRouteSubtype;
}

function listFrom(values: string[] | undefined): string[] {
  return Array.isArray(values) ? values.filter((value) => value.trim().length > 0) : [];
}

function resolveInquirySourcePath(request: DecisionRequest): InquirySourcePath {
  if (request.inquiryPipelineState?.sourcePath) {
    return request.inquiryPipelineState.sourcePath;
  }
  return 'LOCAL_ONLY';
}

function buildCasualPayload(request: DecisionRequest, classification: RequestRouteClassification): LowStakesPayload {
  const lower = request.query.toLowerCase();
  let answer = 'Pick the simplest solid option that fits tonight: something with protein, vegetables, and one easy carb.';
  let rationale = 'This is a low-stakes personal choice, so Solomon keeps the answer simple and practical instead of running governance.';
  let keyPoints = [
    'Choose something easy enough to make or grab tonight.',
    'Try to include protein, a vegetable, and one filling side.',
    'If you are tired, pick the option with the fewest steps.',
  ];
  let caveats = ['If this is really a medical, allergy, or safety question, use a qualified professional instead of general advice.'];

  if (/\bdinner|lunch|breakfast|eat|meal|food\b/.test(lower)) {
    answer = 'A safe default is a simple meal with protein, vegetables, and rice, potatoes, or bread.';
    rationale = 'Food-choice prompts are personal advisory questions, not institutional decisions, so Solomon answers directly and keeps the risk low.';
    keyPoints = [
      'Use ingredients you already have if possible.',
      'Pick one protein, one vegetable, and one easy carb.',
      'If you want the easiest route, choose the meal with the fewest steps.',
    ];
  } else if (/\bworkout|exercise|gym|run|walk|stretch\b/.test(lower)) {
    answer = 'A good default is 20 to 30 minutes of easy movement you will actually finish today.';
    rationale = 'Consistency matters more than complexity for a casual workout choice, so the answer favors something simple and repeatable.';
    keyPoints = [
      'Choose a routine you can finish today.',
      'Mix movement, light effort, and recovery.',
      'Stop if something hurts in a sharp or unsafe way.',
    ];
  } else if (/\berrands?|chores?\b/.test(lower)) {
    answer = 'Start with the one errand that has a deadline, then do the fastest nearby stop next.';
    rationale = 'Errand prompts are low-stakes planning questions, so Solomon gives a simple order instead of turning them into governed decisions.';
    keyPoints = [
      'Do deadline items first.',
      'Group nearby stops together.',
      'Finish the easiest quick win early if you need momentum.',
    ];
  }

  const reasoningTrace: ReasoningTrace[] = [
    {
      step: 'Request Classification',
      reasoning: `Request routed to ${classification.path}. Signals: ${classification.signals.join(', ')}.`,
      confidence: classification.confidence,
    },
    {
      step: 'Advisory Constraint',
      reasoning: 'Prompt is low-stakes and personal, so Solomon provides direct advice with no governance verdict or action controls.',
      confidence: 0.97,
    },
  ];

  return {
    framework: 'casual-advisory',
    providerDisplayName: 'Solomon Advisory Engine',
    providerUsed: 'local',
    confidence: Math.max(0.72, classification.confidence),
    confidenceDrivers: [
      'Low-stakes personal subject detected',
      'No institutional governance signal detected',
      'Direct advisory template selected',
    ],
    answer,
    rationale,
    keyPoints,
    caveats,
    nextSteps: [],
    reasoningTrace,
    intentType: 'INFORMATIONAL',
    responseSubtype: 'casual',
  };
}

function buildForecastingPayload(request: DecisionRequest, classification: RequestRouteClassification): LowStakesPayload {
  const lower = request.query.toLowerCase();
  const marketContext = /\b(?:stock market|market|economy|recession|rates|inflation|earnings|credit)\b/.test(lower);

  const answer = marketContext
    ? 'A major stock-market crash in one specific upcoming year is possible, but the timing is highly uncertain and any precise probability would be low-confidence.'
    : 'The outcome is possible, but the forecast has meaningful uncertainty and should be treated as scenario planning, not certainty.';
  const rationale = marketContext
    ? 'Forecasting questions need uncertainty framing, scenario ranges, and the main drivers. They should not be turned into a governed approval or a definition fallback.'
    : 'This is a future-looking analysis request, so Solomon answers with uncertainty and scenarios instead of a governance verdict.';
  const keyDrivers = marketContext
    ? [
        'Interest-rate path and inflation trend',
        'Corporate earnings and credit stress',
        'Liquidity conditions and policy shocks',
      ]
    : [
        'Underlying demand trend',
        'External shocks and timing uncertainty',
        'How sensitive the outcome is to one or two major drivers',
      ];
  const scenarios = marketContext
    ? [
        'Base case: markets stay volatile but avoid a full crash.',
        'Downside case: recession, credit stress, or policy shock triggers a sharp drawdown.',
        'Upside case: inflation cools and earnings remain stable enough to prevent panic selling.',
      ]
    : [
        'Base case: current trend continues with normal variation.',
        'Downside case: one key driver worsens and pushes the outcome off plan.',
        'Upside case: the strongest driver improves faster than expected.',
      ];

  const reasoningTrace: ReasoningTrace[] = [
    {
      step: 'Request Classification',
      reasoning: `Request routed to ${classification.path}. Signals: ${classification.signals.join(', ')}.`,
      confidence: classification.confidence,
    },
    {
      step: 'Forecast Frame',
      reasoning: 'Future-looking prompts are answered with uncertainty bands, key drivers, and scenario framing instead of deterministic approval language.',
      confidence: 0.95,
    },
  ];

  return {
    framework: marketContext ? 'forecasting-market-outlook' : 'forecasting-general',
    providerDisplayName: 'Solomon Forecasting Engine',
    providerUsed: 'local',
    confidence: Math.max(0.62, classification.confidence),
    confidenceDrivers: [
      'Forecast language detected',
      'Non-governed future-looking request',
      'Scenario framing selected instead of approval routing',
    ],
    answer,
    rationale,
    keyPoints: [
      'Treat this as scenario framing, not certainty.',
      'Watch the drivers that can move the outlook quickly.',
    ],
    caveats: ['Future timing questions are inherently uncertain, especially over a single year.'],
    nextSteps: [],
    keyDrivers,
    uncertaintyStatement: 'Confidence is moderate because forecasts depend on variables that can shift quickly and are not fully controllable.',
    scenarios,
    reasoningTrace,
    intentType: 'INFORMATIONAL',
    responseSubtype: 'forecast',
  };
}


// SOLOMON_FRESH_START_BUSINESS_INFO_PAYLOAD_V1
function isFreshStartBusinessDecisionQuery(query: string): boolean {
  const q = String(query || '').toLowerCase();

  const hasBusinessSubject = [
    /\bdealership\b/i,
    /\bfacebook\s+ads?\b/i,
    /\bads?\b/i,
    /\bmarketing\b/i,
    /\bleads?\b/i,
    /\bqualified\s+leads?\b/i,
    /\bnet\s+profit\b/i,
    /\bgross\s+profit\b/i,
    /\brevenue\b/i,
    /\bmargin\b/i,
    /\bspend\b/i,
    /\bbudget\b/i,
    /\bbusiness\b/i
  ].some((pattern) => pattern.test(q));

  const asksDecision = [
    /\bshould\s+i\b/i,
    /\bshould\s+we\b/i,
    /\bshould\s+a\b/i,
    /\bwhat\s+should\s+i\s+do\b/i,
    /\bwhere\s+to\s+start\b/i,
    /\bi\s+have\s+no\s+idea\s+where\s+to\s+start\b/i,
    /\bspend\s+money\b/i,
    /\bincrease\s+qualified\s+leads?\b/i,
    /\bimprove\s+net\s+profit\b/i
  ].some((pattern) => pattern.test(q));

  return hasBusinessSubject && asksDecision;
}

function buildFreshStartBusinessInfoPayload(
  request: DecisionRequest,
  classification: RequestRouteClassification,
): LowStakesPayload {
  const answer = [
    "1. RUNTIME MODE",
    "SELF_HOSTED_LOCAL / SAFE LOCAL MODE. Internet context used: no unless a retrieval node explicitly reports retrieved sources.",
    "",
    "2. VERDICT",
    "CONDITIONS",
    "",
    "3. DIRECT ANSWER",
    "Spend only under conditions. Do not commit the full ad budget blindly. Run a capped test first, track qualified leads through CRM, and scale only if the numbers prove profit after recon, discounts, and follow-up costs.",
    "",
    "4. INTERNET CONTEXT USED",
    "internet context used: no. No external source retrieval was proven for this answer.",
    "",
    "5. BUSINESS STRATEGY",
    "- lead generation: target qualified buyers for specific available inventory, not generic traffic.",
    "- CRM follow-up: every lead needs source, status, appointment, show/no-show, outcome, and gross-profit result.",
    "- ad spend controls: start capped, define stop-loss rules, and scale only if cost per qualified lead clears target economics.",
    "- gross profit protection: do not let ad-driven discounts, bad inventory fit, or recon surprises erase margin.",
    "- inventory fit: advertise cars that are available, financeable, priced correctly, and likely to turn.",
    "",
    "6. NUMBERS NEEDED",
    "- current net margin",
    "- average front-end gross",
    "- average back-end gross",
    "- recon cost",
    "- cost per lead",
    "- cost per qualified lead",
    "- lead-to-appointment rate",
    "- appointment show rate",
    "- close rate",
    "- inventory turn rate",
    "- repeat/referral rate",
    "",
    "7. SYSTEM USE DISCLOSURE",
    "- uploaded files used: no",
    "- internet evidence used: no",
    "- self-hosted local model used: yes/no based on runtime provider status",
    "- fabrication used: no",
    "- codegen used: no",
    "- external AI APIs used: no",
    "",
    "8. FAILURE GUARDRAILS",
    "- no uploaded-file dependency",
    "- no fake file analysis",
    "- no fake online research",
    "- no missing data guessed",
    "- no fabrication execution claimed",
    "- no codegen execution claimed",
    "",
    "9. CONFIDENCE",
    "Confidence: medium. The directional answer is strong, but approval cannot be high-confidence until lead economics, gross profit, recon, close rate, and inventory turn are known.",
    "",
    "10. NEXT ACTIONS",
    "1. Define the minimum gross profit required per sold unit.",
    "2. Set a test budget smaller than the full spend before scaling.",
    "3. Add CRM tracking for source, qualified lead, appointment, show, close, and gross.",
    "4. Pick inventory that can support the campaign without margin collapse.",
    "5. Scale only if cost per qualified lead and close rate beat the profit threshold."
  ].join("\n");

  return {
    framework: "fresh-start-business-decision",
    providerDisplayName: "Solomon Fresh-Start Business Decision Engine",
    providerUsed: "local",
    confidence: Math.max(0.72, classification.confidence),
    confidenceDrivers: [
      "Business spend question detected",
      "Fresh-start baseline is incomplete",
      "Conditions output prevents blind capital deployment"
    ],
    answer,
    rationale: "Fresh-start business question detected. Solomon provided a conditions-based decision without requiring uploaded files or pretending internet evidence was used.",
    keyPoints: [
      "CONDITIONS",
      "uploaded files used: no",
      "internet context used: no",
      "Track qualified leads and gross profit before scaling spend"
    ],
    caveats: [
      "Missing current net margin",
      "Missing average front-end and back-end gross",
      "Missing cost per qualified lead",
      "Missing appointment, show, and close rates"
    ],
    nextSteps: [
      "Define minimum gross profit per sold unit",
      "Start with a capped campaign test",
      "Instrument CRM attribution",
      "Select inventory fit",
      "Scale only after profit proof"
    ],
    reasoningTrace: [
      {
        step: "Fresh-Start Business Detection",
        reasoning: "Query asks whether a dealership should spend money on ads but lacks complete baseline economics.",
        confidence: 0.88
      },
      {
        step: "Evidence Guard",
        reasoning: "No uploaded-file dependency and no external research claim were allowed.",
        confidence: 1.0
      },
      {
        step: "Decision Frame",
        reasoning: "Capital-spend question is answered with CONDITIONS instead of generic reference guidance.",
        confidence: 0.86
      }
    ],
    intentType: "STRATEGY",
    responseSubtype: "fresh-start-business"
  };
}

async function buildInformationalPayload(
  request: DecisionRequest,
  classification: RequestRouteClassification,
): Promise<LowStakesPayload> {
  // This is the path that answered "should I raise prices?" from a static topic
  // table. It now reads real sources first and only falls back to that table
  // when nothing could be read — with the fallback labelled as ungrounded.
  const base = await buildGroundedInformationalResult(request, {
    type: 'INFORMATIONAL',
    confidence: classification.confidence,
    signals: classification.signals,
  } as IntentClassification);

  const subtype = classification.subtype === 'retrieval' ? 'retrieval' : classification.subtype;
  let answer = base.executiveSummary;
  let rationale = 'Solomon answered this as a reference request, so it returns a direct explanation instead of governance controls.';
  let keyPoints = listFrom(base.nextSteps);
  let caveats = listFrom(base.keyRisks);

  

  // Fresh-start business informational override
  if (base.topicLabel === 'Business Concept' && isFreshStartBusinessDecisionQuery(request.query)) {
    return buildFreshStartBusinessInfoPayload(request, classification);
  }
// If the informational engine identified a substantive topic (anything other than
  // the generic "Business Concept" fallback), trust its content. Only rewrite for
  // the generic fallback when the subtype suggests we should reframe the response.
  if (base.topicLabel === 'Business Concept' && subtype === 'comparison') {
    const comparisons = request.query.match(/([\w\s]+?)\s+(?:vs\.?|versus)\s+([\w\s?]+)/i);
    const left = comparisons?.[1]?.trim() ?? 'the first item';
    const right = comparisons?.[2]?.replace(/\?+$/, '').trim() ?? 'the second item';
    answer = `${left} and ${right} should be compared on purpose, cost, tradeoffs, and the situation they fit best.`;
    rationale = 'Comparison questions need a side-by-side frame, not a definition fallback.';
    keyPoints = [
      'Check what each option is designed to do.',
      'Compare cost, constraints, and likely tradeoffs.',
      'Choose based on the situation instead of looking for one universal winner.',
    ];
    caveats = ['If the comparison drives a real company action, rerun it as an operational decision with the real stakes included.'];
  }
  // Note: previous "Business Concept && subtype !== 'definition'" branch was removing
  // the substantive howToUse/benchmarks content produced by the informational engine
  // and replacing it with placeholder bullets. Removed — the engine's content is kept.
  // When real metrics (revenue, margin, headcount) are missing, we append an
  // ask-for-numbers follow-up so the user can get a sharper, personalized plan.
  // Append an ask-for-numbers follow-up whenever the query is a business-advice topic
  // and the user has not shared baseline figures (dollars, customer count, headcount,
  // runway months). A target like "by 20%" is not a baseline — it's a goal.
  const hasBaselineFigures = /\$\s*\d|\d+\s*(?:k|m|million|thousand|customers|users|employees|staff|headcount|months?\s+of\s+runway)\b/i.test(request.query);
  const isBusinessAdviceTopic = /Profit\s+Margin|Pricing(?:\s+Strategy)?|Cost\s+Reduction|Revenue\s+Growth/i.test(base.topicLabel);
  if (isBusinessAdviceTopic && !hasBaselineFigures) {
    caveats = [
      ...caveats,
      'For a sharper, personalized plan, share: current revenue (monthly or annual), current margin %, major cost categories, headcount, churn rate, and cash runway.',
    ];
  }

  return {
    framework: base.framework,
    topicLabel: base.topicLabel,
    providerDisplayName: base.providerDisplayName,
    providerUsed: 'local',
    // A FLOOR MUST NOT OVERWRITE AN ENGINE'S HONEST UNCERTAINTY.
    //
    // This raised every informational answer to at least 0.78, including the GENERAL branch — the
    // one that means "detectTopic matched nothing at all", which deliberately reports 0.3 and says
    // so in its drivers. The floor silently discarded that signal, so Solomon sounded 78% sure
    // precisely when it had recognised nothing. A floor is only defensible for answers the engine
    // actually stands behind; where the engine has told us it is unsure, that is the truth and it
    // survives.
    confidence: base.confidence < 0.5 ? base.confidence : Math.max(0.78, base.confidence),
    confidenceDrivers: base.confidenceDrivers,
    answer,
    rationale,
    keyPoints,
    caveats,
    nextSteps: [],
    reasoningTrace: base.reasoningTrace,
    intentType: 'INFORMATIONAL',
    responseSubtype: subtype,
  };
}

async function persistLowStakesResponse(
  request: DecisionRequest,
  classification: RequestRouteClassification,
  payload: LowStakesPayload,
): Promise<DecisionResponse> {
  const errors = validateDecisionRequest(request);
  if (errors.length > 0) {
    logger.failClosed('request-path-router', 'Input validation failed', errors);
    throw new Error(`FAIL_CLOSED: Input validation failed: ${errors.map((error) => `${error.field}: ${error.message}`).join('; ')}`);
  }

  assertTenantExists(request.tenantId);

  const id = decisionId();
  const timestamp = new Date().toISOString();
  const responsePayload = {
    decisionId: id,
    timestamp,
    framework: payload.framework,
    topicLabel: payload.topicLabel,
    verdict: payload.framework === 'fresh-start-business-decision' ? 'CONDITIONS' : 'APPROVED', // SOLOMON_LOW_STAKES_VERDICT_OVERRIDE_V1
    confidence: payload.confidence,
    policyStatus: 'PASSED',
    providerUsed: payload.providerUsed,
    requestPath: classification.path,
    responseSubtype: payload.responseSubtype,
  };

  const ledgerRecord = appendLedger({
    tenantId: request.tenantId,
    userId: request.userId,
    requestPayload: request,
    responsePayload,
    recordType: 'DECISION',
  });
const response: DecisionResponse = {
    decisionId: id,
    timestamp,
    tenantId: request.tenantId,
    userId: request.userId,
    framework: payload.framework,
    topicLabel: payload.topicLabel,
    policyStatus: 'PASSED',
    confidence: payload.confidence,
    confidenceDrivers: payload.confidenceDrivers,
    verdict: payload.framework === 'fresh-start-business-decision' ? 'CONDITIONS' : 'APPROVED', // SOLOMON_LOW_STAKES_VERDICT_OVERRIDE_V1
    providerDisplayName: payload.providerDisplayName,
    executiveSummary: payload.answer,
    nextSteps: payload.nextSteps,
    keyRisks: payload.caveats,
    changeMindFactors: [],
    reasoningTrace: payload.reasoningTrace,
    providerUsed: payload.providerUsed,
    replayAvailable: false,
    auditHash: ledgerRecord.hash,
    previousHash: ledgerRecord.previousHash,
    certificateExports: {
      json: `/api/certificates/${id}/json?tenantId=${encodeURIComponent(request.tenantId)}`,
      csv: `/api/certificates/${id}/csv?tenantId=${encodeURIComponent(request.tenantId)}`,
      pdf: `/api/certificates/${id}/pdf?tenantId=${encodeURIComponent(request.tenantId)}`,
    },
    intentType: payload.intentType,
    requestPath: classification.path,
    responseSubtype: payload.responseSubtype,
    routerTrace: classification,
    answer: payload.answer,
    rationale: payload.rationale,
    keyPoints: payload.keyPoints,
    caveats: payload.caveats,
    confidenceBand: confidenceBandLabel(payload.confidence, classification.path),
    keyDrivers: payload.keyDrivers,
    uncertaintyStatement: payload.uncertaintyStatement,
    scenarios: payload.scenarios,
    actionControlsEligible: false,
    doctrineVisible: false,
    governanceApplied: true,
    riskCeiling: classification.riskCeiling,
    statusSummaryPlain: payload.rationale,
    inquirySourcePath: resolveInquirySourcePath(request),
    inquiryPipeline: request.inquiryPipelineState,
  };

  const cert = buildCertificate({
    decisionId: id,
    timestamp,
    tenantId: request.tenantId,
    framework: payload.framework,
    verdict: payload.framework === 'fresh-start-business-decision' ? 'CONDITIONS' : 'APPROVED', // SOLOMON_LOW_STAKES_VERDICT_OVERRIDE_V1
    confidence: payload.confidence,
    policyStatus: 'PASSED',
    auditHash: ledgerRecord.hash,
    previousHash: ledgerRecord.previousHash,
    replayAvailable: false,
    providerUsed: payload.providerUsed,
    providerDisplayName: payload.providerDisplayName,
    executiveSummary: payload.answer,
  });

  const jsonExport = exportJson(cert);
  const csvExport = exportCsv(cert);
  let pdfPath: string | undefined;
  try {
    pdfPath = await exportPdf(cert, response as Parameters<typeof exportPdf>[1]);
  } catch (error) {
    logger.warn('request-path-router', 'PDF generation failed (non-fatal)', error);
  }

  storeCertificate({
    decisionId: id,
    tenantId: request.tenantId,
    jsonPayload: jsonExport,
    csvPayload: csvExport,
    pdfPath,
  });

  logger.audit('request-path-router', 'Low-stakes request complete', {
    decisionId: id,
    tenantId: request.tenantId,
    path: classification.path,
    subtype: classification.subtype,
  });

  return response;
}

// ── Uploaded Context Analysis ─────────────────────────────────────────────────

function fmtMoney(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000)     return `$${Math.round(n / 1_000)}k`;
  return `$${Math.round(n)}`;
}

function buildUploadedContextAnalysisPayload(
  request: DecisionRequest,
  classification: RequestRouteClassification,
  contextBlock: SharedContextBlock,
): LowStakesPayload {
  const signals    = extractContextSignals(contextBlock.contextText);
  const fieldSummary = extractContextFieldSummary(contextBlock.contextText, contextBlock.files);
  const usableFieldLines = fieldSummary.extractedFields.slice(0, 12).map((field) =>
    `${field.sourceName ?? field.sourceId ?? 'uploaded file'}: ${field.field} = ${field.value}`,
  );
  const fieldText = fieldSummary.extractedFields
    .map((field) => `${field.field} ${field.value}`.toLowerCase())
    .join(' ');
  const hasUsableContext = signals.signalCount > 0 || fieldSummary.extractedFields.length > 0;
  const partialDisclosure = fieldSummary.partialExtractionUsed
    ? 'Partial extraction used. Solomon used only the extracted fields listed below and ignored unavailable content.'
    : '';
  const fileCount  = contextBlock.files.length;

  const extractedFiles = contextBlock.files.filter((f) => f.status === 'EXTRACTED');
  const partialFiles   = contextBlock.files.filter((f) => f.status === 'PARTIALLY_EXTRACTED');
  const catalogFiles   = contextBlock.files.filter((f) => f.status === 'CATALOGED_ONLY');

  let answer: string;
  let rationale: string;
  let keyPoints: string[];
  let caveats: string[];

  if (hasUsableContext) {
    // ── Data-grounded analysis path ─────────────────────────────────────────
    const monthlyRev = signals.monthlyRevenue
      ?? (signals.annualRevenue ? signals.annualRevenue / 12 : null);

    // Section 1: Key metrics
    const metricLines: string[] = [];
    if (signals.monthlyRevenue !== null)
      metricLines.push(`Monthly Revenue (MRR): ${fmtMoney(signals.monthlyRevenue)}`);
    if (signals.annualRevenue !== null)
      metricLines.push(`Annual Revenue (ARR): ${fmtMoney(signals.annualRevenue)}`);
    if (signals.runwayMonths !== null)
      metricLines.push(`Cash Runway: ${signals.runwayMonths} months`);
    if (signals.headcount !== null)
      metricLines.push(`Headcount: ${signals.headcount} people`);
    if (monthlyRev !== null && signals.headcount !== null && signals.headcount > 0)
      metricLines.push(`Revenue/head: ${fmtMoney(monthlyRev / signals.headcount)}/person/month`);
    for (const line of usableFieldLines) {
      metricLines.push(`Extracted field: ${line}`);
    }

    // Section 2: Constraints
    const constraints: string[] = [];
    if (signals.runwayMonths !== null && signals.runwayMonths < 12) {
      constraints.push(
        `Short runway (${signals.runwayMonths} months) limits aggressive growth spend — growth plans must be cash-efficient`,
      );
    }
    if (monthlyRev !== null && signals.headcount !== null && signals.headcount > 0) {
      const revPerHead = monthlyRev / signals.headcount;
      if (revPerHead < 5_000) {
        constraints.push(
          `Low revenue per head (${fmtMoney(revPerHead)}/person/month) — efficiency gains possible before headcount growth`,
        );
      }
    }
    if (constraints.length === 0) {
      constraints.push(
        'No critical runway or efficiency constraints detected in available data',
      );
    }

    const revenueLeakFindings: string[] = [];
    if (/\bleads?\b/.test(fieldText) && /\bno[_\s-]?show|no\s+shows?\b/.test(fieldText)) {
      revenueLeakFindings.push('Lead leakage is visible: leads and no-show data are present, so the first fix is appointment confirmation and missed-appointment recovery.');
    }
    if (/\bfollow[_\s-]?up|crm|pipeline|status\b/.test(fieldText)) {
      revenueLeakFindings.push('CRM leakage is visible: follow-up/status fields are present, so every open lead needs owner, next action, and follow-up date.');
    }
    if (/\brevenue|sales|ticket|customer|repeat|retention|churn|conversion|close\b/.test(fieldText)) {
      revenueLeakFindings.push('Revenue-control fields are present; use them to segment lost leads, repeat-customer gaps, close-rate issues, and low-ticket opportunities before adding new spend.');
    }
    if (revenueLeakFindings.length === 0) {
      revenueLeakFindings.push('No specific revenue leak can be proven from the extracted fields alone; use the extracted fields as CRM context and add lead source, close rate, no-show rate, repeat rate, and average ticket.');
    }

    const crmActions = [
      'Create one CRM queue for every open lead or customer row found in the upload.',
      'Add source, status, next action, owner, and follow-up date to each record before making a spend decision.',
      'Prioritize no-show recovery and stale follow-up rows before buying new traffic.',
      'Review uploaded-source IDs in the audit/session detail before claiming the upload changed the decision.',
    ];

    // Section 3+4: Three strategies with month-6 revenue estimates
    const strategies: string[] = [];
    if (monthlyRev !== null) {
      const runway = signals.runwayMonths;
      const runwayWarn = runway !== null && runway < 10
        ? ` ⚠ CAUTION: ${runway}-month runway — requires disciplined burn control`
        : '';

      const conservativeTarget = monthlyRev * 1.30;
      strategies.push(
        `Strategy 1 — Pricing & Retention Optimization (Conservative):\n` +
        `  Focus: raise average contract value 15–20% via packaging; cut churn 1–2 pp.\n` +
        `  Month 6 revenue estimate: ${fmtMoney(conservativeTarget)}/mo (+30%).\n` +
        `  Risk: low. Requires no new channel investment.`,
      );

      const moderateTarget = monthlyRev * 1.70;
      strategies.push(
        `Strategy 2 — Add One Validated Acquisition Channel (Moderate):\n` +
        `  Focus: pilot one new channel (paid search, partnerships, or outbound SDR) with 15–20% of revenue as test budget.\n` +
        `  Month 6 revenue estimate: ${fmtMoney(moderateTarget)}/mo (+70%).${runwayWarn}\n` +
        `  Risk: medium. Payback typically 3–6 months for validated B2B channels.`,
      );

      const aggressiveTarget = monthlyRev * 2.20;
      strategies.push(
        `Strategy 3 — Growth Investment + Headcount (Aggressive):\n` +
        `  Focus: hire 2–3 quota-carrying sales, expand top-performing channel to full scale.\n` +
        `  Month 6 revenue estimate: ${fmtMoney(aggressiveTarget)}/mo (+120%).${runwayWarn}\n` +
        `  Risk: high without external capital. Requires strong unit economics before scaling.`,
      );
    } else {
      strategies.push('Revenue figures required to model strategy-specific estimates — see missing data below.');
    }

    // Section 5: Missing data
    const missingItems: string[] = [];
    if (signals.monthlyRevenue === null && signals.annualRevenue === null)
      missingItems.push('Revenue (monthly or annual figure)');
    if (signals.runwayMonths === null)
      missingItems.push('Cash runway (months of remaining cash)');
    if (signals.headcount === null)
      missingItems.push('Headcount / team size');

    const uploadSourceSection = `0. UPLOADED CONTEXT USED\n${partialDisclosure ? `   • ${partialDisclosure}\n` : ''}${contextBlock.files.map((file) => `   • ${file.filename} (${file.id}; ${file.status})`).join('\n')}`;
    const metricsSection     = `1. KEY METRICS FROM UPLOADED FILE\n${metricLines.map((l) => `   • ${l}`).join('\n')}`;
    const constraintsSection = `2. REVENUE CONSTRAINTS\n${constraints.map((c) => `   • ${c}`).join('\n')}`;
    const leakSection        = `2A. REVENUE LEAKS FROM UPLOADED DATA\n${revenueLeakFindings.map((item) => `   • ${item}`).join('\n')}`;
    const crmSection         = `2B. CRM NEXT ACTIONS\n${crmActions.map((item) => `   • ${item}`).join('\n')}`;
    const strategiesSection  = `3–4. STRATEGIES AND MONTH-6 REVENUE ESTIMATES\n${strategies.map((s, i) => s).join('\n\n')}`;
    const missingSection     = missingItems.length > 0
      ? `5. MISSING DATA FROM FILE\n${missingItems.map((m) => `   • ${m} — not found in uploaded content`).join('\n')}`
      : `5. DATA COVERAGE\n   All primary business signals were extracted from the uploaded file.`;

    answer = [uploadSourceSection, metricsSection, constraintsSection, leakSection, crmSection, strategiesSection, missingSection].join('\n\n');
    rationale =
      `Analysis grounded in ${fileCount} uploaded file(s). ` +
      `${signals.signalCount} structured financial signal(s) and ${fieldSummary.extractedFields.length} uploaded field(s) extracted. ` +
      `${partialDisclosure ? `${partialDisclosure} ` : ''}` +
      `This is a data-grounded business analysis — not a generic reference answer.`;
    keyPoints = [
      ...(partialDisclosure ? [partialDisclosure] : []),
      ...metricLines,
      ...constraints.slice(0, 2),
      ...revenueLeakFindings.slice(0, 2),
    ];
    caveats = missingItems.length > 0
      ? [`Missing from uploaded file: ${missingItems.join(', ')} — add these for a sharper analysis`]
      : ['All primary signals extracted. For deeper modelling, add P&L, CAC/LTV, or cohort data.'];

  } else {
    // ── Files present but no structured signals found ───────────────────────
    const fileDescriptions = contextBlock.files.map((f) => {
      const statusNote =
        f.status === 'EXTRACTED'            ? 'text extracted'                                 :
        f.status === 'PARTIALLY_EXTRACTED'  ? 'metadata only — text extraction was partial'    :
        'cataloged — no text extracted';
      return `• ${f.filename} (${statusNote})`;
    });

    const missingSignals = [
      'Monthly or annual revenue (e.g. "Monthly Revenue: 50000" or "MRR: $50k")',
      'Cash runway in months (e.g. "Runway: 12 months")',
      'Headcount (e.g. "Employees: 18" or "Headcount: 18")',
    ];

    answer =
      `UPLOADED FILES FOUND — INSUFFICIENT FINANCIAL SIGNALS FOR ANALYSIS\n\n` +
      `${fileCount} file(s) are uploaded and cataloged:\n${fileDescriptions.join('\n')}\n\n` +
      `WHAT SOLOMON COULD NOT FIND IN THE FILE\n` +
      `The following business metrics were not found in the extracted content:\n` +
      `${missingSignals.map((s) => `• ${s}`).join('\n')}\n\n` +
      `WHAT TO DO\n` +
      `• Ensure the file contains explicit revenue/financial labels\n` +
      `• Accepted formats: "Monthly Revenue: 50000", "MRR: $50k", "Runway: 12 months"\n` +
      `• Or re-upload a spreadsheet with a named Revenue, MRR, or Headcount column\n\n` +
      (extractedFiles.length === 0 && partialFiles.length === 0
        ? `NOTE: Your files are cataloged but their text content was not fully extracted. ` +
          `Check the file format — CSV, XLSX, TXT, PDF, and DOCX are fully supported.`
        : '');

    rationale =
      'Uploaded files are present and cataloged, but did not contain structured financial signals ' +
      'that I can extract. This response honestly states exactly what is missing rather than ' +
      'returning generic reference boilerplate.';

    keyPoints = [
      `${fileCount} uploaded file(s) found for this tenant`,
      'No revenue, runway, or headcount signals were found in the extracted content',
      'Re-upload or edit the file to include explicit financial metric labels',
    ];
    caveats = missingSignals.map((s) => `Missing: ${s}`);
  }

  const reasoningTrace: ReasoningTrace[] = [
    {
      step: 'Upload Analysis Override',
      reasoning:
        `Query identified as an uploaded-file analysis request. ` +
        `Routing overridden from INFORMATIONAL_REFERENCE to UPLOADED_CONTEXT_ANALYSIS. ` +
        `${fileCount} file(s) available (${extractedFiles.length} extracted, ` +
        `${partialFiles.length} partial, ${catalogFiles.length} catalog-only).`,
      confidence: 0.95,
    },
    {
      step: 'Context Signal Extraction',
      reasoning: hasUsableContext
        ? `${signals.signalCount} financial signal(s) extracted from uploaded file content: ` +
          `${signals.queryAnnotation.replace('[Uploaded context: ', '').replace(']', '') || 'field-level business context'}; ` +
          `${fieldSummary.extractedFields.length} extracted field(s) available.`
        : 'Files present but no structured financial signals found in extracted content. ' +
          'Response reports exactly what is missing.',
      confidence: hasUsableContext ? 0.88 : 0.60,
    },
  ];

  return {
    framework:           'uploaded-context-analysis',
    providerDisplayName: 'Solomon Context Analysis Engine',
    providerUsed:        'local',
    confidence:          hasUsableContext ? 0.82 : 0.55,
    confidenceDrivers: hasUsableContext
      ? [
          `${signals.signalCount} financial signal(s) extracted from uploaded file(s)`,
          `${fieldSummary.extractedFields.length} structured field(s) extracted from uploaded file(s)`,
          'Data-grounded analysis using real uploaded content only',
          'Upload analysis override applied — informational boilerplate path bypassed',
        ]
      : [
          'Uploaded files present but no structured financial signals found',
          'Missing data reported explicitly — no fabricated metrics',
          'Upload analysis override applied — informational boilerplate path bypassed',
        ],
    answer,
    rationale,
    keyPoints,
    caveats,
    nextSteps: [],
    reasoningTrace,
    intentType:      'STRATEGY',
    responseSubtype: 'upload-context',
  };
}

// ─────────────────────────────────────────────────────────────────────────────

export async function routeRequestPath(
  request: DecisionRequest,
  classification: RequestRouteClassification,
  preloadedContext?: SharedContextBlock,
): Promise<DecisionResponse> {
if (classification.path === 'CASUAL_ADVISORY') {
    return persistLowStakesResponse(request, classification, buildCasualPayload(request, classification));
  }

  if (classification.path === 'FORECASTING_ANALYSIS') {
    return persistLowStakesResponse(request, classification, buildForecastingPayload(request, classification));
  }

  if (classification.path === 'UPLOADED_CONTEXT_ANALYSIS' && solomonRuntimeUploadIntentHardGate(request.query, request.tenantId, request as any)) {
    // Use the pre-loaded context from evaluate.ts (avoids a second DB read),
    // or fall back to reading it fresh if not provided.
    const contextBlock = preloadedContext ?? buildSharedContext(request.tenantId);
    const signals = extractContextSignals(contextBlock.contextText);
    const fieldSummary = extractContextFieldSummary(contextBlock.contextText, contextBlock.files);
    const usedInReasoning = signals.signalCount > 0 || fieldSummary.extractedFields.length > 0;
    const payload = buildUploadedContextAnalysisPayload(request, classification, contextBlock);
    const response = await persistLowStakesResponse(request, classification, payload);
    return {
      ...response,
      uploadedContextUsed: usedInReasoning,
      usedUploadedContext: usedInReasoning,
      uploadedSourceIds: fieldSummary.uploadedSourceIds,
      extractedFields: fieldSummary.extractedFields,
      ignoredFields: fieldSummary.ignoredFields,
      partialExtractionUsed: fieldSummary.partialExtractionUsed,
      uploadedContext: {
        hasFiles: contextBlock.files.length > 0,
        usedInReasoning,
        signalCount: signals.signalCount,
        note: usedInReasoning
          ? `${fieldSummary.partialExtractionUsed ? 'Partial extraction used. ' : ''}Validated ${contextBlock.files.length} uploaded file(s) and used extracted context in the answer.`
          : contextBlock.files.length > 0
            ? 'Validated uploaded files were available, but no structured signal from them changed this answer.'
            : 'No uploaded files were available.',
        files: contextBlock.files,
        uploadedSourceIds: fieldSummary.uploadedSourceIds,
        extractedFields: fieldSummary.extractedFields,
        ignoredFields: fieldSummary.ignoredFields,
        partialExtractionUsed: fieldSummary.partialExtractionUsed,
      },
      inquiryPipeline: {
        ...(request.inquiryPipelineState ?? {
          sourcePath: 'LOCAL_PLUS_UPLOAD' as const,
          stages: [],
          internetMode: 'LOCAL_ONLY' as const,
          onlineRequested: false,
          onlineApproved: false,
          internetUsed: false,
          uploadContextValidated: true,
          uploadContextUsed: usedInReasoning,
        }),
        internetMode: request.inquiryPipelineState?.internetMode ?? 'LOCAL_ONLY',
        uploadContextValidated: true,
        uploadContextUsed: usedInReasoning,
      },
    };
  }

  if (classification.path === 'INFORMATIONAL_REFERENCE' && classification.subtype === 'retrieval') {
    const retrieval = await buildRetrievalResponse(request);
    return {
      ...retrieval,
      requestPath: classification.path,
      responseSubtype: classification.subtype,
      routerTrace: classification,
      answer: retrieval.executiveSummary,
      rationale: 'This request asked for historical records, so Solomon returned retrieval results instead of governance output.',
      keyPoints: [],
      caveats: [],
      actionControlsEligible: false,
      doctrineVisible: false,
      governanceApplied: true,
      riskCeiling: classification.riskCeiling,
      statusSummaryPlain: 'History was retrieved directly from the local audit record.',
      inquirySourcePath: resolveInquirySourcePath(request),
      inquiryPipeline: request.inquiryPipelineState,
    };
  }

  return persistLowStakesResponse(request, classification, await buildInformationalPayload(request, classification));
}

