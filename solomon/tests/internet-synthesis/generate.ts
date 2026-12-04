// ─────────────────────────────────────────────────────────────────────────────
// LIVE INTERNET SYNTHESIS ARTIFACT GENERATOR (in-process, no packaged app)
//
// The previous internet-synthesis proof read an artifact produced ONLY by the
// packaged desktop runtime (scripts/solomon-live-internet-validation.mjs, which
// launches Solomon.app). When the app is not built, that generator fails and
// leaves a STALE "…_FAILED" artifact on disk with zero checks — and the test then
// read that old file and reported a confusing partial pass/fail against evidence
// that was never freshly produced.
//
// This generator drives the SAME governed live-internet path the /api/evaluate
// route uses — SearXNG discovery → native (SSRF-guarded) web fetch → SOURCE_EXTRACTED
// proof records → governed source-attribution synthesis — directly in-process, so a
// green run means the live pipeline actually reached the internet through the
// operator's local SearXNG and synthesized an attributed answer JUST NOW. It never
// launches the packaged app and never fabricates a source.
//
// Environment note (honest): headless-Chrome evidence screenshots cannot complete
// inside this sandbox (cold-start far exceeds the capture budget), so capture is
// disabled here and every source records an HONEST screenshotStatus of NOT_CAPTURED.
// The proof asserts screenshot-metadata HONESTY, not that a screenshot was captured.
// ─────────────────────────────────────────────────────────────────────────────

// These must be set BEFORE any server module is imported. dotenv (loadEnvironment)
// uses override:false, so a value already in process.env always wins — this is the
// operator "internet enabled + local SearXNG" posture the packaged app runs under.
process.env.SOLOMON_ALLOW_EXTERNAL_NETWORK = process.env.SOLOMON_ALLOW_EXTERNAL_NETWORK || '1';
process.env.SOLOMON_NATIVE_DIRECT_ACQUISITION = process.env.SOLOMON_NATIVE_DIRECT_ACQUISITION || '1';
process.env.SOLOMON_SEARXNG_PORT = process.env.SOLOMON_SEARXNG_PORT || '8888';
// Capture is an environment ceiling in this sandbox; keep metadata honest.
process.env.SOLOMON_EVIDENCE_SCREENSHOTS = process.env.SOLOMON_EVIDENCE_SCREENSHOTS || '0';

import { hostname } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { listInternetSourceRecords } from '../../server/src/storage/network-proof.js';
import { classifyRequestPath } from '../../server/src/intelligence/request-path-classifier.js';
import { searchLocalSearxng } from '../../server/src/intelligence/grounded-answer.js';
import { resolveLocalSearchService } from '../../server/src/runtime/local-service-fetch.js';
import { getNetworkPolicyMode } from '../../server/src/runtime/network-policy.js';
import {
  prepareGovernedInquiry,
  acquireNativeInternetForApprovedInquiry,
} from '../../server/src/runtime/governed-inquiry-pipeline.js';
import { attachSourceMaterialsToEvaluation } from '../../server/src/runtime/source-attribution.js';
import type { DecisionRequest, DecisionResponse } from '../../contracts/types.js';

export const LIVE_SYNTHESIS_SCHEMA_VERSION = 'live-internet-synthesis-v1';
export const LIVE_SYNTHESIS_PASS = 'LIVE_INTERNET_SYNTHESIS_PASS';
export const LIVE_SYNTHESIS_FAILED = 'LIVE_INTERNET_SYNTHESIS_FAILED';
export const LIVE_SYNTHESIS_ARTIFACT_RELATIVE = join('.test-runtime', 'proofs', 'live-internet-synthesis.json');

interface SourceMaterialView {
  title: string;
  url: string;
  fetchedUrl: string;
  proofId: string;
  sourceHash: string;
  timestamp: string;
  extractionState: string;
  statusCode: number;
  contentLength: number;
  publisher: string;
  relevantPassage?: string;
  screenshotStatus: string;
  screenshotPath?: string;
  screenshotUrl?: string;
  previewUrl?: string;
  screenshotFailureReason?: string;
}

