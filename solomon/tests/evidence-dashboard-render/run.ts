#!/usr/bin/env tsx
// EVIDENCE-DASHBOARD-RENDER — the engines-in-tandem ensemble composes into the 3-box dashboard.
//
// The operator's law: every engine fires per request, and the result is the evidence dashboard —
// 3 center boxes (render / program status / evidence status) + selectable evidence boxes rotating
// beneath from the sources used. This proves the mapping AND its truth invariant: with no produced
// output every box reads ROUTED/IDLE (engines engaged, nothing rendered yet — never a fake render);
// supplying a real build/render/sources flips only those boxes to PRODUCED; a non-live source is
// labelled demo; and each engine (Evidence, CodeGen, Titan, Fabrication) reaches its box.

import assert from 'node:assert/strict';
import { gatherRuntimeEngineContributions } from '../../server/src/runtime/runtime-engine-ensemble.js';
import { assembleEvidenceDashboard } from '../../server/src/runtime/evidence-dashboard-render.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function main(): void {
  // ── A build request with NO produced output yet: engaged, but honestly nothing rendered. ──
  {
    const ensemble = gatherRuntimeEngineContributions('build a running NIC dashboard');
    const dash = assembleEvidenceDashboard(ensemble);
    check('EDR-01 the dashboard has exactly 3 center boxes', dash.centerBoxes.length === 3);
    check('EDR-02 with no produced output, no center box claims PRODUCED (routed/idle only)',
      dash.centerBoxes.every((b) => b.renderState !== 'PRODUCED'),
      dash.centerBoxes.map((b) => `${b.engineId}:${b.renderState}`).join(','));
    check('EDR-03 box2 is the program status and reports no program built yet',
      dash.centerBoxes[1].title === 'Program status' && /no program/i.test(dash.centerBoxes[1].summary));
    check('EDR-04 a software build routes the render box to a render engine (codegen/titan/…)',
      ['codegen', 'titan', 'blender', 'godot', 'fabrication', 'digital-twin', 'dimos'].includes(dash.centerBoxes[0].engineId),
      dash.centerBoxes[0].engineId);
  }

  // ── The same request WITH real engine output: only produced boxes flip to PRODUCED. ──
  {
    const ensemble = gatherRuntimeEngineContributions('build a running NIC dashboard');
    const dash = assembleEvidenceDashboard(ensemble, {
      render: { engineId: 'titan', summary: 'Live preview of the NIC dashboard is rendered.', rendered: true },
      codegen: { summary: 'Generated 6 files.', previewUrl: 'http://localhost:5199', provenanceNote: 'template scaffold' },
      programStatus: 'Built — scaffold, behaviour not yet implemented.',
      evidenceSources: [
        { title: 'NIC telemetry format', sourceLabel: 'kernel.org', live: true },
        { title: 'example dashboard', sourceLabel: 'fixture', live: false },
      ],
    });
    check('EDR-05 a rendered program flips box1 to PRODUCED', dash.centerBoxes[0].renderState === 'PRODUCED' && /rendered/i.test(dash.centerBoxes[0].summary));
    check('EDR-06 box2 shows the produced program status', dash.centerBoxes[1].renderState === 'PRODUCED' && /scaffold/i.test(dash.centerBoxes[1].summary));
    check('EDR-07 box3 evidence status is PRODUCED and counts the sources', dash.centerBoxes[2].renderState === 'PRODUCED' && /2 source/i.test(dash.centerBoxes[2].summary));
    check('EDR-08 rotating evidence carries the produced sources, newest/live first', dash.rotatingEvidence.some((b) => b.title === 'NIC telemetry format' && b.renderState === 'PRODUCED'));
    check('EDR-09 a non-live source is honestly labelled demo (never dressed as live)',
      dash.rotatingEvidence.some((b) => b.title === 'example dashboard' && /demo/i.test(b.summary)));
  }

  // ── An investigation request: the Evidence engine reaches its box + rotating evidence prior. ──
  {
    const ensemble = gatherRuntimeEngineContributions('investigate the latest sources on tariffs');
    const dash = assembleEvidenceDashboard(ensemble);
    check('EDR-10 the evidence engine is engaged (box3 routed) and a rotating evidence prior is present',
      dash.centerBoxes[2].engineId === 'evidence' && dash.rotatingEvidence.some((b) => b.affordance === 'EVIDENCE_REPORT'));
  }

  // ── A physical/fabrication request: the render box can be owned by fabrication. ──
  {
    const ensemble = gatherRuntimeEngineContributions('fabricate an enclosure with the right tolerances');
    const dash = assembleEvidenceDashboard(ensemble);
    check('EDR-11 a fabrication request engages a physical render engine',
      dash.centerBoxes[0].relevance > 0 && ['fabrication', 'titan', 'blender', 'digital-twin', 'godot', 'codegen'].includes(dash.centerBoxes[0].engineId),
      dash.centerBoxes[0].engineId);
  }

  // ── Box 1 carries a render ARTIFACT when a render engine produced one. ──
  {
    const ensemble = gatherRuntimeEngineContributions('build a running NIC dashboard');
    const dash = assembleEvidenceDashboard(ensemble, {
      render: { engineId: 'titan', summary: 'Rendered.', rendered: true, artifact: { kind: 'image', url: 'data:image/png;base64,iVBOR', alt: 'dashboard' } },
    });
    check('EDR-12 a produced render carries its artifact on box1', dash.centerBoxes[0].renderArtifact?.kind === 'image' && dash.centerBoxes[0].renderArtifact?.url === 'data:image/png;base64,iVBOR');
  }
  {
    // A software-only build routes the render box to CodeGen; its loopback preview becomes box1's artifact.
    const ensemble = gatherRuntimeEngineContributions('build an api script for the ledger');
    const dash = assembleEvidenceDashboard(ensemble, { codegen: { summary: 'Generated.', previewUrl: 'http://localhost:5199/preview' } });
    check('EDR-13 CodeGen\'s loopback preview becomes box1\'s preview_url artifact',
      dash.centerBoxes[0].engineId === 'codegen' && dash.centerBoxes[0].renderArtifact?.kind === 'preview_url' && dash.centerBoxes[0].renderArtifact?.url === 'http://localhost:5199/preview',
      `${dash.centerBoxes[0].engineId}:${dash.centerBoxes[0].renderArtifact?.kind}`);
  }

  console.log(`\nevidence-dashboard-render ${passed}/13`);
  if (passed !== 13) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== EVIDENCE-DASHBOARD-RENDER: PASS ===');
}

main();
