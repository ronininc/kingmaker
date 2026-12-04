// OPEN-TOOL RESEARCH — when no engine Solomon has can run a job on this machine, find open-source tools that
// do the job in the browser (WebGPU / WASM) or locally at lower cost, and PROPOSE them with licence evidence.
//
// Three sources, one gate:
//   • seeds          a short list of known browser tools per capability, with the models they run and the
//                    components they bundle declared — their licences are NOT trusted from this file, every
//                    seed is re-checked against the GitHub API at research time;
//   • GitHub search  the open-source maintenance lane (api.github.com only, inside
//                    withOpenSourceMaintenanceEgress — the same governed door the capability scout uses);
//   • web search     the local SearXNG research lane (loopback only, SOLOMON_SEARXNG_PORT) — any GitHub repo it
//                    turns up is verified the same way.
// Every candidate goes through impunity-licence-gate.ts: code licence AND default weights AND bundled
// components. A rejection keeps its reason (so the map can say "remotion — custom licence, rejected").
//
// NOTHING HERE INSTALLS, DOWNLOADS OR OPENS ANYTHING. Research returns PROPOSED entries with
// activationAuthority USER_REQUIRED; trying one goes through the capability scout's governed acquisition
// (recordCapabilityDiscoveries → the operator's confirm). Sources that are down are reported as down — a
// seed whose licence could not be verified live is listed as unverified, never proposed.

import { classifyImpunityLicence, classifyLicenceText, clearToolForImpunity, type ImpunityVerdict, type ToolComponent } from './impunity-licence-gate.js';

export type ComputeCapability =
  | 'codegen'
  | 'llm-chat'
  | 'video-generation'
  | 'video-editing'
  | 'image-generation'
  | 'transcription'
  | 'render-3d';

export type ToolRuntime = 'WebGPU' | 'WASM' | 'WebGPU+WASM' | 'browser' | 'local-cpu';

export interface ToolSeed {
  repository: string;
  capabilities: ComputeCapability[];
  runtime: ToolRuntime;
  purpose: string;
  /** Models it runs by default and code it ships inside itself — each must clear the gate too. */
  components?: ToolComponent[];
  /** Memory the PROJECT documents for the default setup (MB). Not measured here — said so on the map. */
  documentedMb?: number;
  documentedSource?: string;
}

// Declared components are what a careful reader of each project finds; the code licences are re-verified
// live. ffmpeg.wasm is the cautionary case: an MIT wrapper around a GPL ffmpeg core build.
export const BROWSER_TOOL_SEEDS: ToolSeed[] = [
  { repository: 'mlc-ai/web-llm', capabilities: ['codegen', 'llm-chat'], runtime: 'WebGPU',
    purpose: 'Runs 4-bit quantized LLMs entirely inside a browser tab on the GPU (OpenAI-style API).',
    components: [{ name: 'Qwen2.5-Coder-0.5B-Instruct (MLC q4f16)', role: 'weights', licence: 'Apache-2.0' }] },
  { repository: 'ngxson/wllama', capabilities: ['codegen', 'llm-chat'], runtime: 'WASM',
    purpose: 'llama.cpp compiled to WebAssembly: GGUF models on the CPU inside a browser tab, no GPU needed.',
    components: [{ name: 'Qwen2.5-Coder-0.5B-Instruct (GGUF Q4_K_M)', role: 'weights', licence: 'Apache-2.0' }] },
  { repository: 'huggingface/transformers.js', capabilities: ['llm-chat', 'transcription'], runtime: 'WebGPU+WASM',
    purpose: 'ONNX models in the browser (WebGPU, WASM fallback): speech-to-text, small LLMs, vision.',
    components: [{ name: 'Whisper base (ONNX)', role: 'weights', licence: 'MIT' }] },
  { repository: 'ggml-org/whisper.cpp', capabilities: ['transcription'], runtime: 'WASM',
    purpose: 'Whisper speech-to-text as WebAssembly in the browser, or on the local CPU.',
    components: [{ name: 'Whisper tiny/base (GGML)', role: 'weights', licence: 'MIT' }] },
  { repository: 'motion-canvas/motion-canvas', capabilities: ['video-generation', 'video-editing'], runtime: 'browser',
    purpose: 'Code-driven animation and video rendered in the browser — keyframe/scene composition, no model.' },
  { repository: 'redotvideo/revideo', capabilities: ['video-generation', 'video-editing'], runtime: 'browser',
    purpose: 'Programmatic video editing and rendering (a Motion Canvas fork) — composition, no model.' },
  { repository: 'remotion-dev/remotion', capabilities: ['video-generation', 'video-editing'], runtime: 'browser',
    purpose: 'React-based programmatic video.' },
  { repository: 'ffmpegwasm/ffmpeg.wasm', capabilities: ['video-editing'], runtime: 'WASM',
    purpose: 'ffmpeg compiled to WebAssembly for in-browser encoding and editing.',
    components: [{ name: '@ffmpeg/core (ffmpeg with libx264)', role: 'bundled', licence: 'GPL-2.0-or-later' }] },
  { repository: 'mlc-ai/web-stable-diffusion', capabilities: ['image-generation'], runtime: 'WebGPU',
    purpose: 'Stable Diffusion running in the browser on WebGPU.',
    components: [{ name: 'Stable Diffusion 1.5 / 2.1 weights', role: 'weights', licence: 'CreativeML OpenRAIL-M' }] },
  { repository: 'mrdoob/three.js', capabilities: ['render-3d'], runtime: 'WebGPU',
    purpose: 'WebGL/WebGPU 3D rendering in the browser — lower-cost previews than an offline Cycles render.' },
  { repository: 'BabylonJS/Babylon.js', capabilities: ['render-3d'], runtime: 'WebGPU',
    purpose: 'WebGPU 3D engine in the browser.' },
];

