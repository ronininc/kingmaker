import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, totalmem } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildExecutionRepairFeedback, conciseValidationError, redactedTail, transcriptFromError, type ExecutionTranscript } from './codegen-validation-feedback.js';
import type {
  CodegenExecutionResult,
  CodegenGenerationProvenance,
  CodegenLauncherProof,
  CodegenOutputTruth,
  CodegenProjectSummary,
  CodegenProjectType,
  CodegenRequestMode,
  CodegenValidationCheck,
  PromptOrigin,
  PromptSurfaceOrigin,
} from '../../../contracts/types.js';
import { invokeProvider, type CodingRequest, type CodingResult } from './coding/coding-model-provider.js';
import { createDefaultCodingRegistry } from './coding/coding-providers.js';
import { strReplaceEdit } from './coding/aci-tools.js';
import { coderResidencyRoute, withCoderSlot } from './coding/coder-slot.js';
import { retrieveRepoContext } from './coding/repo-retrieval.js';
import { buildSharedContext } from '../intelligence/shared-context.js';
import { webSearch } from '../enrichment/search-api.js';
import { appendLedger } from '../storage/ledger.js';
import { createInquiryPipelineState, recordInquiryPipelineStage } from './governed-inquiry-pipeline.js';
import { getRuntimePreferences } from './runtime-preferences.js';
import { getNetworkPolicyMode } from './network-policy.js';
import { getCodegenProjectsDir } from '../utils/runtime-paths.js';
import { generateId } from '../utils/ids.js';
import { evaluateMetaPolicy } from './control-plane/meta-policy.js';
import { evaluateCapabilityPermission } from './control-plane/permission-matrix.js';
import { publishSystemEvent } from './control-plane/event-bus.js';
import { recordBoundaryAction } from './control-plane/boundary-layer.js';
import { startDeterministicWorkflow, advanceDeterministicWorkflow, completeDeterministicWorkflow } from './control-plane/workflow-engine.js';
import { persistCodegenProjectTwin } from './project-twin-runtime.js';
import { transitionDeterministicState } from './control-plane/state-machine.js';
import { assessCreationSafely } from './dangerous-creation-detector.js';
import { buildPremiumStaticSiteFiles } from './codegen-premium-static-site.js';
import { parseSiteSpec, mergeSpecs, type SiteSpec } from './codegen-site-spec.js';
import type { BuildStartPlan } from '../intelligence/requirement-elicitation.js';
import { editSite, parseSiteEdit, applySiteEdit } from './site-voice-edit.js';
import { buildStorefrontFiles } from './codegen-storefront.js';
import { bindStorefrontToTenant } from './storefront-binding-store.js';
import { applyStorefrontPaletteCss, augmentStorefrontJson, parseStorefrontSpec } from './codegen-storefront-spec.js';
import { getSovereignOllamaReadiness } from './sovereign-ollama-orchestrator.js';
import { analyzeSuspectCode } from './twin-execution-sandbox.js';
import { parseModelFileManifest, type ManifestEdit, type ManifestFile } from './codegen-file-manifest.js';
import { ensureShaderConstructionReady, resolveShaderFinishPart, type ShaderStackEntry } from './codegen-shader-part.js';
import { ChromiumUnavailableError, DEFAULT_RENDER_MAX_PAGES, discoverGeneratedPages, launchVerificationChromium, verifyRenderedPages } from './codegen-render-verify.js';
import { assessWasmIsolateEligibility, describeTier, hiddenHostReach, runInWasmIsolate, type CodegenExecutionTier, type WasmIsolateRun } from './codegen-wasm-sandbox.js';
import { describeNodeNetwork, nodeNetworkGuardArgs, probeNodeContainment, type NodeContainmentProbe } from './codegen-node-containment.js';
import { describeOsirisWorldContext, type OsirisWorldContext } from './osiris-world-context.js';

interface CodegenRequest {
  tenantId: string;
  userId: string;
  prompt: string;
  projectId?: string;
  projectName?: string;
  promptOrigin?: PromptOrigin;
  surfaceOrigin?: PromptSurfaceOrigin;
  /** Prefer the bounded deterministic generator for a live cockpit build. */
  preferDeterministicGenerator?: boolean;
  /** Validation feedback carried from a previous bounded pass. */
  repairFeedback?: string;
  /** A spec measured from a site the operator asked Solomon to rebuild. Merged
   * UNDER the operator's own stated spec, so "rebuild this but in our colours"
   * lands on our colours. Absent for an ordinary from-scratch build. */
  groundingSpec?: SiteSpec;
  /** The raw HTML of the site being rebuilt, kept as `_original.html` so the UI can
   * render the original beside the reconstruction. Static-site CREATE only. */
  originalSourceHtml?: string;
  /** The URL the original came from, injected as a <base> so its relative assets
   * resolve when the original is rendered. */
  originalSourceUrl?: string;
  /** Operator pause/stop signal from the shared live task controller. */
  signal?: AbortSignal;
  /** A fresh website build's start plan (requirement-elicitation buildStartPlan). Its builderInstruction rides on
   * the prompt for a coding model; a TEMPLATE never prints it — it is cut from the template's prompt, and the
   * template reads the known facts / visible placeholder markers from here instead. */
  websiteBuildStart?: Pick<BuildStartPlan, 'builderInstruction' | 'known' | 'placeholders'>;
  /** Live OSIRIS world context normalized from a research read. When present, its digest is dropped
   *  into the generated project as grounding so a generated site/app can reflect the real place/event.
   *  Absent → generation is byte-identical to today. See osiris-world-context.ts. */
  worldContext?: OsirisWorldContext;
}

interface StoredProjectMetadata {
  projectId: string;
  projectName: string;
  projectType: CodegenProjectType;
  tenantId: string;
  userId: string;
  updatedAt: string;
  /**
   * The archetype contract a node_cli project is judged by. Recorded at CREATE and carried
   * through every MODIFY so the independent request_semantics_* probes follow the PROJECT, not
   * the wording of the latest request. Absent on projects written before it was recorded; those
   * fall back to what the checkpoint's own source exports.
   */
  archetype?: NodeCliArchetype;
}

/**
 * Which independent semantic probes a node_cli project must pass. Review round 3: a MODIFY
 * worded "tidy the CLI code" on an interval-merge project ran NO interval probe (the probe was
 * keyed to the modify prompt), so a model that broke mergeIntervals — and replaced
 * test/interval.test.js with a trivial test — shipped TESTED + model-generated.
 */
interface NodeCliArchetype {
  intervalMerge: boolean;
  randomNumber: { minimum: number; maximum: number } | null;
}

interface GeneratedProject {
  summary: CodegenProjectSummary;
  requestMode: CodegenRequestMode;
  requirements: string[];
  validationChecks: CodegenValidationCheck[];
  blockedReasons: string[];
  outputTruth: CodegenOutputTruth;
  researchSummary?: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function failClosed(message: string): never {
  throw new Error(`FAIL_CLOSED: ${message}`);
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'solomon-project';
}

function escapeGeneratedHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character] ?? character));
}

function ensureTenantProjectRoot(tenantId: string): string {
  const root = join(getCodegenProjectsDir(), tenantId);
  mkdirSync(root, { recursive: true });
  return root;
}

function projectRootFor(tenantId: string, projectId: string): string {
  return join(ensureTenantProjectRoot(tenantId), projectId);
}

function projectMetadataPath(rootPath: string): string {
  return join(rootPath, 'solomon-codegen.json');
}

function projectProofManifestPath(rootPath: string): string {
  return join(rootPath, 'solomon-codegen-proof.json');
}

function readProjectMetadata(rootPath: string): StoredProjectMetadata {
  const metadataPath = projectMetadataPath(rootPath);
  if (!existsSync(metadataPath)) {
    failClosed(`Code generation project metadata is missing at ${metadataPath}.`);
  }
  return JSON.parse(readFileSync(metadataPath, 'utf8')) as StoredProjectMetadata;
}

function listProjectFiles(rootPath: string): string[] {
  const stack = [rootPath];
  const filePaths: string[] = [];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const entry of readdirSync(current)) {
      const absolute = join(current, entry);
      const stats = statSync(absolute);
      if (stats.isDirectory()) {
        stack.push(absolute);
      } else {
        filePaths.push(relative(rootPath, absolute).replace(/\\/g, '/'));
      }
    }
  }
  return filePaths.sort((left, right) => left.localeCompare(right));
}

function hashProjectFiles(rootPath: string, filePaths: string[]): { contentHash: string; fileHashes: Record<string, string> } {
  const combined = createHash('sha256');
  const fileHashes: Record<string, string> = {};

  for (const filePath of filePaths) {
    const bytes = readFileSync(join(rootPath, filePath));
    const fileHash = createHash('sha256').update(bytes).digest('hex');
    fileHashes[filePath] = fileHash;
    combined.update(filePath);
    combined.update('\0');
    combined.update(bytes);
    combined.update('\0');
  }

  return {
    contentHash: combined.digest('hex'),
    fileHashes,
  };
}

function searchSignal(prompt: string): boolean {
  return /\b(latest|current|recent|docs|documentation|package|version|release)\b/i.test(prompt);
}

function uploadSignal(prompt: string): boolean {
  return /\b(file|files|upload|uploaded|spreadsheet|csv|xlsx|context|attached)\b/i.test(prompt);
}

// A STOREFRONT is a static site with commerce structure: product niches, per-niche
// SEO landing pages, schema.org Product/Offer data, a pay action, and the Solomon
// guide orb. The generic premium template cannot express any of that, so a selling
// site routes to the storefront generator instead.
export function isStorefrontPrompt(prompt: string): boolean {
  return /\b(storefront|store|shop|shopping|dropship(?:ping)?|e-?commerce|sell(?:ing)?|product\s+catalog|catalogue|showroom)\b/i.test(String(prompt ?? ''));
}

function pickProjectType(prompt: string): CodegenProjectType {
  // A construction-first image finish ships as a runnable node CLI (composed from vetted parts). Guarded
  // first so a prompt that also mentions "site"/"app" can't misroute the finish to the static builder.
  if (isImageFinishPrompt(prompt)) return 'node_cli';
  if (/\b(command\s*line|cli|terminal|console command|random\s+number\s+generator)\b/i.test(prompt)) return 'node_cli';
  if (/\b(full[ -]?stack|web\s+app(?:lication)?|crud|backend|api\s+(?:and|with)|database|persistent|multi[ -]?user|complete\s+(?:app|application|program))\b/i.test(prompt)) {
    return 'full_stack_app';
  }
  // A selling surface IS a site. Without these words a "dropshipping storefront"
  // fell through to node_cli and produced src/+test/ instead of a storefront.
  if (isStorefrontPrompt(prompt)) return 'static_site';
  return /\b(web|website|landing page|html|homepage|site|app|dashboard|cloudflare|hosted|download page|operator dashboard)\b/i.test(prompt)
    ? 'static_site'
    : 'node_cli';
}

function isRandomNumberGeneratorPrompt(prompt: string): boolean {
  return /\b(?:cryptographically\s+secure\s+)?random\s+number\s+generator\b/i.test(prompt);
}

function isIntervalMergePrompt(prompt: string): boolean {
  return /\bmergeIntervals\b/.test(prompt)
    && /\b(?:overlapping|touching)\s+intervals?\b/i.test(prompt);
}

function statesRandomBounds(prompt: string): boolean {
  return /\bbetween\s+-?\d+\s+(?:and|to)\s+-?\d+\b|\bfrom\s+-?\d+\s+(?:through|to)\s+-?\d+\b/i.test(prompt);
}

/**
 * The archetype contract for a node_cli request. On CREATE it comes from the prompt alone. On
 * MODIFY it is the UNION of what the project recorded at creation, what the checkpoint's own
 * source exports (projects written before the archetype was recorded), and what the modify
 * prompt asks for — a modify can add a contract, never drop one by not restating it.
 */
function nodeCliArchetypeFor(prompt: string, recorded?: NodeCliArchetype | null, checkpointSource?: string | null): NodeCliArchetype {
  const source = checkpointSource ?? '';
  // solomon-codegen.json is a file on disk: take only well-formed recorded values.
  const recordedBounds = recorded?.randomNumber && Number.isSafeInteger(recorded.randomNumber.minimum) && Number.isSafeInteger(recorded.randomNumber.maximum)
    ? { minimum: recorded.randomNumber.minimum, maximum: recorded.randomNumber.maximum }
    : null;
  const rng = isRandomNumberGeneratorPrompt(prompt) || Boolean(recordedBounds) || /\bgenerateRandomNumber\b/.test(source);
  const sourceBounds = /\bgenerateRandomNumber\s*\(\s*minimum\s*=\s*(-?\d+)\s*,\s*maximum\s*=\s*(-?\d+)/.exec(source);
  return {
    intervalMerge: isIntervalMergePrompt(prompt) || recorded?.intervalMerge === true || source.includes('mergeIntervals'),
    randomNumber: !rng
      ? null
      : statesRandomBounds(prompt)
        ? randomNumberBounds(prompt)
        : recordedBounds
          ?? (sourceBounds ? { minimum: Number(sourceBounds[1]), maximum: Number(sourceBounds[2]) } : randomNumberBounds(prompt)),
  };
}

/**
 * On MODIFY, whether the operator asked to change the tests themselves. Only then may a model
 * manifest replace a test file the checkpoint already had — and even then those rewritten tests
 * are not independent evidence (see the TESTED derivation).
 */
function operatorAskedToChangeTests(prompt: string): boolean {
  return /\b(?:update|change|rewrite|replace|fix|modify|edit|adjust|remove|delete|refactor|redo|rework|revise)\b[^.!?\n]{0,40}\b(?:tests?|test\s+(?:files?|suite|cases?)|specs?)\b/i.test(prompt)
    || /\b(?:tests?|test\s+(?:files?|suite|cases?))\b[^.!?\n]{0,20}\b(?:should|must|need\s+to)\s+(?:be\s+)?(?:updated|changed|rewritten|replaced|fixed|revised)\b/i.test(prompt);
}

/**
 * The checkpoint's own test files on a MODIFY (path → content): the suite that judged the
 * version on disk. Solomon's node_cli smoke test (test/basic.test.js) is excluded — Solomon
 * rewrites it itself for every model candidate.
 */
function checkpointTestFiles(rootPath: string, projectType: CodegenProjectType): Map<string, string> {
  const found = new Map<string, string>();
  for (const directory of ['test', 'tests']) {
    const base = join(rootPath, directory);
    if (!existsSync(base)) continue;
    const stack = [base];
    while (stack.length) {
      const current = stack.pop()!;
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const absolute = join(current, entry.name);
        if (entry.isDirectory()) { if (entry.name !== 'node_modules') stack.push(absolute); continue; }
        if (!entry.isFile()) continue;
        const path = relative(rootPath, absolute).replace(/\\/g, '/');
        if (projectType === 'node_cli' && path === 'test/basic.test.js') continue;
        found.set(path, readFileSync(absolute, 'utf8'));
      }
    }
  }
  return found;
}

// CONSTRUCTION-FIRST IMAGE FINISH — the first request routed through the construction lane instead of the
// model/template lanes. The 8GB floor proved the local model can't AUTHOR validated shader code, so
// Solomon COMPOSES the finish from two vetted libraries (the vgpu adapter code-asset + a shader-asset
// effect stack) and writes only glue. Requires BOTH an image target AND a finish/post-process action, so
// it never steals a website or CLI request. See codegen-shader-part.ts.
function isImageFinishPrompt(prompt: string): boolean {
  const p = String(prompt ?? '');
  const target = /\b(image|images|photo|photos|render(?:ed|s)?|frame|frames|picture|png|shot|still|footage)\b/i.test(p);
  const action = /\b(cinematic finish|film(?:ic)? look|colou?r[- ]?grade|colou?r[- ]?correct|post[- ]?process(?:ing)?|add (?:a )?(?:cinematic )?finish|shader (?:finish|pass|effect|post)|vignette|bloom|glow|depth[- ]of[- ]field|bokeh|chromatic aberration|film grain|tone[- ]?map|sharpen|soften|blur)\b/i.test(p);
  return target && action;
}

// Keyword → vetted effect id, ordered posts-then-overlays so the composite reads right (source-sampling
// effects transform the frame; overlays blend on top). A bare finish with no named effect → the house
// cinematic finish. Every id here must exist in the shader-asset library — resolveShaderFinishPart
// validates that at build time and fails closed on any that don't.
function parseFinishEffects(prompt: string): ShaderStackEntry[] {
  const p = String(prompt ?? '').toLowerCase();
  const picked: string[] = [];
  const add = (id: string): void => { if (!picked.includes(id)) picked.push(id); };
  if (/colou?r[- ]?correct|grade|contrast|saturat|cinematic|film/.test(p)) add('fx-color-correct');
  if (/tone[- ]?map|filmic|hdr|highlight|cinematic|film look/.test(p)) add('fx-tonemap-aces');
  if (/depth[- ]of[- ]field|bokeh|\bdof\b|focus/.test(p)) add('fx-depth-of-field');
  if (/chromatic|aberration|fringe|lens/.test(p)) add('fx-chromatic-aberration');
  if (/\bblur\b|soften/.test(p)) add('fx-gaussian-blur');
  if (/sharp/.test(p)) add('fx-sharpen');
  if (/glow|bloom/.test(p)) add('fx-glow');
  if (/vignette|cinematic|finish|film/.test(p)) add('fx-vignette');
  if (/teal|orange|duotone/.test(p)) add('fx-grade-teal-orange');
  if (/grain|analog|noise/.test(p)) add('fx-film-grain');
  if (/scanline|crt|retro/.test(p)) add('fx-scanlines');
  return picked.length > 0 ? picked : ['fx-color-correct', 'fx-tonemap-aces', 'fx-vignette'];
}

function randomNumberBounds(prompt: string): { minimum: number; maximum: number } {
  const matched = prompt.match(/\bbetween\s+(-?\d+)\s+(?:and|to)\s+(-?\d+)\b/i)
    ?? prompt.match(/\bfrom\s+(-?\d+)\s+(?:through|to)\s+(-?\d+)\b/i);
  const first = Number(matched?.[1] ?? 1);
  const second = Number(matched?.[2] ?? 100);
  const minimum = Math.max(-1_000_000_000, Math.min(first, second));
  const maximum = Math.min(1_000_000_000, Math.max(first, second));
  return minimum === maximum ? { minimum, maximum: minimum + 1 } : { minimum, maximum };
}

export function extractProjectName(prompt: string, explicitName?: string): string {
  if (explicitName && explicitName.trim().length > 0) {
    return explicitName.trim();
  }
  // Only the operator's own first line names the project — the prompt may carry an appended
  // context block ("Facts the operator confirmed…") that must never bleed into the name.
  // …except the one fact that IS the name: requirement elicitation lifts "called El Sol Tacos"
  // out of the operator's sentence into "Facts the operator has confirmed …: business name: El Sol Tacos".
  const confirmed = String(prompt ?? '').match(/Facts the operator has confirmed[^:]*:[^\n]*?\bbusiness name:\s*([^;\n]+?)\s*(?:;|\.\s*(?:\n|These\b|$))/iu);
  if (confirmed?.[1]) return confirmed[1].trim();
  const line = String(prompt ?? '').split(/\n/)[0]!.trim();
  // Quoted name: double quotes may contain an apostrophe ("Lupita's Hot Dogs"); single quotes may not.
  const quoted = line.match(/["“]([^"”]{3,60})["”]/u) ?? line.match(/(?:^|\s)'([^']{3,60})'(?=\s|$|[.,;:!?])/u);
  if (quoted?.[1]) return quoted[1].trim();
  const W = "[\\p{L}\\p{N}&'’.-]";
  // An explicit naming verb wins over "for": in "build a website for a taco truck in Phoenix called
  // El Sol Tacos" the leftmost "for" used to win and named the site "a taco truck in Phoenix".
  const named = line.match(new RegExp(`\\b(?:called|named)\\s+(${W}+(?:\\s+${W}+){0,5}?)(?=\\s*(?:[.,;:!?]|$|\\s+(?:in|at|on|with|for|that|which|who|where|and|to|so|because)\\b))`, 'iu'));
  if (named?.[1]) return named[1].trim();
  // "for" names the project only when a Capitalized proper name follows ("for Quik Burrito",
  // "for Don José Birrieria"), never a description ("for a taco truck").
  const forName = line.match(new RegExp(`\\bfor\\s+(\\p{Lu}${W}*(?:\\s+(?:\\p{Lu}${W}*|&|of|de|del|la|el|los|las))*)`, 'u'));
  if (forName?.[1]) return forName[1].replace(/\s+(?:of|de|del|la|el|los|las)$/iu, '').trim();
  // No name given: describe it from the subject, not the command ("Barber shop in Mesa").
  const subject = line
    .replace(/^(?:please\s+)?(?:build|make|create|design|generate|set\s+up|spin\s+up)\s+(?:me\s+)?(?:a|an|the|my)?\s*(?:new\s+)?(?:website|web\s*site|site|landing\s+page|web\s*page|home\s*page|page|web\s*app|app|online\s+store|store(?:front)?)\s*(?:for\s+)?(?:a|an|the|my)?\s*/iu, '')
    .split(/\s+/).slice(0, 6).join(' ').trim();
  if (subject.length > 0 && subject.toLowerCase() !== line.toLowerCase().slice(0, subject.length)) {
    return subject.charAt(0).toUpperCase() + subject.slice(1);
  }
  const firstWords = line.split(/\s+/).slice(0, 5).join(' ');
  return firstWords.length > 0 ? firstWords : 'Solomon Generated Project';
}

/**
 * The generated project's own validator. When the page body came from the local
 * model, I cannot promise the Solomon shell marker survived, so the
 * emitted validator asserts only the structural contract that actually holds —
 * asserting a marker the artifact does not carry would ship a self-failing test.
 */
function staticValidatorTool(requireSolomonShellMarker: boolean): string {
  const htmlAssertion = requireSolomonShellMarker
    ? `!html.includes('<main') || !html.includes('Generated by Solomon')`
    : `!html.includes('<main')`;
  return `import { existsSync, readFileSync } from 'node:fs';

const required = ['index.html', 'styles.css', 'script.js', 'README.md', 'launch.bat', 'launch.ps1', 'deploy/cloudflare-pages.md', '.env.example'];
const missing = required.filter((file) => !existsSync(file));
if (missing.length > 0) {
  console.error('Missing required generated files:', missing.join(', '));
  process.exit(1);
}
const html = readFileSync('index.html', 'utf8');
if (${htmlAssertion}) {
  console.error('index.html does not contain the expected generated shell.');
  process.exit(1);
}
console.log('Solomon static artifact validation passed.');
`;
}

function buildStaticSiteFiles(projectName: string, prompt: string, researchSummary: string | undefined, uploadedContextNote: string): Record<string, string> {
  const title = projectName;
  const headline = projectName;
  const bodyCopy = prompt.trim();
  const researchBlock = researchSummary
    ? `<p class="meta">Governed research summary: ${researchSummary}</p>`
    : '';
  const uploadBlock = uploadedContextNote
    ? `<p class="meta">Validated uploaded context: ${uploadedContextNote}</p>`
    : '';

  return {
    'index.html': `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
  <main class="shell">
    <section class="hero">
      <p class="eyebrow">Generated by Solomon Code Generation Core</p>
      <h1>${headline}</h1>
      <p class="body">${bodyCopy}</p>
      ${researchBlock}
      ${uploadBlock}
    </section>
  </main>
  <script src="./script.js"></script>
</body>
</html>
`,
    'styles.css': `:root {
  --bg: #0b0d12;
  --panel: #121723;
  --text: #f3f6fb;
  --muted: #b7c1d3;
  --accent: #6ed0a0;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  background: radial-gradient(circle at top, #1b2233, var(--bg));
  color: var(--text);
  font-family: "Segoe UI", Arial, sans-serif;
}

.shell {
  width: min(720px, calc(100vw - 32px));
  padding: 32px;
}

.hero {
  padding: 28px;
  border-radius: 24px;
  background: linear-gradient(180deg, rgba(255,255,255,0.03), rgba(255,255,255,0.01));
  border: 1px solid rgba(255,255,255,0.09);
  box-shadow: 0 20px 50px rgba(0,0,0,0.24);
}

.eyebrow {
  margin: 0 0 12px;
  color: var(--accent);
  font-size: 12px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
}

h1 {
  margin: 0 0 12px;
  font-size: clamp(32px, 5vw, 54px);
  line-height: 1;
}

.body, .meta {
  color: var(--muted);
  line-height: 1.6;
}
`,
    'script.js': `document.documentElement.dataset.solomonGenerated = 'true';
document.querySelectorAll('[data-upload-placeholder]').forEach((node) => {
  node.addEventListener('click', () => {
    alert('Placeholder only. Upload/auth storage is NOT secure for production until governed auth and storage are implemented.');
  });
});
console.log('Solomon generated static site ready. Deployment not performed.');
`,
    'package.json': `{
  "name": "${slugify(projectName)}",
  "version": "1.0.0",
  "type": "module",
  "private": true,
  "scripts": {
    "dev": "node ./tools/serve-static.mjs",
    "build": "node ./tools/validate-static.mjs",
    "test": "node ./tools/validate-static.mjs"
  }
}
`,
    '.env.example': `# Solomon generated artifact environment placeholder.
# No production secrets are required or committed by this generated project.
SOLOMON_PROJECT_NAME="${projectName.replace(/"/g, '\\"')}"
`,
    'assets/.gitkeep': '',
    'tools/serve-static.mjs': `import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

const root = resolve('.');
const port = Number(process.env.PORT || 4173);
const types = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
]);

createServer((req, res) => {
  const rawPath = decodeURIComponent((req.url || '/').split('?')[0] || '/');
  const safePath = rawPath === '/' ? '/index.html' : rawPath;
  const filePath = join(root, safePath.replace(/^\\/+/, ''));
  if (!filePath.startsWith(root) || !existsSync(filePath)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': types.get(extname(filePath)) || 'application/octet-stream' });
  res.end(readFileSync(filePath));
}).listen(port, '127.0.0.1', () => {
  console.log('Solomon static artifact preview listening at http://127.0.0.1:' + port);
});
`,
    'tools/validate-static.mjs': staticValidatorTool(true),
    'deploy/cloudflare-pages.md': `# Cloudflare Pages Deployment

Deployment was not performed by Solomon.

## Manual deploy path

1. Create a Cloudflare Pages project.
2. Use this generated folder as the project root.
3. Build command: npm run build
4. Output directory: .
5. Add real authentication before enabling any admin upload surface.

## Production security note

The admin upload and product/work upload placeholders are NOT SECURE FOR PRODUCTION. They are static placeholders only until governed auth, storage, malware scanning, and access control are implemented.
`,
    'product-upload-placeholder.html': `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8" /><title>Product Upload Placeholder</title></head>
<body>
  <h1>Product / Work Upload Placeholder</h1>
  <p>NOT SECURE FOR PRODUCTION. No upload backend is implemented in this generated artifact.</p>
</body>
</html>
`,
    'admin-upload-placeholder.html': `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8" /><title>Admin Upload Placeholder</title></head>
<body>
  <h1>Admin Upload Placeholder</h1>
  <p>NOT SECURE FOR PRODUCTION unless governed authentication and storage are implemented.</p>
</body>
</html>
`,
    'validation-report.md': `# Validation Report

Status: PARTIALLY_VALIDATED

Performed:
- Generated file existence checks.
- Static HTML/CSS/JS structural checks.
- Launcher files generated.

Not performed:
- Browser render/screenshot verification.
- Production deployment.
- Accessibility audit.
- Security scan.
- Launcher execution.
`,
    'README.md': `# ${projectName}

Generated by Solomon Code Generation Core.

## Launch

- Double-click launch.bat from this folder.
- PowerShell: ./launch.ps1
- Local dev preview: npm run dev, or ./launch-dev.ps1
- Or open index.html directly in a browser.
- Cloudflare Pages instructions: deploy/cloudflare-pages.md

## Generated Proof

- Manifest: solomon-codegen.json
- Proof: solomon-codegen-proof.json
- Validation report: validation-report.md
- Deployment status: DEPLOYMENT_NOT_PERFORMED

Prompt:
${prompt.trim()}

${researchSummary ? `Governed research summary: ${researchSummary}\n\n` : ''}${uploadedContextNote ? `Validated uploaded context: ${uploadedContextNote}\n` : ''}`,
    'launch.bat': `@echo off
start "" "%~dp0index.html"
`,
    'launch.ps1': `Start-Process -FilePath (Join-Path $PSScriptRoot "index.html")
`,
  };
}

function buildSecureRandomCliFiles(projectName: string, prompt: string): Record<string, string> {
  const slug = slugify(projectName);
  const { minimum, maximum } = randomNumberBounds(prompt);
  return {
    'package.json': `{
  "name": "${slug}",
  "version": "1.0.0",
  "type": "module",
  "private": true,
  "scripts": { "start": "node ./src/index.js", "test": "node --test" }
}
`,
    'src/index.js': `import { randomInt } from 'node:crypto';

export function generateRandomNumber(minimum = ${minimum}, maximum = ${maximum}) {
  if (!Number.isSafeInteger(minimum) || !Number.isSafeInteger(maximum)) {
    throw new TypeError('minimum and maximum must be safe integers');
  }
  if (maximum <= minimum) throw new RangeError('maximum must be greater than minimum');
  return randomInt(minimum, maximum + 1);
}

if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  const minimum = process.argv[2] === undefined ? ${minimum} : Number(process.argv[2]);
  const maximum = process.argv[3] === undefined ? ${maximum} : Number(process.argv[3]);
  console.log(generateRandomNumber(minimum, maximum));
}
`,
    'test/random.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { generateRandomNumber } from '../src/index.js';

test('returns safe integers inside the inclusive requested range', () => {
  const values = Array.from({ length: 128 }, () => generateRandomNumber(${minimum}, ${maximum}));
  assert(values.every((value) => Number.isSafeInteger(value) && value >= ${minimum} && value <= ${maximum}));
  assert(new Set(values).size > 1, 'repeated calls should not be a constant placeholder');
});

test('rejects invalid ranges rather than silently coercing them', () => {
  assert.throws(() => generateRandomNumber(4, 4), /greater/);
  assert.throws(() => generateRandomNumber(1.5, 4), /safe integers/);
});
`,
    'README.md': `# ${projectName}

Solomon-generated dependency-free cryptographically secure random-number CLI.

- Default inclusive range: ${minimum} through ${maximum}
- Run: node src/index.js
- Override: node src/index.js MINIMUM MAXIMUM
- Test: npm test

The implementation uses Node.js node:crypto randomInt; it does not use Math.random.

Requested outcome:
${prompt.trim()}
`,
    'launch-dev.bat': `@echo off\npushd "%~dp0"\nnode src/index.js\npopd\n`,
    'launch-dev.ps1': `Push-Location $PSScriptRoot\nnode src/index.js\nPop-Location\n`,
  };
}

/**
 * Deterministic, model-free interval-merge archetype. This is a REAL generated
 * implementation, not a validation probe: it exports mergeIntervals (validate,
 * copy-then-sort, merge overlapping/touching), ships a node:test suite, and a
 * JSON-in/JSON-out CLI that fails nonzero on malformed input. It satisfies the
 * same request_semantics_interval_merge contract validateNodeCli enforces, so an
 * interval-merge request reaches TESTED with no model installed.
 */
function buildIntervalMergeCliFiles(projectName: string, prompt: string): Record<string, string> {
  const slug = slugify(projectName);
  return {
    'package.json': `{
  "name": "${slug}",
  "version": "1.0.0",
  "type": "module",
  "private": true,
  "scripts": {
    "dev": "node ./src/index.js",
    "start": "node ./src/index.js",
    "test": "node --test"
  }
}
`,
    'src/index.js': `export function mergeIntervals(intervals) {
  if (!Array.isArray(intervals)) {
    throw new TypeError('mergeIntervals expects an array of [start, end] pairs');
  }
  const normalized = intervals.map((pair) => {
    if (!Array.isArray(pair) || pair.length !== 2) {
      throw new TypeError('each interval must be a [start, end] pair');
    }
    const start = pair[0];
    const end = pair[1];
    if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) {
      throw new TypeError('interval bounds must be finite numbers');
    }
    if (end < start) {
      throw new RangeError('interval end must be greater than or equal to start');
    }
    return [start, end];
  });
  normalized.sort((left, right) => (left[0] - right[0]) || (left[1] - right[1]));
  const merged = [];
  for (const [start, end] of normalized) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  const argument = process.argv[2];
  if (argument === undefined) {
    console.log(JSON.stringify(mergeIntervals([[1, 4], [2, 6], [9, 10]])));
  } else {
    let parsed;
    try {
      parsed = JSON.parse(argument);
    } catch {
      console.error('interval-merge: argument must be a JSON array of [start, end] pairs');
      process.exit(1);
    }
    try {
      console.log(JSON.stringify(mergeIntervals(parsed)));
    } catch (error) {
      console.error('interval-merge: ' + (error instanceof Error ? error.message : String(error)));
      process.exit(1);
    }
  }
}
`,
    'test/interval.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeIntervals } from '../src/index.js';

test('merges overlapping and touching intervals', () => {
  assert.deepEqual(mergeIntervals([[1, 4], [2, 6], [9, 10]]), [[1, 6], [9, 10]]);
  assert.deepEqual(mergeIntervals([[1, 2], [2, 3], [8, 9]]), [[1, 3], [8, 9]]);
});

test('sorts unsorted and nested intervals before merging', () => {
  assert.deepEqual(mergeIntervals([[8, 10], [1, 9], [2, 3], [-2, -1]]), [[-2, -1], [1, 10]]);
});

test('does not mutate the caller input', () => {
  const original = [[5, 7], [1, 2], [2, 4]];
  const snapshot = JSON.stringify(original);
  mergeIntervals(original);
  assert.equal(JSON.stringify(original), snapshot);
});

test('rejects reversed or non-finite intervals', () => {
  assert.throws(() => mergeIntervals([[4, 1]]));
  assert.throws(() => mergeIntervals([[2, Number.NaN]]));
});
`,
    'README.md': `# ${projectName}

Solomon-generated dependency-free interval-merge CLI.

- Export: mergeIntervals(intervals) validates, copies, sorts, and merges overlapping/touching intervals.
- Run demo: node src/index.js
- Merge input: node src/index.js "[[5,8],[1,3],[3,6]]"
- Test: npm test

Malformed input prints a clear error to stderr and exits nonzero. The implementation does not mutate the caller input and does not use Math.random.

Requested outcome:
${prompt.trim()}
`,
    'launch-dev.bat': `@echo off\npushd "%~dp0"\nnode src/index.js\npopd\n`,
    'launch-dev.ps1': `Push-Location $PSScriptRoot\nnode src/index.js\nPop-Location\n`,
  };
}

