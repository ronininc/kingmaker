#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  inspectGodsEyeProvider,
  godsEyeInstallReady,
  godsEyeLayerExportableToCommercialOutput,
  GODS_EYE_DATA_PROVENANCE,
} from '../../server/src/runtime/gods-eye-provider.js';

let n = 0;
function check(id: string, condition: boolean, detail: string): void {
  if (!condition) throw new Error(`${id} failed: ${detail}`);
  n += 1;
  console.log(`PASS ${id} ${detail}`);
}

/** Write a fake God's Eye checkout. `withNonCommercial` toggles the CC BY-NC-SA folder. */
function makeCheckout(root: string, opts: { mit: boolean; withNonCommercial: boolean }): void {
  mkdirSync(join(root, 'src', 'voice'), { recursive: true });
  mkdirSync(join(root, 'src', 'data'), { recursive: true });
  mkdirSync(join(root, 'src', 'annotations'), { recursive: true });
  mkdirSync(join(root, 'src', 'scenes'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'gods-eye-view' }));
  writeFileSync(join(root, 'LICENSE'), opts.mit ? 'MIT License\n\nCopyright (c) 2026' : 'All rights reserved.');
  writeFileSync(join(root, 'src', 'voice', 'gevActions.js'), '// tool catalog');
  writeFileSync(join(root, 'src', 'voice', 'gevRealtime.js'), '// openai transport (to be dropped)');
  writeFileSync(join(root, 'src', 'cameraVerbs.js'), '// verbs');
  writeFileSync(join(root, 'src', 'hud.js'), '// hud');
  writeFileSync(join(root, 'src', 'data', 'manager.js'), '// data');
  writeFileSync(join(root, 'src', 'data', 'dataCredits.js'), '// credits');
  writeFileSync(join(root, 'src', 'annotations', 'annotationEngine.js'), '// annotations');
  writeFileSync(join(root, 'src', 'scenes', 'director.js'), '// scenes');
  if (opts.withNonCommercial) {
    mkdirSync(join(root, 'src', 'data', 'local_data', 'telegeography_submarine_cables'), { recursive: true });
    writeFileSync(join(root, 'src', 'data', 'local_data', 'telegeography_submarine_cables', 'cable-geo.json'), '{}');
  }
}

const workspace = mkdtempSync(join(tmpdir(), 'gods-eye-provider-'));
try {
  // ── Structural invariants (identical whether or not a checkout is present) ──
  const meta = inspectGodsEyeProvider(join(workspace, 'no-such-checkout'));
  check('GEV-01', meta.schemaVersion === 'solomon-gods-eye-provider-v1', 'stable schema version');
  check('GEV-02', /does not by itself prove/i.test(meta.truthBoundary), 'truth boundary refuses to equate a render with a real-world claim');
  check('GEV-03', /personal program/i.test(meta.outputBoundary) && /OUTPUTS/.test(meta.outputBoundary), 'output boundary states the personal-program / commercial-output model');
  for (const layer of ['aircraft', 'vessels', 'satellites', 'earthquakes', 'fires', 'cctv', 'traffic', 'submarine-cables']) {
    check(`GEV-LAYER-${layer}`, meta.layerTypes.includes(layer), `declares the ${layer} layer`);
  }
  check('GEV-04', meta.keylessLayerCount >= 10, `${meta.keylessLayerCount} layers reach data with no credential (native-grounding lane)`);

  // ── Output-boundary governance: the three NonCommercial / personal-only sources ──
  check('GEV-05', ['opensky', 'google-news-rss', 'telegeography-cables'].every((id) => meta.outputRestrictedSources.includes(id)), 'the NonCommercial/personal-only sources are output-restricted');
  check('GEV-06', meta.outputRestrictedLayers.includes('submarine-cables'), 'submarine-cables is flagged as an output-restricted layer');
  const cableTarget = meta.sovereignBuildTargets.find((target) => target.sourceId === 'telegeography-cables');
  check('GEV-07', !!cableTarget && /OSM/i.test(cableTarget.buildFrom), 'submarine cables carry a sovereign build target sourced from OSM (commercial-clean)');
  check('GEV-08', meta.sovereignBuildTargets.every((target) => target.buildFrom.length > 0), 'every restricted source names what to build our own from');

  // ── Export gate: personal render always allowed; export gate is per-layer ──
  check('GEV-09', godsEyeLayerExportableToCommercialOutput('earthquakes') === true, 'public-domain layers are exportable into commercial outputs');
  check('GEV-10', godsEyeLayerExportableToCommercialOutput('aircraft') === true, 'aircraft stays exportable via adsb.lol even though OpenSky is restricted');
  check('GEV-11', godsEyeLayerExportableToCommercialOutput('regional-headlines') === true, 'headlines stay exportable via GDELT even though Google News is restricted');
  check('GEV-12', godsEyeLayerExportableToCommercialOutput('submarine-cables') === false, 'submarine cables are NOT exportable until the sovereign layer is built');
  check('GEV-13', godsEyeLayerExportableToCommercialOutput('nonexistent-layer') === false, 'an unknown layer is not silently exportable');

  // ── A scrubbed checkout: MIT, personal-install-ready, no NonCommercial folder ──
  const scrubbed = join(workspace, 'scrubbed');
  makeCheckout(scrubbed, { mit: true, withNonCommercial: false });
  const clean = inspectGodsEyeProvider(scrubbed);
  check('GEV-14', clean.available === true && clean.codeLicense === 'MIT', 'a present MIT checkout is available');
  check('GEV-15', clean.installReady === true && godsEyeInstallReady(scrubbed) === true, 'MIT code alone clears personal installation');
  check('GEV-16', clean.nonCommercialBundledPresent.length === 0, 'a scrubbed checkout carries no bundled NonCommercial data');
  check('GEV-17', clean.voiceToolSchemaPresent === true, 'the reusable voice tool schema is detected for rehosting');
  check('GEV-18', clean.hostileOracleTransportPresent === true, 'the OpenAI Realtime transport is detected so it can be dropped');
  check('GEV-19', clean.integrationSeams.filter((seam) => seam.present).length >= 7, 'the integration seams are located in the checkout');

  // ── A raw checkout with the CC BY-NC-SA folder: still personal-installable ──
  const raw = join(workspace, 'raw');
  makeCheckout(raw, { mit: true, withNonCommercial: true });
  const withData = inspectGodsEyeProvider(raw);
  check('GEV-20', withData.installReady === true, 'NonCommercial data does NOT block personal installation (output boundary, not install gate)');
  check('GEV-21', withData.nonCommercialBundledPresent.some((path) => path.includes('telegeography')), 'the bundled NonCommercial folder is reported so the operator can see it');

  // ── An unreadable / non-MIT license is refused pending review ──
  const unknown = join(workspace, 'unknown-license');
  makeCheckout(unknown, { mit: false, withNonCommercial: false });
  check('GEV-22', inspectGodsEyeProvider(unknown).codeLicense === 'UNKNOWN' && godsEyeInstallReady(unknown) === false, 'a non-MIT license fails install closed, pending review');

  // ── The provenance ledger stays internally consistent ──
  check('GEV-23', GODS_EYE_DATA_PROVENANCE.every((source) => source.commercialOutputOk || !!source.sovereignAlternative), 'every output-restricted source declares a sovereign alternative');

  console.log(`\nGOD'S EYE PROVIDER: ${n}/${n} passed`);
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
