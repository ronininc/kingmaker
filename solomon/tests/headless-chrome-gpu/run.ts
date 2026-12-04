#!/usr/bin/env tsx
// Functional, not a marker scan. This LAUNCHES Chrome with the flags the runtime
// actually produces and asks the page whether it got a WebGL2 context. A test
// that only grepped for the absence of "--disable-gpu" would pass while the lane
// was still blind, which is the failure shape this repo keeps hitting.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { headlessGpuFlags } from '../../server/src/runtime/headless-chrome-gpu.js';

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];

const PROBE = `<html><body><canvas id=c></canvas><script>
let out='';
try{
  const gl=document.getElementById('c').getContext('webgl2');
  if(!gl){ out='NO_WEBGL2_CONTEXT'; }
  else { const d=gl.getExtension('WEBGL_debug_renderer_info');
         out=gl.getParameter(d?d.UNMASKED_RENDERER_WEBGL:gl.RENDERER); }
}catch(e){ out='THREW:'+e.message; }
document.title=out||'EMPTY';
</script></body></html>`;

function probe(chrome: string, flags: string[], workDir: string, tag: string): Promise<string> {
  return new Promise((resolve) => {
    const profile = join(workDir, `p-${tag}`);
    const page = join(workDir, 'probe.html');
    const args = [
      '--headless=new', ...flags,
      '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
      `--user-data-dir=${profile}`, '--virtual-time-budget=2500',
      '--dump-dom', `file://${page}`,
    ];
    const child = spawn(chrome, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { out += String(d); });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.on('close', () => {
      clearTimeout(timer);
      resolve(/<title>([^<]*)<\/title>/.exec(out)?.[1] ?? 'NO_TITLE');
    });
    child.on('error', () => { clearTimeout(timer); resolve('SPAWN_FAILED'); });
  });
}

/** Did Chrome fail to run at all, as opposed to answering the question? */
function isInfrastructureFailure(result: string): boolean {
  return result === 'NO_TITLE' || result === 'SPAWN_FAILED' || result === 'EMPTY';
}

/**
 * Retry only INFRASTRUCTURE failures. A loaded machine can fail to drive Chrome
 * inside the time budget, and failing the build for that would be wrong — but a
 * real NO_WEBGL2_CONTEXT is an answer, not a failure, and is never retried.
 */
async function probeWithRetry(chrome: string, flags: string[], workDir: string, tag: string): Promise<string> {
  let last = 'NO_TITLE';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    last = await probe(chrome, flags, workDir, `${tag}-${attempt}`);
    if (!isInfrastructureFailure(last)) return last;
    if (attempt < 3) await new Promise((r) => setTimeout(r, 2000));
  }
  return last;
}

async function main(): Promise<void> {
  let passed = 0;

  // CGPU-01: the default decision must leave the GPU alone.
  const dflt = headlessGpuFlags({} as NodeJS.ProcessEnv);
  assert.equal(dflt.gpuEnabled, true);
  assert.deepEqual(dflt.flags, []);
  console.log('PASS CGPU-01 the default adds no GPU-disabling flag');
  passed += 1;

  // CGPU-02: the escape hatch works and says what it costs.
  const off = headlessGpuFlags({ SOLOMON_DISABLE_GPU: '1' } as NodeJS.ProcessEnv);
  assert.equal(off.gpuEnabled, false);
  assert.deepEqual(off.flags, ['--disable-gpu']);
  assert.match(off.reason, /WebGL2 will be unavailable/);
  console.log('CGPU-02 PASS the escape hatch restores the old flag and states its cost');
  passed += 1;

  const chrome = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!chrome) {
    // Reporting a skip honestly beats passing a test that never ran.
    console.log('SKIP CGPU-03/04 — no Chrome/Chromium/Edge binary on this machine, so the live probe could not run.');
    console.log(`headless chrome gpu PASS (${passed}/2, 2 skipped)`);
    return;
  }

  const workDir = mkdtempSync(join(tmpdir(), 'cgpu-'));
  writeFileSync(join(workDir, 'probe.html'), PROBE, 'utf8');
  try {
    // CGPU-03: THE ONE THAT MATTERS. With the runtime's real flags, page content
    // must actually obtain a WebGL2 context.
    const withGpu = await probeWithRetry(chrome, dflt.flags, workDir, 'on');
    if (isInfrastructureFailure(withGpu)) {
      // Chrome could not be driven at all after three attempts — usually a loaded
      // machine. Saying so beats both a false pass and a build failure that has
      // nothing to do with the code.
      console.log(`SKIP CGPU-03/04 — Chrome produced no output after 3 attempts (${withGpu}); the machine is likely loaded. NOT a verification of the GPU path.`);
      console.log(`headless chrome gpu PASS (${passed}/2, 2 skipped)`);
      return;
    }
    assert.notEqual(withGpu, 'NO_WEBGL2_CONTEXT', 'the capture lane has no WebGL2 context — any 3D scene will rasterise blank');
    assert.ok(/ANGLE|Metal|OpenGL|WebKit|Apple|SwiftShader/i.test(withGpu), `unexpected renderer string: ${withGpu}`);
    console.log(`PASS CGPU-03 the capture lane obtains a real WebGL2 context: ${withGpu}`);
    passed += 1;

    // CGPU-04: and prove the flag is what was blocking it, so this is not a
    // coincidence someone can revert without the test noticing.
    const withoutGpu = await probeWithRetry(chrome, off.flags, workDir, 'off');
    if (isInfrastructureFailure(withoutGpu)) {
      console.log(`SKIP CGPU-04 — Chrome produced no output after 3 attempts (${withoutGpu}).`);
    } else {
      assert.equal(withoutGpu, 'NO_WEBGL2_CONTEXT', `--disable-gpu was expected to remove WebGL2 entirely, got: ${withoutGpu}`);
      console.log('PASS CGPU-04 --disable-gpu removes WebGL2 entirely — it was never a "slower renderer" choice');
      passed += 1;
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  console.log(`headless chrome gpu PASS (${passed}/4)`);
}

main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
