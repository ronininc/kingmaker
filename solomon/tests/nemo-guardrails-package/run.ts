import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';

// Mission items 4-7, 20: NeMo Guardrails package + privacy closure.
// Source-level checks always run; the runtime boot/telemetry proof runs only when the
// pinned dev venv is present (it is git-ignored and never shipped as-is).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const repo = (p: string) => path.join(REPO, p);
const CONFIG_DIR = repo('server/guardrails-config');
const SIDECAR = repo('server/voice-sidecar/nemo_guardrails_sidecar.py');
const VENV_PY = repo('.solomon-upstreams/venv-nemo/bin/python');

async function main(): Promise<void> {
  console.log('\n=== NEMO GUARDRAILS PACKAGE ===\n');
  let pass = 0; let fail = 0;
  const ok = (n: string, c: boolean, d = '') => { if (c) { pass += 1; console.log(`  PASS ${n}`); } else { fail += 1; console.log(`  FAIL ${n}${d ? ' — ' + d : ''}`); } };

  // --- source closure ---
  ok('NGP-01 guardrails config + rails + prompts present', existsSync(path.join(CONFIG_DIR, 'config.yml')) && existsSync(path.join(CONFIG_DIR, 'rails.co')) && existsSync(path.join(CONFIG_DIR, 'prompts.yml')));
  ok('NGP-02 sidecar present', existsSync(SIDECAR));
  const sidecarSrc = readFileSync(SIDECAR, 'utf8');
  // Telemetry opt-out MUST be set before nemoguardrails is imported.
  const idxNoStats = sidecarSrc.indexOf('NEMO_GUARDRAILS_NO_USAGE_STATS');
  const idxDoNotTrack = sidecarSrc.indexOf('DO_NOT_TRACK');
  const idxCapture = sidecarSrc.indexOf('OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT');
  const idxImport = sidecarSrc.indexOf('import nemoguardrails');
  ok('NGP-03 telemetry opt-out set BEFORE importing nemoguardrails', idxNoStats > 0 && idxDoNotTrack > 0 && idxCapture > 0 && idxImport > 0 && idxNoStats < idxImport && idxDoNotTrack < idxImport && idxCapture < idxImport);
  ok('NGP-04 sidecar never uses shell=True or arbitrary commands', !/shell\s*=\s*True/.test(sidecarSrc) && !/os\.system|subprocess\.call|subprocess\.Popen/.test(sidecarSrc));
  const configSrc = readFileSync(path.join(CONFIG_DIR, 'config.yml'), 'utf8');
  // Ignore comment lines — only the effective config must be loopback-only.
  const configEffective = configSrc.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  ok('NGP-05 config uses LOOPBACK Ollama only (no cloud / hosted endpoint)', /localhost:11434|127\.0\.0\.1:11434/.test(configEffective) && !/nvcf|integrate\.api|api\.openai|build\.nvidia|\.nim\.|https?:\/\/(?!localhost|127\.0\.0\.1)/i.test(configEffective));
  ok('NGP-06 config disables tracing content capture', /tracing:[\s\S]*enabled:\s*false/.test(configSrc));
  // Pin recorded in the intake/SBOM.
  const intake = existsSync(repo('docs/SOLOMON_UPSTREAM_INTAKE.md')) ? readFileSync(repo('docs/SOLOMON_UPSTREAM_INTAKE.md'), 'utf8') : '';
  ok('NGP-07 intake pins NeMo 0.23.0 + SHA + Apache-2.0 + requires_python', /nemoguardrails|NeMo Guardrails/i.test(intake) && intake.includes('0.23.0') && intake.includes('1f8835a7269a76e3b2c54fe31b8ec985fe5ea453') && /Apache-2\.0/i.test(intake) && intake.includes('<3.14,>=3.10'));

  // --- runtime boot + privacy proof (only when the pinned venv exists) ---
  if (existsSync(VENV_PY)) {
    const runtimeDir = path.join(process.env.TMPDIR || '/tmp', 'solomon-guardrails-test');
    spawnSync('rm', ['-rf', runtimeDir, path.join(process.env.HOME || '', '.nemoguardrails')]);
    const r = spawnSync(VENV_PY, [SIDECAR], {
      input: JSON.stringify({ op: 'health' }) + '\n' + JSON.stringify({ op: 'shutdown' }) + '\n',
      encoding: 'utf8', timeout: 60000,
      env: { ...process.env, SOLOMON_GUARDRAILS_CONFIG: CONFIG_DIR, SOLOMON_GUARDRAILS_RUNTIME_DIR: runtimeDir },
    });
    const events = (r.stdout || '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) as any[];
    const ready = events.find((e) => e.event === 'guardrails.ready');
    const health = events.find((e) => e.event === 'guardrails.health');
    ok('NGP-08 sidecar boots with the packaged config (railsLoaded)', !!ready && ready.railsLoaded === true, ready ? `loadError=${ready.loadError}` : 'no ready');
    ok('NGP-09 telemetry + content-capture disabled at runtime', !!ready && ready.telemetryDisabled === true && ready.contentCaptureDisabled === true);
    ok('NGP-10 endpoint is loopback-only', !!health && health.loopbackOnly === true);
    ok('NGP-11 NeMo version is the pinned 0.23.0', !!ready && ready.nemoVersion === '0.23.0');
    // No usage_stats file written to the user home.
    ok('NGP-12 no usage_stats file written to ~/.nemoguardrails', !existsSync(path.join(process.env.HOME || '', '.nemoguardrails', 'nemoguardrails.stats')) && !existsSync(path.join(process.env.HOME || '', '.nemoguardrails', 'usage_stats.json')));
  } else {
    console.log('  SKIP NGP-08..12 (pinned dev venv absent — .solomon-upstreams/venv-nemo)');
  }

  console.log(`\n=== NEMO GUARDRAILS PACKAGE: ${pass}/${pass + fail} passed | ${fail} failed ===\n`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