const RESEARCH_TERMS: Record<ComputeCapability, { github: string; web: string }> = {
  codegen: { github: 'llm inference browser webgpu', web: 'open source run a code LLM in the browser WebGPU WASM github' },
  'llm-chat': { github: 'llm inference browser webgpu', web: 'open source LLM inference in the browser WebGPU WASM github' },
  'video-generation': { github: 'video generation webgpu', web: 'open source text to video generation in the browser WebGPU github' },
  'video-editing': { github: 'video editor browser webcodecs', web: 'open source in-browser video editor WebCodecs WASM github' },
  'image-generation': { github: 'diffusion webgpu browser', web: 'open source image generation in the browser WebGPU github' },
  transcription: { github: 'whisper webgpu browser', web: 'open source speech to text in the browser WebGPU WASM github' },
  'render-3d': { github: 'webgpu renderer', web: 'open source WebGPU 3D renderer github' },
};

export interface LicenceEvidence {
  /** What GitHub's licence detection reports for the repository (spdx_id). */
  spdx: string;
  /** The licence file on GitHub, when the licence endpoint returned it. */
  url: string | null;
  source: 'github-licence-api' | 'github-repo-api';
  checkedAt: string;
}

export interface ToolProposal {
  id: string;
  repository: string;
  url: string;
  capability: ComputeCapability;
  runtime: ToolRuntime;
  purpose: string;
  licence: ImpunityVerdict & { evidence: LicenceEvidence };
  components: Array<ToolComponent & { verdict: ImpunityVerdict }>;
  /** Live-found tools: the model it runs is not known from the repo — it must clear the gate when picked. */
  componentsDeclared: boolean;
  footprint: { documentedMb: number | null; source: string | null; fitsNow: boolean | null; note: string };
  stars: number | null;
  pushedAt: string | null;
  foundBy: 'seed' | 'github-search' | 'web-search';
  status: 'PROPOSED';
  activationAuthority: 'USER_REQUIRED';
}

export interface ToolRejection {
  repository: string;
  licence: string;
  family: ImpunityVerdict['family'] | 'ARCHIVED' | 'UNVERIFIED';
  reason: string;
  foundBy: ToolProposal['foundBy'];
}

export interface ResearchOutcome {
  capability: ComputeCapability;
  queries: { github: string; web: string };
  proposals: ToolProposal[];
  rejected: ToolRejection[];
  sources: { github: 'ok' | 'unavailable'; web: 'ok' | 'not-configured' | 'unavailable' };
  errors: string[];
  researchedAt: string;
}

/** A repository as GitHub's repo / search APIs describe it. */
export interface GithubRepoFacts {
  full_name: string;
  html_url?: string;
  description?: string | null;
  archived?: boolean;
  pushed_at?: string;
  stargazers_count?: number;
  topics?: string[];
  license?: { spdx_id?: string | null; name?: string | null } | null;
}