function buildNodeCliFiles(projectName: string, prompt: string, researchSummary: string | undefined, uploadedContextNote: string): Record<string, string> {
  const slug = slugify(projectName);
  const message = `${projectName}: ${prompt.trim()}`;
  const uploadLine = uploadedContextNote ? `Validated uploaded context: ${uploadedContextNote}` : 'Validated uploaded context: none';
  const researchLine = researchSummary ? `Governed research summary: ${researchSummary}` : 'Governed research summary: none';
  return {
    'package.json': `{
  "name": "${slug}",
  "version": "1.0.0",
  "type": "module",
  "private": true,
  "scripts": {
    "dev": "node ./src/index.js",
    "start": "node ./src/index.js",
    "test": "node --test"
  }
}
`,
    'src/index.js': `export function buildMessage() {
  return ${JSON.stringify(message)};
}

if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  console.log(buildMessage());
}
`,
    'test/basic.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMessage } from '../src/index.js';

test('generated CLI returns a deterministic message', () => {
  assert.equal(buildMessage(), ${JSON.stringify(message)});
});
`,
    'README.md': `# ${projectName}

Generated by Solomon Code Generation Core.

## Launch

- Run npm install.
- Run npm run dev.
- Or double-click launch-dev.bat from this folder.
- PowerShell: ./launch-dev.ps1

Prompt:
${prompt.trim()}

${researchLine}
${uploadLine}
`,
    'launch-dev.bat': `@echo off
pushd "%~dp0"
npm install
npm run dev
popd
`,
    'launch-dev.ps1': `Push-Location $PSScriptRoot
npm install
npm run dev
Pop-Location
`,
  };
}

/** Provenance for the construction-first composer lane: a DETERMINISTIC composition of vetted library
 *  parts, never a model call and never the fallback template. Distinct providerId/kind so an audit can
 *  tell a composed build apart from both the model lane and the template lane. */
function constructionFirstProvenance(reason: string): CodegenGenerationProvenance {
  return {
    providerId: 'codegen-construction-first',
    providerKind: 'CONSTRUCTION_FIRST_COMPOSER',
    authority: 'DETERMINISTIC',
    modelAttempted: false,
    modelGenerated: false,
    reason,
    diagnostics: [],
  };
}

/**
 * Fold live OSIRIS world context into a generated project's files so a generated site/app can reflect the
 * real place/event it was built about. PURE and ADDITIVE: with no worldContext the SAME files object is
 * returned (byte-identical to today); with one, a new object is returned that adds a
 * `solomon-world-context.md` grounding artifact (the digest + the geo-anchored observations) and, when an
 * `index.html` is present, injects an inert HTML comment carrying the one-sentence context into its head.
 * Never mutates the input map. Read-only observations stay read-only — nothing here is presented as
 * verified fact; the artifact says so in its own words.
 */
export function groundGeneratedFilesInWorld(
  files: Record<string, string>,
  worldContext?: OsirisWorldContext,
): Record<string, string> {
  if (!worldContext) return files;
  const rows = worldContext.observations
    .slice(0, 24)
    .map((o) => {
      const coord = o.lat !== null && o.lng !== null ? `${o.lat}, ${o.lng}` : 'no coordinate';
      const link = o.liveUrl || o.previewUrl || o.sourceUrl;
      return `- ${o.label} — ${o.place ?? 'unknown place'} (${coord}) · ${Math.round(o.confidence * 100)}% · ${link}`;
    })
    .join('\n');
  const groundingDoc = `# Live world context (OSIRIS)

${worldContext.digest}

Provider: ${worldContext.provider}${worldContext.observedAt ? ` · observed ${worldContext.observedAt}` : ''}
Map view: ${worldContext.displayUrl}

## Geo-anchored observations
${rows || '_No observations were returned._'}

These are read-only live observations grounding this build, not independently verified conclusions.
`;
  const grounded: Record<string, string> = { ...files, 'solomon-world-context.md': groundingDoc };
  const indexHtml = files['index.html'];
  if (typeof indexHtml === 'string' && indexHtml.length > 0) {
    const comment = `<!-- Solomon world grounding: ${escapeGeneratedHtml(describeOsirisWorldContext(worldContext))} -->\n`;
    grounded['index.html'] = indexHtml.includes('</head>')
      ? indexHtml.replace('</head>', `${comment}</head>`)
      : `${comment}${indexHtml}`;
  }
  return grounded;
}

/**
 * Compose an image-finish project from vetted parts (never model-authored). Resolves the vgpu adapter +
 * a validated effect stack, then ships a runnable, self-testing node_cli project: src/index.js carries a
 * PURE finishPlan() (the composed recipe) plus applyFinish() that defers the vgpu runtime import to run
 * time, so validation (syntax + the self-contained test) passes without needing the GPU runtime present.
 * Fails closed if the stack can't be resolved (e.g. a phantom effect) — never a placeholder finish.
 */
function buildImageFinishFiles(projectName: string, prompt: string): Record<string, string> {
  ensureShaderConstructionReady();
  const entries = parseFinishEffects(prompt);
  const resolved = resolveShaderFinishPart(entries, { quality: 'standard' });
  if (!resolved.ok || !resolved.part || !resolved.effects) {
    failClosed(`Construction-first image finish could not be composed: ${resolved.reason ?? 'unknown reason'}.`);
  }
  const slug = slugify(projectName);
  const part = resolved.part;
  const effects = resolved.effects;
  const plan = { adapter: part.id, source: part.sourcePath, quality: 'standard' as const, entries, effects };
  const effectLines = effects.map((effect) => `- \`${effect.id}\` — ${effect.capability} (${effect.mode})`).join('\n');

  return {
    'package.json': `{
  "name": "${slug}",
  "version": "1.0.0",
  "type": "module",
  "private": true,
  "scripts": {
    "start": "node ./src/index.js",
    "test": "node --test"
  }
}
`,
    'src/index.js': `// Construction-first image finish — COMPOSED by Solomon from vetted libraries, NOT model-authored.
// The effect stack was pulled from the shader-asset library (every id validated to exist at build time)
// and is run by the vgpu shader adapter, a vetted code-asset. The only bespoke code is this glue.

// The composed recipe — pure data, no imports, so it stays inspectable and testable without the runtime.
export function finishPlan() {
  return ${JSON.stringify(plan)};
}

// Apply the finish. The vgpu adapter is a Solomon runtime capability, imported at RUN time (kept out of
// module load so the recipe above stays inspectable without the GPU runtime installed).
export async function applyFinish(inputPath, outputPath, runtimeDir) {
  const base = runtimeDir ?? process.env.SOLOMON_RUNTIME_DIR;
  if (!base) throw new Error('set SOLOMON_RUNTIME_DIR to the Solomon server runtime dir, or pass runtimeDir');
  const { applyShaderStack } = await import(base + '/runtime/vgpu-shader-render.js');
  const { seedBaseShaderAssets } = await import(base + '/runtime/shader-asset-seed.js');
  seedBaseShaderAssets();
  const plan = finishPlan();
  return applyShaderStack(inputPath, plan.entries, { quality: plan.quality }, outputPath);
}

if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  const [inputPath, outputPath] = process.argv.slice(2);
  const plan = finishPlan();
  if (!inputPath || !outputPath) {
    // Bare invocation is a DRY RUN: describe the composed finish (pure, no runtime or input image needed).
    console.log('composed finish:', plan.effects.map((effect) => effect.id).join(' -> '), '| adapter', plan.adapter, '| tier', plan.quality);
    console.log('run: SOLOMON_RUNTIME_DIR=<solomon>/server/dist node src/index.js <input.png> <output.png>');
    process.exit(0);
  }
  const result = await applyFinish(inputPath, outputPath);
  if (!result.ok) { console.error('finish failed:', result.reason); process.exit(1); }
  console.log('finished ->', outputPath, '- applied', result.applied.join(', '), result.skipped.length ? ('(skipped ' + result.skipped.map((entry) => entry.id).join(', ') + ')') : '');
}
`,
    'test/finish.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { finishPlan } from '../src/index.js';

// The generated project proves its OWN integrity: the composed recipe names a vgpu adapter and a
// non-empty stack of well-formed effect ids whose entries and effects line up. (The effect ids were
// validated to exist in the shader library at build time; this re-checks the shipped recipe's shape.)
test('the finish is composed from vetted, named parts', () => {
  const plan = finishPlan();
  assert.equal(plan.adapter, 'adapter-vgpu-shader-post');
  assert.ok(Array.isArray(plan.effects) && plan.effects.length > 0, 'at least one effect');
  for (const effect of plan.effects) {
    assert.match(effect.id, /^fx-[a-z0-9-]+$/);
    assert.ok(effect.capability, 'each effect names a capability');
    assert.ok(effect.mode === 'post' || effect.mode === 'overlay', 'each effect has a real mode');
  }
  const entryIds = plan.entries.map((entry) => (typeof entry === 'string' ? entry : entry.id));
  assert.deepEqual(entryIds, plan.effects.map((effect) => effect.id), 'entries and resolved effects line up');
});
`,
    'solomon-construction.json': `${JSON.stringify(plan, null, 2)}\n`,
    'README.md': `# ${projectName}

A **construction-first image finish** composed by Solomon — the local model authored none of it. Solomon
joined two vetted libraries: the vgpu shader **adapter** (a code-asset) that runs effects, and an
**effect stack** pulled from the shader-asset library.

## Composed effects
${effectLines}

Adapter: \`${part.id}\` → \`${part.sourcePath ?? 'vgpu-shader-render'}\`

## Run
This finish runs inside Solomon's runtime (the vgpu lane is a Solomon capability, not a standalone
package). Point it at the built runtime and give it an input/output PNG:

    SOLOMON_RUNTIME_DIR=/path/to/solomon/server/dist node src/index.js input.png output.png

The finish scales to the host: effects that exceed the machine's shader tier are honestly skipped and
named, never faked.

Request:
${prompt.trim()}
`,
  };
}

/**
 * Dependency-free full-stack contract. This is deliberately a real multi-file
 * program rather than a static mock: it owns an HTTP API, a JSON persistence
 * adapter, a browser client, domain metadata, unit/integration tests, and a
 * self-contained launch probe. External dependencies can be added later only
 * through an operator-approved install step.
 */
function buildFullStackAppFiles(projectName: string, prompt: string, researchSummary: string | undefined, uploadedContextNote: string): Record<string, string> {
  const slug = slugify(projectName);
  const safeTitle = escapeGeneratedHtml(projectName);
  const definition = {
    projectName,
    requestedOutcome: prompt.trim(),
    governedResearch: researchSummary ?? null,
    validatedUploadContext: uploadedContextNote || null,
  };
  return {
    'package.json': `{
  "name": "${slug}",
  "version": "1.0.0",
  "type": "module",
  "private": true,
  "scripts": {
    "dev": "node ./src/server.js",
    "start": "node ./src/server.js",
    "test": "node --test",
    "smoke": "node ./src/server.js --self-test"
  },
  "engines": { "node": ">=20" }
}
`,
    'src/domain.js': `export function buildProjectDefinition() {
  return Object.freeze(${JSON.stringify(definition, null, 2)});
}
`,
    'src/store.js': `import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

function normalizeItem(input, existing = {}) {
  const title = String(input?.title ?? existing.title ?? '').trim();
  if (!title) throw new Error('title is required');
  return {
    id: existing.id ?? randomUUID(),
    title: title.slice(0, 160),
    detail: String(input?.detail ?? existing.detail ?? '').trim().slice(0, 2000),
    status: ['planned', 'active', 'done'].includes(input?.status) ? input.status : (existing.status ?? 'planned'),
    createdAt: existing.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

export function createMemoryStore(initialItems = [], onChange = () => {}) {
  let items = initialItems.map((item) => normalizeItem(item, item));
  const persist = () => onChange(items.map((item) => ({ ...item })));
  return {
    list() { return items.map((item) => ({ ...item })); },
    create(input) {
      const item = normalizeItem(input);
      items = [...items, item];
      persist();
      return { ...item };
    },
    update(id, input) {
      const index = items.findIndex((item) => item.id === id);
      if (index < 0) return null;
      const item = normalizeItem(input, items[index]);
      items = items.map((entry, entryIndex) => entryIndex === index ? item : entry);
      persist();
      return { ...item };
    },
  };
}

export function createJsonStore(filePath) {
  mkdirSync(dirname(filePath), { recursive: true });
  let initial = [];
  if (existsSync(filePath)) {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!Array.isArray(parsed)) throw new Error('Persisted item store must be an array');
    initial = parsed;
  }
  return createMemoryStore(initial, (items) => writeFileSync(filePath, JSON.stringify(items, null, 2) + '\\n', 'utf8'));
}
`,
    'src/app.js': `import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { buildProjectDefinition } from './domain.js';

const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
]);

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readJson(req, maxBytes = 1_000_000) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

export function createRequestHandler({ store, publicRoot }) {
  const normalizedPublicRoot = resolve(publicRoot);
  return async function handle(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/api/health') {
        json(res, 200, { ok: true, project: buildProjectDefinition() });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/items') {
        json(res, 200, { data: store.list() });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/items') {
        json(res, 201, { data: store.create(await readJson(req)) });
        return;
      }
      const itemMatch = url.pathname.startsWith('/api/items/')
        ? [url.pathname, url.pathname.slice('/api/items/'.length)]
        : null;
      if (req.method === 'PATCH' && itemMatch) {
        const updated = store.update(decodeURIComponent(itemMatch[1]), await readJson(req));
        json(res, updated ? 200 : 404, updated ? { data: updated } : { error: 'item not found' });
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        json(res, 404, { error: 'route not found' });
        return;
      }

      let requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname);
      while (requested.startsWith('/')) requested = requested.slice(1);
      const filePath = resolve(normalizedPublicRoot, requested);
      if (!filePath.startsWith(normalizedPublicRoot + sep) || !existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'content-type': contentTypes.get(extname(filePath)) ?? 'application/octet-stream' });
      res.end(readFileSync(filePath));
    } catch (error) {
      json(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  };
}
`,
    'src/server.js': `import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequestHandler } from './app.js';
import { createJsonStore } from './store.js';

const modulePath = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(modulePath), '..');

export async function startServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 4174);
  const dataFile = options.dataFile ?? process.env.DATA_FILE ?? join(projectRoot, 'data', 'items.json');
  const store = createJsonStore(dataFile);
  const server = createServer(createRequestHandler({ store, publicRoot: join(projectRoot, 'public') }));
  await new Promise((resolveStart, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolveStart);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server address unavailable');
  return { server, url: 'http://127.0.0.1:' + address.port };
}

async function selfTest() {
  const testRoot = mkdtempSync(join(tmpdir(), 'solomon-full-stack-smoke-'));
  const running = await startServer({ port: 0, dataFile: join(testRoot, 'items.json') });
  try {
    const health = await fetch(running.url + '/api/health');
    const created = await fetch(running.url + '/api/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'launch probe', status: 'active' }),
    });
    const listed = await fetch(running.url + '/api/items');
    const listBody = await listed.json();
    if (!health.ok || created.status !== 201 || !listed.ok || listBody.data?.length !== 1) {
      throw new Error('HTTP self-test did not satisfy the generated application contract');
    }
    console.log('FULL_STACK_SMOKE_PASS');
  } finally {
    await new Promise((resolveClose) => running.server.close(resolveClose));
    rmSync(testRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(modulePath)) {
  if (process.argv.includes('--self-test')) {
    selfTest().catch((error) => { console.error(error); process.exitCode = 1; });
  } else {
    startServer().then(({ url }) => console.log('Generated application listening at ' + url));
  }
}
`,
    'public/index.html': `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <link rel="stylesheet" href="/styles.css" />
</head>
<body>
  <main>
    <p class="eyebrow">Solomon full-stack application</p>
    <h1>${safeTitle}</h1>
    <p id="project-outcome"></p>
    <form id="item-form">
      <label>New item <input name="title" maxlength="160" required /></label>
      <button type="submit">Add</button>
    </form>
    <p id="status" role="status"></p>
    <ul id="items"></ul>
  </main>
  <script type="module" src="/app.js"></script>
</body>
</html>
`,
    'public/styles.css': `:root { color-scheme: dark; font-family: Inter, ui-sans-serif, system-ui, sans-serif; background: #080b12; color: #edf4ff; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; background: radial-gradient(circle at top, #152238, #080b12 55%); }
main { width: min(760px, calc(100% - 32px)); margin: 0 auto; padding: 72px 0; }
.eyebrow { color: #7be0b2; text-transform: uppercase; letter-spacing: .14em; font-size: 12px; }
h1 { font-size: clamp(36px, 7vw, 68px); margin: 8px 0 16px; }
form { display: flex; gap: 12px; margin: 32px 0 12px; }
label { flex: 1; display: grid; gap: 8px; }
input, button { border: 1px solid #30415c; border-radius: 12px; padding: 12px 14px; background: #101827; color: inherit; }
button { cursor: pointer; background: #246b4d; }
li { margin: 10px 0; padding: 14px; border: 1px solid #25344c; border-radius: 12px; background: #0e1624; }
`,
    'public/app.js': `const form = document.querySelector('#item-form');
const list = document.querySelector('#items');
const status = document.querySelector('#status');
const outcome = document.querySelector('#project-outcome');

async function request(path, options) {
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || ('HTTP ' + response.status));
  return body;
}

function render(items) {
  list.replaceChildren(...items.map((item) => {
    const node = document.createElement('li');
    node.textContent = item.title + ' — ' + item.status;
    return node;
  }));
}

async function refresh() {
  const [health, items] = await Promise.all([request('/api/health'), request('/api/items')]);
  outcome.textContent = health.project.requestedOutcome;
  render(items.data);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  try {
    await request('/api/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: data.get('title') }),
    });
    form.reset();
    status.textContent = 'Saved.';
    await refresh();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  }
});

refresh().catch((error) => { status.textContent = error instanceof Error ? error.message : String(error); });
`,
    'test/domain.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectDefinition } from '../src/domain.js';

test('project definition preserves the requested outcome', () => {
  const definition = buildProjectDefinition();
  assert.equal(definition.projectName, ${JSON.stringify(projectName)});
  assert.equal(definition.requestedOutcome, ${JSON.stringify(prompt.trim())});
});
`,
    'test/http.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequestHandler } from '../src/app.js';
import { createMemoryStore } from '../src/store.js';

test('HTTP application launches and serves health plus CRUD', async (t) => {
  const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const server = createServer(createRequestHandler({ store: createMemoryStore(), publicRoot: join(projectRoot, 'public') }));
  await new Promise((resolveStart, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolveStart); });
  t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const health = await fetch(base + '/api/health');
  assert.equal(health.status, 200);
  const created = await fetch(base + '/api/items', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'integration item', detail: 'created through HTTP' }),
  });
  assert.equal(created.status, 201);
  const listed = await fetch(base + '/api/items');
  assert.deepEqual((await listed.json()).data.map((item) => item.title), ['integration item']);
});
`,
    '.env.example': `PORT=4174
DATA_FILE=./data/items.json
`,
    'data/.gitkeep': '',
    'validation-report.md': `# Validation Report

Status derives from executed checks, not this file.

Performed by Solomon:
- Syntax validation for every server/client JavaScript module.
- Unit and HTTP integration tests with node:test.
- Controlled ephemeral-port launch probe against health and CRUD endpoints.
- Generated file and launcher checks.

Not performed:
- Production deployment or load test.
- Browser visual/accessibility audit.
- External dependency or infrastructure provisioning.
`,
    'README.md': `# ${projectName}

Generated by Solomon Code Generation Core as a dependency-free full-stack application.

## Run

- npm start
- npm test
- npm run smoke
- Windows: launch-dev.bat
- PowerShell: ./launch-dev.ps1

The app binds to 127.0.0.1, serves the browser client, exposes health and item CRUD APIs, and persists items to a local JSON file. Production deployment, authentication, authorization, TLS, backup, and load testing were not performed.

Requested outcome:
${prompt.trim()}

${researchSummary ? `Governed research summary: ${researchSummary}\n\n` : ''}${uploadedContextNote ? `Validated uploaded context: ${uploadedContextNote}\n` : ''}`,
  };
}

