import type { RenderArtifact } from './evidence-dashboard-render.js';
import type { GovernedFabricationPreview } from './fabrication-preview-engine.js';

// RENDER ARTIFACT ADAPTERS — map each render engine's REAL output into the box-1 artifact seam,
// honestly. Fabrication's static SVG concept and the poster/design SVG are genuine, headless-safe
// renders; CodeGen's loopback preview is a live embeddable URL; a Titan/Godot GPU render or a
// filesystem artifact path is NOT embeddable headlessly, so it emits nothing (the box shows its
// status text). Nothing here fabricates a render — a routing prior stays un-rendered upstream.

const LOOPBACK_URL = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i;

/**
 * Fabrication → box 1. Its STATIC_SVG_CONCEPT is a real render, but it is a CONCEPT, not a validated
 * CAD/manufacturing render — the alt says so. TEXT_ONLY / NONE emit no visual.
 */
export function fabricationRenderArtifact(preview: Pick<GovernedFabricationPreview, 'artifactKind' | 'svgMarkup'>): RenderArtifact {
  if (preview.artifactKind === 'STATIC_SVG_CONCEPT' && typeof preview.svgMarkup === 'string' && preview.svgMarkup.trim().length > 0) {
    return { kind: 'svg', svg: preview.svgMarkup, alt: 'Fabrication static concept — not a validated CAD/manufacturing render' };
  }
  return { kind: 'none' };
}

/** Poster / creative-design → box 1 (real inline SVG, headless-safe). */
export function svgDesignRenderArtifact(svg: string | null | undefined, alt = 'Generated design'): RenderArtifact {
  return typeof svg === 'string' && svg.trim().length > 0 ? { kind: 'svg', svg, alt } : { kind: 'none' };
}

/** CodeGen → box 1: its live loopback preview. A non-loopback URL is refused here too (defence in depth). */
export function codegenRenderArtifact(previewUrl: string | null | undefined): RenderArtifact {
  return typeof previewUrl === 'string' && LOOPBACK_URL.test(previewUrl)
    ? { kind: 'preview_url', url: previewUrl, alt: 'Live preview of the generated program' }
    : { kind: 'none' };
}

/**
 * Titan / Godot render → box 1 ONLY when there is a SERVABLE loopback URL. A GPU-only render or a
 * bare filesystem artifact path is not embeddable headlessly, so it honestly emits nothing — the box
 * reports its render status instead of showing a broken or fabricated frame.
 */
export function titanRenderArtifact(input: { servedUrl?: string | null }): RenderArtifact {
  return input.servedUrl && LOOPBACK_URL.test(input.servedUrl)
    ? { kind: 'preview_url', url: input.servedUrl, alt: 'Titan render' }
    : { kind: 'none' };
}