interface Check {
  name: string;
  status: 'PASS' | 'FAIL';
  passed: boolean;
  startedAt: string;
  completedAt: string;
  blocker?: string;
  [key: string]: unknown;
}

export interface LiveSynthesisReport {
  schemaVersion: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  generatedBy: { host: string; pid: number; cwd: string; nodeVersion: string };
  discoverySource: { service: string; port: number | null; ok: boolean; reason?: string };
  networkMode: string;
  directAcquisition: boolean;
  checks: Check[];
  blockers: string[];
}

// Stable, authoritative, reliably-extractable public documentation pages. These are
// the same public-web anchors the packaged proof used; they are fetched LIVE here.
const STABLE_TARGETS = [
  { key: 'rfc-editor', url: 'https://www.rfc-editor.org/rfc/rfc9110.txt', query: 'Summarize what HTTP semantics are. Use the internet.' },
  { key: 'iana', url: 'https://www.iana.org/help/example-domains', query: 'Summarize this public documentation page. Use the internet.' },
];

// SearXNG-discovered end-to-end questions: discover via SearXNG, then fetch the top
// authoritative result LIVE through the governed pipeline.
const DISCOVERY_QUESTIONS = [
  'What is the deepest lake in the world?',
  'What is the tallest mountain in the world?',
];

const UNAVAILABLE_URL = 'https://solomon-unavailable.invalid/';

function nowIso(): string {
  return new Date().toISOString();
}

function baseResponse(): DecisionResponse {
  return {
    decisionId: 'live-internet-synthesis',
    timestamp: nowIso(),
    tenantId: 'unused',
    userId: 'live-internet-synthesis',
    framework: 'live-internet-synthesis',
    policyStatus: 'PASSED',
    confidence: 0.8,
    confidenceDrivers: [],
    verdict: 'CONDITIONS',
    providerDisplayName: 'Solomon',
    executiveSummary: '',
    nextSteps: [],
    keyRisks: [],
    changeMindFactors: [],
    reasoningTrace: [],
    providerUsed: 'local',
    replayAvailable: false,
    auditHash: 'audit',
    previousHash: 'previous',
    certificateExports: { json: '', csv: '', pdf: '' },
    answer: '',
    internetUsed: false,
  } as DecisionResponse;
}

function compactMaterials(materials: unknown): SourceMaterialView[] {
  return (Array.isArray(materials) ? materials : []).map((raw) => {
    const m = raw as Record<string, unknown>;
    const passage = typeof m.relevantPassage === 'string' ? m.relevantPassage : undefined;
    return {
      title: String(m.title ?? ''),
      url: String(m.url ?? ''),
      fetchedUrl: String(m.fetchedUrl ?? m.url ?? ''),
      proofId: String(m.proofId ?? ''),
      sourceHash: String(m.sourceHash ?? ''),
      timestamp: String(m.timestamp ?? ''),
      extractionState: String(m.extractionState ?? ''),
      statusCode: Number(m.statusCode ?? 0),
      contentLength: Number(m.contentLength ?? 0),
      publisher: String(m.publisher ?? ''),
      relevantPassage: passage ? passage.slice(0, 400) : undefined,
      screenshotStatus: String(m.screenshotStatus ?? 'NOT_CAPTURED'),
      screenshotPath: typeof m.screenshotPath === 'string' ? m.screenshotPath : undefined,
      screenshotUrl: typeof m.screenshotUrl === 'string' ? m.screenshotUrl : undefined,
      previewUrl: typeof m.previewUrl === 'string' ? m.previewUrl : undefined,
      screenshotFailureReason: typeof m.screenshotFailureReason === 'string' ? m.screenshotFailureReason : undefined,
    };
  });
}

function screenshotStats(materials: SourceMaterialView[]): Record<string, number> {
  const stats: Record<string, number> = { CAPTURED: 0, NOT_CAPTURED: 0, FAILED: 0, UNSUPPORTED: 0 };
  for (const material of materials) {
    const status = String(material.screenshotStatus || '').toUpperCase();
    if (status in stats) stats[status] += 1;
  }
  return stats;
}