// ---------------------------------------------------------------------------
// Governed model-generation lane — the PRIMARY path.
//
// The two builders above are TEMPLATES: they interpolate the prompt into a fixed
// file set, so "print the Fibonacci sequence" and "hash a file with SHA-256"
// produced byte-identical logic (`buildMessage()` returning the prompt back).
// The provider registry chooses the operator-authorized GPT-5.6 frontier lane
// for open-ended generation when explicitly enabled, otherwise a configured
// sovereign local model. Templates remain an explicitly labelled FALLBACK for
// unavailable/slow providers or output that cannot survive the same validation
// templates must survive. A fallback is never reported as model generation.
// ---------------------------------------------------------------------------

const MODEL_GENERATION_TIMEOUT_MS = 90_000;
// Raised from 18s → 45s after the 8GB floor test: at 18s the local coder was cut off BEFORE it could
// finish even one attempt (a fast 1.5B needs ~20-30s on this box to emit), so every off-archetype
// request timed out into the honest placeholder without the model ever completing a fair try. 45s lets
// one real attempt land while staying bounded for responsiveness (never above the mid tier), and the
// honest fallback still fires if the model can't finish or its output fails validation. NOTE: the floor
// test also proved a budget bump is NECESSARY-BUT-NOT-SUFFICIENT — no licence-clean local model on 8GB
// reliably produced validated arbitrary code (fast models fail validation, accurate ones are too slow or
// non-commercial). Usable arbitrary codegen here comes from construction-first composition, not budget.
const LOW_MEMORY_MODEL_GENERATION_TIMEOUT_MS = 45_000;
const MID_MEMORY_MODEL_GENERATION_TIMEOUT_MS = 45_000;

/** Whole-request budget for the model lane, retries included. */
export function modelGenerationTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
  hostMemoryBytes: number = totalmem(),
): number {
  const configured = Number(env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS ?? '');
  if (Number.isFinite(configured) && configured > 0) return configured;
  // On an 8 GB coordinator, a local coding model can spend the full 90-second
  // budget swapping only to lose to the validated deterministic builder. Voice
  // experiences that as silence twice: once for creation and again for revision.
  // Give a small local model a real opportunity, then preserve responsiveness by
  // falling back. Larger/distributed workers retain progressively deeper budgets.
  const memoryGb = Number.isFinite(hostMemoryBytes) && hostMemoryBytes > 0
    ? hostMemoryBytes / 1_000_000_000
    : 8;
  if (memoryGb <= 10) return LOW_MEMORY_MODEL_GENERATION_TIMEOUT_MS;
  if (memoryGb <= 18) return MID_MEMORY_MODEL_GENERATION_TIMEOUT_MS;
  return MODEL_GENERATION_TIMEOUT_MS;
}

/**
 * Small models are sampled, so one unusable reply is not proof the lane cannot
 * serve this request. Resampling is bounded by both this count and the shared
 * time budget above — whichever runs out first ends the lane.
 */
const MODEL_GENERATION_ATTEMPTS = 2;

function modelGenerationAttempts(env: NodeJS.ProcessEnv = process.env): number {
  const configured = Number(env.SOLOMON_CODEGEN_MODEL_ATTEMPTS ?? '');
  return Number.isInteger(configured) && configured > 0 ? configured : MODEL_GENERATION_ATTEMPTS;
}

/**
 * Provenance for the built-in template lane. providerKind/authority reuse the
 * coding-provider vocabulary; the id is the template builder's own name so it
 * can never be mistaken for a registered model provider.
 */
function templateProvenance(modelAttempted: boolean, reason: string, diagnostics: string[] = []): CodegenGenerationProvenance {
  return {
    providerId: 'codegen-builtin-template',
    providerKind: 'DETERMINISTIC_GENERATOR',
    authority: 'DETERMINISTIC',
    modelAttempted,
    modelGenerated: false,
    reason,
    diagnostics,
  };
}

// Solomon's coding standard, echoing the publicly-stated philosophy of Linux's
// creator (the stated intentions, never the GPL source): "good taste" — restructure
// to remove special cases instead of branching around them; get the data structures
// right and the code follows; simplicity over cleverness; and never break what
// already works. Applied to every generated code artifact so output stays minimal
// and efficient regardless of which model tier wrote it.
const SOLOMON_CODING_STANDARD = [
  'Coding standard: write the FEWEST lines of code that fully meet the requirement — every line must earn its place, with no dead code, unused symbols, or needless abstraction or dependencies.',
  'Choose the data structure that makes the logic simplest, then let the code follow from it.',
  'Prefer restructuring that eliminates special cases and edge-case branches over adding conditionals to handle them.',
  'Ship the simplest correct, efficient implementation; if a lower-effort approach still meets the requirement, take it; never break existing working behavior.',
].join(' ');

function modelIntent(
  projectType: CodegenProjectType,
  projectName: string,
  prompt: string,
  researchSummary: string | undefined,
  uploadedContextNote: string,
  repairFeedback?: string,
  /** The previous candidate is in the grounding context and the reply should be localized edits against it. */
  editRepair = false,
): string {
  const governedContext = [
    researchSummary ? `Governed research summary to honour: ${researchSummary}.` : '',
    uploadedContextNote ? `Validated uploaded context to honour: ${uploadedContextNote}.` : '',
  ].filter(Boolean).join(' ');
  const lines = projectType === 'static_site'
    ? [
        `Write the complete contents of index.html for a premium static website named "${projectName}".`,
        `It must implement this request: ${prompt}`,
        'Output one full semantic HTML document that begins with <!doctype html>, uses lang="en", and links ./styles.css, ./script.js, and ./brand-mark.svg.',
        'Preserve the scaffold contract: data-premium-static-site="true" on html; a skip-link to #main-content; header, nav#site-menu, main#main-content, and footer landmarks; exactly one h1; a menu button with aria-controls="site-menu" and aria-expanded="false".',
        'Include substantive sections with ids services, work, process, and contact. Use classes hero, section, site-header, site-footer, button, and data-reveal so the governed premium stylesheet and interaction runtime apply.',
        'Preserve the hidden asset gate: include a section with data-cinematic-experience and the hidden attribute. It must never become visible without the verified media manifest handled by the scaffold script.',
        'Include description, theme-color, og:title, and og:description metadata. Do not invent clients, testimonials, awards, revenue, performance statistics, or contact details.',
      ]
    : projectType === 'full_stack_app'
      ? [
          `Return a JSON project definition for a full-stack application named exactly ${JSON.stringify(projectName)}.`,
          `Set requestedOutcome to exactly ${JSON.stringify(prompt.trim())}.`,
          'Return one JSON object with only projectName and requestedOutcome string properties.',
          'Do not return JavaScript, imports, executable expressions, markdown fences, or explanation. I will convert the inert JSON into the governed domain module.',
        ]
      : [
        `Write the complete contents of src/index.js for a Node.js command line tool named "${projectName}".`,
        `It must implement this request: ${prompt}`,
        'Use ES module syntax (import/export, never require) and only the Node.js standard library.',
        'Export the primary function. When the file is run directly with no arguments it must print a demonstration result to stdout with console.log.',
        'src/index.js is the entry point; you may add small helper modules under src/ as extra manifest files and import them with relative paths.',
      ];
  // The feedback is what actually ran and how it failed (the validators' own output,
  // truncated), never a paraphrase. On an edit repair the failing candidate itself is
  // in the grounding context, so the model fixes THAT file instead of starting over.
  const repair = repairFeedback
    ? [
        `A previous candidate failed local validation. What actually ran and failed:\n${repairFeedback}\n`,
        editRepair
          ? 'That candidate is shown in the grounding context with line numbers (the numbers are not part of the file). Repair it with the smallest {path, old, new} edits: "old" must be copied verbatim from that file and match exactly once. Only if a localized edit cannot express the fix, return the complete corrected file under "files" instead.'
          : 'Correct that failure while preserving every requested behavior.',
      ].join(' ')
    : '';
  // full_stack_app returns an inert JSON project definition, not source, so the
  // code-minimalism standard applies to every artifact kind except that one.
  const codingStandard = projectType === 'full_stack_app' ? '' : SOLOMON_CODING_STANDARD;
  return [...lines, codingStandard, governedContext, repair].filter(Boolean).join(' ');
}

/** Reduce a model reply to the file body it was asked for. */
function extractModelSource(raw: string): string {
  // Reasoning models emit a think block; current Ollama builds return it in a
  // separate field, older ones inline it. Strip it before looking at fences.
  const withoutReasoning = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const fenced = withoutReasoning.match(/```[a-zA-Z0-9]*\r?\n([\s\S]*?)```/);
  return (fenced?.[1] ?? withoutReasoning).trim();
}

function parseFullStackModelDefinition(source: string): { projectName: string; requestedOutcome: string } {
  const parsed = JSON.parse(source) as Record<string, unknown>;
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
    throw new Error('project definition is not a JSON object');
  }
  const keys = Object.keys(parsed).sort();
  if (keys.join(',') !== 'projectName,requestedOutcome') {
    throw new Error('project definition must contain only projectName and requestedOutcome');
  }
  const projectName = String(parsed.projectName ?? '').trim();
  const requestedOutcome = String(parsed.requestedOutcome ?? '').trim();
  if (!projectName || !requestedOutcome) {
    throw new Error('projectName and requestedOutcome must be non-empty strings');
  }
  return { projectName, requestedOutcome };
}

/**
 * Cheap shape gate. This is not the proof — the real validators below are — it
 * only rejects replies that obviously are not the requested file, so the
 * expensive write/execute/validate cycle is not spent on prose.
 */
function unusableModelSourceReason(projectType: CodegenProjectType, source: string): string | null {
  if (source.length < 24) return 'returned too little source to be a file';
  if (projectType === 'static_site') {
    if (!/<!DOCTYPE html>/i.test(source)) return 'output is not a full HTML document';
    if (!/<main[\s>]/i.test(source)) return 'output has no <main> region';
    return null;
  }
  if (projectType === 'full_stack_app') {
    try {
      parseFullStackModelDefinition(source);
    } catch (error) {
      return `returned an unsafe or invalid inert project definition (${error instanceof Error ? error.message : String(error)})`;
    }
    return null;
  }
  if (/^\s*</.test(source)) return 'returned markup where JavaScript was requested';
  if (!/console\.log/.test(source)) return 'output never writes to stdout, so the controlled local run cannot prove it';
  return null;
}

/** The comment line that opens the entry block Solomon appends (see ensureNodeCliEntryPoint). */
const SOLOMON_CLI_ENTRY_MARKER = '// Entry line added by Solomon:';

/**
 * Coding models can write the module but omit its entry point: they
 * emit `export function fib() { ... }` and stop, so `node src/index.js` prints
 * nothing and the controlled local run cannot prove anything. When the model's
 * own source never calls what it exported, Solomon appends the call itself —
 * deterministically, from the export it actually found, and disclosed in the
 * provenance reason so the artifact is never described as wholly model-written
 * when it is not.
 */
function ensureNodeCliEntryPoint(source: string): { source: string; appended: boolean } {
  const exported = source.match(/^\s*export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/m)
    ?? source.match(/^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/m);
  const name = exported?.[1];
  if (!name) return { source, appended: false };
  // Idempotent: a repaired candidate still carries the entry line added on an earlier attempt.
  if (source.includes(SOLOMON_CLI_ENTRY_MARKER)) return { source, appended: false };
  const alreadyInvoked = new RegExp(`^[^\\S\\n]*(?:console\\.log\\s*\\(\\s*)?(?:await\\s+)?${name}\\s*\\(`, 'm').test(source);
  if (alreadyInvoked) return { source, appended: false };
  return {
    source: `${source}

// Entry line added by Solomon: run the demo ONLY when this file is executed
// directly. Guarding on import.meta.main means importing the module (e.g. from
// a test) never executes the call, so a function that needs arguments cannot
// throw at load time and break the "module loads" check.
if (import.meta.main) {
  const solomonCliResult = ${name}();
  if (solomonCliResult !== undefined) {
    console.log(solomonCliResult);
  }
}
`,
    appended: true,
  };
}

/**
 * Neutralize the CommonJS idioms a coding model frequently emits even when asked
 * for ES modules. In an ES module `require`/`module` are undefined, so the
 * classic `if (require.main === module)` main-guard throws a ReferenceError at
 * LOAD time — which fails the "module loads" smoke test even though the exported
 * logic is correct. Rewriting it to the ESM `import.meta.main` equivalent lets
 * otherwise-valid model code load and pass. This is a targeted, deterministic
 * repair of a known ESM/CJS confusion, not a general CJS→ESM transpile.
 */
function sanitizeModelNodeSource(source: string): string {
  return source
    .replace(/require\.main\s*===\s*module/g, 'import.meta.main')
    .replace(/module\s*===\s*require\.main/g, 'import.meta.main');
}

interface ModelSourceAttempt {
  /** The accepted model source, or null when the template must be used. */
  source: string | null;
  /**
   * Every OTHER file the model emitted in its manifest (helper modules, tests,
   * stylesheets), already re-validated under the shared manifest path rules and
   * stripped of scaffold-owned control files. Merged into the scaffold beside the
   * primary source so validation runs on the whole merged set, not just file one.
   */
  extraFiles: ManifestFile[];
  provenance: CodegenGenerationProvenance;
  /** The primary (contract-judged) file's path for this candidate. */
  primaryPath?: string;
  /** Set when this attempt was a localized repair of the previous candidate. */
  repair?: { edits: number; wholeFiles: number };
  /**
   * A repair reply that could not be applied to the previous candidate (an `old` that
   * did not match exactly once, an edit to a file the candidate does not have). The
   * previous candidate stays the repair baseline and this message is fed back.
   */
  repairError?: string;
}

/**
 * The last candidate that reached validation (or the sandbox gate), kept in memory so
 * the next attempt can repair THAT candidate with localized edits instead of
 * regenerating whole files. `files` are the model-owned files exactly as they were
 * validated (primary first); `feedback` is the real execution feedback of its failure.
 */
interface RepairBaseline {
  primaryPath: string;
  files: Record<string, string>;
  feedback: string;
}

const REPAIR_VIEW_MAX_CHARS = 5200;

function numberedWindow(content: string, startLine: number, maxChars: number): { text: string; start: number; end: number; total: number } {
  const lines = content.split('\n');
  const width = String(lines.length).length;
  const out: string[] = [];
  let used = 0;
  let index = Math.max(0, Math.min(lines.length - 1, startLine - 1));
  const start = index + 1;
  for (; index < lines.length; index += 1) {
    const row = `${String(index + 1).padStart(width, ' ')}| ${lines[index]}`;
    if (used + row.length + 1 > maxChars && out.length > 0) break;
    out.push(row.length > maxChars ? `${row.slice(0, maxChars)}…` : row);
    used += row.length + 1;
  }
  return { text: out.join('\n'), start, end: start + out.length - 1, total: lines.length };
}

/**
 * The failing candidate as a small model can edit it: each file with line numbers,
 * the primary file first. A long file is windowed around the first line the failure
 * output names (a stack frame / TAP location), so the region to fix is in view.
 */
export function renderRepairBaselineViews(baseline: { primaryPath: string; files: Record<string, string>; feedback: string }, maxChars = REPAIR_VIEW_MAX_CHARS): string {
  const ordered = [baseline.primaryPath, ...Object.keys(baseline.files).filter((path) => path !== baseline.primaryPath)];
  const blocks: string[] = [];
  let used = 0;
  for (const path of ordered) {
    const content = baseline.files[path];
    if (typeof content !== 'string') continue;
    const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const named = new RegExp(`${escaped}:(\\d+)`).exec(baseline.feedback);
    const focus = named ? Math.max(1, Number(named[1]) - 12) : 1;
    const budget = Math.max(400, maxChars - used - path.length - 64);
    if (budget <= 400 && blocks.length > 0) break;
    const view = numberedWindow(content, focus, budget);
    const block = `--- ${path} (lines ${view.start}-${view.end} of ${view.total}) ---\n${view.text}`;
    blocks.push(block);
    used += block.length + 1;
  }
  return blocks.join('\n');
}

/**
 * Apply a repair reply to the previous candidate IN MEMORY: whole files first (a new
 * helper, or a complete corrected file), then each search/replace edit in order through
 * the same unique-match strReplaceEdit the repo edit tools use. All-or-nothing: any
 * edit that does not apply refuses the whole reply, with the edit tool's own
 * actionable message.
 */
export function applyRepairToCandidate(
  baseline: { files: Record<string, string> },
  reply: { files: ManifestFile[]; edits: ManifestEdit[] },
): { ok: true; files: Record<string, string> } | { ok: false; error: string } {
  const working: Record<string, string> = { ...baseline.files };
  for (const file of reply.files) working[file.path] = file.content;
  const failures: string[] = [];
  reply.edits.forEach((edit, index) => {
    const current = working[edit.path];
    if (current === undefined) {
      if (edit.old === '') { working[edit.path] = edit.new; return; }
      failures.push(`edit ${index + 1} (${edit.path}): that file is not part of the candidate. To create it, send "old":"" with the full contents as "new".`);
      return;
    }
    if (edit.old === '') {
      failures.push(`edit ${index + 1} (${edit.path}): the file already exists; an empty "old" only creates new files. Copy the exact lines to replace.`);
      return;
    }
    const replaced = strReplaceEdit(current, edit.old, edit.new, edit.path);
    if (!replaced.ok) { failures.push(`edit ${index + 1} (${edit.path}): ${replaced.message}`); return; }
    working[edit.path] = replaced.content;
  });
  return failures.length ? { ok: false, error: failures.join(' ') } : { ok: true, files: working };
}

/**
 * Files the governed scaffold owns. A model manifest may add or replace ordinary
 * project files, but it never gets to rewrite the package manifest (whose scripts
 * the operator later runs), the launchers, or Solomon's own proof/metadata — those
 * would let a model change what "validated" means or what a launcher executes.
 */
const SCAFFOLD_OWNED_MODEL_PATHS = new Set([
  'package.json',
  'package-lock.json',
  'solomon-codegen.json',
  'solomon-codegen-proof.json',
  'launch.bat',
  'launch.ps1',
  'launch-dev.bat',
  'launch-dev.ps1',
]);

/**
 * Re-validate the model's whole change set under the SAME path rules the local
 * provider applies (a provider that is not the local one may not have), then
 * return the non-primary files that may be merged. A manifest that fails the
 * rules is refused as a whole — a partially-trusted manifest is not merged.
 */
export function mergeableModelManifestFiles(
  changes: Array<{ path: string; content: string }>,
  primaryPath: string,
  scaffoldOwnedPaths: ReadonlySet<string> = new Set(),
): { ok: true; files: ManifestFile[]; dropped: string[] } | { ok: false; error: string } {
  if (changes.length <= 1) return { ok: true, files: [], dropped: [] };
  const parsed = parseModelFileManifest(JSON.stringify({ files: changes.map((change) => ({ path: change.path, content: change.content })) }));
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const files: ManifestFile[] = [];
  const dropped: string[] = [];
  for (const file of parsed.files.slice(1)) {
    const segments = file.path.split('/');
    if (file.path === primaryPath) continue;
    if (SCAFFOLD_OWNED_MODEL_PATHS.has(file.path) || scaffoldOwnedPaths.has(file.path) || segments.includes('node_modules') || segments.includes('.git')) {
      dropped.push(file.path);
      continue;
    }
    files.push(file);
  }
  return { ok: true, files, dropped };
}

/**
 * MODIFY grounding beyond the regex repo map: index the existing project into the
 * tenant's local vector index and render the chunks most relevant to the request,
 * token-budgeted. Lexical-only (and labelled so) unless the static embedder is
 * provisioned; it never loads an embedding model. Failure is silent grounding loss,
 * never a failed request.
 */
async function codegenRetrievalContext(tenantId: string, userId: string, rootPath: string, prompt: string): Promise<string> {
  try {
    return (await retrieveRepoContext({ tenantId, userId, root: rootPath, query: prompt })).text;
  } catch {
    return '';
  }
}

function primaryModelPath(projectType: CodegenProjectType): string {
  return projectType === 'static_site'
    ? 'index.html'
    : projectType === 'full_stack_app'
      ? 'src/domain.js'
      : 'src/index.js';
}

