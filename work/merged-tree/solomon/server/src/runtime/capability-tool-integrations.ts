// GOVERNED CAPABILITY-TOOL INTEGRATION PLANS — descriptors ONLY.
//
// The capability scout (routes/capability-scout.ts + runtime/capability-scout.ts) already IDENTIFIES a set
// of Mac-runnable, open-source tools in CORE_CAPABILITY_TARGETS. This module answers the next question an
// operator asks about the ones that make Solomon better at ITS OWN job: "for each, what exactly is the
// governed plan to integrate it, what runs on-device vs. external, and what proof gates its adoption?"
//
// This file is PURE + DETERMINISTIC. It performs NO network, NO install, NO filesystem, NO activation.
// Every entry is a proposal + adapter PLAN. Acquisition and activation stay USER-gated (mirrors the scout's
// activationAuthority: 'USER_REQUIRED'); proposeToolIntegration() returns a `build` flag that ALWAYS
// defaults false, so nothing here can self-activate. The scout's live GitHub probe remains the authority on
// each tool's real SPDX license at acquisition time — the `license` field below is the acquisition-gate
// EXPECTATION the plan is written against, not a runtime assertion (see the shared risk note on each entry).

/**
 * One governed integration proposal for a Mac-ready, locally-runnable capability tool the scout already
 * tracks. Mirrors the shape/vocabulary of capability-scout.ts's CapabilityTarget/CapabilityObservation so
 * the two describe the same tools consistently.
 */
export interface ToolIntegration {
  /** Stable id — matches the scout's CORE_CAPABILITY_TARGETS id. */
  id: string;
  /** owner/name — matches the scout's target repository. */
  repository: string;
  /** Solomon engine the tool feeds — matches the scout's engine string. */
  engine: string;
  /** One line: how this makes Solomon better at its job. */
  whatItImproves: string;
  /** Every tool here self-hosts on the operator's Mac (some behind a loopback service). */
  localRunnable: true;
  /** Acquisition-gate expected SPDX. The scout re-confirms the real license live before any download. */
  license: string;
  /** The concrete, governed adapter plan — descriptors only, no code runs from here. */
  integrationPlan: string[];
  /** Data the adapter reads/writes, all through injectable governed seams. */
  dataDependencies: string[];
  /** The exact, hermetic proof that must pass before this tool may graduate to a core capability. */
  acceptanceProof: string;
  /** Honest risks + the license re-verification note. */
  risks: string[];
}

/**
 * The concise operator-facing proposal produced by proposeToolIntegration(). It restates what Solomon
 * found, why it matters, the local-vs-external split, the exact acceptance proof, and carries a user-gated
 * `build` flag that defaults false. Mirrors the scout's USER_REQUIRED activation posture + vocalDisclosure.
 */
export interface GovernedToolProposal {
  id: string;
  repository: string;
  engine: string;
  /** What Solomon found (headline). */
  headline: string;
  /** Why it matters for Solomon's job. */
  whyItMatters: string;
  /** What runs on the operator's device. */
  runsLocally: string[];
  /** What (if anything) leaves the device, and only through the governed egress lane. */
  runsExternal: string[];
  license: string;
  dataDependencies: string[];
  /** The exact proof that gates adoption. */
  acceptanceProof: string;
  risks: string[];
  /** Acquisition + activation always require the operator (mirrors the scout). */
  activationAuthority: 'USER_REQUIRED';
  /** User-gated build flag. ALWAYS false here — nothing self-activates. */
  build: boolean;
  /** Person-like spoken disclosure of benefit, boundary, and the fact that the operator decides. */
  vocalDisclosure: string;
}

// Shared, honest note appended to every entry's risks: the descriptor's license is the plan's expectation,
// and the scout's live probe is the real authority before any acquisition.
const LICENSE_REVERIFY_NOTE =
  'License SPDX shown is the acquisition-gate expectation this plan is written against; the capability scout re-confirms the real license live from GitHub before any download (see capability-scout.ts licenseMayAcquire).';