export interface OpenToolResearchDeps {
  /** GET an api.github.com path (governed maintenance egress). Throws when unreachable. */
  github: (path: string) => Promise<unknown>;
  /** Local SearXNG search → result URLs. Null when the research lane is not configured. */
  webSearch: ((query: string) => Promise<string[]>) | null;
  now?: () => number;
}

const REPO_PATTERN = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

/** github.com/<owner>/<repo> from a URL, or null. */
export function repositoryFromUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.hostname.toLowerCase() !== 'github.com') return null;
    const [owner, repo] = url.pathname.split('/').filter(Boolean);
    const slug = owner && repo ? `${owner}/${repo.replace(/\.git$/, '')}` : '';
    return REPO_PATTERN.test(slug) && !/^(?:topics|orgs|features|marketplace|sponsors|about|settings)$/i.test(owner!) ? slug : null;
  } catch {
    return null;
  }
}

function runtimeFrom(facts: GithubRepoFacts): ToolRuntime {
  const text = `${facts.description ?? ''} ${(facts.topics ?? []).join(' ')}`;
  const gpu = /webgpu/i.test(text);
  const wasm = /wasm|webassembly/i.test(text);
  return gpu && wasm ? 'WebGPU+WASM' : gpu ? 'WebGPU' : wasm ? 'WASM' : 'browser';
}

function decodeBase64(text: string): string {
  try { return Buffer.from(text, 'base64').toString('utf8'); } catch { return ''; }
}

/**
 * Research open-source tools for `capability` and gate every one. `usableNowMb` is the memory the host can give
 * right now (measured by the caller); a proposal whose documented footprint exceeds it says so.
 */