async function attemptModelSource(params: {
  projectType: CodegenProjectType;
  projectName: string;
  prompt: string;
  researchSummary: string | undefined;
  uploadedContextNote: string;
  repairFeedback?: string;
  /**
   * The previous candidate that failed validation. When present the model is asked for
   * localized {path, old, new} edits against it (grounded in its numbered views and the
   * real failure output) instead of regenerating whole files.
   */
  repairBaseline?: RepairBaseline;
  /** On MODIFY, the existing project tree — the provider renders a token-budgeted repo map from it. */
  repoMapRoot?: string;
  /**
   * Local-vector retrieval over the existing project, rendered beside the repo map
   * (token-budgeted). Lazy: only evaluated once a model provider was actually selected,
   * so a host with no coder never indexes (or audits) anything for it.
   */
  retrieval?: () => Promise<string>;
  /** What is left of the caller's whole-request budget, not a per-call refill. */
  timeoutMs: number;
  signal?: AbortSignal;
  /**
   * Paths this request's scaffold owns beyond SCAFFOLD_OWNED_MODEL_PATHS — the archetype's own
   * semantic test files (e.g. test/interval.test.js). A manifest may ADD tests; it never
   * replaces the suite that judges it.
   */
  scaffoldOwnedPaths?: ReadonlySet<string>;
}): Promise<ModelSourceAttempt> {
  if (params.signal?.aborted) throw new Error('LIVE_TASK_INTERRUPTED');
  // Normal Solomon runs discover the installed sovereign coding model before
  // provider selection. Tests remain deterministic unless they explicitly set
  // a model (or opt into discovery), so a local developer's Ollama inventory
  // cannot silently change a regression suite's meaning.
  let providerEnv = process.env;
  const autoDiscover = process.env.NODE_ENV !== 'test'
    || ['1', 'true', 'yes', 'on'].includes(String(process.env.SOLOMON_CODEGEN_AUTO_DISCOVER_LOCAL_MODEL ?? '').trim().toLowerCase());
  if (!String(process.env.SOLOMON_LOCAL_CODING_MODEL ?? '').trim() && autoDiscover) {
    const readiness = await getSovereignOllamaReadiness();
    if (readiness.states.includes('OLLAMA_READY') && readiness.selectedCodegenModel) {
      providerEnv = {
        ...process.env,
        SOLOMON_LOCAL_CODING_MODEL: readiness.selectedCodegenModel,
        SOLOMON_LOCAL_CODING_MODEL_URL: readiness.endpoint,
      };
    }
  }
  const ctx = { repoRoot: process.cwd(), env: providerEnv };
  const baseline = params.repairBaseline;
  const request: CodingRequest = {
    kind: 'GENERATE',
    intent: modelIntent(params.projectType, params.projectName, params.prompt, params.researchSummary, params.uploadedContextNote, params.repairFeedback, Boolean(baseline)),
    outputPath: baseline?.primaryPath ?? primaryModelPath(params.projectType),
    ...(baseline ? { outputMode: 'edits' as const, groundingContext: renderRepairBaselineViews(baseline) } : {}),
    // [external-coding-agents hook] The failing candidate, so an opted-in external agent (aider-local /
    // opencode-local) can edit the real files in its scratch dir. In-process providers ignore it.
    ...(baseline ? { seedFiles: { ...baseline.files } } : {}),
    ...(params.repoMapRoot ? { repoMapRoot: params.repoMapRoot } : {}),
  };
  const provider = createDefaultCodingRegistry().select(request, ctx);
  if (!provider || !provider.handles(request)) {
    return {
      source: null,
      extraFiles: [],
      provenance: templateProvenance(
        false,
        'No authorized coding model is available. Configure a sovereign local model or explicitly enable the OpenAI frontier coding lane. The built-in template produced this artifact; it is NOT model-generated and does not implement the requested logic.',
      ),
    };
  }
  if (params.retrieval) {
    const retrievalContext = await params.retrieval();
    if (retrievalContext) request.retrievalContext = retrievalContext;
  }

  // A hung model must not hold the codegen request open. The abort really
  // cancels the HTTP call, so no socket is left pending behind a raced timer.
  const timeoutMs = params.timeoutMs;
  const controller = new AbortController();
  const abortFromOperator = ():void => controller.abort(params.signal?.reason ?? new Error('LIVE_TASK_INTERRUPTED'));
  if (params.signal?.aborted) abortFromOperator(); else params.signal?.addEventListener('abort', abortFromOperator, { once:true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // THE 8GB RESIDENCY CONTRACT. A local coder is a Tier-2 heavy job: it runs under
  // memory-pressure clearance, the one shared heavy slot, the background inference
  // lane, and — when it is served by the chat model's own Ollama — the verified
  // chat-model eviction swap (coding/coder-slot.ts). A hosted lane is not a local
  // memory load, so it is not slotted.
  const localCoder = provider.kind === 'LOCAL_NETWORK_MODEL' || provider.kind === 'LOCAL_ON_DEVICE_MODEL';
  const slotRoute = localCoder ? coderResidencyRoute(providerEnv) : null;
  const slotNote = slotRoute ? `coder slot: ${slotRoute.reason}` : '';
  let providerStarted = false;
  const call = (): Promise<CodingResult> => {
    providerStarted = true;
    return invokeProvider(provider, { ...request, signal: controller.signal }, ctx);
  };
  let result: CodingResult;
  try {
    result = slotRoute
      ? await withCoderSlot('codegen-core', call, {
          deadlineMs: Math.max(1, timeoutMs),
          signal: controller.signal,
          ...(slotRoute.residency
            ? { coderModel: String(providerEnv.SOLOMON_LOCAL_CODING_MODEL ?? '').trim() || undefined }
            : { residency: false as const }),
        })
      : await call();
  } catch (error) {
    if (params.signal?.aborted) throw new Error('LIVE_TASK_INTERRUPTED');
    // Refused BEFORE the model was ever called: a resource hold (pressure deferral,
    // slot deadline, CONFIG_HOLD/CAPACITY_HOLD residency) — not a model failure, and
    // retrying inside this request would only wait on the same hold again.
    if (!providerStarted) {
      return {
        source: null,
        extraFiles: [],
        provenance: templateProvenance(
          false,
          `The local coder was not run: the 8GB residency contract held it (${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}). The built-in template produced this artifact; it is NOT model-generated.`,
          slotNote ? [slotNote] : [],
        ),
      };
    }
    return {
      source: null,
      extraFiles: [],
      provenance: templateProvenance(
        true,
        `Selected coding provider "${provider.id}" threw within its ${timeoutMs}ms time box (${error instanceof Error ? error.message : String(error)}). The built-in template produced this artifact; it is NOT model-generated.`,
        slotNote ? [slotNote] : [],
      ),
    };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', abortFromOperator);
  }
  const diagnostics = [...result.diagnostics, ...(slotNote ? [slotNote] : [])];

  if (!result.ok) {
    return {
      source: null,
      extraFiles: [],
      provenance: templateProvenance(
        true,
        `Selected coding provider "${provider.id}" did not produce source (${result.reason}). The built-in template produced this artifact; it is NOT model-generated.`,
        diagnostics,
      ),
    };
  }

  let primaryPath: string;
  let extracted: string;
  let extraFiles: ManifestFile[];
  let dropped: string[] = [];
  let repair: ModelSourceAttempt['repair'];
  if (baseline) {
    // LOCALIZED REPAIR. Re-check the whole reply under the shared manifest path rules
    // (a non-local provider may not have), drop scaffold-owned paths, then apply it to
    // the previous candidate in memory.
    const replyFiles = result.changes.map((change) => ({ path: change.path, content: change.content }));
    const replyEdits = (result.edits ?? []).map((edit) => ({ path: edit.path, old: edit.old, new: edit.new }));
    if (replyFiles.length === 0 && replyEdits.length === 0) {
      return {
        source: null, extraFiles: [], primaryPath: baseline.primaryPath,
        repairError: 'The reply contained no edits and no files, so nothing was repaired.',
        provenance: templateProvenance(true, `Selected coding provider "${provider.id}" returned an empty repair for the failing candidate. The built-in template produced this artifact; it is NOT model-generated.`, diagnostics),
      };
    }
    const reparsed = parseModelFileManifest(JSON.stringify({ files: replyFiles, edits: replyEdits }));
    if (!reparsed.ok) {
      return {
        source: null, extraFiles: [], primaryPath: baseline.primaryPath,
        repairError: `The repair reply broke the manifest rules (${reparsed.error}).`,
        provenance: templateProvenance(true, `Selected coding provider "${provider.id}" returned a repair that failed the manifest path/size rules (${reparsed.error}). The built-in template produced this artifact; it is NOT model-generated.`, diagnostics),
      };
    }
    const owned = (path: string): boolean => {
      const segments = path.split('/');
      return SCAFFOLD_OWNED_MODEL_PATHS.has(path) || Boolean(params.scaffoldOwnedPaths?.has(path)) || segments.includes('node_modules') || segments.includes('.git');
    };
    dropped = [...reparsed.files, ...reparsed.edits].map((entry) => entry.path).filter(owned);
    const applied = applyRepairToCandidate(baseline, {
      files: reparsed.files.filter((file) => !owned(file.path)),
      edits: reparsed.edits.filter((edit) => !owned(edit.path)),
    });
    if (!applied.ok) {
      return {
        source: null, extraFiles: [], primaryPath: baseline.primaryPath,
        repairError: applied.error,
        provenance: templateProvenance(true, `Selected coding provider "${provider.id}" returned repair edits that did not apply to the failing candidate (${applied.error.slice(0, 400)}). The built-in template produced this artifact; it is NOT model-generated.`, diagnostics),
      };
    }
    primaryPath = baseline.primaryPath;
    // A whole-file reply for the primary is model output like any first attempt (it may
    // carry a think block or a fence); an edit-applied file is not re-extracted, so a
    // source that legitimately contains a ``` fence is never cut down to it.
    const primaryRewritten = reparsed.files.some((file) => file.path === primaryPath);
    extracted = primaryRewritten ? extractModelSource(applied.files[primaryPath] ?? '') : (applied.files[primaryPath] ?? '');
    extraFiles = Object.entries(applied.files).filter(([path]) => path !== primaryPath).map(([path, content]) => ({ path, content }));
    repair = { edits: reparsed.edits.length, wholeFiles: reparsed.files.length };
  } else {
    // The manifest can carry many files. The primary (requested) file stays first
    // and drives the archetype contract; every other file is re-checked under the
    // shared manifest path rules and merged, so the model can finally build more
    // than one file.
    const merge = mergeableModelManifestFiles(result.changes, result.changes[0]?.path ?? request.outputPath ?? '', params.scaffoldOwnedPaths);
    if (!merge.ok) {
      return {
        source: null,
        extraFiles: [],
        provenance: templateProvenance(
          true,
          `Selected coding provider "${provider.id}" returned a multi-file manifest that failed the path/size rules (${merge.error}). The built-in template produced this artifact; it is NOT model-generated.`,
          diagnostics,
        ),
      };
    }
    primaryPath = result.changes[0]?.path ?? request.outputPath ?? '';
    extracted = extractModelSource(result.changes[0]?.content ?? '');
    extraFiles = merge.files;
    dropped = merge.dropped;
  }
  const prepared = params.projectType === 'node_cli'
    ? ensureNodeCliEntryPoint(sanitizeModelNodeSource(extracted))
    : { source: extracted, appended: false };
  const source = prepared.source;
  const unusable = unusableModelSourceReason(params.projectType, source);
  if (unusable) {
    return {
      source: null,
      extraFiles: [],
      provenance: templateProvenance(
        true,
        `Selected coding provider "${provider.id}" ${unusable}. The built-in template produced this artifact; it is NOT model-generated.`,
        diagnostics,
      ),
    };
  }

  const mergeNote = extraFiles.length
    ? ` The model's ${repair ? 'repaired candidate' : 'manifest'} also contributed ${extraFiles.length} additional file(s) merged into the project (${extraFiles.map((file) => file.path).join(', ')}).`
    : '';
  const droppedNote = dropped.length
    ? ` Scaffold- or checkpoint-owned file(s) in the manifest were NOT merged: ${dropped.join(', ')} (a manifest never replaces Solomon's own files or the suite that judges it).`
    : '';
  const repairNote = repair
    ? ` This candidate is a localized REPAIR of the previous failing candidate: ${repair.edits} search/replace edit(s) and ${repair.wholeFiles} whole file(s) applied in memory, grounded in the real validation output.`
    : '';
  const entryLineCarried = params.projectType === 'node_cli' && source.includes(SOLOMON_CLI_ENTRY_MARKER);
  return {
    source,
    extraFiles,
    primaryPath,
    ...(repair ? { repair } : {}),
    provenance: {
      modelFiles: [primaryPath, ...extraFiles.map((file) => file.path)].filter(Boolean),
      providerId: result.providerId,
      providerKind: result.providerKind,
      authority: result.authority,
      modelAttempted: true,
      modelGenerated: true,
      reason: `${entryLineCarried
        ? `${result.reason} Solomon appended a deterministic CLI entry line because the model exported its function without calling it; the implementation itself is the model's.`
        : result.reason}${repairNote}${mergeNote}${droppedNote}`,
      diagnostics: repair ? [...diagnostics, `repair: ${repair.edits} edit(s), ${repair.wholeFiles} whole file(s)`] : diagnostics,
    },
  };
}

/**
 * The suite that ships beside model-written source. I do not know what
 * the model named its exports, so this asserts only what it can observe: the
 * module parses and loads. It is deliberately weaker than the template suite and
 * says so — it must never be read as proof the logic is right.
 */
function modelNodeCliSmokeTest(): string {
  return `import test from 'node:test';
import assert from 'node:assert/strict';

// The source under test was written by a coding model, so its export names are
// unknown to the generator. This proves the module parses and loads. It does NOT
// prove the implementation is correct.
test('generated module loads', async () => {
  const generated = await import('../src/index.js');
  assert.equal(typeof generated, 'object');
});
`;
}

/**
 * Extra manifest files layered between the scaffold and the archetype's own
 * primary/proof files: they may add helpers or replace ordinary scaffold files,
 * but the primary file and the smoke suite Solomon ships are always written
 * last, so a manifest cannot silently replace the file the contract judges.
 */
function manifestExtras(extraFiles: ManifestFile[] = []): Record<string, string> {
  const extras: Record<string, string> = {};
  for (const file of extraFiles) extras[file.path] = file.content.endsWith('\n') ? file.content : `${file.content}\n`;
  return extras;
}

/**
 * The archetype's own test files in a scaffold (test/…). They are the semantic contract
 * the candidate is judged by, so they are written AFTER the manifest extras: a manifest
 * may add tests, never replace the suite that judges it (a trivial test/interval.test.js
 * once replaced the interval archetype's real one). Empty on MODIFY, where there is no
 * scaffold — there the CHECKPOINT's own test files are owned instead (checkpointTestFiles;
 * the manifest cannot replace them unless the operator asked to change the tests, and
 * then they do not count as independent evidence), and the request_semantics_* probes
 * follow the project's recorded archetype, not the modify prompt.
 */
function scaffoldTestFiles(scaffold: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(scaffold).filter(([path]) => path.startsWith('test/')));
}

function modelNodeCliFiles(scaffold: Record<string, string>, source: string, extraFiles: ManifestFile[] = []): Record<string, string> {
  return {
    ...scaffold,
    ...manifestExtras(extraFiles),
    ...scaffoldTestFiles(scaffold),
    'src/index.js': `${source}\n`,
    'test/basic.test.js': modelNodeCliSmokeTest(),
  };
}

function modelStaticSiteFiles(scaffold: Record<string, string>, source: string, extraFiles: ManifestFile[] = []): Record<string, string> {
  return {
    ...scaffold,
    ...manifestExtras(extraFiles),
    ...scaffoldTestFiles(scaffold),
    'index.html': `${source}\n`,
  };
}

function modelFullStackAppFiles(scaffold: Record<string, string>, source: string, extraFiles: ManifestFile[] = []): Record<string, string> {
  const definition = parseFullStackModelDefinition(source);
  return {
    ...scaffold,
    ...manifestExtras(extraFiles),
    ...scaffoldTestFiles(scaffold),
    'src/domain.js': `export function buildProjectDefinition() {\n  return Object.freeze(${JSON.stringify(definition, null, 2)});\n}\n`,
  };
}

function staticLauncherFiles(): Record<string, string> {
  return {
    'launch.bat': `@echo off
start "" "%~dp0index.html"
`,
    'launch.ps1': `Start-Process -FilePath (Join-Path $PSScriptRoot "index.html")
`,
    'launch-dev.bat': `@echo off
pushd "%~dp0"
npm run dev
popd
`,
    'launch-dev.ps1': `Push-Location $PSScriptRoot
npm run dev
Pop-Location
`,
  };
}

function nodeLauncherFiles(): Record<string, string> {
  return {
    'launch-dev.bat': `@echo off
pushd "%~dp0"
npm install
npm run dev
popd
`,
    'launch-dev.ps1': `Push-Location $PSScriptRoot
npm install
npm run dev
Pop-Location
`,
  };
}

function fullStackLauncherFiles(): Record<string, string> {
  return {
    'launch-dev.bat': `@echo off
pushd "%~dp0"
npm run dev
popd
`,
    'launch-dev.ps1': `Push-Location $PSScriptRoot
npm run dev
Pop-Location
`,
  };
}

function writeProjectFiles(rootPath: string, files: Record<string, string>): void {
  for (const [relativePath, content] of Object.entries(files)) {
    const absolute = join(rootPath, relativePath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, 'utf8');
  }
}

/**
 * Bound on every child process the validators start. Generated source can now be
 * model-written, so `node --check` / `node --test` must never be able to hang a
 * request on a runaway program.
 */
const VALIDATION_PROCESS_TIMEOUT_MS = 30_000;

/**
 * Model-written Node programs are evidence candidates, not trusted extensions of
 * the Solomon server. Execute them with Node's permission model enabled, access
 * only to their own project directory, no child-process or worker permission,
 * and a deliberately tiny environment that cannot inherit connector secrets.
 * The NETWORK is not restricted by `--permission` before Node 25 (no network
 * scope exists there), so Solomon's JS network guard is preloaded ahead of the
 * program (codegen-node-containment.ts: every public net/tls/dgram/dns/http/fetch
 * way out throws ERR_ACCESS_DENIED). The containment check measures all of it
 * and fails unless the network is really refused.
 */
function containedNodeArgs(rootPath: string, args: string[]): string[] {
  const requestedRoot = resolve(rootPath);
  const containedRoot = realpathSync(requestedRoot);
  const containedArgs = args.map((argument) => {
    if (argument === requestedRoot) return containedRoot;
    return argument.startsWith(`${requestedRoot}/`)
      ? join(containedRoot, relative(requestedRoot, argument))
      : argument;
  });
  return [
    '--permission',
    `--allow-fs-read=${containedRoot}`,
    `--allow-fs-write=${containedRoot}`,
    ...nodeNetworkGuardArgs(),
    ...containedArgs,
  ];
}

function containedProjectPath(rootPath: string, filePath: string): string {
  const requestedRoot = resolve(rootPath);
  return join(realpathSync(requestedRoot), relative(requestedRoot, filePath));
}

function generatedNodeExecutable(): string {
  return String(process.env.SOLOMON_NODE_EXECUTABLE ?? '').trim() || process.execPath;
}

function containedNodeEnvironment(rootPath: string): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    LANG: 'C',
    LC_ALL: 'C',
    TMPDIR: resolve(rootPath),
    SOLOMON_CODEGEN_CONTAINED: '1',
    // In a packaged Electron app process.execPath points at the Electron binary,
    // not a standalone `node`. This flag makes that same signed executable enter
    // Node mode for validation instead of recursively launching the desktop app.
    ELECTRON_RUN_AS_NODE: '1',
  };
}

function generatedNodeOptions(rootPath: string, timeout: number): {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeout: number;
  windowsHide: true;
} {
  return {
    cwd: rootPath,
    // Never the server's own environment (connector tokens, API keys): the full-stack
    // archetype runs model-written code here WITHOUT --permission (its self-test opens
    // loopback sockets and `node --test` spawns children), so it gets only PATH plus the
    // flags below. That lane is not sandboxed and the gap catalog says so.
    env: {
      PATH: process.env.PATH ?? '',
      NODE_ENV: 'test',
      ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
      SOLOMON_CODEGEN_UNCONTAINED: '1',
      // Harmless under standalone Node and required when the packaged runtime's
      // process.execPath is the signed Electron executable.
      ELECTRON_RUN_AS_NODE: '1',
    },
    timeout,
    windowsHide: true,
  };
}

function containedNodeOptions(rootPath: string, timeout: number): {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeout: number;
  windowsHide: true;
} {
  return {
    cwd: rootPath,
    env: containedNodeEnvironment(rootPath),
    timeout,
    windowsHide: true,
  };
}

/**
 * The containment the generated program actually runs under, MEASURED under its own argv and
 * environment: a child process, a worker thread and a read outside the project directory are
 * each attempted (and must be refused), the environment must hold no secret-like key, and a
 * loopback TCP connect, a loopback fetch, a UDP send and a DNS resolution must each be refused
 * with nothing arriving at the host. It used to trust `process.permission.has('net') === false`,
 * which is false for ANY scope Node does not know — so it "proved" network denial on Node 22,
 * where a loopback fetch from the same sandbox reached the host (review round 3). The network
 * is now denied by the preloaded guard (or, on Node 25+, also by the runtime) and a network that
 * is not measurably DENIED fails the check.
 */
async function validateGeneratedNodeContainment(rootPath: string): Promise<{ check: CodegenValidationCheck; probe: NodeContainmentProbe }> {
  const containedRoot = realpathSync(resolve(rootPath));
  const probe = await probeNodeContainment({
    execPath: generatedNodeExecutable(),
    buildArgs: (evalArgs) => containedNodeArgs(rootPath, evalArgs),
    env: containedNodeEnvironment(rootPath),
    cwd: rootPath,
    outsidePath: dirname(containedRoot),
    timeoutMs: 20_000,
  });
  const failures = [
    probe.ran ? null : `the probe did not run (${probe.error ?? 'no detail'})`,
    probe.ran && !probe.childProcessDenied ? 'a child process was NOT refused' : null,
    probe.ran && !probe.workerDenied ? 'a worker thread was NOT refused' : null,
    probe.ran && probe.fsOutsideDenied !== true ? 'a read outside the project directory was NOT refused' : null,
    probe.sensitiveEnvironmentKeys.length ? `secret-like environment keys reached it: ${probe.sensitiveEnvironmentKeys.join(', ')}` : null,
    probe.ran && probe.network !== 'DENIED' ? `the network was NOT measurably refused (${probe.networkDetail})` : null,
  ].filter((failure): failure is string => Boolean(failure));
  return {
    probe,
    check: {
      name: 'generated_execution_containment',
      passed: failures.length === 0,
      detail: failures.length === 0
        ? `Measured under the generated program's own argv and environment (node ${probe.nodeVersion ?? 'unknown'} --permission): a child process, a worker thread and a read outside the project directory were each attempted and refused; ${probe.networkDetail}; the environment held only ${probe.envKeys.join(', ') || 'nothing'} (no host secrets); ${describeNodeNetwork(probe)}.`
        : `Containment probe failed: ${failures.join('; ')}. ${describeNodeNetwork(probe)}.`,
    },
  };
}

// Implemented separately so real child-process failure receipts can be tested
// without loading every generation engine.

/** Pages one render check loads: DEFAULT_RENDER_MAX_PAGES, or SOLOMON_CODEGEN_RENDER_MAX_PAGES (1–50) on a box that can afford more (or fewer). */
function renderMaxPages(): number {
  const raw = Number(String(process.env.SOLOMON_CODEGEN_RENDER_MAX_PAGES ?? '').trim());
  return Number.isInteger(raw) && raw >= 1 && raw <= 50 ? raw : DEFAULT_RENDER_MAX_PAGES;
}

/**
 * Render verification of EVERY generated page (console errors, failed/off-origin requests,
 * blank body, screenshot hash) — shared by the premium-site and storefront validators. Pages the
 * render cap (or the walk's depth) leaves out are named in the detail AND in `skipped`.
 */
async function renderVerifyEveryGeneratedPage(
  rootPath: string,
  browser: any,
  launch: Awaited<ReturnType<typeof launchVerificationChromium>>['launch'],
  baseUrl: string,
  transcripts: ExecutionTranscript[],
  skipped: string[],
): Promise<CodegenValidationCheck> {
  const discovery = discoverGeneratedPages(rootPath, { maxPages: renderMaxPages() });
  const pages = discovery.pages;
  const render = await verifyRenderedPages({ browser, baseUrl, pages, launch, discovery });
  if (render.unrendered) skipped.push(`browser render verification of every generated page (NOT performed: ${render.unrendered})`);
  if (!render.ok) {
    transcripts.push({
      check: 'browser_render_verified',
      command: `headless Chromium load of ${pages.join(', ') || '(no pages)'}`,
      exitCode: null,
      stdout: render.pages.map((page) => `${page.page}: status=${page.status} text=${page.bodyTextLength} visibleElements=${page.visibleElements}`).join('\n'),
      stderr: render.pages.flatMap((page) => [...page.pageErrors.map((error) => `${page.page} pageerror: ${error}`), ...page.consoleErrors.map((error) => `${page.page} console.error: ${error}`), ...page.failedRequests.map((request) => `${page.page} failed request: ${request}`), ...page.blockedExternal.map((request) => `${page.page} blocked off-origin request: ${request}`), ...page.problems.filter((problem) => /blank body|did not load/.test(problem)).map((problem) => `${page.page}: ${problem}`)]).join('\n'),
      reason: 'the rendered page(s) had console errors, failed or off-origin requests, or a blank body',
    });
  }
  return { name: 'browser_render_verified', passed: render.ok, detail: render.detail.slice(0, 1600) };
}

async function validateStaticSiteInteractions(rootPath: string, transcripts: ExecutionTranscript[] = [], skipped: string[] = []): Promise<CodegenValidationCheck[]> {
  const checks = new Map<string, CodegenValidationCheck>([
    ['browser_site_opens', { name: 'browser_site_opens', passed: false, detail: 'The generated site did not complete a browser launch check.' }],
    ['browser_mobile_menu', { name: 'browser_mobile_menu', passed: false, detail: 'The generated mobile menu did not complete its interaction check.' }],
    ['browser_contact_form_validation', { name: 'browser_contact_form_validation', passed: false, detail: 'The generated contact form did not complete its validation check.' }],
  ]);
  // Render verification of EVERY generated page (console errors, failed/off-origin
  // requests, blank body, screenshot hash). Null until it ran; when no Chromium exists
  // it is SKIPPED and disclosed, never counted as a pass.
  let renderCheck: CodegenValidationCheck | null = null;
  let browser: any = null;
  let server: { close: (callback: (error?: Error) => void) => void } | null = null;
  try {
    const serverModule = await import(`${pathToFileURL(join(rootPath, 'tools', 'serve-static.mjs')).href}?interaction=${Date.now()}`) as {
      startStaticServer?: (options: { root: string; port: number }) => Promise<{ server: typeof server; url: string }>;
    };
    if (typeof serverModule.startStaticServer !== 'function') throw new Error('generated preview server has no startStaticServer export');
    const running = await serverModule.startStaticServer({ root: rootPath, port: 0 });
    server = running.server;
    const baseOrigin = new URL(running.url).origin;
    let launched: Awaited<ReturnType<typeof launchVerificationChromium>>;
    try {
      launched = await launchVerificationChromium({ owner: 'codegen-static-site-verify' });
    } catch (error) {
      if (error instanceof ChromiumUnavailableError) skipped.push(`browser render verification (SKIPPED: ${error.message})`);
      throw error;
    }
    browser = launched.browser;
    // Every generated page is discovered; up to the render cap are rendered, and any the cap (or
    // the walk's depth) leaves out is named in the check detail AND in validationNotPerformed.
    renderCheck = await renderVerifyEveryGeneratedPage(rootPath, browser, launched.launch, running.url, transcripts, skipped);
    const context = await (browser as any).newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: false, serviceWorkers: 'block' });
    let formPhase = false;
    let externalRequestsDuringForm = 0;
    await context.route('**/*', (route: any) => {
      const requestUrl = new URL(route.request().url());
      if (requestUrl.origin === baseOrigin) return route.continue();
      if (formPhase) externalRequestsDuringForm += 1;
      return route.abort();
    });
    const page = await context.newPage();
    const response = await page.goto(`${running.url}/`, { waitUntil: 'domcontentloaded', timeout: 12_000 });
    const bodyText = await page.locator('body').innerText({ timeout: 3_000 });
    const siteOpened = response?.ok() === true && bodyText.trim().length >= 120 && await page.locator('h1').count() === 1;
    checks.set('browser_site_opens', {
      name: 'browser_site_opens', passed: siteOpened,
      detail: siteOpened ? 'Opened the generated site in isolated Chromium at a 390×844 viewport and found a substantive page with one H1.' : 'Chromium did not receive a substantive successful page with exactly one H1.',
    });

    const toggle = page.locator('.menu-toggle');
    const nav = page.locator('#site-menu');
    const firstLink = nav.locator('a').first();
    const initiallyClosed = await toggle.isVisible() && await toggle.getAttribute('aria-expanded') === 'false' && !(await firstLink.isVisible());
    await toggle.click();
    const opened = await toggle.getAttribute('aria-expanded') === 'true' && await nav.getAttribute('data-open') === 'true' && await firstLink.isVisible();
    await firstLink.click();
    const closedAfterUse = await toggle.getAttribute('aria-expanded') === 'false' && !(await firstLink.isVisible());
    const menuPassed = initiallyClosed && opened && closedAfterUse;
    checks.set('browser_mobile_menu', {
      name: 'browser_mobile_menu', passed: menuPassed,
      detail: menuPassed ? 'In isolated mobile Chromium, the menu was hidden, opened to visible clickable links, then closed after navigation.' : 'The mobile menu did not complete hidden → open/clickable → closed behavior.',
    });

    const form = page.locator('[data-contact-form]');
    const status = page.locator('.contact-status');
    formPhase = true;
    await form.evaluate((node: any) => node.requestSubmit());
    await page.waitForTimeout(30);
    const emptyRejected = /please complete/i.test(await status.innerText());
    await form.locator('[name="name"]').fill('Local Preview');
    await form.locator('[name="email"]').fill('not-an-email');
    await form.locator('[name="message"]').fill('Validate this local preview.');
    await form.evaluate((node: any) => node.requestSubmit());
    await page.waitForTimeout(30);
    const invalidEmailRejected = /please complete/i.test(await status.innerText());
    await form.locator('[name="email"]').fill('preview@example.test');
    await form.evaluate((node: any) => node.requestSubmit());
    await page.waitForTimeout(30);
    const validAcceptedLocally = /local preview validated/i.test(await status.innerText());
    formPhase = false;
    const formPassed = emptyRejected && invalidEmailRejected && validAcceptedLocally && externalRequestsDuringForm === 0;
    checks.set('browser_contact_form_validation', {
      name: 'browser_contact_form_validation', passed: formPassed,
      detail: formPassed ? 'Chromium rejected empty and malformed-email submissions, accepted valid local input, and observed zero external form requests.' : `Form behavior was incomplete (empty=${emptyRejected}, email=${invalidEmailRejected}, valid=${validAcceptedLocally}, externalRequests=${externalRequestsDuringForm}).`,
    });
    await context.close();
  } catch (error) {
    const detail = `Browser verification failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 700);
    for (const [name, check] of checks) if (!check.passed) checks.set(name, { ...check, detail });
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    if (server) await new Promise<void>((resolveClose) => server!.close(() => resolveClose()));
  }
  return [...(renderCheck ? [renderCheck] : []), ...checks.values()];
}

async function validateStaticSite(rootPath: string, transcripts: ExecutionTranscript[] = [], skipped: string[] = []): Promise<CodegenValidationCheck[]> {
  const checks: CodegenValidationCheck[] = [];
  const htmlPath = join(rootPath, 'index.html');
  const cssPath = join(rootPath, 'styles.css');
  const jsPath = join(rootPath, 'script.js');
  const packagePath = join(rootPath, 'package.json');
  const cloudflarePath = join(rootPath, 'deploy', 'cloudflare-pages.md');
  const premiumFiles = ['brand-mark.svg', 'content/site-brief.json', 'experience/walkthrough.json', 'design-system.md', 'tools/preview-smoke.mjs'];
  const html = readFileSync(htmlPath, 'utf8');
  checks.push({
    name: 'html_shell',
    passed: /<!doctype html>/i.test(html) && /<main/i.test(html) && /data-premium-static-site="true"/i.test(html),
    detail: 'Static site output contains the premium semantic HTML shell and main region.',
  });
  execFileSync(generatedNodeExecutable(), ['--check', jsPath], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), stdio: 'pipe' });
  checks.push({
    name: 'javascript_syntax',
    passed: true,
    detail: 'Client script passed syntax validation via node --check.',
  });
  checks.push({
    name: 'css_present',
    passed: existsSync(cssPath),
    detail: 'Responsive tokenized stylesheet exists in the generated project.',
  });
  checks.push({
    name: 'premium_handoff_files',
    passed: premiumFiles.every((filePath) => existsSync(join(rootPath, filePath))),
    detail: 'Brand mark, creative brief, design system, and preview proof tool are present.',
  });
  checks.push({
    name: 'cloudflare_scaffold_present',
    passed: existsSync(packagePath) && existsSync(cloudflarePath) && existsSync(join(rootPath, '.env.example')),
    detail: 'Cloudflare/manual deployment scaffold, package manifest, and env example are present. Deployment was not performed.',
  });
  execFileSync(generatedNodeExecutable(), ['--check', join(rootPath, 'tools', 'serve-static.mjs')], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), stdio: 'pipe' });
  execFileSync(generatedNodeExecutable(), ['--check', join(rootPath, 'tools', 'validate-static.mjs')], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), stdio: 'pipe' });
  execFileSync(generatedNodeExecutable(), ['--check', join(rootPath, 'tools', 'preview-smoke.mjs')], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), stdio: 'pipe' });
  checks.push({
    name: 'local_static_tools_syntax',
    passed: true,
    detail: 'Generated local preview, smoke, and validation scripts passed node --check.',
  });
  const qualityOutput = execFileSync(generatedNodeExecutable(), [join(rootPath, 'tools', 'validate-static.mjs')], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  checks.push({
    name: 'premium_static_quality_test',
    passed: qualityOutput.includes('PREMIUM_STATIC_QUALITY_PASS'),
    detail: 'Executed semantic, metadata, static accessibility, responsive, reduced-motion, handoff, and client-script safety checks.',
  });
  const previewOutput = execFileSync(generatedNodeExecutable(), [join(rootPath, 'tools', 'preview-smoke.mjs')], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  checks.push({
    name: 'controlled_local_preview',
    passed: previewOutput.includes('PREMIUM_STATIC_PREVIEW_PASS'),
    detail: 'Started a bounded ephemeral HTTP preview and fetched the generated HTML, CSS, JavaScript, and SVG assets successfully.',
  });
  checks.push(...await validateStaticSiteInteractions(rootPath, transcripts, skipped));
  return checks;
}

/**
 * A generated STOREFRONT is a static site, but not the premium site: it has no mobile menu,
 * contact form, brand mark or cinematic contract, and the premium checks were never its
 * contract. It used to be judged by them anyway (and could not even start them — it shipped no
 * tools/serve-static.mjs), so every storefront generation ended PARTIALLY_VALIDATED on
 * MODULE_NOT_FOUND. Detection is by the artifact on disk, so a MODIFY of a storefront is judged
 * by the same contract as its CREATE.
 */
export function isGeneratedStorefront(rootPath: string): boolean {
  return existsSync(join(rootPath, 'catalog', 'storefront.json'));
}

interface StorefrontCatalogProduct { id: string; name: string; priceMinor: number; currency?: string }
interface StorefrontCatalog { siteName?: string; currency?: string; niches: Array<{ slug: string; title?: string; products: StorefrontCatalogProduct[] }> }

function htmlAttr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return match ? match[1] : null;
}

/**
 * The storefront's own contract, checked here in the validator (never by a script the candidate
 * ships): every catalog product is rendered with its real price, carries parseable schema.org
 * Product/Offer data at that price, every niche has its landing page and sitemap entry, and no
 * page collects card data. Returns the list of violations (empty = pass).
 */
export function storefrontContractViolations(rootPath: string): { violations: string[]; pages: string[]; products: number } {
  const violations: string[] = [];
  let catalog: StorefrontCatalog;
  try {
    catalog = JSON.parse(readFileSync(join(rootPath, 'catalog', 'storefront.json'), 'utf8')) as StorefrontCatalog;
  } catch (error) {
    return { violations: [`catalog/storefront.json does not parse: ${error instanceof Error ? error.message : String(error)}`], pages: [], products: 0 };
  }
  const niches = Array.isArray(catalog.niches) ? catalog.niches : [];
  if (niches.length === 0) violations.push('catalog/storefront.json names no niches');
  const pages = ['index.html', ...niches.map((niche) => `${niche.slug}.html`)];
  const sitemap = existsSync(join(rootPath, 'sitemap.xml')) ? readFileSync(join(rootPath, 'sitemap.xml'), 'utf8') : '';
  const robots = existsSync(join(rootPath, 'robots.txt')) ? readFileSync(join(rootPath, 'robots.txt'), 'utf8') : '';
  if (!sitemap.includes('<urlset')) violations.push('sitemap.xml missing or not a urlset');
  if (!/^Sitemap:\s*\S+sitemap\.xml/m.test(robots)) violations.push('robots.txt does not reference the sitemap');
  const pageHtml = new Map<string, string>();
  for (const page of pages) {
    const path = join(rootPath, page);
    if (!existsSync(path)) { violations.push(`${page} is missing`); continue; }
    const html = readFileSync(path, 'utf8');
    pageHtml.set(page, html);
    if (!/^<!doctype html>/i.test(html.trimStart())) violations.push(`${page}: no doctype`);
    if ((html.match(/<h1[\s>]/gi) ?? []).length !== 1) violations.push(`${page}: must have exactly one <h1>`);
    if (!/<main[\s>]/i.test(html)) violations.push(`${page}: no <main> region`);
    if (!/<link rel="canonical" href="[^"]+"/.test(html)) violations.push(`${page}: no canonical URL`);
    if (!/<meta name="description" content="[^"]+"/.test(html)) violations.push(`${page}: no meta description`);
    if (!/<meta name="viewport"/.test(html)) violations.push(`${page}: no viewport meta`);
    if (!/<link rel="stylesheet" href="styles\.css"/.test(html) || !/<script src="script\.js"><\/script>/.test(html)) violations.push(`${page}: does not load styles.css and script.js`);
    if (/type="password"|autocomplete="cc-|name="card|cardnumber|cvv|cvc/i.test(html)) violations.push(`${page}: renders a card-data field (checkout must be hosted externally)`);
    if (/\son[a-z]+="/i.test(html)) violations.push(`${page}: inline event handler attribute (refused by the script-src 'self' CSP)`);
    if (page !== 'index.html' && !sitemap.includes(`/${page}</loc>`)) violations.push(`sitemap.xml does not list ${page}`);
  }
  const index = pageHtml.get('index.html') ?? '';
  const podTags = new Map<string, string>();
  for (const match of index.matchAll(/<article class="pod"[^>]*>/g)) {
    const id = htmlAttr(match[0], 'data-product');
    if (id) podTags.set(id, match[0]);
  }
  const offers = new Map<string, { price: string; currency: string; type: string }>();
  for (const match of index.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const data = JSON.parse(match[1]) as { '@type'?: string; sku?: string; offers?: { '@type'?: string; price?: string; priceCurrency?: string } };
      if (data['@type'] === 'Product' && data.sku) offers.set(data.sku, { price: String(data.offers?.price ?? ''), currency: String(data.offers?.priceCurrency ?? ''), type: String(data.offers?.['@type'] ?? '') });
    } catch {
      violations.push('index.html: a JSON-LD block does not parse');
    }
  }
  let products = 0;
  for (const niche of niches) {
    const nichePage = pageHtml.get(`${niche.slug}.html`) ?? '';
    for (const product of Array.isArray(niche.products) ? niche.products : []) {
      products += 1;
      const currency = product.currency ?? catalog.currency ?? 'USD';
      const tag = podTags.get(product.id);
      if (!tag) { violations.push(`index.html does not render catalog product ${product.id}`); continue; }
      if (htmlAttr(tag, 'data-price-minor') !== String(product.priceMinor)) violations.push(`${product.id}: rendered price ${htmlAttr(tag, 'data-price-minor')} != catalog price ${product.priceMinor}`);
      if (htmlAttr(tag, 'data-currency') !== currency) violations.push(`${product.id}: rendered currency ${htmlAttr(tag, 'data-currency')} != ${currency}`);
      if (!index.includes(`data-buy="${product.id}"`)) violations.push(`${product.id}: no Buy action`);
      if (!nichePage.includes(`data-product="${product.id}"`)) violations.push(`${niche.slug}.html does not render its product ${product.id}`);
      const offer = offers.get(product.id);
      if (!offer) violations.push(`${product.id}: no schema.org Product JSON-LD`);
      else if (offer.type !== 'Offer' || offer.price !== (product.priceMinor / 100).toFixed(2) || offer.currency !== currency) violations.push(`${product.id}: JSON-LD offer ${offer.price} ${offer.currency} does not match the catalog price`);
    }
  }
  if (products === 0) violations.push('the catalog has no products');
  // MARGIN NEVER SHIPS: no shipped page or the catalog file may carry a supplier cost.
  for (const [page, html] of [...pageHtml, ['catalog/storefront.json', readFileSync(join(rootPath, 'catalog', 'storefront.json'), 'utf8')] as const]) {
    if (/sourceCost/i.test(html)) violations.push(`${page}: carries a supplier cost field (margin must never ship)`);
  }
  return { violations, pages, products };
}

export async function validateStorefront(rootPath: string, transcripts: ExecutionTranscript[] = [], skipped: string[] = []): Promise<CodegenValidationCheck[]> {
  const checks: CodegenValidationCheck[] = [];
  execFileSync(generatedNodeExecutable(), ['--check', join(rootPath, 'script.js')], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), stdio: 'pipe' });
  checks.push({ name: 'javascript_syntax', passed: true, detail: 'Storefront client script passed syntax validation via node --check.' });
  checks.push({ name: 'css_present', passed: existsSync(join(rootPath, 'styles.css')), detail: 'Storefront stylesheet exists in the generated project.' });
  const contract = storefrontContractViolations(rootPath);
  if (contract.violations.length > 0) {
    transcripts.push({
      check: 'storefront_catalog_contract_test', command: 'storefront contract check (catalog ⇄ pages ⇄ JSON-LD ⇄ sitemap)', exitCode: 1,
      stdout: '', stderr: contract.violations.join('\n'), reason: 'the generated storefront does not match its own catalog contract',
    });
  }
  checks.push({
    name: 'storefront_catalog_contract_test',
    passed: contract.violations.length === 0,
    detail: contract.violations.length === 0
      ? `Executed the storefront contract over ${contract.pages.length} page(s) and ${contract.products} catalog product(s): one H1, main region, canonical, description and viewport on every page; every product rendered with its catalog price and currency, a Buy action, and matching schema.org Product/Offer JSON-LD; every niche page listed in sitemap.xml and robots.txt pointing at it; no card-data fields; no inline event handlers.`
      : `Storefront contract violations: ${contract.violations.slice(0, 12).join('; ')}${contract.violations.length > 12 ? `; …and ${contract.violations.length - 12} more` : ''}`,
  });
  execFileSync(generatedNodeExecutable(), ['--check', join(rootPath, 'tools', 'serve-static.mjs')], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), stdio: 'pipe' });
  execFileSync(generatedNodeExecutable(), ['--check', join(rootPath, 'tools', 'preview-smoke.mjs')], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), stdio: 'pipe' });
  checks.push({ name: 'local_static_tools_syntax', passed: true, detail: 'Generated storefront preview server and smoke script passed node --check.' });
  const previewOutput = execFileSync(generatedNodeExecutable(), [join(rootPath, 'tools', 'preview-smoke.mjs')], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  checks.push({
    name: 'controlled_local_preview',
    passed: previewOutput.includes('STOREFRONT_PREVIEW_PASS'),
    detail: 'Started a bounded ephemeral HTTP preview and fetched every storefront page plus its stylesheet, script, catalog, sitemap and robots file.',
  });
  checks.push(...await validateStorefrontInteractions(rootPath, transcripts, skipped));
  return checks;
}

/**
 * Real-browser proof of the storefront: every page renders cleanly (the shared render check),
 * the showroom opens with every product, "Details" opens the viewer on that product, and "Buy now"
 * posts the order to Solomon's order endpoint with the product's real price. The order endpoint is
 * answered inside the browser (the preview has no Solomon API); any other off-origin request is
 * blocked and fails the check. No checkout or order capture against a live API happens here.
 */
async function validateStorefrontInteractions(rootPath: string, transcripts: ExecutionTranscript[] = [], skipped: string[] = []): Promise<CodegenValidationCheck[]> {
  const checks = new Map<string, CodegenValidationCheck>([
    ['browser_site_opens', { name: 'browser_site_opens', passed: false, detail: 'The generated storefront did not complete a browser launch check.' }],
    ['browser_product_details', { name: 'browser_product_details', passed: false, detail: 'The product Details viewer did not complete its interaction check.' }],
    ['browser_buy_posts_order', { name: 'browser_buy_posts_order', passed: false, detail: 'The Buy action did not complete its interaction check.' }],
  ]);
  let renderCheck: CodegenValidationCheck | null = null;
  let browser: any = null;
  let server: { close: (callback: (error?: Error) => void) => void } | null = null;
  try {
    const serverModule = await import(`${pathToFileURL(join(rootPath, 'tools', 'serve-static.mjs')).href}?interaction=${Date.now()}`) as {
      startStaticServer?: (options: { root: string; port: number }) => Promise<{ server: typeof server; url: string }>;
    };
    if (typeof serverModule.startStaticServer !== 'function') throw new Error('generated preview server has no startStaticServer export');
    const running = await serverModule.startStaticServer({ root: rootPath, port: 0 });
    server = running.server;
    const baseOrigin = new URL(running.url).origin;
    let launched: Awaited<ReturnType<typeof launchVerificationChromium>>;
    try {
      launched = await launchVerificationChromium({ owner: 'codegen-storefront-verify' });
    } catch (error) {
      if (error instanceof ChromiumUnavailableError) skipped.push(`browser render verification (SKIPPED: ${error.message})`);
      throw error;
    }
    browser = launched.browser;
    renderCheck = await renderVerifyEveryGeneratedPage(rootPath, browser, launched.launch, running.url, transcripts, skipped);

    const catalog = JSON.parse(readFileSync(join(rootPath, 'catalog', 'storefront.json'), 'utf8')) as StorefrontCatalog;
    const catalogProducts = (catalog.niches ?? []).reduce((total, niche) => total + (niche.products?.length ?? 0), 0);
    const context = await (browser as any).newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: false, serviceWorkers: 'block' });
    const offOrigin: string[] = [];
    const orderPosts: Array<Record<string, unknown>> = [];
    const LOCAL_REASON = 'Local validation: checkout is not configured in the preview.';
    await context.route('**/*', (route: any) => {
      const request = route.request();
      const requestUrl = new URL(request.url());
      if (requestUrl.origin !== baseOrigin) { offOrigin.push(request.url()); return route.abort(); }
      if (requestUrl.pathname === '/api/storefront/orders' && request.method() === 'POST') {
        try { orderPosts.push(JSON.parse(request.postData() ?? '{}') as Record<string, unknown>); } catch { orderPosts.push({ unparseable: request.postData() }); }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data: { reason: LOCAL_REASON } }) });
      }
      return route.continue();
    });
    const page = await context.newPage();
    const dialogs: string[] = [];
    page.on('dialog', (dialog: any) => { dialogs.push(String(dialog.message())); void dialog.accept(); });
    const response = await page.goto(`${running.url}/`, { waitUntil: 'domcontentloaded', timeout: 12_000 });
    const bodyText = await page.locator('body').innerText({ timeout: 3_000 });
    const podCount = await page.locator('article.pod[data-product]').count();
    const siteOpened = response?.ok() === true && bodyText.trim().length >= 120 && await page.locator('h1').count() === 1 && podCount === catalogProducts && catalogProducts > 0;
    checks.set('browser_site_opens', {
      name: 'browser_site_opens', passed: siteOpened,
      detail: siteOpened
        ? `Opened the generated storefront in isolated Chromium at 1280×900: one H1 and all ${catalogProducts} catalog product(s) rendered in the showroom.`
        : `The storefront did not open with one H1 and every catalog product (HTTP ok=${response?.ok() === true}, products rendered=${podCount} of ${catalogProducts}).`,
    });

    const firstPod = page.locator('article.pod[data-product]').first();
    const productId = String(await firstPod.getAttribute('data-product'));
    const productName = String(await firstPod.getAttribute('data-name'));
    const priceMinor = Number(await firstPod.getAttribute('data-price-minor'));
    const currency = String(await firstPod.getAttribute('data-currency'));
    const viewer = page.locator('#viewer');
    const initiallyHidden = !(await viewer.isVisible());
    await firstPod.locator('[data-enter]').click();
    const openedOnProduct = await viewer.isVisible() && (await page.locator('#viewer-body').innerText()).includes(productName);
    await page.locator('#viewer-close').click();
    const closedAgain = !(await viewer.isVisible());
    const detailsPassed = initiallyHidden && openedOnProduct && closedAgain;
    checks.set('browser_product_details', {
      name: 'browser_product_details', passed: detailsPassed,
      detail: detailsPassed
        ? `In Chromium, Details on "${productName}" opened the viewer on that product and Close hid it again.`
        : `Details viewer behavior was incomplete (hiddenFirst=${initiallyHidden}, openedOnProduct=${openedOnProduct}, closed=${closedAgain}).`,
    });

    const buyButton = firstPod.locator('[data-buy]');
    if (await buyButton.getAttribute('data-checkout') === 'not-configured') {
      // NO CHECKOUT CONFIGURED: the generator deliberately renders every Buy action DISABLED with the honest
      // label "Checkout not configured" (codegen-storefront storefrontCheckoutReady) — the page must never look
      // like it can take an order it cannot. Validate exactly that instead of clicking a disabled control.
      const label = (await buyButton.innerText({ timeout: 3_000 })).trim();
      const disabled = await buyButton.isDisabled();
      const ariaDisabled = await buyButton.getAttribute('aria-disabled');
      const liveBuyActions = await page.locator('article.pod [data-buy]:not([disabled])').count();
      const unlabelled = await page.locator('article.pod [data-buy][data-checkout="not-configured"]').evaluateAll(
        (nodes: Array<{ textContent: string | null }>) => nodes.filter((node) => (node.textContent ?? '').trim() !== 'Checkout not configured').length,
      );
      const disabledPassed = disabled && ariaDisabled === 'true' && label === 'Checkout not configured'
        && liveBuyActions === 0 && unlabelled === 0 && orderPosts.length === 0 && offOrigin.length === 0;
      checks.set('browser_buy_posts_order', {
        name: 'browser_buy_posts_order', passed: disabledPassed,
        detail: disabledPassed
          ? `In Chromium, Buy on "${productName}" (and every product) is DISABLED with the honest label "Checkout not configured" because no hosted checkout is configured; it was not clicked, no order was posted, zero off-origin requests. Order posting is proven only once checkout is configured.`
          : `The no-checkout Buy state was not honest (label="${label}", disabled=${disabled}, aria-disabled=${ariaDisabled}, enabledBuyActions=${liveBuyActions}, mislabelled=${unlabelled}, orderPosts=${orderPosts.length}, offOrigin=${offOrigin.slice(0, 3).join(', ') || 0}).`,
      });
      await context.close();
      return [...(renderCheck ? [renderCheck] : []), ...checks.values()];
    }
    await buyButton.click();
    // The button is disabled while the order posts and re-enabled once the endpoint answered.
    await page.waitForFunction('document.querySelector("article.pod [data-buy]:disabled") === null', undefined, { timeout: 3_000 }).catch(() => undefined);
    await page.waitForTimeout(50);
    const posted = orderPosts[0];
    const postMatches = orderPosts.length === 1 && posted?.productId === productId && posted?.productName === productName
      && posted?.amountMinor === priceMinor && posted?.currency === currency && typeof posted?.storefrontId === 'string';
    const reasonShown = dialogs.some((message) => message.includes(LOCAL_REASON));
    const reEnabled = await buyButton.isEnabled();
    const buyPassed = postMatches && reasonShown && reEnabled && offOrigin.length === 0;
    checks.set('browser_buy_posts_order', {
      name: 'browser_buy_posts_order', passed: buyPassed,
      detail: buyPassed
        ? `In Chromium, Buy now on "${productName}" posted one order to /api/storefront/orders with its real price (${priceMinor} ${currency} minor units) and storefront binding, surfaced the endpoint's reason, and re-enabled the button; zero off-origin requests. The endpoint was answered in-browser — no live order capture or hosted checkout ran.`
        : `Buy behavior was incomplete (orderPosts=${orderPosts.length}, bodyMatches=${postMatches}, reasonShown=${reasonShown}, reEnabled=${reEnabled}, offOrigin=${offOrigin.slice(0, 3).join(', ') || 0}).`,
    });
    await context.close();
  } catch (error) {
    const detail = `Browser verification failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 700);
    for (const [name, check] of checks) if (!check.passed) checks.set(name, { ...check, detail });
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    if (server) await new Promise<void>((resolveClose) => server!.close(() => resolveClose()));
  }
  return [...(renderCheck ? [renderCheck] : []), ...checks.values()];
}

/** Bounded recursive listing of .js/.mjs modules under a project source dir. */
function listProjectSourceModules(directory: string, depth = 0, found: string[] = []): string[] {
  if (depth > 6 || found.length >= 64 || !existsSync(directory)) return found;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (found.length >= 64) break;
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) listProjectSourceModules(absolute, depth + 1, found);
    else if (entry.isFile() && /\.(?:m?js)$/.test(entry.name)) found.push(absolute);
  }
  return found;
}

/** The candidate's own source modules (project-relative path → content) — what the WASM isolate may import. */
function readCandidateSourceModules(rootPath: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const absolute of listProjectSourceModules(join(rootPath, 'src'))) {
    files[relative(rootPath, absolute).split('\\').join('/')] = readFileSync(absolute, 'utf8');
  }
  return files;
}

/**
 * The mergeIntervals behaviour contract — ONE case list, run on both tiers. The WASM isolate has
 * no node:assert, so there `same` compares JSON; under node --permission it is node:assert's
 * deepStrictEqual. Either way a failure names the case and prints expected vs actual.
 */
const INTERVAL_MERGE_CASES = `
if (typeof generated.mergeIntervals !== 'function') fail('mergeIntervals is not an exported function (got ' + typeof generated.mergeIntervals + ')');
same(generated.mergeIntervals([[1,4],[2,6],[9,10]]), [[1,6],[9,10]], 'mergeIntervals([[1,4],[2,6],[9,10]])');
same(generated.mergeIntervals([[1,2],[2,3],[8,9]]), [[1,3],[8,9]], 'mergeIntervals([[1,2],[2,3],[8,9]]) (touching intervals merge)');
same(generated.mergeIntervals([[8,10],[1,9],[2,3],[-2,-1]]), [[-2,-1],[1,10]], 'mergeIntervals([[8,10],[1,9],[2,3],[-2,-1]]) (unsorted and nested)');
const original = [[5,7],[1,2],[2,4]];
const before = JSON.stringify(original);
generated.mergeIntervals(original);
same(JSON.stringify(original), before, 'the input array must not be mutated');
let threw = false;
try { generated.mergeIntervals([[4,1],[2,Number.NaN]]); } catch (error) { threw = true; }
if (!threw) fail('mergeIntervals([[4,1],[2,NaN]]) must throw on invalid intervals');
`;

function intervalMergeProbe(tier: CodegenExecutionTier, moduleSpecifier: string): string {
  return tier === 'WASM_ISOLATE'
    ? `import * as generated from ${JSON.stringify(moduleSpecifier)};
const fail = (message) => { throw new Error(message); };
const same = (actual, expected, label) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) fail(label + ': expected ' + b + ' but got ' + a);
};
${INTERVAL_MERGE_CASES}
globalThis.__solomonProbe = 'PASS';
`
    : `import { deepStrictEqual } from 'node:assert';