// Frozen source of truth. Ordered to match the scout's CORE_CAPABILITY_TARGETS discovery order for the
// tools that improve Solomon at its own job (answer quality, evaluation, evidence, private search, memory).
const TOOL_INTEGRATIONS: readonly ToolIntegration[] = Object.freeze([
  {
    id: 'torlink', repository: 'baairon/torlink', engine: 'media-discovery', localRunnable: true, license: 'MIT',
    whatItImproves: 'Operator-directed local discovery and retrieval of authorized peer-to-peer content.',
    integrationPlan: ['Threat-scan and content-address the upstream source.', 'Run as a governed local subprocess with bounded paths.', 'Treat search results as untrusted candidates.', 'Require Solomon approval before download or seeding and emit an audit receipt.'],
    dataDependencies: ['Operator search terms', 'Local approved download directory'],
    acceptanceProof: 'A hermetic adapter proof uses fixtures to verify search normalization, path confinement, approval gating, and zero unapproved downloads or seeding.',
    risks: [LICENSE_REVERIFY_NOTE, 'Torrent results do not establish licensing; the operator must have rights to the requested content.', 'Peer-to-peer use exposes network metadata and downloaded files are untrusted.'],
  },
  {
    id: 'prowlarr', repository: 'Prowlarr/Prowlarr', engine: 'media-indexing', localRunnable: true, license: 'GPL-3.0',
    whatItImproves: 'One local, health-aware search interface over operator-approved Torznab and Newznab indexers.',
    integrationPlan: ['Run Prowlarr as an isolated loopback service.', 'Store its credential in Solomon\'s governed vault.', 'Allow searches through governed egress.', 'Require approval before forwarding any release to a download client.'],
    dataDependencies: ['Approved indexer configuration', 'Loopback Prowlarr API endpoint', 'Vault credential reference'],
    acceptanceProof: 'A fixture-backed adapter proof verifies tenant isolation, indexer allowlisting, provenance, approval gating, and that no release is pushed without authority.',
    risks: [LICENSE_REVERIFY_NOTE, 'GPL service must remain across the process boundary.', 'Indexer results are untrusted and may reference unauthorized or malicious content.'],
  },
  {
    id: 'dspy',
    repository: 'stanfordnlp/dspy',
    engine: 'answer-quality',
    whatItImproves:
      'Self-optimizing answers: turns hand-written prompts into measured, compiled prompt/programs so grounded-answer quality improves against a frozen eval set instead of by guesswork.',
    localRunnable: true,
    license: 'MIT',
    integrationPlan: [
      'Stand up DSPy in a managed Python venv worker OFF the 8 GB coordinator; the coordinator only sends a task packet and receives compiled artifacts.',
      'Wire the DSPy LM behind an injectable seam pointing at the LOCAL Ollama provider (qwen3:0.6b think:false first); a cloud teacher/judge is optional and reachable ONLY through the governed egress lane.',
      'Scope the adapter ADVISORY: DSPy proposes an optimized prompt/program; it never rewrites the live answer contract without operator approval.',
      'Compile against a frozen, versioned eval set drawn from the existing answer-grounding / grounded-answer proofs; store compiled artifacts in the local capability ledger.',
      'Gate graduation on the capability-acquisition scorecard (build/proof/reality all pass, zero ungoverned egress) before any compiled program is promoted.',
    ],
    dataDependencies: [
      'Frozen answer-quality eval set (questions + grounded gold answers)',
      'Local Ollama model endpoint (loopback)',
      'Local capability ledger for compiled prompt/program artifacts',
    ],
    acceptanceProof:
      'A hermetic tests/dspy-answer-quality/run.ts compiles a program over the frozen eval set and asserts the grounded-answer score rises vs. the hand-written baseline with ZERO ungoverned egress; the compiled artifact is advisory until the operator promotes it.',
    risks: [
      LICENSE_REVERIFY_NOTE,
      'Optimized prompts can overfit the frozen eval set — parity must be measured on a held-out slice, not just the training slice.',
      'A cloud teacher model is a data-egress surface; default is local-only and any external LM stays behind the governed egress lane.',
    ],
  },
  {
    id: 'promptfoo',
    repository: 'promptfoo/promptfoo',
    engine: 'answer-quality',
    whatItImproves:
      'Regression-proof answer quality: a repeatable eval + red-team harness that scores every answer-contract change so quality is proven, not asserted.',
    localRunnable: true,
    license: 'MIT',
    integrationPlan: [
      'Run promptfoo as a governed local subprocess (Node CLI) over a frozen, versioned test set checked into the repo — no network by default.',
      'Point its providers at the LOCAL inference ladder via an injectable seam; remote provider probes only under the governed egress lane with operator authority.',
      'Adopt it as a QUALITY GATE, not a runtime dependency: it scores answer-contract / grounded-answer changes in CI-style hand-validation, never in the live answer path.',
      'Emit scorecards + regression deltas to the local evidence ledger so a quality change is a receipt, not a claim (prove-before-speak).',
      'Wire its red-team/assertion packs to the existing guardrail proofs so a prompt-injection or fabrication regression fails the gate.',
    ],
    dataDependencies: [
      'Frozen prompt/answer test set + assertion packs (versioned in-repo)',
      'Local inference-ladder endpoints (loopback)',
      'Local evidence ledger for scorecards + regression deltas',
    ],
    acceptanceProof:
      'A hermetic tests/promptfoo-eval-gate/run.ts runs the frozen suite offline and asserts a known-good answer-contract config passes and a seeded regression FAILS the gate — proving the harness actually catches quality drops with no ungoverned egress.',
    risks: [
      LICENSE_REVERIFY_NOTE,
      'An eval harness only measures what its test set covers; a stale or thin suite gives false confidence, so the suite must grow with the answer contract.',
      'Provider config can accidentally point at a paid/cloud endpoint — the seam defaults local and external calls stay behind the governed egress lane.',
    ],
  },
  {
    id: 'docling',
    repository: 'docling-project/docling',
    engine: 'evidence',
    whatItImproves:
      'Richer evidence: high-fidelity, layout-aware parsing of PDFs and office documents into structured passages the evidence engine can cite precisely.',
    localRunnable: true,
    license: 'MIT',
    integrationPlan: [
      'Run docling fully on-device in a managed Python venv worker; document bytes never leave the machine (aligns with research INBOUND-ONLY + data-egress doctrine).',
      'Expose a single parse seam: file/bytes in → structured, layout-aware passages (headings, tables, reading order) out, tagged with page/coordinate provenance.',
      'Feed parsed passages into the existing evidence/knowledge index as CANDIDATE evidence with per-claim provenance; Solomon\'s ledger + credibility scoring stay canonical.',
      'Bound the worker (page/size/time caps) so a hostile or malformed document cannot exhaust the 8 GB coordinator.',
      'Keep it advisory to the evidence engine — parsing adds sources, it never certifies a claim on its own.',
    ],
    dataDependencies: [
      'Operator-supplied documents (PDF/DOCX/PPTX/HTML) — processed locally, never uploaded',
      'Local evidence/knowledge index for parsed passages + provenance',
    ],
    acceptanceProof:
      'A hermetic tests/docling-evidence-parse/run.ts parses a fixture PDF offline and asserts structured passages come back with page-level provenance and NO network access — proving richer, citable evidence with zero document egress.',
    risks: [
      LICENSE_REVERIFY_NOTE,
      'Complex layouts (multi-column, scanned images) can mis-order text; parsed passages stay CANDIDATE evidence pending corroboration, never auto-certified.',
      'Malformed documents are an archive/parser attack surface — the worker is sandboxed and resource-capped.',
    ],
  },
  {
    id: 'searxng',
    repository: 'searxng/searxng',
    engine: 'evidence-search',
    whatItImproves:
      'Private, source-diverse meta-search: one governed, self-hosted search front-end across many engines with no third-party tracker, feeding the source spread the evidence dashboard needs.',
    localRunnable: true,
    license: 'AGPL-3.0',
    integrationPlan: [
      'Run SearXNG as an ISOLATED loopback service (separate process/container); Solomon queries it over 127.0.0.1 only and NEVER links its AGPL source into the proprietary desktop app.',
      'Treat every result as INBOUND-ONLY evidence: outbound meta-search to public engines is the capability itself and is dispatched only through the governed egress lane.',
      'Feed ranked results into the general research path as multiple sources so the evidence dashboard shows real source SPREAD (counters the one-source bug — maxPages/source-diversity doctrine).',
      'Never place operator/personal data in query strings; queries carry only the research terms (privacy doctrine).',
      'Keep it a FALLBACK/augment to the deterministic reach-out — it broadens sources, it is not a new authority.',
    ],
    dataDependencies: [
      'Search query terms only (never personal/tenant data in the query string)',
      'Loopback SearXNG service endpoint (127.0.0.1)',
      'Governed egress lane for the upstream engine fetches',
    ],
    acceptanceProof:
      'A hermetic tests/searxng-meta-search/run.ts drives the result-normalization + source-diversity mapping against a canned SearXNG JSON fixture (no live network) and asserts multiple distinct sources are surfaced with provenance — proving source spread without linking AGPL code or leaking query data.',
    risks: [
      LICENSE_REVERIFY_NOTE,
      'AGPL-3.0: source may be inspected but is NEVER folded into Solomon — it runs only as an isolated loopback service across a process boundary.',
      'Meta-search reaches the open internet; results are untrusted inbound content, kept as candidate evidence and subject to per-claim corroboration.',
    ],
  },
  {
    id: 'mempalace',
    repository: 'MemPalace/mempalace',
    engine: 'memory-retrieval',
    whatItImproves:
      'Sharper recall: fast associative memory retrieval that surfaces relevant prior evidence and preferences as advisory candidates, improving continuity without becoming a second source of truth.',
    localRunnable: true,
    license: 'MIT',
    integrationPlan: [
      'Run the memory index + retrieval on-device behind a single retrieve seam: query in → ranked candidate passages out, each carrying tenant + provenance.',
      'Keep Solomon\'s evidence ledger, tenant isolation, and retention policy CANONICAL — staged source never becomes an automatic memory OWNER or writer.',
      'Namespace every entry by tenant␟conversation (mirrors the turn-feed tenant namespace) so cross-tenant retrieval is dropped by construction.',
      'Return retrieved items as ADVISORY candidates for the knowledge/preference memory spine; the operator/ledger decide what is authoritative.',
      'Gate graduation on the capability-acquisition scorecard with zero ungoverned egress before it augments the live retrieval path.',
    ],
    dataDependencies: [
      'Existing knowledge/preference memory entries (tenant-namespaced)',
      'Local memory index store (on-device)',
      'Tenant + conversation namespace keys for isolation',
    ],
    acceptanceProof:
      'A hermetic tests/mempalace-memory-retrieval/run.ts indexes fixture memories for two tenants and asserts a query returns the relevant tenant\'s passages ranked, returns NOTHING across the tenant boundary, and stays advisory — proving sharper recall with isolation intact and no egress.',
    risks: [
      LICENSE_REVERIFY_NOTE,
      'A memory retriever can surface stale or wrong prior context; results stay advisory candidates, never certified, and never override the canonical ledger.',
      'Cross-tenant leakage would be severe — isolation is enforced by tenant␟conversation namespacing and proven by the acceptance test.',
    ],
  },
]);