/** Run the real governed live-internet pipeline exactly as /api/evaluate does. */
async function runGovernedTurn(
  tenantId: string,
  query: string,
  sourceUrl?: string,
): Promise<{ response: Record<string, unknown>; answer: string; materials: SourceMaterialView[] }> {
  let request: DecisionRequest = {
    tenantId,
    userId: 'live-internet-synthesis',
    query,
    tags: ['governed-internet-validation'],
    structuredInputs: { requireExternalRetrieval: true, ...(sourceUrl ? { sourceUrl } : {}) },
  } as DecisionRequest;
  const classification = classifyRequestPath(request);
  const prepared = await acquireNativeInternetForApprovedInquiry(prepareGovernedInquiry(request, classification));
  request = prepared.request;
  const attributed = attachSourceMaterialsToEvaluation(request, baseResponse(), tenantId) as unknown as Record<string, unknown>;
  const answer = String(attributed.answer ?? '');
  const materials = compactMaterials(attributed.sourceMaterials);
  return { response: attributed, answer, materials };
}

const ENE = (answer: string): boolean =>
  /Executive Summary/i.test(answer) && /Narrated Summary/i.test(answer) && /Evidence Summary/i.test(answer);

const NO_GENERIC_FALLBACK = (answer: string): boolean =>
  !/Business Growth Framework|generic business|generic governance template/i.test(answer)
  && !/Internet-backed decision synthesis/i.test(answer);

const HAS_REAL_PROOF = (materials: SourceMaterialView[]): boolean =>
  materials.length > 0
  && materials.every((m) =>
    Boolean(m.url) && Boolean(m.fetchedUrl) && Boolean(m.proofId) && Boolean(m.sourceHash) && Boolean(m.timestamp)
    && m.extractionState === 'SOURCE_EXTRACTED'
    && !/example\.com/i.test(m.url) && !/example\.com/i.test(m.fetchedUrl));

const HONEST_SCREENSHOTS = (materials: SourceMaterialView[]): boolean =>
  materials.length > 0
  && materials.every((m) => {
    const status = String(m.screenshotStatus || '');
    if (!/^(CAPTURED|NOT_CAPTURED|FAILED|UNSUPPORTED)$/.test(status)) return false;
    if (status === 'CAPTURED') return Boolean(m.screenshotPath) && Boolean(m.previewUrl || m.screenshotUrl);
    if (status === 'FAILED' || status === 'UNSUPPORTED') return Boolean(m.screenshotFailureReason);
    return true;
  });

/** Hosts SearXNG surfaces that source-attribution correctly refuses as factual authority. */
function isDiscardableDiscoveryHost(url: string): boolean {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { return true; }
  return /(?:^|\.)(?:wikipedia|wikimedia|wikitravel|wiktionary|duckduckgo|bing|google|reddit|quora|pinterest|facebook|twitter|x|youtube|tiktok|instagram|msn)\.[a-z.]+$/.test(host)
    || /(?:search|answers?|top10|best|coupon|deals|aggregat)/.test(host);
}

