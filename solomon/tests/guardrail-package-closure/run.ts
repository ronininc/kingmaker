import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';

// Mission item 6: final-package NeMo guardrail closure. Inspects the BUILT Solomon.app
// and asserts the guardrails runtime + policies are self-contained with no checkout /
// dev-venv / Homebrew-Python / NVIDIA-cloud / external-endpoint dependency. Skips the
// app-level checks honestly when the bundle is unbuilt or guardrails aren't staged.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const APP = path.join(REPO, 'desktop/dist/mac-arm64/Solomon.app');
const RT = path.join(APP, 'Contents/Resources/guardrails-runtime');
const CFG = path.join(APP, 'Contents/Resources/guardrails-config');

async function main(): Promise<void> {
  console.log('\n=== GUARDRAIL PACKAGE CLOSURE ===\n');
  let pass = 0; let fail = 0;
  const ok = (n: string, c: boolean, d = '') => { if (c) { pass += 1; console.log(`  PASS ${n}`); } else { fail += 1; console.log(`  FAIL ${n}${d ? ' — ' + d : ''}`); } };

  if (!existsSync(APP) || !existsSync(RT)) {
    console.log(`  SKIP: bundle unbuilt or guardrails not staged (${existsSync(APP) ? 'no guardrails-runtime' : 'no app'}) — run the guardrails build + electron-builder`);
    console.log('\n=== GUARDRAIL PACKAGE CLOSURE: SKIPPED ===\n');
    process.exit(2); // reserved SKIP code
  }

  const exe = path.join(RT, 'solomon-guardrails');
  ok('GPC-01 packaged guardrail executable exists', existsSync(exe));
  const arch = (spawnSync('lipo', ['-archs', exe], { encoding: 'utf8' }).stdout || '').trim();
  ok('GPC-02 executable is arm64 (or universal)', /arm64/.test(arch), `arch=${arch}`);
  ok('GPC-03 executable bit set', existsSync(exe) && (statSync(exe).mode & 0o111) !== 0);
  ok('GPC-04 runtime + dependency + checksums + license present', ['runtime-manifest.json', 'dependency-manifest.json', 'checksums.json', 'LICENSE.nemo-guardrails'].every((f) => existsSync(path.join(RT, f))) && existsSync(path.join(RT, 'third-party-notices')));
  ok('GPC-05 config + policies + colang + evaluation + policy-manifest present', ['config.yml', 'rails.co', 'prompts.yml', 'policy-manifest.json'].every((f) => existsSync(path.join(CFG, f))) && existsSync(path.join(CFG, 'policies/rail-policies.json')) && existsSync(path.join(CFG, 'evaluation/qualification-thresholds.json')));

  // Checksums match.
  const sums = JSON.parse(readFileSync(path.join(RT, 'checksums.json'), 'utf8'));
  const { createHash } = await import('node:crypto');
  let allMatch = true; let mismatch = '';
  for (const [rel, want] of Object.entries(sums)) {
    const abs = path.join(CFG, rel);
    if (!existsSync(abs) || createHash('sha256').update(readFileSync(abs)).digest('hex') !== want) { allMatch = false; mismatch = rel; break; }
  }
  ok('GPC-06 every packaged policy/config checksum matches', allMatch, mismatch);

  // Manifest privacy + endpoint posture.
  const runtimeManifest = JSON.parse(readFileSync(path.join(RT, 'runtime-manifest.json'), 'utf8'));
  const policyManifest = JSON.parse(readFileSync(path.join(CFG, 'policy-manifest.json'), 'utf8'));
  ok('GPC-07 runtime manifest pins NeMo 0.23.0 + Apache-2.0 + upstream SHA', runtimeManifest.nemoVersion === '0.23.0' && runtimeManifest.license === 'Apache-2.0' && runtimeManifest.upstreamSha === '1f8835a7269a76e3b2c54fe31b8ec985fe5ea453');
  ok('GPC-08 policy manifest: telemetry + content capture DISABLED', policyManifest.telemetryState === 'DISABLED' && policyManifest.contentCaptureState === 'DISABLED');
  ok('GPC-09 policy manifest: loopback-only Ollama origins', (policyManifest.allowedOllamaOrigins || []).every((o: string) => /localhost:11434|127\.0\.0\.1:11434/.test(o)) && policyManifest.allowedOllamaOrigins.length > 0);

  // No required packaged reference to checkout / venv / Homebrew / external endpoint in
  // the config + manifests (effective config only; comments allowed).
  const effective = (f: string) => readFileSync(f, 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  const configText = effective(path.join(CFG, 'config.yml')) + JSON.stringify(policyManifest) + JSON.stringify(runtimeManifest);
  ok('GPC-10 no checkout / venv / Homebrew / external-endpoint reference in packaged config+manifests',
    !/\/Users\/|\/Projects\/TSS|\.solomon-upstreams|venv-nemo|\/opt\/homebrew\/(bin|opt)\/python|nvcf|build\.nvidia|api\.openai|https?:\/\/(?!localhost|127\.0\.0\.1)/i.test(configText));

  // Native link audit: no non-system Homebrew dylib.
  const otool = spawnSync('otool', ['-L', exe], { encoding: 'utf8' }).stdout || '';
  ok('GPC-11 executable links no /opt/homebrew dylib', !/\/opt\/homebrew\//.test(otool));

  // Runtime handshake from the PACKAGED location: PROVEN_RELOCATED + telemetry off.
  const r = spawnSync(exe, [], {
    input: JSON.stringify({ op: 'shutdown' }) + '\n', encoding: 'utf8', timeout: 60000,
    env: { HOME: process.env.HOME || '', TMPDIR: '/tmp', SOLOMON_GUARDRAILS_CONFIG: CFG, SOLOMON_GUARDRAILS_RUNTIME: RT, SOLOMON_GUARDRAILS_RUNTIME_DIR: '/tmp/solomon-gpc' },
  });
  const ready = (r.stdout || '').split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e && e.event === 'guardrails.ready');
  ok('GPC-12 packaged sidecar boots PROVEN_RELOCATED with telemetry+capture disabled + loopback', !!ready && ready.packageReadiness === 'PROVEN_RELOCATED' && ready.telemetryDisabled === true && ready.contentCaptureDisabled === true && ready.loopbackOnly === true, ready ? `readiness=${ready.packageReadiness}` : 'no ready');
  ok('GPC-13 packaged sidecar reports PACKAGED_RESOURCES location', !!ready && ready.locationClass === 'PACKAGED_RESOURCES', ready ? `loc=${ready.locationClass}` : '');

  console.log(`\n=== GUARDRAIL PACKAGE CLOSURE: ${pass}/${pass + fail} passed | ${fail} failed ===\n`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