/** List all governed tool-integration descriptors. Returns a deep, independent copy (pure + deterministic). */
export function listToolIntegrations(): ToolIntegration[] {
  return TOOL_INTEGRATIONS.map((entry) => JSON.parse(JSON.stringify(entry)) as ToolIntegration);
}

/** Look up a single descriptor by id, or undefined. Deep copy so callers cannot mutate the frozen source. */
export function getToolIntegration(id: string): ToolIntegration | undefined {
  const found = TOOL_INTEGRATIONS.find((entry) => entry.id === id);
  return found ? (JSON.parse(JSON.stringify(found)) as ToolIntegration) : undefined;
}

/**
 * Build the concise, operator-facing governed proposal for one tool. Deterministic: the same id always
 * yields a deep-equal object. The `build` flag is ALWAYS false — acquisition/activation stay user-gated and
 * nothing here self-activates.
 */
export function proposeToolIntegration(id: string): GovernedToolProposal {
  const entry = TOOL_INTEGRATIONS.find((candidate) => candidate.id === id);
  if (!entry) {
    throw new Error(`Unknown capability-tool integration: ${id}. Known ids: ${TOOL_INTEGRATIONS.map((e) => e.id).join(', ')}.`);
  }
  const runsLocally = LOCAL_EXTERNAL_SPLIT[entry.id].local.slice();
  const runsExternal = LOCAL_EXTERNAL_SPLIT[entry.id].external.slice();
  const headline = `Found ${entry.id} (${entry.repository}) — a locally-runnable ${entry.engine} upgrade Solomon can adopt under governance.`;
  const externalLine =
    runsExternal.length === 1 && runsExternal[0].startsWith('None')
      ? 'nothing leaves the device by default'
      : `external only through the governed egress lane: ${runsExternal.join('; ')}`;
  const vocalDisclosure =
    `${entry.id}: ${entry.whatItImproves} Runs locally (${runsLocally.join('; ')}); ${externalLine}. ` +
    `License ${entry.license} (${entry.engine}). Proof before adoption: ${entry.acceptanceProof} ` +
    `Acquisition and activation require your authority — nothing is built or turned on until you say so.`;
  return {
    id: entry.id,
    repository: entry.repository,
    engine: entry.engine,
    headline,
    whyItMatters: entry.whatItImproves,
    runsLocally,
    runsExternal,
    license: entry.license,
    dataDependencies: entry.dataDependencies.slice(),
    acceptanceProof: entry.acceptanceProof,
    risks: entry.risks.slice(),
    activationAuthority: 'USER_REQUIRED',
    build: false, // user-gated; never true from this pure descriptor path
    vocalDisclosure,
  };
}

