#!/usr/bin/env tsx
// RENDER-ARTIFACT-ADAPTERS — each render engine's REAL output maps to the box-1 artifact honestly.
//
// Fabrication's static SVG concept and the design SVG are genuine headless renders; CodeGen's
// loopback preview is a live URL; a Titan GPU/filesystem render is NOT embeddable headlessly and so
// emits nothing. Nothing fabricates a render, and a non-loopback URL is refused at the adapter too.

import assert from 'node:assert/strict';
import { fabricationRenderArtifact, svgDesignRenderArtifact, codegenRenderArtifact, titanRenderArtifact } from '../../server/src/runtime/render-artifact-adapters.js';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, `FAIL ${label}`); console.log(`PASS ${label}`); passed += 1; }

function main(): void {
  // Fabrication
  const fab = fabricationRenderArtifact({ artifactKind: 'STATIC_SVG_CONCEPT', svgMarkup: '<svg><rect/></svg>' });
  check('RAA-01 a fabrication static SVG concept becomes an svg artifact', fab.kind === 'svg' && (fab.svg ?? '').includes('<svg'));
  check('RAA-01b the fabrication artifact is labelled a concept, not a validated render', /concept/i.test(fab.alt ?? '') && /not a validated/i.test(fab.alt ?? ''));
  check('RAA-02 TEXT_ONLY / NONE fabrication emits no visual',
    fabricationRenderArtifact({ artifactKind: 'TEXT_ONLY', svgMarkup: null }).kind === 'none' && fabricationRenderArtifact({ artifactKind: 'NONE', svgMarkup: null }).kind === 'none');

  // Poster / design
  check('RAA-03 a design SVG becomes an svg artifact', svgDesignRenderArtifact('<svg width="10"></svg>').kind === 'svg');
  check('RAA-03b an empty/absent design SVG emits nothing', svgDesignRenderArtifact('').kind === 'none' && svgDesignRenderArtifact(null).kind === 'none');

  // CodeGen
  check('RAA-04 a loopback CodeGen preview becomes a preview_url artifact', codegenRenderArtifact('http://localhost:5199/x').kind === 'preview_url');
  check('RAA-04b an EXTERNAL CodeGen preview url is refused at the adapter (defence in depth)', codegenRenderArtifact('https://evil.example.com/x').kind === 'none');

  // Titan / Godot
  check('RAA-05 a Titan render with a servable loopback URL becomes a preview_url', titanRenderArtifact({ servedUrl: 'http://127.0.0.1:9001/scene' }).kind === 'preview_url');
  check('RAA-05b a Titan render with no servable URL (GPU/path only) emits nothing', titanRenderArtifact({}).kind === 'none' && titanRenderArtifact({ servedUrl: 'https://evil.example.com/x' }).kind === 'none');

  console.log(`\nrender-artifact-adapters ${passed}/9`);
  if (passed !== 9) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== RENDER-ARTIFACT-ADAPTERS: PASS ===');
}

main();
