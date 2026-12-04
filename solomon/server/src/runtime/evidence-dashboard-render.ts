import type { RuntimeEnsemble, EngineContribution, OutputAffordance } from './runtime-engine-ensemble.js';

// EVIDENCE DASHBOARD RENDER — compose the engines-in-tandem ensemble into the operator's dashboard.
//
// The operator's law: every engine fires on every request, and the result is the evidence dashboard
// — 3 big center boxes (box1 = the program/visual render, box2 = program status, box3 = a second
// status) with selectable evidence boxes rotating underneath from the sources Solomon used. Evidence
// feeds the data; CodeGen builds; Titan/Fabrication render. This maps gatherRuntimeEngineContributions
// (the routing priors) + any ACTUAL engine output into that layout.
//
// TRUTH INVARIANT: the ensemble is a routing PRIOR (executionObserved:false), so a box backed only by
// a contribution reads ROUTED, never PRODUCED. Only a real supplied output (a built program, a
// rendered scene, retrieved sources) makes a box PRODUCED — a prior is never dressed as a result.

export type DashboardRenderState = 'PRODUCED' | 'ROUTED' | 'IDLE';

// A visual artifact a render engine produced for box 1 — CodeGen's live loopback preview, a Titan
// image/scene, a Fabrication preview. The DESCRIPTOR is carried here; the CLIENT decides what is
// safe to embed (only loopback preview URLs + data URIs — never an arbitrary external URL).
export interface RenderArtifact {
  kind: 'preview_url' | 'image' | 'svg' | 'scene' | 'none';
  url?: string;
  svg?: string;
  alt?: string;
}

export interface DashboardBox {
  engineId: string;
  title: string;
  affordance: OutputAffordance | 'STATUS';
  renderState: DashboardRenderState;
  relevance: number;
  summary: string;
  selectable: boolean;
  renderArtifact?: RenderArtifact; // box 1 only, and only when PRODUCED
}

export interface EvidenceDashboardModel {
  centerBoxes: [DashboardBox, DashboardBox, DashboardBox]; // render, program status, secondary status
  rotatingEvidence: DashboardBox[];
}

// Real produced outputs, when an engine has actually run this turn. Absent => the corresponding box
// is ROUTED (a prior), not PRODUCED.
export interface EngineActuals {
  codegen?: { summary: string; previewUrl?: string | null; provenanceNote?: string };
  render?: { engineId: 'titan' | 'fabrication' | 'blender' | 'godot' | 'digital-twin'; summary: string; rendered: boolean; artifact?: RenderArtifact };
  programStatus?: string;
  evidenceSources?: Array<{ title: string; sourceLabel: string; live: boolean }>;
}

const RELEVANCE_ROUTED_FLOOR = 0.5; // below this, an un-produced engine is IDLE this turn, not shown as routed
const RENDER_ENGINES = new Set(['titan', 'fabrication', 'blender', 'godot', 'digital-twin', 'dimos', 'codegen']);
const RENDER_AFFORDANCES = new Set<OutputAffordance>(['MEDIA_RENDER', 'INTERACTIVE_MAP', 'INTERACTIVE_WORLD', 'CODE_WORKSPACE', 'PHYSICAL_TWIN']);

function byRelevance(a: EngineContribution, b: EngineContribution): number { return b.relevance - a.relevance; }
function find(ensemble: RuntimeEnsemble, engineId: string): EngineContribution | undefined {
  return ensemble.contributions.find((c) => c.engineId === engineId);
}

/** The highest-relevance engine whose affordance is a visual/program render — box 1's owner. */
function primaryRenderContribution(ensemble: RuntimeEnsemble): EngineContribution | undefined {
  return ensemble.contributions
    .filter((c) => RENDER_ENGINES.has(c.engineId) && c.suggestedAffordances.some((a) => RENDER_AFFORDANCES.has(a)))
    .sort(byRelevance)[0]
    ?? ensemble.contributions.filter((c) => RENDER_ENGINES.has(c.engineId)).sort(byRelevance)[0];
}

function renderBoxFor(contribution: EngineContribution | undefined, produced: { summary: string; rendered: boolean } | null, fallbackTitle: string): DashboardBox {
  if (!contribution) {
    return { engineId: 'conductor', title: fallbackTitle, affordance: 'STATUS', renderState: 'IDLE', relevance: 0, summary: 'No render engine is engaged for this request.', selectable: false };
  }
  const affordance = contribution.suggestedAffordances.find((a) => RENDER_AFFORDANCES.has(a)) ?? 'STATUS';
  if (produced) {
    return { engineId: contribution.engineId, title: fallbackTitle, affordance, renderState: 'PRODUCED', relevance: contribution.relevance, summary: produced.summary, selectable: true };
  }
  const routed = contribution.relevance >= RELEVANCE_ROUTED_FLOOR;
  return {
    engineId: contribution.engineId,
    title: fallbackTitle,
    affordance,
    renderState: routed ? 'ROUTED' : 'IDLE',
    relevance: contribution.relevance,
    summary: routed ? `${contribution.observation} (nothing rendered yet — routed, not produced.)` : contribution.observation,
    selectable: false,
  };
}