// The explicit local-vs-external split for each tool. Kept beside the descriptors so the proposal narration
// is deterministic and the boundary posture (especially AGPL/loopback + egress) is stated, not implied.
const LOCAL_EXTERNAL_SPLIT: Record<string, { local: string[]; external: string[] }> = {
  torlink: { local: ['governed TorLink subprocess, result normalization, download-path confinement'], external: ['operator-approved torrent indexes and peer-to-peer network only after approval'] },
  prowlarr: { local: ['isolated Prowlarr loopback service and governed adapter'], external: ['only operator-approved Torznab/Newznab indexers; release forwarding requires approval'] },
  dspy: {
    local: [
      'DSPy compile/optimize loop over Solomon prompts/programs against LOCAL Ollama models',
      'compiled prompt/program artifacts written to the local capability ledger',
    ],
    external: ['None by default — an optional cloud teacher/judge LM only under operator authority'],
  },
  promptfoo: {
    local: [
      'promptfoo eval harness runs as a governed local subprocess over a frozen in-repo test set',
      'scorecards + regression deltas written to the local evidence ledger',
    ],
    external: ['None by default — remote provider probes only under operator authority'],
  },
  docling: {
    local: ['docling parses PDF/office documents into structured evidence entirely on-device in a managed venv worker'],
    external: ['None — parsing is fully offline; document content never leaves the device'],
  },
  searxng: {
    local: ['a self-hosted SearXNG service runs in a separate loopback process/container, queried over 127.0.0.1 only'],
    external: ['outbound meta-search queries to public search engines (the capability itself); results are inbound-only evidence'],
  },
  mempalace: {
    local: [
      'memory index + retrieval run on-device',
      'retrieved passages are advisory candidates for the canonical evidence ledger',
    ],
    external: ['None — retrieval is fully local'],
  },
};
