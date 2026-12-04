#!/usr/bin/env tsx
// TURN-DASHBOARD — a real turn's engine outputs compose into the 3-box dashboard, end to end.
//
// This is the turn-path composition: query + what the engines actually produced -> the dashboard
// model, with the box-1 render artifact chosen from the producing engine via the adapters. Proves
// the full chain honestly: a design/fabrication SVG or a CodeGen loopback preview reaches box 1 as a
// safe artifact; nothing produced leaves every box ROUTED/IDLE.

import assert from 'node:assert/strict';
import { buildTurnDashboard } from '../../server/src/runtime/turn-dashboard.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void { assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`); console.log(`PASS ${label}`); passed += 1; }

function main(): void {
  // Nothing produced: engaged but no rendered box.
  {
    const d = buildTurnDashboard('build a running NIC dashboard');
    check('TD-01 no engine output -> 3 boxes, none produced', d.centerBoxes.length === 3 && d.centerBoxes.every((b) => b.renderState !== 'PRODUCED'));
    check('TD-01b box1 carries no artifact when nothing was produced', !d.centerBoxes[0].renderArtifact);
  }

  // A design SVG reaches box 1 as an svg artifact.
  {
    const d = buildTurnDashboard('make me a poster for the grand opening', { designSvg: { svg: '<svg width="10"><rect/></svg>', summary: 'Poster rendered.' } });
    check('TD-02 a design SVG reaches box1 as an svg artifact', d.centerBoxes[0].renderState === 'PRODUCED' && d.centerBoxes[0].renderArtifact?.kind === 'svg',
      `${d.centerBoxes[0].renderState}:${d.centerBoxes[0].renderArtifact?.kind}`);
  }

  // A Fabrication static-SVG concept reaches box 1, labelled a concept.
  {
    const d = buildTurnDashboard('fabricate an enclosure', { fabricationPreview: { artifactKind: 'STATIC_SVG_CONCEPT', svgMarkup: '<svg><rect/></svg>' } });
    check('TD-03 a fabrication concept reaches box1 as svg', d.centerBoxes[0].renderArtifact?.kind === 'svg' && /concept/i.test(d.centerBoxes[0].renderArtifact?.alt ?? ''));
  }

  // A TEXT_ONLY fabrication produces no artifact (honest — nothing visual yet).
  {
    const d = buildTurnDashboard('fabricate an enclosure', { fabricationPreview: { artifactKind: 'TEXT_ONLY', svgMarkup: null } });
    check('TD-04 a text-only fabrication yields no box1 artifact', !d.centerBoxes[0].renderArtifact);
  }

  // A CodeGen loopback preview reaches box 1 as a preview_url (software build routes to CodeGen).
  {
    const d = buildTurnDashboard('build an api script for the ledger', { codegen: { summary: 'Generated.', previewUrl: 'http://localhost:5199/preview' }, programStatus: 'Built — scaffold.' });
    check('TD-05 a CodeGen loopback preview reaches box1 as a preview_url', d.centerBoxes[0].renderArtifact?.kind === 'preview_url' && d.centerBoxes[0].renderArtifact?.url === 'http://localhost:5199/preview',
      `${d.centerBoxes[0].engineId}:${d.centerBoxes[0].renderArtifact?.kind}`);
    check('TD-05b box2 reflects the produced program status', d.centerBoxes[1].renderState === 'PRODUCED' && /scaffold/i.test(d.centerBoxes[1].summary));
  }

  // Retrieved sources populate box3 + the rotating evidence, with demo honesty.
  {
    const d = buildTurnDashboard('investigate the latest on tariffs', { evidenceSources: [{ title: 'gov report', sourceLabel: 'ustr.gov', live: true }, { title: 'sample', sourceLabel: 'fixture', live: false }] });
    check('TD-06 evidence sources populate box3 + rotating evidence honestly',
      d.centerBoxes[2].renderState === 'PRODUCED' && d.rotatingEvidence.some((b) => b.title === 'gov report' && b.renderState === 'PRODUCED') && d.rotatingEvidence.some((b) => b.title === 'sample' && /demo/i.test(b.summary)));
  }

  console.log(`\nturn-dashboard ${passed}/8`);
  if (passed !== 8) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== TURN-DASHBOARD: PASS ===');
}

main();
