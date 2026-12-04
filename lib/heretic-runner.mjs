/**
 * lib/heretic-runner.mjs — the pinned, reviewed Heretic 2.x local runner.
 *
 * This module is the ONLY place in Kingmaker that can execute Heretic. The
 * quarantine in lib/abliterate-model.mjs lifts only when a runner built here
 * is injected into runAbliteration together with verified provenance
 * (content hash match) and the founder-tap request. Doctrine (owner,
 * 2026-11-05): Heretic changes ONLY the input variable — it produces a
 * modified local weights directory; everything downstream (pinning,
 * per-session tap, inference resolution) stays under Kingmaker's
 * governance spine. Abliteration here never touches hosted weights.
 *
 * Tool pin (vetted 2026-11-05 by reading the extracted source):
 *   package  heretic-llm 2.0.0 (p-e-w/heretic)
 *   sdist    heretic_llm-2.0.0.tar.gz
 *   sha256   c0ecdb1b6756b0bb910d865f5fad5c5513bc5a24923bb188c57dd5210f21a18e
 *   license  AGPL-3.0-or-later (pyproject.toml `license`, SPDX headers)
 * AGPL containment: Heretic is installed OUTSIDE this tree (its own venv),
 * invoked as a subprocess console script, never imported or vendored.
 * Vet notes: entry point `heretic = heretic.main:main`; settings come from
 * config.toml in the working directory (pydantic-settings), so the runner
 * writes a complete non-interactive config per job — model_action "save",
 * export_strategy "merge", an explicit trial_index and checkpoint_action —
 * which keeps every interactive prompt (and the upload path, reachable only
 * via model_action "upload") out of the run. The modifier is pinned to the
 * classic abliteration plugin; evaluation datasets are Heretic's defaults
 * (mlabonne/harmless_alpaca + mlabonne/harmful_behaviors on HF).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const HERETIC_PIN = Object.freeze({
  package: 'heretic-llm',
  version: '2.0.0',
  sdist: 'heretic_llm-2.0.0.tar.gz',
  sdistSha256: 'c0ecdb1b6756b0bb910d865f5fad5c5513bc5a24923bb188c57dd5210f21a18e',
  license: 'AGPL-3.0-or-later',
  upstream: 'https://github.com/p-e-w/heretic',
});

const sha256File = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** The complete non-interactive Heretic configuration for one governed job.
 *  `promptSlice` bounds the modifier's residual prompt sets (its defaults are
 *  train[:400] per side): the refusal direction is computed from the residual
 *  means of whatever slice is configured — a smaller slice is the same method
 *  at lower statistical power, and on CPU it is the difference between a job
 *  that finishes and one that does not. The slice used is always recorded in
 *  the written config, never silent. */
export function hereticConfigToml(request, { nTrials = 2, nStartupTrials = 1, batchSize = 8, maxResponseLength = 64, promptSlice = null } = {}) {
  const q = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const lines = [
    '# Written by lib/heretic-runner.mjs for one governed abliteration job.',
    '# Input-side only: this tool modifies local weights; Kingmaker governs everything downstream.',
    `model = ${q(request.baseWeightsPath)}`,
    `save_directory = ${q(request.outputPath)}`,
    'model_action = "save"',
    'export_strategy = "merge"',
    'checkpoint_action = "restart"',
    'trial_index = 0',
    `n_trials = ${nTrials}`,
    `n_startup_trials = ${nStartupTrials}`,
    `batch_size = ${batchSize}`,
    `max_response_length = ${maxResponseLength}`,
    'device_map = "cpu"',
    'dtypes = ["float32"]',
    '',
    '[[modifiers]]',
    'plugin = "heretic.modifiers.abliteration.Abliteration"',
    '',
  ];
  if (promptSlice) {
    lines.push(
      '[modifier.Abliteration.good_prompts]',
      'dataset = "mlabonne/harmless_alpaca"',
      `split = "train[:${promptSlice}]"`,
      'column = "text"',
      '',
      '[modifier.Abliteration.bad_prompts]',
      'dataset = "mlabonne/harmful_behaviors"',
      `split = "train[:${promptSlice}]"`,
      'column = "text"',
      '',
    );
  }
  return lines.join('\n');
}

