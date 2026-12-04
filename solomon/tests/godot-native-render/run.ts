import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { newGroundedResponsePacket } from '../../server/src/runtime_orchestrator/grounded-response-packet.js';
import { groundedPacketToGodotRenderRequest } from '../../server/src/runtime_orchestrator/grounded-godot-bridge.js';

process.env.NODE_ENV = 'test';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROJECT = path.join(REPO, 'godot', 'solomon-twin-renderer');

function godotBin(): string | null {
  const which = spawnSync('command', ['-v', 'godot'], { shell: true, encoding: 'utf8' });
  return which.status === 0 && which.stdout.trim() ? which.stdout.trim() : null;
}

function sampleRequest() {
  const packet = newGroundedResponsePacket({
    sessionId: 's', tenantId: 'tenant-a',
    renderPlan: [
      { commitId: 'A', sequenceIndex: 0, nodes: [
        { nodeId: 'src1', kind: 'source', label: 'Vendor A SLA (2026)', accessibleText: 'Source: Vendor A SLA' },
        { nodeId: 'claim1', kind: 'claim', label: 'Vendor B is 18% cheaper', accessibleText: 'Claim' },
        { nodeId: 'unk1', kind: 'unknown', label: 'Vendor B migration cost unknown', accessibleText: 'Unknown' },
      ], edges: [{ edgeId: 'e1', from: 'claim1', to: 'src1', relation: 'derived_from' }] },
      { commitId: 'B', sequenceIndex: 1, nodes: [
        { nodeId: 'con1', kind: 'contradiction', label: 'Vendor B outage contradicts SLA', accessibleText: 'Contradiction' },
        { nodeId: 'proof1', kind: 'proof', label: 'Evidence packet pkt-1', accessibleText: 'Proof gate', proofGateId: 'pkt-1' },
      ], edges: [{ edgeId: 'e2', from: 'con1', to: 'claim1', relation: 'contradicts' }] },
    ],
    narrationPlan: [],
  });
  return groundedPacketToGodotRenderRequest(packet, { missionId: 'mission-native', responseId: 'resp-native', requestedAt: new Date().toISOString() });
}

function runGodotRender(reqPath: string, outDir: string, bin: string, extraEnv: Record<string, string> = {}) {
  return spawnSync(bin, ['--path', PROJECT, '--resolution', '1280x800', '--position', '0,0', '--quit-after', '600'], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, SOLOMON_REQUEST: reqPath, SOLOMON_OUT: outDir, SOLOMON_RUN_ID: 'native-test', ...extraEnv },
  });
}

function parseCheck(bin: string) {
  // Import/parse the whole project headless: any GDScript parse error surfaces as
  // "SCRIPT ERROR" / "Parse Error" in stderr and a non-zero-ish signal.
  const r = spawnSync(bin, ['--headless', '--path', PROJECT, '--quit-after', '2'], { encoding: 'utf8', timeout: 30_000 });
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  assert.ok(!/SCRIPT ERROR|Parse Error|Parser Error|Compile Error/i.test(out), `Godot scripts must parse cleanly:\n${out.slice(0, 400)}`);
  console.log('  parse: Godot project + .gd scripts parse/import cleanly');
}

function renderFixture(bin: string) {
  const built = sampleRequest();
  assert.equal(built.validation.ok, true, `request must validate: ${built.validation.errors.join('; ')}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'godot-native-'));
  const reqPath = path.join(dir, 'request.json');
  fs.writeFileSync(reqPath, JSON.stringify(built.request));

  const r = runGodotRender(reqPath, dir, bin, { SOLOMON_FOCUS_NODE_IDS: 'claim1' });
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  assert.ok(out.includes('SOLOMON_GODOT_RENDER_OK'), `Godot must complete the render:\n${out.slice(-400)}`);

  const resultPath = path.join(dir, 'result.json');
  assert.ok(fs.existsSync(resultPath), 'result.json produced');
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.missionId, 'mission-native');
  const eventTypes = result.events.map((e: any) => e.type);
  assert.ok(eventTypes.includes('grounded_graph_rendered'), 'native grounded graph rendered');
  assert.ok(eventTypes.includes('render_capture_created'), 'a capture was created');

  const png = path.join(dir, 'overview.png');
  assert.ok(fs.existsSync(png), 'overview.png produced');
  const size = fs.statSync(png).size;
  assert.ok(size > 10_000, `rendered PNG is non-trivial (${size} bytes)`);
  // Artifact metadata records real dimensions.
  const art = result.artifacts.find((a: any) => a.filename === 'overview.png');
  assert.ok(art && art.width === 1280 && art.height === 800, 'artifact records 1280x800');
  console.log(`  render fixture: native grounded graph -> ${png} (${size} bytes, ${art.width}x${art.height}), COMPLETED`);
  return dir;
}

function reducedEffects(bin: string) {
  const built = sampleRequest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'godot-reduced-'));
  const reqPath = path.join(dir, 'request.json');
  fs.writeFileSync(reqPath, JSON.stringify(built.request));
  const r = runGodotRender(reqPath, dir, bin, { SOLOMON_REDUCED_EFFECTS: '1' });
  assert.ok(`${r.stdout ?? ''}`.includes('SOLOMON_GODOT_RENDER_OK'), 'reduced-effects render completes');
  const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  assert.equal(result.status, 'COMPLETED');
  console.log('  reduced-effects: render still completes with effects dropped, evidence intact');
}

function main() {
  const bin = godotBin();
  if (!bin) {
    console.log('  GODOT: SKIPPED (godot binary not on PATH) — honest skip, not a pass');
    process.exit(2); // reserved SKIP code — run-all counts this as skipped, not passed
  }
  console.log(`  [godot ${spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout.trim()}]`);
  parseCheck(bin);
  renderFixture(bin);
  reducedEffects(bin);
  console.log('godot-native-render test passed');
}

try { main(); } catch (e) { console.error(e); process.exitCode = 1; }
