import { gatherRuntimeEngineContributions } from './runtime-engine-ensemble.js';
import { assembleEvidenceDashboard, type EvidenceDashboardModel, type EngineActuals } from './evidence-dashboard-render.js';
import { fabricationRenderArtifact, svgDesignRenderArtifact, titanRenderArtifact } from './render-artifact-adapters.js';

// TURN DASHBOARD — compose a real turn's engine outputs into the 3-box evidence dashboard model.
//
// This is what the live turn calls: given the query and whatever the engines actually produced
// (a CodeGen build + loopback preview, a Fabrication static-SVG concept, a design SVG, a Titan
// served render, retrieved sources), it runs the engines-in-tandem ensemble and composes the model
// via the render-artifact adapters. The truth invariant is preserved end to end: only a real produced
// output flips a box to PRODUCED and only a safe artifact (SVG / loopback preview) reaches box 1.

export interface TurnEngineOutputs {
  activeSurfaceKind?: string;
  codegen?: { summary: string; previewUrl?: string | null; provenanceNote?: string };
  fabricationPreview?: { artifactKind: 'STATIC_SVG_CONCEPT' | 'TEXT_ONLY' | 'NONE'; svgMarkup: string | null; summary?: string };
  designSvg?: { svg: string; summary?: string };
  titan?: { servedUrl?: string | null; summary?: string };
  programStatus?: string;
  evidenceSources?: Array<{ title: string; sourceLabel: string; live: boolean }>;
}

// Pick the box-1 render actual from whichever engine produced a visual this turn (design > fabrication
// concept > titan served render). CodeGen's loopback preview is applied by the assembler via
// actuals.codegen, so it is not duplicated here.
function renderActualFrom(outputs: TurnEngineOutputs): EngineActuals['render'] {
  if (outputs.designSvg?.svg) {
    const artifact = svgDesignRenderArtifact(outputs.designSvg.svg, 'Generated design');
    if (artifact.kind !== 'none') return { engineId: 'titan', summary: outputs.designSvg.summary ?? 'Design rendered.', rendered: true, artifact };
  }
  if (outputs.fabricationPreview) {
    const artifact = fabricationRenderArtifact(outputs.fabricationPreview);
    return {
      engineId: 'fabrication',
      summary: outputs.fabricationPreview.summary ?? 'Fabrication concept rendered.',
      rendered: artifact.kind !== 'none',
      ...(artifact.kind !== 'none' ? { artifact } : {}),
    };
  }
  if (outputs.titan?.servedUrl) {
    const artifact = titanRenderArtifact({ servedUrl: outputs.titan.servedUrl });
    if (artifact.kind !== 'none') return { engineId: 'titan', summary: outputs.titan.summary ?? 'Titan render.', rendered: true, artifact };
  }
  return undefined;
}

export function buildTurnDashboard(query: string, outputs: TurnEngineOutputs = {}): EvidenceDashboardModel {
  const ensemble = gatherRuntimeEngineContributions(query, outputs.activeSurfaceKind ? { activeSurfaceKind: outputs.activeSurfaceKind } : {});
  const actuals: EngineActuals = {
    codegen: outputs.codegen,
    render: renderActualFrom(outputs),
    programStatus: outputs.programStatus,
    evidenceSources: outputs.evidenceSources,
  };
  return assembleEvidenceDashboard(ensemble, actuals);
}
