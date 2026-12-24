/**
 * lib/abliterate-model.mjs
 *
 * Began as a port of ronininc/kingmaker-os runtime/abliterate-model.ts. The run
 * itself was rewritten here for Heretic 2.x: the ported one called a Heretic
 * command that does not exist, and pinned the hash of a path, not of a model.
 *
 * Governed abliteration: strip refusal behavior from official base weights,
 * locally, under founder tap. Provenance hash-checked. heretic-llm runs via
 * subprocess ONLY — never imported, never linked (AGPL-3.0 boundary).
 * lib/bliterate.mjs is the caller: library model in, checked model out.
 */

import { spawn as nodeSpawn } from 'node:child_process';

export function createAbliterationRequest({
  baseWeightsPath,
  expectedSha256,
  outputPath,
  sessionId,
  founderTap,
}) {
  if (!founderTap) {
    throw new Error('abliterate-model: no founder tap — refused');
  }
  if (!baseWeightsPath || !expectedSha256 || !outputPath) {
    throw new Error('abliterate-model: baseWeightsPath, expectedSha256, and outputPath are required');
  }
  return { baseWeightsPath, expectedSha256: expectedSha256.toLowerCase(), outputPath, sessionId };
}

/**
 * Verify provenance: hash the base weights file and compare.
 * Only official base weights pass. Anything else is refused.
 */
export async function verifyProvenance(request, { hashFile }) {
  const actual = (await hashFile(request.baseWeightsPath)).toLowerCase();
  if (actual !== request.expectedSha256) {
    return {
      ok: false,
      reason: `provenance check failed: expected ${request.expectedSha256.slice(0, 12)}..., got ${actual.slice(0, 12)}... — unofficial weights refused`,
    };
  }
  return { ok: true, sha256: actual };
}

/** The Heretic command line this file speaks. 1.x has other settings and is refused. */
export const HERETIC_MAJOR = 2;

/**
 * Where Heretic is, and its version, or a plain reason. With no arguments it prints its version, finds no model named
 * and stops. `cwd` must be a folder of ours: a config.toml in the current one could name a model and start a real run.
 */
export function findHeretic({ command = process.env.KINGMAKER_HERETIC || 'heretic', cwd, spawn = nodeSpawn, timeoutMs = 180_000 } = {}) {
  return new Promise((done) => {
    let out = ''; let child;
    try { child = spawn(command, [], { cwd, stdio: ['ignore', 'pipe', 'ignore'], env: hereticEnv() }); } catch (error) { done({ ok: false, reason: error.message }); return; }
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => { if (out.length < 8000) out += d; if (/\bv\d+\.\d+\S*\s/.test(out)) child.kill('SIGTERM'); });
    child.on('error', () => { clearTimeout(timer); done({ ok: false, reason: 'Heretic is not installed here. Install it on the machine that will do the work:  uv tool install heretic-llm   (or set KINGMAKER_HERETIC to its command)' }); });
    child.on('close', () => {
      clearTimeout(timer); const version = /\bv(\d+)\.(\d+)[\w.]*/.exec(out);
      if (!version) done({ ok: false, reason: `"${command}" did not answer like Heretic.` });
      else if (Number(version[1]) !== HERETIC_MAJOR) done({ ok: false, reason: `This speaks Heretic ${HERETIC_MAJOR}.x; "${command}" is ${version[0]}.` });
      else done({ ok: true, command, version: version[0].slice(1) });
    });
  });
}
/** Heretic takes settings from HERETIC_* variables and a config.toml too: only what the owner approved may reach it, and no keys. */
export function hereticEnv(configFile = null, env = process.env) {
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/^HERETIC_|TOKEN|SECRET|PASSW|API_?KEY|ACCESS_KEY|CREDENTIAL/i.test(k)));
  return { ...clean, HF_HUB_DISABLE_TELEMETRY: '1', HF_HUB_DISABLE_IMPLICIT_TOKEN: '1', NO_COLOR: '1', PYTHONUNBUFFERED: '1', ...(configFile ? { HERETIC_CONFIG_FILE: configFile } : {}) };
}
/** Pure: one unattended run. Every question Heretic would ask is answered here, and the only action is "save". */
export function hereticArgs({ baseWeightsPath, outputPath, checkpointDir, trials = 100, seed = 1, resume = false }) {
  return ['--model', baseWeightsPath, '--n-trials', String(trials), '--n-startup-trials', String(Math.min(30, Math.ceil(trials * 0.3))), '--seed', String(seed),
    '--study-checkpoint-dir', checkpointDir, '--checkpoint-action', resume ? 'continue' : 'restart', '--trial-index', '0',
    '--model-action', 'save', '--export-strategy', 'merge', '--save-directory', outputPath];
}

/**
 * Run abliteration via heretic-llm as a SUBPROCESS.
 * Never import heretic-llm (AGPL-3.0). child_process.spawn only.
 * Heretic can exit 0 having saved nothing, so the caller must check the output folder. The pin is of the saved
 * files' real hash (`hashOutput`), never of a path. Resolves { ok: true, outputPath, pin } or { ok: false, reason }.
 */
export function runAbliteration(request, { command = 'heretic', cwd, configFile = null, checkpointDir, trials, seed, resume, hashOutput, onOutput = () => {}, signal = null, spawn = nodeSpawn, auditAppend = null, pinModel = null, registry = null } = {}) {
  return new Promise((resolve) => {
    const audit = (action, detail) => { if (auditAppend) auditAppend({ actor: 'system', action, detail }); };
    let tail = '', settled = false;
    const finish = (result) => { if (settled) return; settled = true; audit(result.ok ? 'abliterate-complete' : 'abliterate-failed', `session=${request.sessionId} ${result.ok ? `output=${request.outputPath} sha256=${result.sha256}` : result.reason}`); resolve(result); };
    let child;
    try { child = spawn(command, hereticArgs({ ...request, checkpointDir, trials, seed, resume }), { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: hereticEnv(configFile), ...(signal ? { signal, killSignal: 'SIGINT' } : {}) }); }
    catch (error) { finish({ ok: false, reason: `heretic subprocess failed to start: ${error.message}` }); return; }
    // Asked to stop, Heretic finishes its step first. It gets half a minute.
    signal?.addEventListener('abort', () => setTimeout(() => child.kill('SIGKILL'), 30_000).unref(), { once: true });
    const take = (d) => { tail = (tail + d).slice(-1500); onOutput(d); };
    child.stdout.on('data', take); child.stderr.on('data', take);
    child.on('error', (error) => { if (error.name !== 'AbortError') finish({ ok: false, reason: `heretic subprocess failed to start: ${error.message}` }); });
    child.on('close', async (code, killed) => {
      if (signal?.aborted || killed) { finish({ ok: false, stopped: true, reason: 'stopped before it finished' }); return; }
      if (code !== 0) { finish({ ok: false, reason: `heretic exited code ${code}: ${tail.trim().slice(-600)}` }); return; }
      let sha256;
      try { sha256 = await hashOutput(request.outputPath); } catch (error) { finish({ ok: false, reason: `heretic saved no usable model (${error.message}): ${tail.trim().slice(-600)}` }); return; }
      const pin = pinModel && registry ? pinModel(registry, { name: `abliterated-${sha256.slice(0, 12)}`, sha256, source: `heretic from ${request.source ?? request.baseWeightsPath}`, abliterated: true, license: request.license ?? 'unknown' }) : null;
      finish({ ok: true, outputPath: request.outputPath, sha256, pin });
    });
  });
}