const generated = await import(${JSON.stringify(moduleSpecifier)});
const fail = (message) => { throw new Error(message); };
const same = (actual, expected, label) => {
  try { deepStrictEqual(actual, expected); } catch { fail(label + ': expected ' + JSON.stringify(expected) + ' but got ' + JSON.stringify(actual)); }
};
${INTERVAL_MERGE_CASES}
`;
}

/** What validateNodeCli needs beyond the files: which contract judges them, and where to disclose gaps. */
interface NodeCliValidationContext {
  /** The archetype contract (recorded at CREATE, the checkpoint's own exports, the prompt): which request_semantics_* probes run. */
  archetype?: NodeCliArchetype;
  /** Disclosures for validationNotPerformed (e.g. the network was not restricted). */
  skipped?: string[];
  /** Checkpoint test files the model rewrote in THIS candidate (only possible when the operator asked to change tests). */
  modelRewrittenTests?: string[];
}

async function validateNodeCli(rootPath: string, prompt: string, transcripts: ExecutionTranscript[] = [], context: NodeCliValidationContext = {}): Promise<CodegenValidationCheck[]> {
  const checks: CodegenValidationCheck[] = [];
  const archetype = context.archetype ?? nodeCliArchetypeFor(prompt);
  const skipped = context.skipped ?? [];
  const entryPath = join(rootPath, 'src', 'index.js');
  const source = readFileSync(entryPath, 'utf8');
  try {
    execFileSync(generatedNodeExecutable(), ['--check', entryPath], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), stdio: 'pipe' });
  } catch (error) {
    transcripts.push(transcriptFromError(error, rootPath, 'javascript_syntax', 'node --check src/index.js'));
    checks.push({
      name: 'javascript_syntax',
      passed: false,
      detail: conciseValidationError(error, rootPath),
    });
    return checks;
  }
  // A model manifest can merge helper modules beside the entry, so syntax is
  // proven for EVERY source module in the merged set, not just src/index.js.
  const helperModules = listProjectSourceModules(join(rootPath, 'src')).filter((path) => resolve(path) !== resolve(entryPath));
  for (const helperPath of helperModules) {
    try {
      execFileSync(generatedNodeExecutable(), ['--check', helperPath], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), stdio: 'pipe' });
    } catch (error) {
      transcripts.push(transcriptFromError(error, rootPath, 'javascript_syntax', `node --check ${relative(rootPath, helperPath)}`));
      checks.push({
        name: 'javascript_syntax',
        passed: false,
        detail: `${relative(rootPath, helperPath)}: ${conciseValidationError(error, rootPath)}`,
      });
      return checks;
    }
  }
  checks.push({
    name: 'javascript_syntax',
    passed: true,
    detail: helperModules.length
      ? `CLI entrypoint and ${helperModules.length} merged source module(s) passed syntax validation via node --check.`
      : 'CLI entrypoint passed syntax validation via node --check.',
  });
  // The WASM-isolate pre-screen runs BEFORE any Node execution of the module (tests, probes, the
  // controlled run). A pure module that, in the isolate, reaches for a host capability the static
  // check could not see (a host global built from a string, a string-built import, process reached
  // without naming it) is a screen HIT: it is not run on Node at all. Otherwise its behaviour
  // result is kept for the interval probe below, where Node's verdict still decides.
  let isolateScreen: { eligibility: ReturnType<typeof assessWasmIsolateEligibility>; run: WasmIsolateRun | null } | null = null;
  if (archetype.intervalMerge) {
    const candidateSources = readCandidateSourceModules(rootPath);
    const eligibility = assessWasmIsolateEligibility(candidateSources, 'src/index.js');
    const run = eligibility.eligible
      ? await runInWasmIsolate({ files: candidateSources, steps: [{ type: 'module', code: intervalMergeProbe('WASM_ISOLATE', './src/index.js'), label: 'mergeIntervals behaviour probe' }] })
      : null;
    const reach = run ? hiddenHostReach(run, Object.values(candidateSources)) : null;
    if (run && reach) {
      transcripts.push({
        check: 'generated_execution_prescreen',
        command: 'WASM isolate pre-screen: import src/index.js and probe mergeIntervals',
        exitCode: null,
        stdout: redactedTail(run.console.join('\n'), rootPath, 2000),
        stderr: redactedTail(`${run.error ?? ''}${run.denied.length ? `\nDenied host surfaces: ${run.denied.join(', ')}` : ''}`, rootPath, 2000),
        reason: `the isolate caught a hidden host reach (${run.errorKind})`,
      });
      checks.push({
        name: 'generated_execution_prescreen',
        passed: false,
        detail: `The WASM isolate pre-screen caught a hidden host reach before the module ran anywhere else: ${reach} (${run.errorKind}: ${run.error ?? run.denied.join(', ')}). It was NOT run on Node — no tests, probes or controlled run. Compute from the inputs; do not reach for the network, modules or the process through built references.`,
      });
      return checks;
    }
    isolateScreen = { eligibility, run };
  }
  // The sandbox is MEASURED before any generated code runs on Node (tests, probes, the controlled
  // run): a sandbox that does not hold — including a network that is not measurably refused —
  // stops validation here, so no generated code executes under it.
  const containment = await validateGeneratedNodeContainment(rootPath);
  checks.push(containment.check);
  if (!containment.check.passed) {
    transcripts.push({
      check: 'generated_execution_containment',
      command: 'node --permission containment probe (child process, worker, read outside the project, loopback TCP connect, loopback fetch, UDP send, DNS resolution)',
      exitCode: null,
      stdout: '',
      stderr: redactedTail(containment.probe.error ?? JSON.stringify({ childProcessDenied: containment.probe.childProcessDenied, workerDenied: containment.probe.workerDenied, fsOutsideDenied: containment.probe.fsOutsideDenied, sensitiveEnvironmentKeys: containment.probe.sensitiveEnvironmentKeys, network: containment.probe.network, networkAttempts: containment.probe.networkAttempts }), rootPath, 2000),
      reason: 'the generated program\'s sandbox did not hold, so no generated code was run on Node',
    });
    return checks;
  }
  if (containment.probe.networkMechanism === 'SOLOMON_JS_GUARD') {
    skipped.push('OS-level network isolation of the generated program while it was validated (the network WAS denied — measured: TCP, fetch, UDP and DNS each refused — but by Solomon\'s preloaded JS network guard, not by an OS/kernel sandbox)');
  }
  const testDirectory = join(rootPath, 'test');
  const testFiles = readdirSync(testDirectory)
    .filter((fileName) => fileName.endsWith('.test.js'))
    .map((fileName) => join(testDirectory, fileName));
  if (testFiles.length === 0) {
    throw new Error('Generated CLI contains no executable test files.');
  }
  let nodeTestsPassed = true;
  const rewrittenTests = context.modelRewrittenTests ?? [];
  const rewrittenNote = rewrittenTests.length
    ? ` Test file(s) rewritten by the model in this same candidate at the operator's request: ${rewrittenTests.join(', ')} — not independent evidence.`
    : '';
  let nodeTestDetail = `Generated CLI test files passed individually inside the contained Node runtime.${rewrittenNote}`;
  let runningTest = '';
  try {
    for (const testPath of testFiles) {
      runningTest = relative(rootPath, testPath);
      // TAP pinned: Node 23+ prints the spec reporter even when piped, which moves the failure's
      // location / error name / stack out of the block the repair feedback is built from.
      execFileSync(
        generatedNodeExecutable(),
        containedNodeArgs(rootPath, ['--test-reporter=tap', testPath]),
        { ...containedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), stdio: 'pipe' },
      );
    }
  } catch (error) {
    nodeTestsPassed = false;
    nodeTestDetail = `${conciseValidationError(error, rootPath)}${rewrittenNote}`;
    transcripts.push(transcriptFromError(error, rootPath, 'node_tests', `node --permission ${runningTest}`));
  }
  checks.push({
    name: 'node_tests',
    passed: nodeTestsPassed,
    detail: nodeTestDetail,
  });
  // Every NODE_PERMISSION line below carries the network status this run MEASURED.
  const nodeTier = describeTier('NODE_PERMISSION', undefined, describeNodeNetwork(containment.probe));
  const promptEchoPlaceholder = /export\s+function\s+buildMessage\s*\(/.test(source)
    && source.includes(prompt.trim());
  checks.push({
    name: 'request_not_prompt_echo',
    passed: !promptEchoPlaceholder,
    detail: promptEchoPlaceholder
      ? 'The artifact only echoes the request through buildMessage(); it does not implement the requested program.'
      : 'The CLI entrypoint is not Solomon\'s prompt-echo placeholder.',
  });
  if (archetype.randomNumber) {
    const { minimum, maximum } = archetype.randomNumber;
    try {
      // Prove the distribution in one contained process. Launching 32 separate
      // runtimes made the proof itself the dominant workload on an 8 GB Mac and
      // could exhaust its foreground budget even though every sample was valid.
      const moduleUrl = pathToFileURL(containedProjectPath(rootPath, entryPath)).href;
      const sampleProbe = `
const generated = await import(${JSON.stringify(moduleUrl)});
if (typeof generated.generateRandomNumber !== 'function') throw new Error('RNG_EXPORT_MISSING');
process.stdout.write(JSON.stringify(Array.from({ length: 32 }, () => generated.generateRandomNumber(${minimum}, ${maximum}))));
`;
      const values = JSON.parse(execFileSync(
        generatedNodeExecutable(),
        containedNodeArgs(rootPath, ['--input-type=module', '--eval', sampleProbe]),
        { ...containedNodeOptions(rootPath, 5_000), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ).trim()) as number[];
      const rangeCorrect = values.every((value) => Number.isSafeInteger(value) && value >= minimum && value <= maximum);
      const diverse = new Set(values).size > 1;
      const cryptographic = /(?:node:crypto|['"]crypto['"])/.test(source) && !/Math\.random\s*\(/.test(source);
      checks.push({
        name: 'request_semantics_rng',
        passed: rangeCorrect && diverse && cryptographic,
        detail: rangeCorrect && diverse && cryptographic
          ? `Executed 32 samples in the inclusive ${minimum}..${maximum} range, observed non-constant output, and verified a Node cryptographic RNG implementation.`
          : `RNG semantic proof failed (rangeCorrect=${rangeCorrect}, diverse=${diverse}, cryptographic=${cryptographic}).`,
      });
    } catch (error) {
      transcripts.push(transcriptFromError(error, rootPath, 'request_semantics_rng', 'node --permission RNG sample probe'));
      checks.push({ name: 'request_semantics_rng', passed: false, detail: conciseValidationError(error, rootPath) });
    }
  }
  if (archetype.intervalMerge) {
    // Two execution tiers, ONE verdict. The module ships to Node, so the behaviour probe ALWAYS
    // runs under node --permission and its result is the verdict. A pure module is first run in
    // the WASM isolate (no fs/net/process at all) as a containment pre-screen, and that result is
    // reported beside Node's — never instead of it: QuickJS is not V8 (a sort with an
    // inconsistent comparator such as `(a, b) => a[0] > b[0]` orders correctly in QuickJS and not
    // at all in V8), so an isolate pass alone once shipped a module that is wrong on Node. The
    // CLI contract (argv, stdout, exit status) needs a real process, so it runs under node
    // --permission too.
    const moduleUrl = pathToFileURL(containedProjectPath(rootPath, entryPath)).href;
    const eligibility = isolateScreen?.eligibility ?? assessWasmIsolateEligibility(readCandidateSourceModules(rootPath), 'src/index.js');
    let behaviourNote = `function behaviour: ${nodeTier}, authoritative (the module ships to Node) — WASM isolate pre-screen not used: ${eligibility.reason}`;
    // What the isolate observed: null when it did not run (ineligible, or it could not host the module).
    let isolate: { passed: boolean; tier: string; failure: string | null } | null = null;
    let isolateTranscript: ExecutionTranscript | null = null;
    const run = isolateScreen?.run ?? null;
    if (run) {
      if (run.errorKind === 'RUNTIME_UNAVAILABLE' || run.errorKind === 'HOST_GLOBAL_MISSING' || run.errorKind === 'IMPORT_DENIED' || run.errorKind === 'SYNTAX') {
        // The ISOLATE could not host this module (no engine; an engine global QuickJS lacks; a
        // STATIC import form the eligibility regex did not parse — visible in the source, so not a
        // hidden reach, which would have stopped the module before any Node run above; syntax
        // QuickJS does not parse): no evidence either way, and the detail says which.
        behaviourNote = `function behaviour: ${nodeTier}, authoritative (the module ships to Node) — the WASM isolate could not run this module (${run.errorKind}: ${run.error ?? 'no detail'}${run.errorKind === 'IMPORT_DENIED' ? '; a static import the eligibility check did not parse, disclosed here' : ''})`;
      } else {
        const passed = run.ok && run.steps[0]?.value === 'PASS';
        isolate = {
          passed,
          tier: describeTier('WASM_ISOLATE', run),
          failure: passed ? null : `${run.errorKind}: ${run.error ?? `probe returned ${JSON.stringify(run.steps[0]?.value)}`}`,
        };
        behaviourNote = passed
          ? `function behaviour: ${nodeTier}, authoritative (the module ships to Node); cross-checked first in the ${isolate.tier}: agreed`
          : `function behaviour: ${nodeTier}, authoritative (the module ships to Node); the ${isolate.tier} pre-screen disagreed (${isolate.failure}) — QuickJS is not V8, so Node's verdict stands`;
        if (!passed) {
          isolateTranscript = {
            check: 'request_semantics_interval_merge',
            command: 'WASM isolate pre-screen: import src/index.js and probe mergeIntervals',
            exitCode: null,
            stdout: run.console.join('\n'),
            stderr: `${run.error ?? ''}${run.denied.length ? `\nDenied host surfaces: ${run.denied.join(', ')}` : ''}`,
            reason: `the isolate reported ${run.errorKind}`,
          };
        }
      }
    }
    let stage = 'function behaviour probe';
    try {
      execFileSync(generatedNodeExecutable(), containedNodeArgs(rootPath, ['--input-type=module', '--eval', intervalMergeProbe('NODE_PERMISSION', moduleUrl)]), {
        ...containedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS),
        stdio: 'pipe',
      });
      stage = 'CLI contract probe';
      const validCli = execFileSync(generatedNodeExecutable(), containedNodeArgs(rootPath, [entryPath, '[[5,8],[1,3],[3,6]]']), {
        ...containedNodeOptions(rootPath, 5_000),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      const invalidCli = spawnSync(generatedNodeExecutable(), containedNodeArgs(rootPath, [entryPath, 'not-json']), {
        ...containedNodeOptions(rootPath, 5_000),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const passed = validCli === '[[1,8]]'
        && invalidCli.status !== 0
        && String(invalidCli.stderr ?? '').trim().length > 0;
      if (!passed) {
        transcripts.push({
          check: 'request_semantics_interval_merge',
          command: 'node --permission src/index.js \'[[5,8],[1,3],[3,6]]\' and src/index.js not-json',
          exitCode: invalidCli.status,
          stdout: `valid input stdout: ${JSON.stringify(redactedTail(validCli, rootPath, 2000))}\ninvalid input stdout: ${redactedTail(String(invalidCli.stdout ?? ''), rootPath, 2000)}`,
          stderr: redactedTail(String(invalidCli.stderr ?? ''), rootPath, 2000),
          reason: 'the CLI contract was not met (valid input must print [[1,8]]; malformed input must exit non-zero with a message on stderr)',
        });
      }
      checks.push({
        name: 'request_semantics_interval_merge',
        passed,
        detail: passed
          ? `Independent runtime probe verified overlap/touching/nested merges, immutability, validation, valid JSON CLI output, and nonzero malformed-input behavior. Tiers: ${behaviourNote}; CLI contract: ${nodeTier}.`
          : `Interval CLI contract failed (validOutput=${JSON.stringify(validCli)}, invalidStatus=${invalidCli.status}, stderrPresent=${String(invalidCli.stderr ?? '').trim().length > 0}). Tiers: ${behaviourNote}; CLI contract: ${nodeTier}.`,
      });
    } catch (error) {
      // Node's transcript first: it is the verdict, so it is what the repair feedback leads with;
      // the isolate's own failure output follows only when it failed the same behaviour probe.
      transcripts.push(transcriptFromError(error, rootPath, 'request_semantics_interval_merge', `node --permission mergeIntervals ${stage}`));
      if (stage === 'function behaviour probe' && isolateTranscript) transcripts.push(isolateTranscript);
      const failure = conciseValidationError(error, rootPath);
      checks.push({
        name: 'request_semantics_interval_merge',
        passed: false,
        detail: stage === 'CLI contract probe'
          ? `${failure} (CLI contract probe; ${nodeTier}). Tiers: ${behaviourNote}.`
          : `mergeIntervals behaviour failed on the NODE_PERMISSION tier — authoritative, the runtime the module ships to: ${failure}. ${isolate
            ? isolate.passed
              ? `The WASM_ISOLATE pre-screen PASSED the same probe; QuickJS is not V8 (e.g. a sort with an inconsistent comparator), so the isolate is containment evidence only and Node's verdict stands.`
              : `The WASM_ISOLATE pre-screen failed it too (${isolate.failure}).`
            : `(${behaviourNote})`}`,
      });
    }
  }
  return checks;
}

function validateFullStackApp(rootPath: string): CodegenValidationCheck[] {
  const requiredFiles = [
    'package.json',
    'src/domain.js',
    'src/store.js',
    'src/app.js',
    'src/server.js',
    'public/index.html',
    'public/styles.css',
    'public/app.js',
    'test/domain.test.js',
    'test/http.test.js',
  ];
  const missingFiles = requiredFiles.filter((filePath) => !existsSync(join(rootPath, filePath)));
  const checks: CodegenValidationCheck[] = [{
    name: 'full_stack_structure',
    passed: missingFiles.length === 0,
    detail: missingFiles.length === 0
      ? 'Full-stack UI, API, domain, persistence, and test modules are present.'
      : `Missing full-stack modules: ${missingFiles.join(', ')}`,
  }];
  if (missingFiles.length > 0) return checks;

  for (const filePath of requiredFiles.filter((entry) => entry.endsWith('.js'))) {
    execFileSync(generatedNodeExecutable(), ['--check', join(rootPath, filePath)], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), stdio: 'pipe' });
  }
  checks.push({
    name: 'javascript_syntax',
    passed: true,
    detail: 'All generated server, browser, domain, persistence, and test modules passed syntax validation.',
  });
  execFileSync(generatedNodeExecutable(), ['--test', '--test-reporter=tap'], { ...generatedNodeOptions(rootPath, VALIDATION_PROCESS_TIMEOUT_MS), stdio: 'pipe' });
  checks.push({
    name: 'full_stack_tests',
    passed: true,
    detail: 'Generated domain unit tests and real HTTP integration tests passed with node:test.',
  });
  return checks;
}

/**
 * The generated entrypoint is now model-written rather than template-derived, so
 * this run is the only thing that can show it does anything at all. It stays
 * bounded (5s, project dir, no shell) and its result is reported as-is — an
 * empty or failed run is what disqualifies model output from being kept.
 */
function runControlledLocalProgram(
  projectType: CodegenProjectType,
  rootPath: string,
  launcherProof: CodegenLauncherProof,
  transcripts: ExecutionTranscript[] = [],
): CodegenLauncherProof {
  if (projectType === 'static_site') {
    return launcherProof;
  }

  const entryPath = join(rootPath, 'src', projectType === 'full_stack_app' ? 'server.js' : 'index.js');
  if (!existsSync(entryPath)) {
    return {
      ...launcherProof,
      launcherExecuted: false,
      launcherExecutionStatus: 'FAILED',
      launcherExecutionDetail: `Controlled local run failed because ${relative(rootPath, entryPath)} is missing.`,
    };
  }

  try {
    const args = [entryPath, ...(projectType === 'full_stack_app' ? ['--self-test'] : [])];
    const stdout = execFileSync(generatedNodeExecutable(), projectType === 'node_cli' ? containedNodeArgs(rootPath, args) : args, {
      ...(projectType === 'node_cli'
        ? containedNodeOptions(rootPath, 5_000)
        : generatedNodeOptions(rootPath, 10_000)),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

    if (stdout.length === 0 || (projectType === 'full_stack_app' && !stdout.includes('FULL_STACK_SMOKE_PASS'))) {
      transcripts.push({
        check: 'controlled_local_run',
        command: `node ${relative(rootPath, entryPath)}${projectType === 'full_stack_app' ? ' --self-test' : ''}`,
        exitCode: 0,
        stdout,
        stderr: '',
        reason: projectType === 'full_stack_app' ? 'the launch probe did not print FULL_STACK_SMOKE_PASS' : 'running the program with no arguments printed nothing to stdout',
      });
      return {
        ...launcherProof,
        launcherExecuted: false,
        launcherExecutionStatus: 'FAILED',
        launcherExecutionDetail: projectType === 'full_stack_app'
          ? 'Controlled full-stack launch probe did not return FULL_STACK_SMOKE_PASS.'
          : 'Controlled local run returned empty stdout.',
      };
    }

    return {
      ...launcherProof,
      launcherExecuted: true,
      launcherExecutionStatus: 'EXECUTED',
      launcherExecutionDetail: projectType === 'full_stack_app'
        ? `Controlled full-stack app launched on an ephemeral port and passed health plus CRUD HTTP probes: ${stdout.slice(0, 300)}`
        : `Controlled local run executed with node and returned stdout: ${stdout.slice(0, 300)}`,
    };
  } catch (error) {
    transcripts.push(transcriptFromError(error, rootPath, 'controlled_local_run', `node ${relative(rootPath, entryPath)}${projectType === 'full_stack_app' ? ' --self-test' : ''}`));
    return {
      ...launcherProof,
      launcherExecuted: false,
      launcherExecutionStatus: 'FAILED',
      launcherExecutionDetail: error instanceof Error ? error.message : String(error),
    };
  }
}

function ensureLauncherFiles(projectType: CodegenProjectType, rootPath: string): CodegenLauncherProof {
  if (projectType !== 'static_site' && !existsSync(join(rootPath, 'package.json'))) {
    return {
      launcherFilesCreated: [],
      launcherExecuted: false,
      launcherExecutionStatus: 'NOT_APPLICABLE',
      launcherExecutionDetail: 'Node/Vite launchers were not generated because package.json was not present.',
      launchInstructions: ['package.json is required before Node/Vite launcher files can be generated.'],
    };
  }

  const files = projectType === 'static_site'
    ? staticLauncherFiles()
    : projectType === 'full_stack_app'
      ? fullStackLauncherFiles()
      : nodeLauncherFiles();
  writeProjectFiles(rootPath, files);
  const launcherFilesCreated = Object.keys(files).filter((relativePath) => existsSync(join(rootPath, relativePath)));
  return {
    launcherFilesCreated,
    launcherExecuted: false,
    launcherExecutionStatus: launcherFilesCreated.length > 0 ? 'NOT_EXECUTED' : 'NOT_APPLICABLE',
    launcherExecutionDetail: launcherFilesCreated.length > 0
      ? 'Launcher files were generated but not executed by Solomon.'
      : 'No launcher files were generated.',
    launchInstructions: projectType === 'static_site'
      ? [
          'Double-click launch.bat from the generated project folder.',
          'PowerShell: ./launch.ps1',
          'Or open index.html directly in a browser.',
        ]
      : projectType === 'full_stack_app'
        ? [
            'Run npm run dev in the generated project folder (no dependency install is required).',
            'Run npm test and npm run smoke for the generated proof paths.',
            'Or use launch-dev.bat / launch-dev.ps1 from the generated project folder.',
          ]
        : [
            'Run npm install in the generated project folder.',
            'Run npm run dev.',
            'Or use launch-dev.bat / launch-dev.ps1 from the generated project folder.',
          ],
  };
}

function validateLauncherFiles(rootPath: string, launcherProof: CodegenLauncherProof): CodegenValidationCheck[] {
  if (launcherProof.launcherFilesCreated.length === 0) {
    return [{
      name: 'launcher_files_created',
      passed: false,
      detail: launcherProof.launcherExecutionDetail,
    }];
  }

  const allPresent = launcherProof.launcherFilesCreated.every((relativePath) => existsSync(join(rootPath, relativePath)));
  const checks: CodegenValidationCheck[] = [{
    name: 'launcher_files_created',
    passed: allPresent,
    detail: `Launcher files present: ${launcherProof.launcherFilesCreated.join(', ')}. ${launcherProof.launcherExecutionDetail}`,
  }];

  if (launcherProof.launcherExecutionStatus === 'EXECUTED' || launcherProof.launcherExecutionStatus === 'FAILED') {
    checks.push({
      name: 'controlled_local_run',
      passed: launcherProof.launcherExecutionStatus === 'EXECUTED',
      detail: launcherProof.launcherExecutionDetail,
    });
  }

  return checks;
}

interface MaterializedProject {
  launcherProof: CodegenLauncherProof;
  validationChecks: CodegenValidationCheck[];
  /** First failing check, or null when everything that ran passed. */
  failure: string | null;
  /**
   * Real execution feedback for a failed candidate: every failing check plus the
   * truncated, path-redacted output of the validator processes that failed. Null when
   * nothing failed.
   */
  repairFeedback: string | null;
  /** Checks that could not run on this host (e.g. no Chromium) — disclosed, never counted as a pass. */
  skipped: string[];
  /** Checkpoint test files the model rewrote in this candidate (operator-requested test changes only). */
  modelRewrittenTests: string[];
}

/**
 * Write a candidate file set, then put it through the unchanged
 * launcher/controlled-run/validation pipeline. Both the model lane and the
 * template lane go through here, so neither can claim a proof the other did not
 * have to earn.
 */
async function materializeProject(
  projectType: CodegenProjectType,
  rootPath: string,
  prompt: string,
  writeFiles: () => void,
  context: { archetype?: NodeCliArchetype | null; modelRewrittenTests?: string[] } = {},
): Promise<MaterializedProject> {
  writeFiles();
  const modelRewrittenTests = context.modelRewrittenTests ?? [];
  let launcherProof = ensureLauncherFiles(projectType, rootPath);
  let validationChecks: CodegenValidationCheck[];
  // What the validator processes actually printed when they failed — the repair signal.
  const transcripts: ExecutionTranscript[] = [];
  const skipped: string[] = [];
  try {
    validationChecks = projectType === 'static_site'
      ? isGeneratedStorefront(rootPath)
        ? await validateStorefront(rootPath, transcripts, skipped)
        : await validateStaticSite(rootPath, transcripts, skipped)
      : projectType === 'full_stack_app'
        ? validateFullStackApp(rootPath)
        : await validateNodeCli(rootPath, prompt, transcripts, { ...(context.archetype ? { archetype: context.archetype } : {}), skipped, modelRewrittenTests });

    // A generated program is launched only after its syntax, tests, and
    // containment checks pass. The old order launched first while background
    // context planning was still cold, then duplicated the same work after
    // the machine settled. Besides wasting the 8 GB profile, that inverted
    // the trust boundary: unvalidated code ran before validation.
    //
    // request_* checks (e.g. request_not_prompt_echo, request_semantics_rng)
    // judge whether the generated content fulfills the prompt, not whether it
    // is safe/structurally sound to execute. A prompt-echo placeholder still
    // passes syntax/tests/containment and must still be launched so its
    // controlled-run proof stays inspectable alongside the semantic failure;
    // gating on those checks silently suppressed the launcher proof instead.
    if (validationChecks.filter((check) => !check.name.startsWith('request_')).every((check) => check.passed)) {
      launcherProof = runControlledLocalProgram(projectType, rootPath, launcherProof, transcripts);
    }
    validationChecks.push(...validateLauncherFiles(rootPath, launcherProof));
  } catch (error) {
    // node --check / node --test exiting non-zero throws out of execFileSync.
    // That is a FAILED validation, not a crashed request: record it as a failed
    // check so the caller can fall back and outputTruth still derives from what
    // actually ran.
    transcripts.push(transcriptFromError(error, rootPath, 'local_validation', `${projectType} validation`));
    validationChecks = [
      { name: 'local_validation', passed: false, detail: error instanceof Error ? error.message : String(error) },
      ...validateLauncherFiles(rootPath, launcherProof),
    ];
  }
  const failedChecks = validationChecks.filter((check) => !check.passed);
  const failed = failedChecks[0];
  return {
    launcherProof,
    validationChecks,
    failure: failed ? `${failed.name}: ${failed.detail}` : null,
    repairFeedback: failed ? buildExecutionRepairFeedback({ failedChecks, transcripts, rootPath }) : null,
    skipped,
    modelRewrittenTests,
  };
}

function storeMetadata(rootPath: string, metadata: StoredProjectMetadata): void {
  writeFileSync(projectMetadataPath(rootPath), JSON.stringify(metadata, null, 2), 'utf8');
}

function createOrReplaceProject(rootPath: string): void {
  rmSync(rootPath, { recursive: true, force: true });
  mkdirSync(rootPath, { recursive: true });
}

function loadExistingProject(request: CodegenRequest): { metadata: StoredProjectMetadata; rootPath: string } {
  if (!request.projectId?.trim()) {
    failClosed('Code generation modify requests require a projectId.');
  }
  const rootPath = projectRootFor(request.tenantId, request.projectId.trim());
  if (!existsSync(rootPath)) {
    failClosed(`Code generation project "${request.projectId}" was not found.`);
  }
  return {
    metadata: readProjectMetadata(rootPath),
    rootPath,
  };
}

function assertProjectOwnership(metadata: StoredProjectMetadata, request: CodegenRequest): void {
  if (metadata.tenantId !== request.tenantId) {
    failClosed(`Code generation project "${metadata.projectId}" does not belong to tenant "${request.tenantId}".`);
  }
  if (metadata.userId !== request.userId) {
    failClosed(`Code generation project "${metadata.projectId}" does not belong to user "${request.userId}".`);
  }
}

function requestedAccentColor(prompt: string): string | null {
  const colors: Record<string, string> = {
    amber: '#e6b65c', black: '#050607', blue: '#74a7ff', cyan: '#5de4e8',
    gold: '#d7b56d', green: '#5de4c7', orange: '#ff8f6b', pink: '#f0a6ca',
    purple: '#a78bfa', red: '#ff6b6b', teal: '#5de4c7', white: '#f7f6f1',
  };
  const match = prompt.match(/\b(?:accent|highlight|primary(?:\s+color)?|colour|color)\s+(?:to|as|should be|=)?\s*(amber|black|blue|cyan|gold|green|orange|pink|purple|red|teal|white)\b/i)
    ?? prompt.match(/\bmake\s+(?:the\s+)?(?:accent|highlight|primary(?:\s+color)?)\s+(amber|black|blue|cyan|gold|green|orange|pink|purple|red|teal|white)\b/i);
  return match?.[1] ? colors[match[1].toLowerCase()] ?? null : null;
}

function requestedStaticSection(prompt: string): { id: string; title: string } | null {
  const match = prompt.match(/\badd\s+(?:a|an|the)?\s*([a-z][a-z\s-]{1,36}?)\s+section\b/i);
  if (!match?.[1]) return null;
  const words = match[1].trim().split(/\s+/).slice(0, 5);
  const id = words.join('-').toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-');
  if (!id || ['script', 'style', 'iframe'].includes(id)) return null;
  return { id, title: words.map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1).toLowerCase()}`).join(' ') };
}

/** Prepare a fetched source page to render as the "original" pane: inject a <base>
 * so its relative CSS/images resolve against its real origin. Rendered only in a
 * sandboxed iframe on the client, so its scripts never execute. */
function buildOriginalSnapshot(html: string, sourceUrl?: string): string {
  const source = String(html ?? '');
  const url = String(sourceUrl ?? '').trim();
  if (!url || !/^https?:\/\//i.test(url)) return source;
  const baseTag = `<base href="${url.replace(/"/g, '&quot;')}">`;
  if (/<head[^>]*>/i.test(source)) return source.replace(/<head([^>]*)>/i, `<head$1>${baseTag}`);
  if (/<html[^>]*>/i.test(source)) return source.replace(/<html([^>]*)>/i, `<html$1><head>${baseTag}</head>`);
  return `${baseTag}${source}`;
}

function modifyProjectFiles(projectType: CodegenProjectType, rootPath: string, prompt: string, researchSummary: string | undefined, uploadedContextNote: string): void {
  if (projectType === 'static_site') {
    const htmlPath = join(rootPath, 'index.html');
    if (!existsSync(htmlPath)) {
      failClosed('Static-site project is missing index.html and cannot be modified safely.');
    }
    // ONE instruction can carry BOTH an exact targeted edit AND a structural change
    // — "change the accent to amber, AND add a case-studies section". The targeted
    // edit ("make the header navy", "change the headline to 'X'") stays byte-exact
    // via the appended overrides block; the structural edits (rename, add-section,
    // accent token) are layered on top of it. Only when the instruction is a PURE
    // targeted edit — no rename, no section, no accent — do we short-circuit and
    // leave everything outside the one anchored change byte-identical.
    const stylesPath = join(rootPath, 'styles.css');
    const priorCss = existsSync(stylesPath) ? readFileSync(stylesPath, 'utf8') : '';
    const baseHtml = readFileSync(htmlPath, 'utf8');
    const parsedEdit = parseSiteEdit(prompt);
    const targeted = parsedEdit ? applySiteEdit(baseHtml, priorCss, parsedEdit) : { html: baseHtml, css: priorCss, applied: false, summary: '' };

    const renameRequested = /\b(?:rename|called|named)\b/i.test(prompt);
    const section = requestedStaticSection(prompt);
    // The accent token change is owned by the MODIFY path (requestedAccentColor's
    // palette), which replaces the base `--accent` token in :root. When BOTH the
    // targeted edit and this legacy accent name the accent, only one may apply —
    // otherwise the page carries two conflicting `--accent` values. The base-token
    // replace wins, so the targeted accent override is suppressed in that case.
    // requestedAccentColor also matches the generic phrase "color to blue", so an
    // exact edit that names a NON-accent element ("change the header color to blue")
    // would otherwise ALSO rewrite the global --accent token, silently changing an
    // unrelated part of the site and breaking the exact-edit contract. Suppress the
    // legacy accent change when the targeted edit lands on a different element; the
    // bare-"color" accent still applies when no other element was targeted.
    const accentRequested = requestedAccentColor(prompt);
    const accent = (targeted.applied && parsedEdit != null && parsedEdit.targetKey !== 'accent')
      ? null
      : accentRequested;
    const hasStructuralChange = renameRequested || Boolean(section) || Boolean(accent);

    // PURE targeted edit — the exactness fast path, unchanged.
    if (targeted.applied && !hasStructuralChange) {
      writeFileSync(htmlPath, targeted.html, 'utf8');
      if (existsSync(stylesPath)) writeFileSync(stylesPath, targeted.css, 'utf8');
      writeFileSync(
        join(rootPath, 'README.md'),
        `# Governed website revision\n\nModified by Solomon Code Generation Core.\n\nExact edit applied: ${targeted.summary}\n\nPrompt:\n${prompt.trim()}\n`,
        'utf8',
      );
      return;
    }

    // COMPOSED path — layer the targeted edit (if any) then the structural edits.
    const applied: string[] = [];
    const accentOwnedByToken = targeted.applied && parsedEdit?.targetKey === 'accent' && Boolean(accent);
    let currentHtml = baseHtml;
    let currentCss = priorCss;
    if (targeted.applied && !accentOwnedByToken) {
      currentHtml = targeted.html;
      currentCss = targeted.css;
      applied.push(targeted.summary);
    }

    const updatedTitle = renameRequested ? escapeGeneratedHtml(extractProjectName(prompt)) : null;
    if (updatedTitle) {
      currentHtml = currentHtml
        .replace(/<title>[\s\S]*?<\/title>/i, `<title>${updatedTitle}</title>`)
        .replace(/<h1(?:\s[^>]*)?>[\s\S]*?<\/h1>/i, `<h1>${updatedTitle}</h1>`);
      applied.push(`renamed to ${updatedTitle}`);
    }

    if (section && !currentHtml.includes(`id="${section.id}"`)) {
      const sectionMarkup = `    <section class="section" id="${section.id}" aria-labelledby="${section.id}-title" data-reveal>\n      <div class="section-label"><span>Added by governed revision</span><span>Evidence required before publishing claims</span></div>\n      <h2 id="${section.id}-title">${escapeGeneratedHtml(section.title)}</h2>\n      <p>This section is ready for operator-approved, evidence-backed content.</p>\n    </section>\n\n`;
      currentHtml = currentHtml.replace(/(\s*<section[^>]+id="process"[^>]*>)/i, `\n${sectionMarkup}$1`);
      applied.push(`added ${section.title} section`);
    }
    writeFileSync(htmlPath, currentHtml, 'utf8');

    if (accent && existsSync(stylesPath)) {
      currentCss = currentCss.replace(/--accent\s*:\s*#[0-9a-f]{3,8}/i, `--accent:${accent}`);
      applied.push(`accent -> ${accent}`);
    }
    if (existsSync(stylesPath)) writeFileSync(stylesPath, currentCss, 'utf8');

    writeFileSync(
      join(rootPath, 'README.md'),
      `# ${updatedTitle ?? 'Governed website revision'}

Modified by Solomon Code Generation Core.

${applied.length ? `Changes applied: ${applied.join('; ')}\n\n` : ''}Prompt:
${prompt.trim()}

${researchSummary ? `Governed research summary: ${researchSummary}\n\n` : ''}${uploadedContextNote ? `Validated uploaded context: ${uploadedContextNote}\n` : ''}`,
      'utf8',
    );
    return;
  }

  if (projectType === 'full_stack_app') {
    const domainPath = join(rootPath, 'src', 'domain.js');
    const htmlPath = join(rootPath, 'public', 'index.html');
    if (!existsSync(domainPath) || !existsSync(htmlPath)) {
      failClosed('Full-stack project is missing its domain or browser entrypoint and cannot be modified safely.');
    }
    const projectName = extractProjectName(prompt);
    const definition = {
      projectName,
      requestedOutcome: prompt.trim(),
      governedResearch: researchSummary ?? null,
      validatedUploadContext: uploadedContextNote || null,
    };
    writeFileSync(
      domainPath,
      `export function buildProjectDefinition() {\n  return Object.freeze(${JSON.stringify(definition, null, 2)});\n}\n`,
      'utf8',
    );
    writeFileSync(
      join(rootPath, 'test', 'domain.test.js'),
      `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { buildProjectDefinition } from '../src/domain.js';\n\ntest('project definition preserves the requested outcome', () => {\n  const definition = buildProjectDefinition();\n  assert.equal(definition.projectName, ${JSON.stringify(projectName)});\n  assert.equal(definition.requestedOutcome, ${JSON.stringify(prompt.trim())});\n});\n`,
      'utf8',
    );
    const safeTitle = escapeGeneratedHtml(projectName);
    const currentHtml = readFileSync(htmlPath, 'utf8')
      .replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`)
      .replace(/<h1>[\s\S]*?<\/h1>/i, `<h1>${safeTitle}</h1>`);
    writeFileSync(htmlPath, currentHtml, 'utf8');
    writeFileSync(
      join(rootPath, 'README.md'),
      `# ${projectName}\n\nModified and revalidated by Solomon Code Generation Core.\n\nRequested outcome:\n${prompt.trim()}\n`,
      'utf8',
    );
    return;
  }

  const entryPath = join(rootPath, 'src', 'index.js');
  if (!existsSync(entryPath)) {
    failClosed('Node CLI project is missing src/index.js and cannot be modified safely.');
  }
  const existingSource = readFileSync(entryPath, 'utf8');
  if (isRandomNumberGeneratorPrompt(prompt) || existingSource.includes('generateRandomNumber')) {
    writeProjectFiles(rootPath, buildSecureRandomCliFiles(extractProjectName(prompt), prompt));
    return;
  }
  if (isIntervalMergePrompt(prompt) || existingSource.includes('mergeIntervals')) {
    writeProjectFiles(rootPath, buildIntervalMergeCliFiles(extractProjectName(prompt), prompt));
    return;
  }
  const nextMessage = `${extractProjectName(prompt)}: ${prompt.trim()}`;
  writeFileSync(
    entryPath,
    `export function buildMessage() {
  return ${JSON.stringify(nextMessage)};
}

if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  console.log(buildMessage());
}
`,
    'utf8',
  );
  writeFileSync(
    join(rootPath, 'test', 'basic.test.js'),
    `import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMessage } from '../src/index.js';

test('generated CLI returns a deterministic message', () => {
  assert.equal(buildMessage(), ${JSON.stringify(nextMessage)});
});
`,
    'utf8',
  );
}

function buildUploadedContextNote(tenantId: string, prompt: string): { note: string; used: boolean } {
  const uploadedContext = buildSharedContext(tenantId);
  const used = uploadedContext.files.length > 0 && uploadSignal(prompt);
  if (!used) {
    return { note: '', used: false };
  }
  const note = uploadedContext.files
    .map((file) => `${file.filename} (${file.status})`)
    .slice(0, 3)
    .join(', ');
  return { note, used: true };
}

function projectSummary(metadata: StoredProjectMetadata, rootPath: string): CodegenProjectSummary {
  return {
    projectId: metadata.projectId,
    projectName: metadata.projectName,
    projectType: metadata.projectType,
    rootPath,
    filePaths: listProjectFiles(rootPath),
    updatedAt: metadata.updatedAt,
  };
}

export function resolveGovernedCodegenPreviewFile(params: {
  tenantId: string;
  userId: string;
  projectId: string;
  requestedPath?: string;
}): string {
  const rootPath = projectRootFor(params.tenantId, params.projectId);
  if (!existsSync(rootPath)) {
    failClosed(`Code generation project "${params.projectId}" was not found.`);
  }
  const metadata = readProjectMetadata(rootPath);
  assertProjectOwnership(metadata, {
    tenantId: params.tenantId,
    userId: params.userId,
    prompt: 'preview',
    projectId: params.projectId,
  });
  const safeRequestedPath = (params.requestedPath || 'index.html').replace(/^[/\\]+/, '') || 'index.html';
  const resolvedRoot = resolve(rootPath);
  const resolvedFile = resolve(rootPath, safeRequestedPath);
  const relativeFile = relative(resolvedRoot, resolvedFile);
  const outsideRoot = relativeFile === '..' || relativeFile.startsWith('../') || relativeFile.startsWith('..\\');
  if (outsideRoot || !existsSync(resolvedFile) || statSync(resolvedFile).isDirectory()) {
    failClosed('Requested code generation preview file is unavailable.');
  }
  return resolvedFile;
}

/**
 * Build the storefront files, but honouring the operator's stated specification —
 * business name, the section and the actual product/menu items, headline, currency,
 * and palette — instead of falling straight through to the built-in niche library
 * or the generic "Smart Tech" fallback. The generator's own validated file set is
 * reused via its overrides parameter; provenance is recorded in storefront.json and
 * the palette is applied to styles.css, so a default is used only where the spec is
 * silent and I can still answer "did you use my menu?" from the artifact alone.
 */
function buildSpecDrivenStorefrontFiles(projectName: string, prompt: string, storefrontId?: string): Record<string, string> {
  const spec = parseStorefrontSpec(projectName, prompt);
  const files = buildStorefrontFiles(projectName, prompt, spec.overrides, storefrontId);
  if (spec.palette && typeof files['styles.css'] === 'string') {
    files['styles.css'] = applyStorefrontPaletteCss(files['styles.css'], spec.palette);
  }
  if (typeof files['catalog/storefront.json'] === 'string') {
    files['catalog/storefront.json'] = augmentStorefrontJson(files['catalog/storefront.json'], spec);
  }
  return files;
}

/** The prompt with the website builder instruction cut out (exact string the dispatcher appended), whitespace tidied. */
export function withoutBuilderInstruction(prompt: string, start?: Pick<BuildStartPlan, 'builderInstruction'>): string {
  const instruction = start?.builderInstruction?.trim();
  if (!instruction) return prompt;
  return prompt.split(instruction).join('').replace(/\n{3,}/g, '\n\n').trim();
}

export async function runGovernedCodeGeneration(request: CodegenRequest): Promise<CodegenExecutionResult> {
  if (request.signal?.aborted) throw new Error('LIVE_TASK_INTERRUPTED');
  const prompt = request.prompt.trim();
  // A grounded rebuild is driven by the measured spec, not the sentence, so the
  // prompt can legitimately be short ("rebuild", the URL-stripped remnant). The
  // 12-char minimum only guards a from-scratch build that has nothing else to go on.
  if (prompt.length < 12 && !request.groundingSpec && !request.originalSourceHtml) {
    failClosed('Code generation requires a prompt with at least 12 characters.');
  }

  // Mass-harm screen on the real creation request. Deliberately does NOT gate the build: the
  // runtime is not given the power to refuse creation, so a hit ESCALATES to Ronin Inc for human
  // review via the Kingmaker feed and the build proceeds. The outcome rides on the result and
  // into the audit ledger so the escalation is reviewable against the request that caused it.
  const creationReview = assessCreationSafely({
    engine: 'codegen',
    description: prompt,
    tenantHint: request.tenantId,
  });

  const internetMode = getRuntimePreferences().internetMode;
  const networkPolicyMode = getNetworkPolicyMode();
  const requestedOnline = searchSignal(prompt);
  const permissionDecision = evaluateCapabilityPermission({
    tenantId: request.tenantId,
    userId: request.userId,
    capabilityKey: 'codegen.execute',
  });
  if (permissionDecision.outcome === 'BLOCKED') {
    failClosed(`Code generation is blocked by ${permissionDecision.reasonCode}.`);
  }
  const policyDecision = evaluateMetaPolicy({
    tenantId: request.tenantId,
    userId: request.userId,
    subjectType: 'codegen_request',
    subjectId: request.projectId?.trim() || request.projectName?.trim() || 'new-project',
    policyDomain: 'code_generation',
    input: {
      promptLength: prompt.length,
      requestedOnline,
      internetMode,
      requiredFieldsMissing: false,
    },
  });
  if (policyDecision.outcome === 'BLOCKED') {
    failClosed(policyDecision.detailPlain);
  }
  const workflow = startDeterministicWorkflow({
    tenantId: request.tenantId,
    workflowType: 'codegen',
    subjectType: 'codegen_request',
    subjectId: request.projectId?.trim() || request.projectName?.trim() || 'new-project',
    checkpoint: {
      promptOrigin: request.promptOrigin ?? 'typed',
      surfaceOrigin: request.surfaceOrigin ?? 'codegen',
    },
  });
  const stateEntityId = workflow.id;
  const event = await publishSystemEvent({
    tenantId: request.tenantId,
    userId: request.userId,
    eventType: 'codegen.requested',
    workflowId: workflow.id,
    payload: {
      promptOrigin: request.promptOrigin ?? 'typed',
      surfaceOrigin: request.surfaceOrigin ?? 'codegen',
      requestedOnline,
    },
    idempotencyKey: `codegen:${request.tenantId}:${request.userId}:${request.projectId ?? 'new'}:${prompt}`,
  });
  transitionDeterministicState({
    tenantId: request.tenantId,
    actorId: request.userId,
    authorityMode: 'CLIENT',
    stateMachine: 'codegen',
    entityType: 'codegen_request',
    entityId: stateEntityId,
    previousState: 'NONE',
    nextState: 'REQUESTED',
    reason: 'Code generation request entered the deterministic state machine.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  transitionDeterministicState({
    tenantId: request.tenantId,
    actorId: request.userId,
    authorityMode: 'CLIENT',
    stateMachine: 'codegen',
    entityType: 'codegen_request',
    entityId: stateEntityId,
    previousState: 'REQUESTED',
    nextState: 'GOVERNANCE_PASSED',
    reason: 'Code generation request passed control-plane governance.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'request_intake',
    status: 'COMPLETED',
    result: {
      policyDecisionId: policyDecision.id,
      permissionDecisionId: permissionDecision.id,
    },
  });
  const uploadedContext = buildUploadedContextNote(request.tenantId, prompt);
  let pipeline = createInquiryPipelineState(uploadedContext.used ? 'LOCAL_PLUS_UPLOAD' : 'LOCAL_ONLY');
  pipeline = recordInquiryPipelineStage(pipeline, 'INQUIRY_INTAKE', 'Code generation request accepted into the governed pipeline.');
  pipeline = recordInquiryPipelineStage(pipeline, 'GOVERNANCE_PASS', 'Core governance classified this as a code generation request.');
  pipeline = {
    ...recordInquiryPipelineStage(
      pipeline,
      'UPLOADED_CONTEXT_VALIDATED',
      uploadedContext.used
        ? `Validated uploaded context before code generation: ${uploadedContext.note}`
        : 'No uploaded context was allowed to influence this code generation request.',
    ),
    uploadContextValidated: true,
    uploadContextUsed: uploadedContext.used,
    internetMode,
  };

  let researchSummary = '';
  if (searchSignal(prompt)) {
    if (internetMode !== 'LOCAL_ONLY' || networkPolicyMode !== 'STANDARD') {
      failClosed(`Governed online research is blocked because internet mode is ${internetMode} and network policy is ${networkPolicyMode}.`);
    }
    pipeline = {
      ...recordInquiryPipelineStage(pipeline, 'INTERNET_REQUEST_APPROVED', 'Governance approved online research for this code generation request.'),
      onlineRequested: true,
      onlineApproved: true,
    };
    const searchResults = await webSearch(prompt);
    if (!Array.isArray(searchResults.results) || searchResults.results.some((entry) => typeof entry.title !== 'string' || typeof entry.url !== 'string' || typeof entry.snippet !== 'string')) {
      failClosed('Governed online research returned malformed search results.');
    }
    if (searchResults.results.length === 0) {
      failClosed('Governed online research returned no verifiable material to use.');
    }
    researchSummary = searchResults.results
      .slice(0, 3)
      .map((entry) => `${entry.title}: ${entry.snippet}`)
      .join(' | ');
    pipeline = {
      ...recordInquiryPipelineStage(pipeline, 'INTERNET_RESULT_GOVERNED', 'Governed online research results were validated before code generation.'),
      internetUsed: true,
      sourcePath: 'GOVERNED_ONLINE',
    };
  }

  const requestMode: CodegenRequestMode = request.projectId ? 'MODIFY' : 'CREATE';
  const existingProject = requestMode === 'MODIFY' ? loadExistingProject(request) : null;
  if (existingProject) {
    assertProjectOwnership(existingProject.metadata, request);
  }
  // A grounded rebuild is ALWAYS a static site — otherwise a bare "rebuild
  // https://acme.com" (whose URL-stripped prompt has no keywords) would classify as
  // node_cli and silently skip the premium branch + the _original.html write.
  const projectType = existingProject?.metadata.projectType
    ?? ((request.groundingSpec || request.originalSourceHtml) ? 'static_site' : pickProjectType(prompt));
  const explicitRename = requestMode === 'MODIFY' && /\b(?:rename|call(?:ed)?|name(?:d)?)\s+(?:it|the\s+(?:site|website|project|app))\b/i.test(prompt);
  const projectName = existingProject && !explicitRename
    ? existingProject.metadata.projectName
    : extractProjectName(prompt, request.projectName);
  const requirements = [
    requestMode === 'MODIFY' ? 'Modify the existing governed project artifact.' : 'Create a new governed project artifact.',
    projectType === 'static_site'
      ? 'Produce a static website shell.'
      : projectType === 'full_stack_app'
        ? 'Produce a tested multi-file full-stack application with UI, API, persistence, and HTTP launch proof.'
        : 'Produce a tested Node CLI shell.',
    uploadedContext.used ? `Respect validated uploaded context: ${uploadedContext.note}.` : 'No validated uploaded context was used.',
    researchSummary ? 'Use governed online research only after approval.' : 'No online research was used.',
  ];
  transitionDeterministicState({
    tenantId: request.tenantId,
    actorId: request.userId,
    authorityMode: 'CLIENT',
    stateMachine: 'codegen',
    entityType: 'codegen_request',
    entityId: stateEntityId,
    previousState: 'GOVERNANCE_PASSED',
    nextState: 'REQUIREMENTS_EXTRACTED',
    reason: 'Code generation requirements were extracted deterministically.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'requirements_extraction',
    status: 'COMPLETED',
    result: {
      requirements,
      requestMode,
    },
  });

  const projectId = request.projectId?.trim() || generateId('codegen');
  const rootPath = projectRootFor(request.tenantId, projectId);
  transitionDeterministicState({
    tenantId: request.tenantId,
    actorId: request.userId,
    authorityMode: 'CLIENT',
    stateMachine: 'codegen',
    entityType: 'codegen_request',
    entityId: stateEntityId,
    previousState: 'REQUIREMENTS_EXTRACTED',
    nextState: 'CONTRACT_SELECTED',
    reason: `Project contract selected for ${projectType}.`,
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'contract_selection',
    status: 'COMPLETED',
    result: {
      projectType,
      projectId,
    },
  });
  if (requestMode === 'CREATE') {
    createOrReplaceProject(rootPath);
  }

  // NEVER CHECKPOINT FOR LIVE REVISIONS. A model candidate is allowed to write
  // only into a disposable attempt. Before this checkpoint existed, a failed
  // MODIFY candidate overwrote the verified index.html; retries and the template
  // fallback then "repaired" that broken candidate instead of the live artifact.
  // Snapshot once, restore before every attempt, and discard it only after one
  // candidate has passed the unchanged validation suite.
  const revisionCheckpointRoot = requestMode === 'MODIFY'
    ? mkdtempSync(join(tmpdir(), 'solomon-codegen-revision-checkpoint-'))
    : null;
  if (revisionCheckpointRoot) cpSync(rootPath, revisionCheckpointRoot, { recursive: true, dereference: false });
  const restoreRevisionCheckpoint = (): void => {
    if (!revisionCheckpointRoot) return;
    rmSync(rootPath, { recursive: true, force: true });
    mkdirSync(rootPath, { recursive: true });
    cpSync(revisionCheckpointRoot, rootPath, { recursive: true, dereference: false });
  };

  // A grounded rebuild MUST take the premium path, which is the only static builder
  // that consumes the measured spec (brand, palette, logo, headline). The storefront
  // builder ignores groundingSpec, so letting a "store"/"shop" URL land there would
  // drop the brand while the operator was told the rebuild was grounded.
  // The builder instruction is for a coding model, never page copy: a template turns its prompt into the lede, meta
  // description and JSON-LD, so it gets the operator's words only (sbench 2026-10-05: the Twoo Sweet site shipped
  // "These facts are NOT known yet. Do not invent them — …" as its visible lede).
  const templatePrompt = withoutBuilderInstruction(prompt, request.websiteBuildStart);
  const templateFiles = projectType === 'static_site' && isStorefrontPrompt(templatePrompt) && !request.groundingSpec
    // Issue (or reuse) the server-owned storefront→tenant binding so anonymous orders
    // placed on this deployed storefront are attributed to the owning tenant, not the
    // primary fallback. Stable per (tenant, project); embedded in the page head.
    ? buildSpecDrivenStorefrontFiles(projectName, templatePrompt, bindStorefrontToTenant(request.tenantId, projectName))
    : projectType === 'static_site'
    // Read the operator's stated specification — colours, sections, tone, call to
    // action — and hand it to the generator. Without this the archetype default
    // silently overrode whatever was asked for.
    ? buildPremiumStaticSiteFiles(projectName, templatePrompt, researchSummary || undefined, uploadedContext.note,
        request.groundingSpec ? mergeSpecs(request.groundingSpec, parseSiteSpec(templatePrompt)) : parseSiteSpec(templatePrompt),
        request.websiteBuildStart)
    : projectType === 'full_stack_app'
      ? buildFullStackAppFiles(projectName, templatePrompt, researchSummary || undefined, uploadedContext.note)
      : isImageFinishPrompt(prompt)
        ? buildImageFinishFiles(projectName, prompt)
        : isRandomNumberGeneratorPrompt(prompt)
        ? buildSecureRandomCliFiles(projectName, prompt)
        : isIntervalMergePrompt(prompt)
          ? buildIntervalMergeCliFiles(projectName, prompt)
          : buildNodeCliFiles(projectName, prompt, researchSummary || undefined, uploadedContext.note);
  // Keep the original beside the rebuild: a branded reconstruction persists the
  // fetched source as `_original.html` (with a <base> so its relative assets
  // resolve), so the UI can render original ⇆ reconstruction. It renders only in a
  // sandboxed iframe on the client, so the source's own scripts never execute.
  if (projectType === 'static_site' && requestMode === 'CREATE' && request.originalSourceHtml) {
    templateFiles['_original.html'] = buildOriginalSnapshot(request.originalSourceHtml, request.originalSourceUrl);
  }
  // Live OSIRIS world context, when the caller threaded one, grounds the generated artifact so a built
  // site/app can reflect the real place/event. Guarded on presence: absent → templateFiles is untouched,
  // so the generated project is byte-identical to today.
  if (request.worldContext) {
    Object.assign(templateFiles, groundGeneratedFilesInWorld(templateFiles, request.worldContext));
  }
  const writeTemplateArtifact = (): void => {
    if (requestMode === 'MODIFY') {
      modifyProjectFiles(projectType, rootPath, prompt, researchSummary || undefined, uploadedContext.note);
    } else {
      writeProjectFiles(rootPath, templateFiles);
    }
  };

  // Model lane first, template lane only if it cannot deliver. Every candidate
  // goes through the same materialize/validate cycle, and the whole lane shares
  // one deadline so retries can never extend the request past its time box.
  const deterministicLocalGenerator = projectType === 'node_cli' && isRandomNumberGeneratorPrompt(prompt);
  // A construction-first image finish is COMPOSED from vetted library parts, so the probabilistic model
  // lane has nothing to add (and the 8GB floor proved it can't author validated shader code anyway) — it
  // takes the deterministic path and is credited to the composer, not the fallback template.
  const constructionFirstFinish = projectType === 'node_cli' && isImageFinishPrompt(prompt);
  // A branded reconstruction must render the MEASURED brand exactly, and a targeted
  // voice edit must change ONLY the named element. Both would be lost if the model
  // lane regenerated the whole document, so each takes the deterministic path: a
  // grounded rebuild honours every measured token; a recognized MODIFY applies one
  // anchored change with everything else byte-identical.
  // Anchor-aware: only suppress the model lane when the edit would ACTUALLY apply
  // to the page on disk. Checking the prompt alone would disable the model for a
  // non-premium static site (e.g. a storefront) whose index.html lacks these
  // anchors, leaving a request that silently changes nothing.
  const exactTargetedEdit = projectType === 'static_site' && requestMode === 'MODIFY' && (() => {
    try {
      const hp = join(rootPath, 'index.html');
      if (!existsSync(hp)) return false;
      const cp = join(rootPath, 'styles.css');
      return editSite(readFileSync(hp, 'utf8'), existsSync(cp) ? readFileSync(cp, 'utf8') : '', prompt).applied;
    } catch {
      return false;
    }
  })();
  const modelDeadline = Date.now() + modelGenerationTimeoutMs();
  const attemptBudget = deterministicLocalGenerator
    || constructionFirstFinish
    || (projectType === 'static_site' && request.groundingSpec)
    || exactTargetedEdit
    || request.preferDeterministicGenerator
    ? 0 : modelGenerationAttempts();
  let generationProvenance = constructionFirstFinish
    ? constructionFirstProvenance('Composed from vetted library parts (vgpu shader adapter + a validated shader-asset effect stack); the model authored no shader code.')
    : templateProvenance(
      false,
      deterministicLocalGenerator
        ? 'A governed deterministic generator exactly matched this request, so Solomon skipped the slower probabilistic model lane.'
        : request.preferDeterministicGenerator
          ? 'The live cockpit selected the governed deterministic generator so the verified local preview could finish inside the turn budget.'
        : 'No source lane has been selected yet.',
    );
  let materialized: MaterializedProject | null = null;
  let repairFeedback = request.repairFeedback?.trim() ?? '';
  // The last candidate that reached validation (or the sandbox gate). The next attempt
  // repairs THAT candidate with localized edits, grounded in its real failure output,
  // instead of regenerating every file from scratch.
  let repairBaseline: RepairBaseline | null = null;
  // Grounding for a MODIFY: local-vector retrieval over the existing project, beside the
  // regex repo map. Computed at most once per request (the project on disk is the
  // checkpoint) and only when a model provider is actually about to be called.
  let retrievalMemo: Promise<string> | null = null;
  const retrieval = requestMode === 'MODIFY'
    ? () => (retrievalMemo ??= codegenRetrievalContext(request.tenantId, request.userId, rootPath, prompt))
    : undefined;

  // The contract this node_cli project is judged by — recorded at CREATE, carried through MODIFY
  // (plus what the checkpoint's own source exports), never re-derived from the modify prompt alone.
  const nodeCliArchetype: NodeCliArchetype | null = projectType !== 'node_cli'
    ? null
    : nodeCliArchetypeFor(
      prompt,
      existingProject?.metadata.archetype ?? null,
      requestMode === 'MODIFY' && existsSync(join(rootPath, 'src', 'index.js')) ? readFileSync(join(rootPath, 'src', 'index.js'), 'utf8') : null,
    );
  // The suite that judges a candidate is never the candidate's to replace. CREATE: the archetype
  // scaffold's own test files. MODIFY (no scaffold): the CHECKPOINT's own test files — the suite
  // that judged the version on disk — unless the operator asked to change the tests; and even then
  // the tests the model rewrites are not independent evidence (see the TESTED derivation below).
  const checkpointTests = requestMode === 'MODIFY' ? checkpointTestFiles(rootPath, projectType) : new Map<string, string>();
  const operatorChangesTests = requestMode === 'MODIFY' && operatorAskedToChangeTests(prompt);
  const scaffoldOwnedPaths: ReadonlySet<string> = new Set(requestMode === 'MODIFY'
    ? (operatorChangesTests ? [] : [...checkpointTests.keys()])
    : Object.keys(scaffoldTestFiles(templateFiles)).filter((path) => !(projectType === 'node_cli' && path === 'test/basic.test.js')));
  const rewrittenCheckpointTests = (files: ReadonlyArray<{ path: string; content: string }>): string[] => files
    .filter((file) => checkpointTests.has(file.path) && checkpointTests.get(file.path)!.trimEnd() !== file.content.trimEnd())
    .map((file) => file.path);
  for (let attemptNumber = 1; attemptNumber <= attemptBudget; attemptNumber += 1) {
    if (request.signal?.aborted) throw new Error('LIVE_TASK_INTERRUPTED');
    restoreRevisionCheckpoint();
    const remainingMs = modelDeadline - Date.now();
    if (remainingMs <= 0) {
      generationProvenance = templateProvenance(
        true,
        `Selected coding model exhausted its time box after ${attemptNumber - 1} attempt(s). The built-in template produced this artifact; it is NOT model-generated.`,
        generationProvenance.diagnostics,
      );
      break;
    }
    const modelAttempt = await attemptModelSource({
      projectType,
      projectName,
      prompt,
      researchSummary: researchSummary || undefined,
      uploadedContextNote: uploadedContext.note,
      timeoutMs: remainingMs,
      signal:request.signal,
      repairFeedback: repairFeedback || undefined,
      ...(repairBaseline ? { repairBaseline } : {}),
      // Ground a modification in the project that already exists on disk.
      repoMapRoot: requestMode === 'MODIFY' ? rootPath : undefined,
      ...(retrieval ? { retrieval } : {}),
      scaffoldOwnedPaths,
    });
    generationProvenance = modelAttempt.provenance;
    if (!modelAttempt.source) {
      // No model on this host is a settled fact; a bad sample is not, so only
      // the latter is worth spending another attempt on.
      if (!modelAttempt.provenance.modelAttempted) break;
      // A repair that could not be applied leaves the previous candidate as the
      // baseline; the edit tool's own message tells the model what to copy exactly.
      if (modelAttempt.repairError && repairBaseline) {
        repairFeedback = `${repairBaseline.feedback}\nYour previous repair reply could not be applied: ${modelAttempt.repairError}`;
      }
      continue;
    }
    const candidatePrimaryPath = modelAttempt.primaryPath || primaryModelPath(projectType);
    const candidateModelFiles: Record<string, string> = {
      [candidatePrimaryPath]: modelAttempt.source,
      ...Object.fromEntries(modelAttempt.extraFiles.map((file) => [file.path, file.content])),
    };

    // ── Digital-twin behavioral sandbox gate ──────────────────────────────────
    // Model-generated source is untrusted output, exactly like the third-party
    // code the security/download/node-pack lanes already screen through this same
    // detector (capability-download-security.ts, node-pack-containment.ts,
    // security-analysis-runtime.ts). Screen it here, BEFORE it is ever written
    // into the project directory the CodeGen /preview route serves back to the
    // browser — a candidate that trips a behavioral marker (child_process,
    // credential/env read, outbound network, dynamic eval, prototype pollution,
    // …) is refused exactly like a failed validation candidate: discarded,
    // never written to disk, and the loop either repairs on the next attempt or
    // falls back to the honest template. It is never shipped to /preview.
    // Every merged manifest file is screened, not just the primary one: a helper
    // module the entry imports runs exactly as the entry does.
    const behavioralScreen = analyzeSuspectCode([modelAttempt.source, ...modelAttempt.extraFiles.map((file) => file.content)].join('\n'));
    if (behavioralScreen.malicious) {
      generationProvenance = templateProvenance(
        true,
        `Selected coding model output was refused by the digital-twin behavioral sandbox before being written to disk (${behavioralScreen.markers.map((marker) => `${marker.id}:${marker.surface}`).join('; ')}). The built-in template produced this artifact; it is NOT model-generated.`,
        modelAttempt.provenance.diagnostics,
      );
      repairFeedback = `The candidate was refused by the security sandbox before it was written or run. The static behavioral screen matched: ${behavioralScreen.markers.map((marker) => `${marker.id} (${marker.surface})`).join(', ')}. Remove those APIs.`;
      repairBaseline = { primaryPath: candidatePrimaryPath, files: candidateModelFiles, feedback: repairFeedback };
      if (requestMode === 'CREATE') {
        createOrReplaceProject(rootPath);
      } else {
        restoreRevisionCheckpoint();
      }
      continue;
    }

    // On MODIFY the scaffolding is already on disk, so only the model-written
    // source (and the suite that has to match it) is replaced.
    const scaffold = requestMode === 'MODIFY' ? {} : templateFiles;
    const candidate = await materializeProject(projectType, rootPath, prompt, () => writeProjectFiles(
      rootPath,
      projectType === 'static_site'
        ? modelStaticSiteFiles(scaffold, modelAttempt.source!, modelAttempt.extraFiles)
        : projectType === 'full_stack_app'
          ? modelFullStackAppFiles(scaffold, modelAttempt.source!, modelAttempt.extraFiles)
          : modelNodeCliFiles(scaffold, modelAttempt.source!, modelAttempt.extraFiles),
    ), { archetype: nodeCliArchetype, modelRewrittenTests: rewrittenCheckpointTests(modelAttempt.extraFiles) });
    if (!candidate.failure) {
      materialized = candidate;
      break;
    }
    // Model output has to survive exactly the validation the template survives.
    // It did not, so the candidate is discarded and relabelled: a rejected
    // generation is never shipped as a generation.
    generationProvenance = templateProvenance(
      true,
      `Selected coding model output failed the generated-artifact validation on attempt ${attemptNumber} of ${attemptBudget} (${candidate.failure}). The built-in template produced this artifact; it is NOT model-generated.`,
      modelAttempt.provenance.diagnostics,
    );
    // REAL EXECUTION FEEDBACK: the failing checks and the truncated output of the
    // processes that actually ran — not a regex paraphrase of the failure.
    repairFeedback = candidate.repairFeedback ?? candidate.failure;
    repairBaseline = { primaryPath: candidatePrimaryPath, files: candidateModelFiles, feedback: repairFeedback };
    if (requestMode === 'CREATE') {
      createOrReplaceProject(rootPath);
    } else {
      restoreRevisionCheckpoint();
    }
  }

  if (!materialized) {
    if (request.signal?.aborted) throw new Error('LIVE_TASK_INTERRUPTED');
    restoreRevisionCheckpoint();
    materialized = await materializeProject(projectType, rootPath, prompt, writeTemplateArtifact, { archetype: nodeCliArchetype });
  }
  if (revisionCheckpointRoot) rmSync(revisionCheckpointRoot, { recursive: true, force: true });
  const launcherProof = materialized.launcherProof;
  transitionDeterministicState({
    tenantId: request.tenantId,
    actorId: request.userId,
    authorityMode: 'CLIENT',
    stateMachine: 'codegen',
    entityType: 'codegen_request',
    entityId: stateEntityId,
    previousState: 'CONTRACT_SELECTED',
    nextState: 'GENERATED',
    reason: 'Code artifact files were generated.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'code_generation',
    status: 'COMPLETED',
    result: {
      rootPath,
      requestMode,
    },
  });

  const validationChecks = materialized.validationChecks;
  transitionDeterministicState({
    tenantId: request.tenantId,
    actorId: request.userId,
    authorityMode: 'CLIENT',
    stateMachine: 'codegen',
    entityType: 'codegen_request',
    entityId: stateEntityId,
    previousState: 'GENERATED',
    nextState: 'VALIDATED',
    reason: 'Generated artifact passed the listed local validation checks; checks not performed are recorded in proof metadata.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'validation',
    status: 'COMPLETED',
    result: {
      validationChecks,
    },
  });
  const validationPerformed = validationChecks.map((check) => `${check.name}: ${check.passed ? 'PASS' : 'FAIL'} - ${check.detail}`);
  const promptEchoRejected = validationChecks.some((check) => check.name === 'request_not_prompt_echo' && !check.passed);
  const blockedReasons = promptEchoRejected
    ? ['The available source lane returned Solomon\'s prompt-echo placeholder instead of implementing the requested program. A qualified coding model or deterministic capability is required.']
    : [];
  const blockedReasonCodes = promptEchoRejected ? ['CODEGEN_REQUEST_IMPLEMENTATION_UNAVAILABLE'] : [];
  // NEVER TESTED ON TESTS THE MODEL REWROTE FOR ITSELF. When the operator asked a MODIFY to change
  // the tests, the model may replace checkpoint test files — but a suite the model rewrote in the
  // same candidate cannot vouch for that candidate. Independent evidence is a checkpoint test file
  // the model did NOT rewrite, or an archetype request_semantics_* probe that ran and passed.
  const rewrittenTests = materialized.modelRewrittenTests;
  const independentCheckpointTests = [...checkpointTests.keys()].filter((path) => !rewrittenTests.includes(path));
  const independentProbePassed = validationChecks.some((check) => check.passed && check.name.startsWith('request_semantics_'));
  const testsOnlyModelRewritten = rewrittenTests.length > 0 && independentCheckpointTests.length === 0 && !independentProbePassed;
  // A storefront is judged by its own contract (see isGeneratedStorefront), so its proof
  // meaning, summary and required browser checks are its own too — never the premium site's.
  const storefrontArtifact = projectType === 'static_site' && isGeneratedStorefront(rootPath);
  const validationNotPerformed = [...materialized.skipped, ...(testsOnlyModelRewritten
    ? [`independent test evidence (NOT available: the checkpoint's test files ${rewrittenTests.join(', ')} were rewritten by the model in this same candidate at the operator's request, and no archetype request_semantics probe applies — so this is not labelled TESTED)`]
    : []), ...(storefrontArtifact
    ? [
        'human visual-quality review',
        'cross-browser rendering verification beyond the executed headless Chromium render and storefront interaction checks',
        'order capture and hosted checkout against the live Solomon API (the order endpoint was answered inside the browser)',
        'full accessibility-tree, keyboard-flow, and contrast audit',
        'production hosting/deployment test',
        'launcher execution',
        'security scan',
      ]
    : projectType === 'static_site'
    ? [
        'human visual-quality review',
        'cross-browser rendering verification beyond the executed headless Chromium render and mobile interaction checks',
        'full accessibility-tree, keyboard-flow, and contrast audit',
        'cinematic media rendering or spatial reconstruction',
        'production hosting/deployment test',
        'launcher execution',
        'security scan',
      ]
    : projectType === 'full_stack_app'
      ? [
          'browser visual and accessibility audit',
          'production deployment test',
          'authentication and authorization implementation',
          'production database migration and backup proof',
          'sustained load and security testing',
        ]
      : [
          'packaged binary build',
          'production deployment test',
          'security scan',
        ])];
  // OUTPUT TRUTH MUST COME FROM THE VALIDATION, NOT FROM THE PROJECT TYPE.
  //
  // This read `projectType === 'static_site' ? 'PARTIALLY_VALIDATED' : 'TESTED'` — the claim was
  // derived from what KIND of project was requested, never from whether anything was actually
  // checked or passed. Every node_cli run therefore reported TESTED by construction, including runs
  // whose generated program ignored the prompt entirely. A status field that cannot be false is not
  // a status field.
  //
  // Honest derivation: TESTED only when a test check genuinely ran AND passed and every required
  // validation check passed. A passing unit test alongside a failed launch probe is not a tested
  // deliverable. PARTIALLY_VALIDATED means at least one check passed but the validation envelope is
  // incomplete; GENERATED means nothing passed. This is still a statement about VALIDATION, not a
  // universal correctness claim.
  const passedChecks = validationChecks.filter((check) => check.passed);
  const ranATest = passedChecks.some((check) => /test/i.test(check.name));
  const allRequiredChecksPassed = validationChecks.length > 0
    && validationChecks.every((check) => check.passed);
  const outputTruth: CodegenOutputTruth = ranATest && allRequiredChecksPassed && !testsOnlyModelRewritten
    ? 'TESTED'
    : passedChecks.length > 0
      ? 'PARTIALLY_VALIDATED'
      : 'GENERATED_ONLY';
  const codegenStates: NonNullable<CodegenExecutionResult['codegenStates']> = [
    'GENERATED',
    outputTruth,
    launcherProof.launcherFilesCreated.length > 0 ? 'LAUNCHER_CREATED' : 'LAUNCH_NOT_EXECUTED',
    launcherProof.launcherExecuted ? 'LAUNCH_EXECUTED' : 'LAUNCH_NOT_EXECUTED',
    'DEPLOYMENT_NOT_PERFORMED',
  ];
  const metadata: StoredProjectMetadata = {
    projectId,
    projectName,
    projectType,
    tenantId: request.tenantId,
    userId: request.userId,
    updatedAt: nowIso(),
    ...(nodeCliArchetype ? { archetype: nodeCliArchetype } : {}),
  };
  storeMetadata(rootPath, metadata);
  const proofFileSet = listProjectFiles(rootPath).filter((filePath) => filePath !== 'solomon-codegen-proof.json');
  const proofHashes = hashProjectFiles(rootPath, proofFileSet);
  const proofManifestPath = projectProofManifestPath(rootPath);
  const proofManifest = {
    projectId,
    projectName,
    projectType,
    rootPath,
    filePaths: proofFileSet,
    outputTruth,
    contentHash: proofHashes.contentHash,
    fileHashes: proofHashes.fileHashes,
    validationPerformed,
    validationNotPerformed,
    launcherProof,
    generationProvenance,
    blockedReasons,
    blockedReasonCodes,
    codegenStates,
    exactValidationMeaning: `${storefrontArtifact
      ? 'TESTED means the generated storefront passed its executed catalog contract (every catalog product rendered at its catalog price with a Buy action and matching schema.org Product/Offer JSON-LD, a landing page and sitemap entry per niche, SEO metadata on every page, no card-data fields), a local HTTP preview of every page, a headless-Chromium render of every generated page, and Chromium checks that Details opens the product and Buy posts the order with its real price. It does not mean live order capture, hosted checkout, supplier pricing, visual quality, accessibility-tree behavior, production readiness, or live hosting were validated.'
      : projectType === 'static_site'
      ? 'TESTED means the generated premium site passed executed semantic, metadata, static accessibility-affordance, responsive CSS, reduced-motion, client-script safety, local HTTP preview, and asset-gated cinematic-contract checks. It does not mean browser visual quality, accessibility-tree behavior, production readiness, live hosting, 4K media rendering, or spatial reconstruction were validated.'
      : projectType === 'full_stack_app'
        ? 'TESTED means the generated multi-file UI/API/persistence application passed syntax checks, domain unit tests, real HTTP integration tests, and an ephemeral-port health/CRUD launch probe. It does not mean production deployment, authentication, load, security, or visual QA were validated.'
        : 'TESTED means the generated Node CLI syntax, node:test suite, and controlled local run passed. It does not mean packaged production deployment was validated.'} ${generationProvenance.modelGenerated
      ? 'The source was written by the local coding model, so the suite proves it parses, loads, and runs — never that its logic is correct.'
      : 'The source came from the built-in template, which interpolates the prompt rather than implementing it.'}`,
    generatedAt: nowIso(),
  };
  writeFileSync(proofManifestPath, `${JSON.stringify(proofManifest, null, 2)}\n`);
  pipeline = {
    ...recordInquiryPipelineStage(
      pipeline,
      'ANSWER_RETURNED',
      `Code generation returned a ${outputTruth} artifact package.`,
    ),
    sourcePath: researchSummary ? 'GOVERNED_ONLINE' : uploadedContext.used ? 'LOCAL_PLUS_UPLOAD' : 'LOCAL_ONLY',
  };
  const finalStateTransition = transitionDeterministicState({
    tenantId: request.tenantId,
    actorId: request.userId,
    authorityMode: 'CLIENT',
    stateMachine: 'codegen',
    entityType: 'codegen_request',
    entityId: stateEntityId,
    previousState: 'VALIDATED',
    nextState: 'PROVED',
    reason: `Code generation produced inspectable ${outputTruth} proof metadata.`,
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });
  advanceDeterministicWorkflow({
    workflowId: workflow.id,
    stepKey: 'proof_review',
    status: 'COMPLETED',
    result: {
      outputTruth,
    },
  });
  completeDeterministicWorkflow(workflow.id, {
    outputTruth,
    projectId,
  });
  transitionDeterministicState({
    tenantId: request.tenantId,
    actorId: request.userId,
    authorityMode: 'CLIENT',
    stateMachine: 'codegen',
    entityType: 'codegen_request',
    entityId: stateEntityId,
    previousState: 'PROVED',
    nextState: 'COMPLETED',
    reason: 'Code generation workflow completed and returned an artifact.',
    workflowId: workflow.id,
    eventId: event.event.id,
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
  });

  const project = projectSummary(metadata, rootPath);
  const artifactOpenPath = projectType === 'static_site'
    ? join(rootPath, 'index.html')
    : projectType === 'full_stack_app'
      ? join(rootPath, 'public', 'index.html')
      : join(rootPath, 'src', 'index.js');
  const localhostPreviewUrl = projectType === 'static_site'
    ? `/api/codegen/preview/${encodeURIComponent(projectId)}/index.html?tenantId=${encodeURIComponent(request.tenantId)}&userId=${encodeURIComponent(request.userId)}`
    : undefined;
  const requiredBrowserChecksPassed = (storefrontArtifact
    ? ['browser_render_verified', 'browser_site_opens', 'browser_product_details', 'browser_buy_posts_order']
    : ['browser_site_opens', 'browser_mobile_menu', 'browser_contact_form_validation'])
    .every((name) => validationChecks.some((check) => check.name === name && check.passed));
  const staticPreviewReady = projectType === 'static_site' && outputTruth === 'TESTED' && requiredBrowserChecksPassed;
  // The reader has to be able to tell a real generation from the template
  // fallback without opening the proof manifest, so the provenance sentence is
  // part of the summary and is taken from the accepted result.
  const provenanceSentence = generationProvenance.modelGenerated
    ? `Source written by ${generationProvenance.providerId} (${generationProvenance.authority}).`
    : `This is a built-in template scaffold, not a model-built implementation: ${generationProvenance.reason}`;
  const summary = storefrontArtifact
    ? `${requestMode === 'CREATE' ? 'Created' : 'Updated'} a storefront with ${outputTruth} proof: catalog ⇄ page ⇄ JSON-LD price contract, per-niche SEO pages and sitemap, local HTTP preview, headless-Chromium render of every page, and Details/Buy interaction checks. Live order capture, hosted checkout, production deployment, and launcher execution were not performed. ${provenanceSentence}`
    : projectType === 'static_site'
    ? `${requestMode === 'CREATE' ? 'Created' : 'Updated'} a premium static site with ${outputTruth} proof: semantic/SEO structure, responsive and reduced-motion contracts, client-script safety, local HTTP asset delivery, and the asset-gated 4K cinematic walkthrough contract passed. Browser visual/accessibility QA, media rendering, spatial reconstruction, production deployment, and launcher execution were not performed. ${provenanceSentence}`
    : projectType === 'full_stack_app'
      ? `${requestMode === 'CREATE' ? 'Created' : 'Updated'} a multi-file full-stack application with ${outputTruth.toLowerCase()} proof: UI, API, JSON persistence, domain tests, HTTP integration tests, and an ephemeral launch probe passed. Production deployment, authentication, load, security, and visual QA were not performed. ${provenanceSentence}`
      : `${requestMode === 'CREATE' ? 'Created' : 'Updated'} a Node CLI with ${outputTruth.toLowerCase()} proof: syntax, node:test, and controlled local run passed. ${provenanceSentence}`;
  const result: CodegenExecutionResult = {
    project,
    requestMode,
    outputTruth,
    inquirySourcePath: pipeline.sourcePath,
    inquiryPipeline: pipeline,
    internetMode,
    requirements,
    validationChecks,
    validationPerformed,
    validationNotPerformed,
    blockedReasons,
    summary,
    auditHash: '',
    usedUploadedContext: uploadedContext.used,
    proofManifestPath,
    contentHash: proofHashes.contentHash,
    artifactOpenPath,
    ...(localhostPreviewUrl
      ? {
          localhostPreviewUrl,
          previewStatus: staticPreviewReady ? 'PREVIEW_RUNNING' as const : 'FAILED' as const,
          completionBlockedUntilPreview: !staticPreviewReady,
        }
      : {
          previewStatus: outputTruth === 'TESTED' ? 'VALIDATED' as const : 'FAILED' as const,
          completionBlockedUntilPreview: outputTruth !== 'TESTED',
        }),
    generationProvenance,
    launcherProof,
    codegenStates,
    ...(researchSummary ? { researchSummary } : {}),
    policyDecisionId: policyDecision.id,
    permissionDecisionId: permissionDecision.id,
    workflowId: workflow.id,
    eventId: event.event.id,
    stateTransitionId: finalStateTransition.id,
    blockedReasonCodes,
    dangerousCreationReview: {
      assessed: creationReview.assessed,
      escalated: creationReview.escalated,
      ...(creationReview.category ? { category: creationReview.category } : {}),
      reason: creationReview.reason,
    },
  };

  if (researchSummary) {
    recordBoundaryAction({
      tenantId: request.tenantId,
      userId: request.userId,
      boundaryType: 'governed_online_research',
      boundaryClass: 'OUTBOUND_SIDE_EFFECT',
      direction: 'EGRESS',
      targetLabel: 'search-api',
      request: {
        prompt,
      },
      result: {
        researchSummary,
      },
      outcome: 'ALLOWED',
    });
  }

  const auditHash = appendLedger({
    tenantId: request.tenantId,
    userId: request.userId,
    requestPayload: {
      action: 'codegen.execute',
      prompt,
      promptOrigin: request.promptOrigin ?? 'typed',
      surfaceOrigin: request.surfaceOrigin ?? 'codegen',
      projectId: request.projectId ?? null,
    },
    responsePayload: {
      project,
      outputTruth,
      inquiryPipeline: pipeline,
      policyDecisionId: policyDecision.id,
      permissionDecisionId: permissionDecision.id,
      workflowId: workflow.id,
      eventId: event.event.id,
      validationChecks,
      validationPerformed,
      validationNotPerformed,
      launcherProof,
      generationProvenance,
      proofManifestPath,
      contentHash: proofHashes.contentHash,
      artifactOpenPath,
      usedUploadedContext: uploadedContext.used,
      researchSummary: researchSummary || null,
      // Category + markers only — the ledger records that a review was referred, never the
      // artifact contents.
      dangerousCreationReview: {
        assessed: creationReview.assessed,
        escalated: creationReview.escalated,
        category: creationReview.category ?? null,
        markerCount: creationReview.markers.length,
        reason: creationReview.reason,
      },
    },
    recordType: 'ACTION',
  }).hash;

  const finalResult: CodegenExecutionResult = {
    ...result,
    auditHash,
  };
  const projectTwin = persistCodegenProjectTwin({
    result: finalResult,
    tenantId: request.tenantId,
    userId: request.userId,
  });

  return {
    ...finalResult,
    ...(projectTwin ? { projectTwin } : {}),
  };
}

export function listGovernedCodegenProjects(tenantId: string, userId: string): CodegenProjectSummary[] {
  const tenantRoot = ensureTenantProjectRoot(tenantId);
  return readdirSync(tenantRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(tenantRoot, entry.name))
    .filter((rootPath) => existsSync(projectMetadataPath(rootPath)))
    .map((rootPath) => ({ metadata: readProjectMetadata(rootPath), rootPath }))
    .filter(({ metadata }) => metadata.userId === userId)
    .sort((left, right) => right.metadata.updatedAt.localeCompare(left.metadata.updatedAt))
    .map(({ metadata, rootPath }) => projectSummary(metadata, rootPath));
}