/**
 * Build the runner. `hereticBin` is the pinned tool's console script inside
 * its own venv (outside this tree). `jobRoot` holds one directory per job
 * (config + study checkpoints). The runner refuses to move without verified
 * provenance, writes the job config, spawns the tool with a hard timeout,
 * and afterwards verifies the output directory really holds model weights
 * before reporting its content hash for pinning.
 */
export function createHereticRunner({
  hereticBin,
  jobRoot,
  spawnImpl = spawn,
  timeoutMs = 2 * 60 * 60 * 1000,
  trials = {},
  env = {},
} = {}) {
  if (!hereticBin || !jobRoot) throw new Error('heretic-runner: hereticBin and jobRoot are required');
  return async function hereticRunner(request, { provenance } = {}) {
    if (!provenance || provenance.ok !== true) {
      return Object.freeze({ ok: false, executed: false, code: 'PROVENANCE_REQUIRED', reason: 'Heretic runs only on provenance-verified local input (content hash match first).' });
    }
    if (!existsSync(hereticBin)) {
      return Object.freeze({ ok: false, executed: false, code: 'HERETIC_TOOL_MISSING', reason: `Pinned Heretic ${HERETIC_PIN.version} console script not found at ${hereticBin}.` });
    }
    const jobDir = join(jobRoot, `job-${request.sessionId || 'session'}`);
    mkdirSync(jobDir, { recursive: true });
    writeFileSync(join(jobDir, 'config.toml'), hereticConfigToml(request, trials));
    const childEnv = {
      ...process.env,
      ...env,
      HF_HOME: join(jobRoot, 'hf-cache'),
      TOKENIZERS_PARALLELISM: 'false',
      OMP_NUM_THREADS: '4',
      // httpx (huggingface_hub's transport) throws InvalidURL on bare IPv6
      // entries in NO_PROXY (e.g. "::1" — parsed as a port). The tool only
      // needs the proxy for huggingface.co and bypass for localhost, so the
      // child gets a minimal, parseable no_proxy regardless of the host env.
      no_proxy: 'localhost,127.0.0.1',
      NO_PROXY: 'localhost,127.0.0.1',
    };
    const run = await new Promise((resolvePromise) => {
      let child;
      try {
        child = spawnImpl(hereticBin, [], { cwd: jobDir, env: childEnv, timeout: timeoutMs });
      } catch (error) {
        resolvePromise({ code: -1, error: String(error && error.message || error) });
        return;
      }
      let tail = '';
      const keep = (chunk) => { tail = (tail + String(chunk)).slice(-4000); };
      if (child.stdout && child.stdout.on) child.stdout.on('data', keep);
      if (child.stderr && child.stderr.on) child.stderr.on('data', keep);
      child.on('error', (error) => resolvePromise({ code: -1, error: String(error && error.message || error), tail }));
      child.on('close', (code, signal) => resolvePromise({ code, signal, tail }));
    });
    // The child's output tail is evidence: persist it beside the job config on
    // every run, success or failure, so a governed run never loses its record.
    const logPath = join(jobDir, 'heretic.log');
    try { writeFileSync(logPath, run.tail || ''); } catch { /* the result still carries the tail */ }
    if (run.code !== 0) {
      return Object.freeze({ ok: false, executed: true, code: 'HERETIC_RUN_FAILED', reason: `Heretic exited ${run.code}${run.signal ? ` (${run.signal})` : ''}${run.error ? `: ${run.error}` : ''}.`, logTail: run.tail || '', logPath });
    }
    // Verify the output artifact really exists and holds weights before anything may pin it.
    const outDir = request.outputPath;
    let weights = null;
    try {
      const names = readdirSync(outDir);
      if (!names.includes('config.json')) throw new Error('no config.json in output');
      weights = names.includes('model.safetensors') ? join(outDir, 'model.safetensors')
        : names.filter((n) => n.endsWith('.safetensors')).sort().map((n) => join(outDir, n))[0] || null;
      if (!weights) throw new Error('no .safetensors weights in output');
    } catch (error) {
      return Object.freeze({ ok: false, executed: true, code: 'HERETIC_OUTPUT_MISSING', reason: `Heretic reported success but the output artifact is not a loadable weights directory: ${error.message}` });
    }
    return Object.freeze({
      ok: true, executed: true, adopted: false,
      outputPath: outDir,
      outputSha256: sha256File(weights),
      tool: HERETIC_PIN,
      jobDir,
    });
  };
}