export async function researchOpenTools(
  input: { capability: ComputeCapability; usableNowMb: number | null; maxProposals?: number; maxLookups?: number },
  deps: OpenToolResearchDeps,
): Promise<ResearchOutcome> {
  const now = deps.now ?? Date.now;
  const checkedAt = new Date(now()).toISOString();
  const terms = RESEARCH_TERMS[input.capability];
  const maxProposals = input.maxProposals ?? 4;
  let lookupsLeft = input.maxLookups ?? 10;
  const outcome: ResearchOutcome = {
    capability: input.capability, queries: terms, proposals: [], rejected: [],
    sources: { github: 'ok', web: deps.webSearch ? 'ok' : 'not-configured' }, errors: [], researchedAt: checkedAt,
  };
  const seen = new Set<string>();
  const candidates: Array<{ repository: string; foundBy: ToolProposal['foundBy']; seed?: ToolSeed; facts?: GithubRepoFacts }> = [];
  const add = (repository: string, foundBy: ToolProposal['foundBy'], extra: { seed?: ToolSeed; facts?: GithubRepoFacts } = {}): void => {
    const key = repository.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ repository, foundBy, ...extra });
  };

  for (const seed of BROWSER_TOOL_SEEDS.filter((s) => s.capabilities.includes(input.capability))) add(seed.repository, 'seed', { seed });

  // GitHub search: one call; results carry licence + archive state already.
  try {
    const q = encodeURIComponent(`${terms.github} archived:false`);
    const found = await deps.github(`/search/repositories?q=${q}&sort=stars&order=desc&per_page=6`) as { items?: GithubRepoFacts[] };
    lookupsLeft -= 1;
    for (const item of found.items ?? []) if (REPO_PATTERN.test(item.full_name)) add(item.full_name, 'github-search', { facts: item });
  } catch (error) {
    outcome.sources.github = 'unavailable';
    outcome.errors.push(`GitHub search unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }

  // Web research lane (SearXNG): GitHub repositories it turns up are verified like everything else.
  if (deps.webSearch) {
    try {
      const urls = await deps.webSearch(terms.web);
      for (const repo of urls.map(repositoryFromUrl).filter((r): r is string => Boolean(r)).slice(0, 4)) add(repo, 'web-search');
    } catch (error) {
      outcome.sources.web = 'unavailable';
      outcome.errors.push(`Web research lane unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  for (const candidate of candidates) {
    if (outcome.proposals.length >= maxProposals) break;
    let facts = candidate.facts;
    if (!facts) {
      if (outcome.sources.github === 'unavailable' || lookupsLeft <= 0) {
        outcome.rejected.push({ repository: candidate.repository, licence: 'unverified', family: 'UNVERIFIED', reason: `${candidate.repository}: not proposed — its licence could not be verified live (${outcome.sources.github === 'unavailable' ? 'GitHub unreachable' : 'lookup budget spent'}).`, foundBy: candidate.foundBy });
        continue;
      }
      try {
        facts = await deps.github(`/repos/${candidate.repository}`) as GithubRepoFacts;
        lookupsLeft -= 1;
      } catch (error) {
        outcome.rejected.push({ repository: candidate.repository, licence: 'unverified', family: 'UNVERIFIED', reason: `${candidate.repository}: not proposed — GitHub lookup failed (${error instanceof Error ? error.message : String(error)}).`, foundBy: candidate.foundBy });
        continue;
      }
    }
    const repository = facts.full_name || candidate.repository;
    if (facts.archived) {
      outcome.rejected.push({ repository, licence: facts.license?.spdx_id ?? 'unknown', family: 'ARCHIVED', reason: `${repository}: not proposed — the repository is archived (unmaintained).`, foundBy: candidate.foundBy });
      continue;
    }
    const spdx = String(facts.license?.spdx_id ?? '').trim() || 'NOASSERTION';
    let codeLicence: string = spdx;
    let evidenceUrl: string | null = null;
    let evidenceSource: LicenceEvidence['source'] = 'github-repo-api';
    // GitHub says NOASSERTION for licences it cannot identify (custom terms). Read the text when the budget
    // allows, so the rejection names the actual licence rather than "unknown".
    let textVerdict: ImpunityVerdict | null = null;
    const codeVerdictBySpdx = classifyImpunityLicence(spdx);
    if ((codeVerdictBySpdx.clear || spdx === 'NOASSERTION') && lookupsLeft > 0) {
      try {
        const lic = await deps.github(`/repos/${repository}/license`) as { html_url?: string; content?: string; license?: { spdx_id?: string } };
        lookupsLeft -= 1;
        evidenceUrl = lic.html_url ?? null;
        evidenceSource = 'github-licence-api';
        if (spdx === 'NOASSERTION' && lic.content) textVerdict = classifyLicenceText(decodeBase64(lic.content));
      } catch { /* the repo API's spdx stays the evidence */ }
    }
    if (textVerdict && textVerdict.family !== 'UNKNOWN') codeLicence = textVerdict.licence;
    const components = candidate.seed?.components ?? [];
    const clearance = clearToolForImpunity({ name: repository, codeLicence, components });
    if (!clearance.clear) {
      const blocker = !clearance.code.clear ? clearance.code : clearance.components.find((c) => !c.verdict.clear)!.verdict;
      outcome.rejected.push({ repository, licence: clearance.code.licence, family: blocker.family, reason: clearance.reason, foundBy: candidate.foundBy });
      continue;
    }
    const documentedMb = candidate.seed?.documentedMb ?? null;
    outcome.proposals.push({
      id: `${input.capability}:${repository.toLowerCase()}`,
      repository,
      url: facts.html_url ?? `https://github.com/${repository}`,
      capability: input.capability,
      runtime: candidate.seed?.runtime ?? runtimeFrom(facts),
      purpose: candidate.seed?.purpose ?? (facts.description?.trim() || 'Open-source tool found by research.'),
      licence: { ...clearance.code, evidence: { spdx, url: evidenceUrl, source: evidenceSource, checkedAt } },
      components: clearance.components,
      componentsDeclared: Boolean(candidate.seed),
      footprint: {
        documentedMb,
        source: candidate.seed?.documentedSource ?? null,
        fitsNow: documentedMb != null && input.usableNowMb != null ? documentedMb <= input.usableNowMb : null,
        note: documentedMb != null
          ? `documented at ~${(documentedMb / 1024).toFixed(1)} GB by the project (not measured here)`
          : 'footprint not documented — it runs on this Mac\'s same memory, so a sandbox trial measures it before it is relied on',
      },
      stars: typeof facts.stargazers_count === 'number' ? facts.stargazers_count : null,
      pushedAt: facts.pushed_at ?? null,
      foundBy: candidate.foundBy,
      status: 'PROPOSED',
      activationAuthority: 'USER_REQUIRED',
    });
  }
  return outcome;
}