/**
 * Compose the ensemble (+ any real engine output) into the 3-box evidence dashboard. With no
 * actuals, every center box reads ROUTED/IDLE — the honest "engines are engaged, nothing produced
 * yet" state. Supplying an actual (a built program, a rendered scene, sources) flips only that box
 * to PRODUCED.
 */
export function assembleEvidenceDashboard(ensemble: RuntimeEnsemble, actuals: EngineActuals = {}): EvidenceDashboardModel {
  // Box 1 — the primary program/visual render (Titan/CodeGen/Fabrication/…).
  const primary = primaryRenderContribution(ensemble);
  const producedRender = actuals.render
    ? { summary: actuals.render.summary, rendered: actuals.render.rendered }
    : actuals.codegen && primary?.engineId === 'codegen'
      ? { summary: actuals.codegen.summary + (actuals.codegen.provenanceNote ? ` — ${actuals.codegen.provenanceNote}` : ''), rendered: Boolean(actuals.codegen.previewUrl) }
      : null;
  // Box 1 is the VISUAL render box: it may only read PRODUCED when something was
  // actually rendered. A result with rendered:false (a TEXT_ONLY preview, or CodeGen
  // with no preview URL) must NOT flip box 1 to PRODUCED/LIVE — its textual execution
  // status belongs to the program-status box (box 2). So pass null unless rendered.
  const box1 = renderBoxFor(primary, producedRender && producedRender.rendered ? producedRender : null, 'Program render');
  // Attach the visual artifact for box 1 (only when actually produced): a render engine's artifact,
  // else CodeGen's live loopback preview. The client applies the embed safety guard.
  if (box1.renderState === 'PRODUCED') {
    const artifact: RenderArtifact | undefined = actuals.render?.artifact
      ?? (actuals.codegen?.previewUrl && primary?.engineId === 'codegen'
        ? { kind: 'preview_url', url: actuals.codegen.previewUrl, alt: 'Live preview of the generated program' }
        : undefined);
    if (artifact) box1.renderArtifact = artifact;
  }

  // Box 2 — program/build status (CodeGen's link).
  const codegen = find(ensemble, 'codegen');
  const box2: DashboardBox = actuals.codegen || actuals.programStatus
    ? { engineId: 'codegen', title: 'Program status', affordance: 'STATUS', renderState: 'PRODUCED', relevance: codegen?.relevance ?? 0.5, summary: actuals.programStatus ?? actuals.codegen!.summary, selectable: true }
    : { engineId: 'codegen', title: 'Program status', affordance: 'STATUS', renderState: 'ROUTED', relevance: codegen?.relevance ?? 0, summary: 'No program has been built for this request yet.', selectable: false };

  // Box 3 — a second status: the evidence engine's grounding status (its produced/ routed state).
  const evidence = find(ensemble, 'evidence');
  const sourceCount = actuals.evidenceSources?.length ?? 0;
  const box3: DashboardBox = sourceCount > 0
    ? { engineId: 'evidence', title: 'Evidence status', affordance: 'STATUS', renderState: 'PRODUCED', relevance: evidence?.relevance ?? 0.5, summary: `${sourceCount} source(s) retrieved and attributed for this request.`, selectable: true }
    : { engineId: 'evidence', title: 'Evidence status', affordance: 'STATUS', renderState: 'ROUTED', relevance: evidence?.relevance ?? 0, summary: evidence?.observation ?? 'Evidence not yet gathered.', selectable: false };

  // Rotating evidence — the selectable source boxes beneath. Produced sources first (honest live/demo),
  // then the evidence/openaleph routing priors so the row is never empty even before retrieval.
  const rotatingEvidence: DashboardBox[] = [];
  for (const src of actuals.evidenceSources ?? []) {
    rotatingEvidence.push({ engineId: 'evidence', title: src.title, affordance: 'EVIDENCE_REPORT', renderState: 'PRODUCED', relevance: 1, summary: `${src.sourceLabel}${src.live ? '' : ' — DEMO/illustrative, not live-retrieved'}`, selectable: true });
  }
  for (const c of ensemble.contributions.filter((x) => x.suggestedAffordances.includes('EVIDENCE_REPORT')).sort(byRelevance)) {
    if (c.relevance < RELEVANCE_ROUTED_FLOOR) continue;
    rotatingEvidence.push({ engineId: c.engineId, title: `${c.engineId} — pending evidence`, affordance: 'EVIDENCE_REPORT', renderState: 'ROUTED', relevance: c.relevance, summary: c.observation, selectable: false });
  }

  return { centerBoxes: [box1, box2, box3], rotatingEvidence };
}
