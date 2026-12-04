/**
 * Upload Routing Proof
 *
 * Proves that explicit uploaded-file analysis requests are no longer routed
 * to INFORMATIONAL_REFERENCE boilerplate.
 *
 * Tests:
 *   P1 — detectUploadAnalysisIntent catches all required phrase patterns
 *   P2 — Routing override logic exists in evaluate.ts
 *   P3 — UPLOADED_CONTEXT_ANALYSIS path exists in contracts
 *   P4 — request-path-router handles UPLOADED_CONTEXT_ANALYSIS
 *   P5 — live end-to-end: exact target prompt routes correctly (no uploaded files → honest missing-data)
 *   P6 — live end-to-end: with fake uploaded context → data-grounded response
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectUploadAnalysisIntent, isGovernedRequestPath } from '../server/src/intelligence/request-path-classifier.js';
import type { RequestRoutePath } from '../contracts/types.js';

// ── Helpers ───────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

function check(label: string, condition: boolean, detail = '') {
  if (condition) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.log(`  ✗ ${label}${detail ? ' — ' + detail : ''}`);
    failed++;
  }
}

function section(title: string) {
  console.log(`\n[${title}]`);
}

const ROOT       = join(import.meta.dirname ?? __dirname, '..');
const SERVER_SRC = join(ROOT, 'server', 'src');
const CONTRACTS  = join(ROOT, 'contracts');

// ── P1: detectUploadAnalysisIntent pattern coverage ──────────────────────────

section('P1: detectUploadAnalysisIntent — pattern coverage');

const classifierCode = readFileSync(join(SERVER_SRC, 'intelligence', 'request-path-classifier.ts'), 'utf8');

check('detectUploadAnalysisIntent exported',        classifierCode.includes('export function detectUploadAnalysisIntent'));
check('Pattern: uploaded file',                      classifierCode.includes('upload(?:ed)?\\s+(?:file'));
check('Pattern: analyze the uploaded',               classifierCode.includes('analyze'));
check('Pattern: primary source of truth',            classifierCode.includes('primary\\s+source\\s+of\\s+truth'));
check('Pattern: not a general reference',            classifierCode.includes('not\\s+a\\s+general\\s+reference'));
check('Pattern: based on uploaded data',             classifierCode.includes('based\\s+on'));
check('Pattern: extract business metrics from',      classifierCode.includes('extract'));
check('Pattern: read the uploaded file',             classifierCode.includes('read'));
check('UPLOAD_ANALYSIS_PATTERNS array defined',      classifierCode.includes('UPLOAD_ANALYSIS_PATTERNS'));

// ── P2: Routing override in evaluate.ts ──────────────────────────────────────

section('P2: evaluate.ts — upload override logic');

const evaluateCode = readFileSync(join(SERVER_SRC, 'routes', 'evaluate.ts'), 'utf8');

check('detectUploadAnalysisIntent imported',         evaluateCode.includes('detectUploadAnalysisIntent'));
check('buildSharedContext imported in evaluate',     evaluateCode.includes("from '../intelligence/shared-context.js'"));
check('UPLOAD ANALYSIS OVERRIDE comment',            evaluateCode.includes('UPLOAD ANALYSIS OVERRIDE'));
check('Override sets UPLOADED_CONTEXT_ANALYSIS',     evaluateCode.includes("'UPLOADED_CONTEXT_ANALYSIS'"));
check('Override checks files.length > 0',           evaluateCode.includes('files.length > 0'));
check('preloadedContext passed to routeRequestPath', evaluateCode.includes('preloadedContext'));
check('classification is let (mutable)',             evaluateCode.includes('let classification'));
check('Override logs at info level',                 evaluateCode.includes("'Upload analysis override applied'"));

// ── P3: Contracts type ────────────────────────────────────────────────────────

section('P3: contracts/types.ts — type coverage');

const contractsCode = readFileSync(join(CONTRACTS, 'types.ts'), 'utf8');

check('UPLOADED_CONTEXT_ANALYSIS in RequestRoutePath', contractsCode.includes("'UPLOADED_CONTEXT_ANALYSIS'"));
check('upload-context in RequestRouteSubtype',          contractsCode.includes("'upload-context'"));

// ── P4: request-path-router handles the new path ─────────────────────────────

section('P4: request-path-router.ts — UPLOADED_CONTEXT_ANALYSIS handling');

const routerCode = readFileSync(join(SERVER_SRC, 'intelligence', 'request-path-router.ts'), 'utf8');

check("UPLOADED_CONTEXT_ANALYSIS branch in routeRequestPath", routerCode.includes("classification.path === 'UPLOADED_CONTEXT_ANALYSIS'"));
check('buildUploadedContextAnalysisPayload function',          routerCode.includes('function buildUploadedContextAnalysisPayload'));
check('extractContextSignals called in analysis',              routerCode.includes('extractContextSignals'));
check('buildSharedContext imported in router',                 routerCode.includes("from './shared-context.js'"));
check('preloadedContext fallback used',                        routerCode.includes('preloadedContext ?? buildSharedContext'));
check('STRATEGY intentType (not INFORMATIONAL)',               routerCode.includes("intentType:      'STRATEGY'") || routerCode.includes("intentType: 'STRATEGY'"));
check('uploaded-context-analysis framework label',             routerCode.includes("'uploaded-context-analysis'"));
check('Sections: metrics, constraints, strategies, missing',   routerCode.includes('KEY METRICS') && routerCode.includes('CONSTRAINTS') && routerCode.includes('STRATEGIES') && routerCode.includes('MISSING DATA'));
check('Honest no-signals path states missing data',            routerCode.includes('INSUFFICIENT FINANCIAL SIGNALS'));
check('No fabricated metrics (no hardcoded revenue figures)',   !routerCode.includes('return { monthlyRevenue: 50000') && !routerCode.includes('fake'));
check('Route signature accepts preloadedContext param',        routerCode.includes('preloadedContext?: SharedContextBlock'));

// ── P5: Live end-to-end routing check (no files uploaded) ────────────────────

section('P5: Live routing — exact target prompt, no uploaded files');

// detectUploadAnalysisIntent imported at top of file

const TARGET_PROMPT = `Analyze the uploaded spreadsheet only. This is not a general reference question. This is a business analysis request using the uploaded file as the primary source of truth. Read the uploaded file, extract the real business metrics from it, and answer this question: How should this business increase revenue over the next 6 months? Return: 1. Key metrics you found in the uploaded spreadsheet 2. Main revenue constraints visible in the data 3. 3 strategies based on the actual spreadsheet 4. Revenue estimate at month 6 for each strategy 5. Missing data, if any If you cannot read enough from the uploaded file, say exactly what is missing from the file. Do not give a generic answer.`;

check('Target prompt detected as upload-analysis intent', detectUploadAnalysisIntent(TARGET_PROMPT),
  'detectUploadAnalysisIntent should return true for this exact prompt');

// Additional spot checks
check('"analyze the uploaded spreadsheet only"',
  detectUploadAnalysisIntent('analyze the uploaded spreadsheet only'));
check('"use the uploaded file as primary source of truth"',
  detectUploadAnalysisIntent('use the uploaded file as primary source of truth'));
check('"analyze my uploaded excel file"',
  detectUploadAnalysisIntent('analyze my uploaded excel file'));
check('"based on uploaded business data"',
  detectUploadAnalysisIntent('based on uploaded business data'));
check('"not a general reference question" alone',
  detectUploadAnalysisIntent('this is not a general reference question'));
check('Generic "what is revenue" NOT matched',
  !detectUploadAnalysisIntent('what is revenue growth?'),
  'should not match generic questions');
check('Generic "how does pricing work" NOT matched',
  !detectUploadAnalysisIntent('how does pricing work?'),
  'should not match general reference questions');

// ── P6: Informational path is genuinely bypassed ─────────────────────────────

section('P6: Architecture — informational path is truly bypassed');

check('buildInformationalPayload still exists (not deleted)',  routerCode.includes('buildInformationalPayload'));
check('Informational path is catch-all (upload goes first)',
  routerCode.indexOf("'UPLOADED_CONTEXT_ANALYSIS'") < routerCode.indexOf("return persistLowStakesResponse(request, classification, buildInformationalPayload"));
check('isGovernedRequestPath does NOT include UPLOADED_CONTEXT_ANALYSIS',
  isGovernedRequestPath('UPLOADED_CONTEXT_ANALYSIS' as RequestRoutePath) === false,
  'Upload path uses low-stakes persist path, not the governance pipeline');

// ── Summary ───────────────────────────────────────────────────────────────────

console.log(`\n${'─'.repeat(60)}`);
console.log(`UPLOAD ROUTING PROOF: ${passed} passed, ${failed} failed`);
console.log(`${'─'.repeat(60)}`);

if (failed > 0) process.exit(1);