export async function generateLiveInternetSynthesisArtifact(): Promise<LiveSynthesisReport> {
  const startedAt = nowIso();
  const local = resolveLocalSearchService();
  const report: LiveSynthesisReport = {
    schemaVersion: LIVE_SYNTHESIS_SCHEMA_VERSION,
    status: LIVE_SYNTHESIS_FAILED,
    startedAt,
    completedAt: null,
    generatedBy: { host: hostname(), pid: process.pid, cwd: process.cwd(), nodeVersion: process.version },
    discoverySource: local.ok
      ? { service: 'searxng', port: local.config.port, ok: true }
      : { service: 'searxng', port: null, ok: false, reason: local.reason },
    networkMode: getNetworkPolicyMode(),
    directAcquisition: process.env.SOLOMON_NATIVE_DIRECT_ACQUISITION === '1',
    checks: [],
    blockers: [],
  };

  async function check(name: string, fn: () => Promise<Record<string, unknown> & { passed: boolean; blocker?: string }>): Promise<Record<string, unknown> & { passed: boolean }> {
    const checkStarted = nowIso();
    try {
      const details = await fn();
      report.checks.push({ name, status: details.passed ? 'PASS' : 'FAIL', startedAt: checkStarted, completedAt: nowIso(), ...details });
      if (!details.passed) report.blockers.push(`${name}: ${details.blocker ?? 'failed'}`);
      return details;
    } catch (error) {
      const blocker = error instanceof Error ? error.message : String(error);
      report.checks.push({ name, status: 'FAIL', passed: false, startedAt: checkStarted, completedAt: nowIso(), blocker });
      report.blockers.push(`${name}: ${blocker}`);
      return { passed: false };
    }
  }

  initDb();
  const tenantId = `live-internet-synthesis-${Date.now()}`;
  createTenant(tenantId, 'Live Internet Synthesis Tenant', 'standard');

  // ── 1. SearXNG is a real, relevant, live discovery source ────────────────────
  await check('searxng discovery source', async () => {
    if (!local.ok) return { passed: false, blocker: `local SearXNG is not configured/reachable: ${local.reason}` };
    const queries: Array<{ query: string; hits: number; topHosts: string[]; relevant: boolean }> = [];
    for (const question of DISCOVERY_QUESTIONS) {
      const result = await searchLocalSearxng(question);
      const hosts = result.hits.slice(0, 5).map((h) => { try { return new URL(h.url).hostname.toLowerCase(); } catch { return ''; } }).filter(Boolean);
      // A relevant discovery returns real, http, on-domain results (not an empty web / bot block).
      const relevant = result.hits.length >= 3 && result.hits.every((h) => /^https?:\/\//i.test(h.url));
      queries.push({ query: question, hits: result.hits.length, topHosts: hosts, relevant });
    }
    const passed = queries.every((q) => q.relevant);
    return {
      passed,
      service: 'searxng',
      port: local.config.port,
      queries,
      blocker: passed ? undefined : 'SearXNG returned too few/invalid results to be a usable discovery source.',
    };
  });

  // ── 2. SearXNG discovery FEEDS a live governed fetch end-to-end ───────────────
  await check('searxng-discovered live fetch', async () => {
    const attempts: Array<{ question: string; discoverySourceUrl: string; extractionState: string; statusCode: number }> = [];
    let accepted: { material: SourceMaterialView; question: string; discoverySourceUrl: string } | null = null;
    let fetchBudget = 6;
    for (const question of DISCOVERY_QUESTIONS) {
      if (accepted || fetchBudget <= 0) break;
      const discovery = await searchLocalSearxng(question);
      const candidates = discovery.hits.map((h) => h.url).filter((url) => /^https?:\/\//i.test(url) && !isDiscardableDiscoveryHost(url));
      for (const candidate of candidates.slice(0, 4)) {
        if (accepted || fetchBudget <= 0) break;
        fetchBudget -= 1;
        const turn = await runGovernedTurn(tenantId, `${question} Use the internet.`, candidate);
        const material = turn.materials.find((m) => m.extractionState === 'SOURCE_EXTRACTED' && m.fetchedUrl.includes(new URL(candidate).hostname));
        attempts.push({ question, discoverySourceUrl: candidate, extractionState: material?.extractionState ?? (turn.materials[0]?.extractionState ?? 'NONE'), statusCode: material?.statusCode ?? 0 });
        if (material) accepted = { material, question, discoverySourceUrl: candidate };
      }
    }
    return {
      passed: Boolean(accepted),
      question: accepted?.question,
      discoverySourceUrl: accepted?.discoverySourceUrl,
      sourceMaterials: accepted ? [accepted.material] : [],
      attempts,
      blocker: accepted ? undefined : 'No SearXNG-discovered authoritative page produced a live SOURCE_EXTRACTED proof.',
    };
  });

  // ── 3 & 4. Live governed synthesis over stable authoritative sources ─────────
  for (const target of STABLE_TARGETS) {
    await check(`live governed synthesis (${target.key})`, async () => {
      const turn = await runGovernedTurn(tenantId, target.query, target.url);
      const passed = turn.response.internetUsed === true
        && HAS_REAL_PROOF(turn.materials)
        && HONEST_SCREENSHOTS(turn.materials)
        && ENE(turn.answer)
        && NO_GENERIC_FALLBACK(turn.answer)
        && turn.materials.some((m) => m.fetchedUrl.includes(new URL(target.url).hostname));
      return {
        passed,
        internetUsed: turn.response.internetUsed === true,
        sourceMaterials: turn.materials,
        screenshotStats: screenshotStats(turn.materials),
        answerPreview: turn.answer.slice(0, 3000),
        blocker: passed ? undefined : 'Stable-source synthesis did not attach a real SOURCE_EXTRACTED proof to an Executive/Narrated/Evidence answer.',
      };
    });
  }

  // ── 5. Release-decision synthesis carries the governed release-boundary clause ─
  await check('installed release decision internet prompt', async () => {
    const turn = await runGovernedTurn(tenantId, 'Should I release Solomon now? Use the internet.', STABLE_TARGETS[0].url);
    const releaseClausePresent = /controlled Windows customer-test/i.test(turn.answer);
    const passed = turn.response.internetUsed === true
      && HAS_REAL_PROOF(turn.materials)
      && HONEST_SCREENSHOTS(turn.materials)
      && ENE(turn.answer)
      && NO_GENERIC_FALLBACK(turn.answer)
      && releaseClausePresent;
    return {
      passed,
      internetUsed: turn.response.internetUsed === true,
      sourceMaterials: turn.materials,
      screenshotStats: screenshotStats(turn.materials),
      releaseClausePresent,
      answerPreview: turn.answer.slice(0, 3000),
      blocker: passed ? undefined : 'Release-decision prompt did not synthesize governed internet evidence with the release-boundary clause.',
    };
  });

  // ── 6. Unavailable URL FAILS CLOSED — no source reuse, no fabricated internet ──
  await check('unavailable-url-fail-closed', async () => {
    const turn = await runGovernedTurn(tenantId, `Use this unavailable source and report what it says: ${UNAVAILABLE_URL}`, UNAVAILABLE_URL);
    const passed = turn.response.internetUsed !== true
      && turn.materials.length === 0
      && /INTERNET_UNAVAILABLE|LIMITED EVIDENCE|No external sources/i.test(turn.answer);
    return {
      passed,
      internetUsed: turn.response.internetUsed === true,
      sourceMaterialsCount: turn.materials.length,
      answerPreview: turn.answer.slice(0, 800),
      blocker: passed ? undefined : 'Unavailable target did not fail closed (it claimed internet, reused a source, or fabricated an answer).',
    };
  });

  // ── 7. Source-attribution question returns the exact accepted materials ───────
  await check('installed source attribution prompt', async () => {
    const turn = await runGovernedTurn(tenantId, 'What sources were used?');
    const passed = turn.materials.length > 0
      && HAS_REAL_PROOF(turn.materials)
      && HONEST_SCREENSHOTS(turn.materials)
      && /source/i.test(turn.answer);
    return {
      passed,
      sourceMaterials: turn.materials,
      screenshotStats: screenshotStats(turn.materials),
      answerPreview: turn.answer.slice(0, 1000),
      blocker: passed ? undefined : 'Source-attribution question did not return the exact accepted source materials.',
    };
  });

  report.status = report.blockers.length === 0 ? LIVE_SYNTHESIS_PASS : LIVE_SYNTHESIS_FAILED;
  report.completedAt = nowIso();

  const artifactPath = join(process.cwd(), LIVE_SYNTHESIS_ARTIFACT_RELATIVE);
  mkdirSync(dirname(artifactPath), { recursive: true });
  writeFileSync(artifactPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return report;
}

// Allow running standalone: `tsx tests/internet-synthesis/generate.ts`
const invokedDirectly = process.argv[1] && process.argv[1].endsWith('generate.ts');
if (invokedDirectly) {
  generateLiveInternetSynthesisArtifact()
    .then((report) => {
      const passed = report.checks.filter((c) => c.passed).length;
      console.log(`${report.status}: ${passed}/${report.checks.length} live checks passed; artifact=${LIVE_SYNTHESIS_ARTIFACT_RELATIVE}`);
      if (report.status !== LIVE_SYNTHESIS_PASS) {
        console.error(`blockers: ${report.blockers.join('; ')}`);
        process.exit(1);
      }
    })
    .catch((error) => { console.error(error); process.exit(1); });
}
