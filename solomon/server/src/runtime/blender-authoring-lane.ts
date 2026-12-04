// THE AUTHORED BLENDER LANE — Solomon writes the Blender scene himself, from the operator's own Blender skills.
//
// Operator, 2026-10-05: "build the blender lane." Until now Blender only ran fixed workers with a handful of preset
// scenes (a football, a car, a city, a noir set, a traversal), so ~190 Blender skills could inform his planning but
// never his output. This lane:
//   1. SKILLS   pulls the Blender skills that fit the request (skill-library.ts — full instructions, best first);
//   2. WRITE    asks a model for ONE bpy script built around a build_scene() function, matched to the hardware like the
//               rest of Solomon (operator, 2026-10-05: "on 8gb we use NIM, on bigger when we don't need it we don't use
//               it"): an 8 GB-class host asks NIM first (behind the egress guard), a bigger one the local-first ladder;
//   3. CHECK    refuses obvious escapes before Blender starts (imports, file/OS/network calls, dunder access);
//   4. RUN      starts Blender under macOS sandbox-exec with an EMPTY environment: no network, no reads of the home
//               folder (keys, the credential vault, code), writes only inside a job folder outside home. The trusted
//               runner (voice-sidecar/blender_authored_runner.py) re-checks the script's syntax tree, executes it with
//               stripped builtins and an import allowlist, frames + lights it if needed, renders one still, saves the
//               .blend and exports a .glb. Under the shared heavy slot, so it never fights a resident model for RAM;
//   5. REPAIR   a refusal or a Blender traceback goes back to the model for a corrected script (bounded attempts);
//   6. DELIVER  the PNG / .blend / .glb are copied to the evidence folder and served like every Titan artifact.
// Model-written code NEVER runs outside the sandbox: no sandbox-exec (not macOS), no Blender → the lane refuses.

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { resolveBlenderBin } from './blender-resolver.js';
import { runRenderJobUnderHeavySlot, HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';
import { skillsForEngine, type EngineSkill } from './skill-library.js';
import { runNimReasoning, isNimConfigured } from './inference/nim-provider.js';
import { runReasoningWithFallback } from './inference/reasoning-router.js';
import { assessEgressSafety } from './inference/egress-guard.js';
import { detectModelHostMemoryGb } from './model-memory.js';
import { getInstalledOllamaModels } from './ollama-local-provider.js';
import { getEvidenceScreenshotsDir, getRuntimeRoot } from '../utils/runtime-paths.js';
import { logger } from '../utils/logging.js';

export interface BlenderAuthoringRequest { task: string; width?: number; height?: number; samples?: number; maxAttempts?: number; timeoutMs?: number; signal?: AbortSignal }
export interface BlenderAuthoringResult {
  state: 'PRODUCED' | 'FAILED' | 'UNAVAILABLE';
  imagePath: string | null;
  imageUrl: string | null;
  blendPath: string | null;
  glbPath: string | null;
  sha256: string | null;
  code: string | null;
  skillsUsed: string[];
  attempts: number;
  via: 'cloud' | 'local' | null;
  detail: string;
}
export interface BlenderRunOutcome { ok: boolean; stage: string; error?: string; engine?: string; objects?: number; meshes?: number; glb?: boolean }
export interface BlenderAuthoringDeps {
  skills?: (task: string) => Promise<EngineSkill[]>;
  /** The model call: prompt → raw answer (a fenced python block expected). */
  write?: (prompt: string) => Promise<{ text: string; via: 'cloud' | 'local' } | null>;
  /** Runs the sandboxed Blender job; injectable so the loop is testable without Blender. */
  run?: (job: { dir: string; script: string; out: string; width: number; height: number; samples: number; timeoutMs: number; signal?: AbortSignal }) => Promise<BlenderRunOutcome>;
  blenderBin?: string | null;
  platform?: NodeJS.Platform;
  hostGb?: number;
}

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const ALLOWED_IMPORTS = ['bpy', 'bmesh', 'mathutils', 'math', 'random', 'colorsys', 'itertools', 'functools'];

export function resolveAuthoredRunner(): string | null {
  const root = getRuntimeRoot();
  return [
    String(process.env.SOLOMON_BLENDER_AUTHORED_RUNNER ?? '').trim(),
    join(root, 'server', 'voice-sidecar', 'blender_authored_runner.py'),
    join(root, 'voice-sidecar', 'blender_authored_runner.py'),
    join(root, 'server', 'blender_authored_runner.py'),
    resolve(process.cwd(), 'server', 'voice-sidecar', 'blender_authored_runner.py'),
    resolve(process.cwd(), 'voice-sidecar', 'blender_authored_runner.py'),
  ].find((p) => p && existsSync(p)) ?? null;
}

/** Can this machine run model-written Blender code safely? Only inside the macOS sandbox, with Blender and the runner. */
export function blenderAuthoringAvailable(deps: Pick<BlenderAuthoringDeps, 'blenderBin' | 'platform'> = {}): { ok: boolean; reason: string } {
  if ((deps.platform ?? process.platform) !== 'darwin' || !existsSync(SANDBOX_EXEC)) return { ok: false, reason: 'model-written Blender scripts only run inside the macOS sandbox, which this machine does not have' };
  const blender = deps.blenderBin === undefined ? resolveBlenderBin() : deps.blenderBin;
  if (!blender) return { ok: false, reason: 'Blender is not installed' };
  if (!resolveAuthoredRunner()) return { ok: false, reason: 'the authored-scene runner is missing from this install' };
  return { ok: true, reason: '' };
}

/** A fast pre-check (the runner's syntax-tree check is the authoritative one): the reason this script can't run, or null. */
export function precheckBlenderScript(code: string): string | null {
  const problems: string[] = [];
  for (const m of code.matchAll(/^\s*(?:import\s+([\w.]+)|from\s+([\w.]+)\s+import)/gm)) {
    const mod = (m[1] ?? m[2] ?? '').split('.')[0]!;
    if (!ALLOWED_IMPORTS.includes(mod)) problems.push(`import ${mod} is not allowed`);
  }
  for (const [re, what] of [[/\b(?:open|exec|eval|compile|__import__|getattr|setattr|globals|locals|vars)\s*\(/, 'file/exec/introspection calls'], [/__\w+__/, 'dunder access'], [/\bbpy\.ops\.(?:wm|script|preferences|render|export_|import_|file)\b/, 'render/save/file operators (the runner renders and saves)']] as const) {
    if (re.test(code)) problems.push(`${what} are not allowed`);
  }
  return problems.length ? [...new Set(problems)].join('; ') : null;
}

export function buildBlenderAuthoringPrompt(task: string, skills: EngineSkill[], repair?: { code: string; error: string }): string {
  const skillBlock = skills.length
    ? ['The operator\'s own Blender skills for this — follow their method:', ...skills.map((s) => `### ${s.name}${s.description ? ` — ${s.description.slice(0, 200)}` : ''}\n${s.instructions}`)].join('\n\n')
    : '';
  return [
    `Write a Blender 5 Python (bpy) script that builds this scene: ${task}`,
    skillBlock,
    'RULES — the script runs in a locked sandbox and is refused if it breaks one:',
    '- Define `def build_scene():` that builds everything in the CURRENT, EMPTY scene. Do not call it yourself.',
    `- Import only: ${ALLOWED_IMPORTS.join(', ')}. No os, sys, subprocess, socket, pathlib, requests.`,
    '- No open(), exec(), eval(), getattr()/setattr(), globals(), and no names or attributes that start with an underscore.',
    '- Do NOT render, save, export, load files or change preferences (no bpy.ops.render / wm / export_* / import_* / file / script).',
    '  The runner renders, saves the .blend and exports a .glb. Textures must be procedural (shader nodes), never image files.',
    '- Build geometry with bpy.ops.mesh primitives, bmesh or modifiers; materials with node trees (Principled BSDF).',
    '- Add a camera and lights that suit the scene (set bpy.context.scene.camera); the runner adds a basic rig only if you do not.',
    '- Keep it under 200 lines. Reply with ONE ```python code block and nothing else.',
    repair ? `Your previous script FAILED:\n${repair.error.slice(0, 1800)}\n\nThe failing script:\n${repair.code.slice(0, 4000)}\n\nReturn a corrected, complete script.` : '',
  ].filter(Boolean).join('\n\n');
}

/** The script out of the model's answer, minus the two habits the sandbox would refuse or double-run: an
 *  `if __name__ == "__main__":` block (dunder access) and a top-level `build_scene()` call (the runner calls it). */
export function extractPython(raw: string): string {
  const fenced = /```(?:python|py)?\s*\n([\s\S]*?)```/.exec(raw);
  const code = (fenced ? fenced[1]! : raw).replace(/<think>[\s\S]*?<\/think>/gi, '');
  return code
    .replace(/^if\s+__name__\s*==\s*['"]__main__['"]\s*:\s*\n(?:[ \t]+.*(?:\n|$)|[ \t]*\n)*/gm, '')
    .replace(/^build_scene\(\)\s*$/gm, '')
    .trim();
}

/** The sandbox: no network, no reads of the home folder, writes only in the job folder. */
export function blenderSandboxProfile(jobDir: string, home: string = homedir(), blenderApp?: string): string {
  const q = (p: string) => JSON.stringify(p);
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    `(deny file-read* (subpath ${q(home)}))`,
    // Blender installed under the home folder still has to read itself (a later rule wins).
    ...(blenderApp && blenderApp.startsWith(home) ? [`(allow file-read* (subpath ${q(blenderApp)}))`] : []),
    '(deny file-write*)',
    `(allow file-write* (subpath ${q(jobDir)}) (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/dtracehelper") (regex #"^/dev/tty"))`,
    '',
  ].join('\n');
}

function parseOutcome(stdout: string): BlenderRunOutcome | null {
  const line = stdout.split('\n').reverse().find((l) => l.startsWith('SOLOMON_BLENDER_RESULT '));
  if (!line) return null;
  try { return JSON.parse(line.slice('SOLOMON_BLENDER_RESULT '.length)) as BlenderRunOutcome; } catch { return null; }
}

/** The real sandboxed run (macOS). Blender's app bundle path is derived from the binary for the read allowance. */
function sandboxedRun(blenderBin: string, runner: string): NonNullable<BlenderAuthoringDeps['run']> {
  return async (job) => {
    const appDir = blenderBin.includes('.app/') ? blenderBin.slice(0, blenderBin.indexOf('.app/') + 4) : blenderBin;
    const runnerCopy = join(job.dir, 'runner.py'); // the repo lives under home, which the sandbox cannot read
    copyFileSync(runner, runnerCopy);
    const profile = join(job.dir, 'sandbox.sb');
    writeFileSync(profile, blenderSandboxProfile(job.dir, homedir(), appDir));
    const args = ['-f', profile, blenderBin, '--factory-startup', '--background', '--python-exit-code', '1', '--python', runnerCopy, '--',
      '--script', job.script, '--out', job.out, '--width', String(job.width), '--height', String(job.height), '--samples', String(job.samples)];
    const env = { PATH: '/usr/bin:/bin', HOME: job.dir, TMPDIR: `${job.dir}/`, LANG: 'en_US.UTF-8' };
    const { result } = await runRenderJobUnderHeavySlot({
      kind: 'render',
      estimatedRamMb: HEAVY_JOB_RAM_ESTIMATES_MB.blenderStill,
      signal: job.signal,
      owner: 'blender-authoring-lane',
      job: () => new Promise<{ stdout: string; error: string | null }>((done) => {
        execFile(SANDBOX_EXEC, args, { cwd: job.dir, env, timeout: job.timeoutMs, maxBuffer: 8 * 1024 * 1024, signal: job.signal }, (error, stdout, stderr) => {
          done({ stdout: String(stdout ?? ''), error: error ? `${error.message}\n${String(stderr ?? '').slice(-1500)}` : null });
        });
      }),
    });
    return parseOutcome(result.stdout) ?? { ok: false, stage: 'blender', error: (result.error ?? 'Blender exited without a result line.').slice(0, 2500) };
  };
}

/** Run ONE script in the real sandbox and report what happened + which files it produced (no model, no repair, no
 *  evidence copy). For proofs and for an operator who wants to run a script they wrote. Refuses where unavailable. */
export async function runScriptInBlenderSandbox(code: string, opts: { width?: number; height?: number; samples?: number; timeoutMs?: number } = {}): Promise<BlenderRunOutcome & { files: string[] }> {
  const available = blenderAuthoringAvailable();
  const blenderBin = resolveBlenderBin();
  const runner = resolveAuthoredRunner();
  if (!available.ok || !blenderBin || !runner) return { ok: false, stage: 'unavailable', error: available.reason || 'Blender or the runner is missing', files: [] };
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'solomon-blender-')));
  try {
    const out = join(dir, 'out');
    mkdirSync(out, { recursive: true });
    const script = join(dir, 'scene.py');
    writeFileSync(script, code, 'utf8');
    const outcome = await sandboxedRun(blenderBin, runner)({ dir, script, out, width: opts.width ?? 480, height: opts.height ?? 270, samples: opts.samples ?? 8, timeoutMs: opts.timeoutMs ?? 180_000 });
    const files = ['render.png', 'scene.blend', 'scene.glb'].filter((f) => existsSync(join(out, f)));
    return { ...outcome, files };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Hardware-matched model call. The prompt carries the request + skill text (never records); egress-guarded. */
async function defaultWrite(prompt: string, hostGb: number): Promise<{ text: string; via: 'cloud' | 'local' } | null> {
  if (hostGb <= 10 && isNimConfigured() && assessEgressSafety(prompt).safe) {
    const r = await runNimReasoning(prompt, { maxTokens: 4000, timeoutMs: 120_000, system: 'You write Blender Python scripts. Reply with one fenced python code block only.' });
    logger.audit('blender-authoring-lane', 'Scene script asked of NIM (8 GB-class host)', { ok: r.ok, model: r.model, latencyMs: r.latencyMs });
    if (r.ok) return { text: r.response, via: 'cloud' };
  }
  const coder = getInstalledOllamaModels().find((m) => /coder/i.test(m));
  const r = await runReasoningWithFallback(prompt, { model: coder, timeoutMs: 240_000, minAcceptableChars: 80, purpose: 'blender-authoring', allowEscalation: hostGb > 10 });
  return r.ok ? { text: r.response, via: r.escalated ? 'cloud' : 'local' } : null;
}

const fail = (state: BlenderAuthoringResult['state'], detail: string, extra: Partial<BlenderAuthoringResult> = {}): BlenderAuthoringResult =>
  ({ state, imagePath: null, imageUrl: null, blendPath: null, glbPath: null, sha256: null, code: null, skillsUsed: [], attempts: 0, via: null, detail, ...extra });

/** Write → check → sandboxed run → repair, until a verified render or the attempt budget runs out. */
export async function runBlenderAuthoring(req: BlenderAuthoringRequest, deps: BlenderAuthoringDeps = {}): Promise<BlenderAuthoringResult> {
  const available = blenderAuthoringAvailable(deps);
  if (!available.ok && !deps.run) return fail('UNAVAILABLE', available.reason);
  const blenderBin = deps.blenderBin === undefined ? resolveBlenderBin() : deps.blenderBin;
  const runner = resolveAuthoredRunner();
  const run = deps.run ?? (blenderBin && runner ? sandboxedRun(blenderBin, runner) : null);
  if (!run) return fail('UNAVAILABLE', 'Blender or the authored-scene runner is missing');

  const skills = await (deps.skills ?? ((task: string) => skillsForEngine({ engineId: 'blender', task, limit: 3, maxChars: 3500, minOverlap: 1 })))(req.task).catch(() => [] as EngineSkill[]);
  const hostGb = deps.hostGb ?? detectModelHostMemoryGb();
  const write = deps.write ?? ((prompt: string) => defaultWrite(prompt, hostGb));
  const maxAttempts = Math.max(1, Math.min(req.maxAttempts ?? 3, 5));
  const width = Math.max(320, Math.min(req.width ?? 1280, 3840));
  const height = Math.max(180, Math.min(req.height ?? 720, 2160));
  const samples = Math.max(1, Math.min(req.samples ?? 32, 128));
  // Outside the home folder: the sandbox denies reading home, and the job must still read its own script.
  const jobRoot = realpathSync(mkdtempSync(join(tmpdir(), 'solomon-blender-')));
  let repair: { code: string; error: string } | undefined;
  let code: string | null = null;
  let via: 'cloud' | 'local' | null = null;
  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (req.signal?.aborted) return fail('FAILED', 'interrupted', { attempts: attempt - 1, code, skillsUsed: skills.map((s) => s.id), via });
      const answer = await write(buildBlenderAuthoringPrompt(req.task, skills, repair));
      if (!answer) { repair = repair ?? { code: '', error: 'no model answered' }; continue; }
      via = answer.via;
      code = extractPython(answer.text);
      const pre = precheckBlenderScript(code);
      if (pre || !/def\s+build_scene\s*\(/.test(code)) { repair = { code, error: pre ?? 'the script must define build_scene()' }; continue; }
      const dir = join(jobRoot, `attempt-${attempt}`);
      const out = join(dir, 'out');
      mkdirSync(out, { recursive: true });
      const script = join(dir, 'scene.py');
      writeFileSync(script, code, 'utf8');
      const outcome = await run({ dir, script, out, width, height, samples, timeoutMs: req.timeoutMs ?? 240_000, signal: req.signal });
      const png = join(out, 'render.png');
      if (!outcome.ok || !existsSync(png)) { repair = { code, error: `${outcome.stage}: ${outcome.error ?? 'no image was written'}` }; continue; }
      // Verified output → the evidence folder, named by content so a re-run never overwrites a different render.
      const sha256 = createHash('sha256').update(readFileSync(png)).digest('hex');
      const stem = `blender-authored-${sha256.slice(0, 12)}-${randomBytes(3).toString('hex')}`;
      const dest = getEvidenceScreenshotsDir();
      mkdirSync(dest, { recursive: true });
      const keep = (file: string, ext: string) => { const from = join(out, file); if (!existsSync(from)) return null; const to = join(dest, `${stem}.${ext}`); copyFileSync(from, to); return to; };
      const imagePath = keep('render.png', 'png')!;
      writeFileSync(join(dest, `${stem}.py`), code, 'utf8');
      logger.audit('blender-authoring-lane', 'Authored Blender scene rendered in the sandbox', { attempt, via, skills: skills.map((s) => s.id), objects: outcome.objects, engine: outcome.engine });
      return {
        state: 'PRODUCED', imagePath, imageUrl: `/evidence-screenshots/${encodeURIComponent(basename(imagePath))}`,
        blendPath: keep('scene.blend', 'blend'), glbPath: keep('scene.glb', 'glb'), sha256, code,
        skillsUsed: skills.map((s) => s.id), attempts: attempt, via,
        detail: `${outcome.meshes ?? 0} meshes, rendered with ${outcome.engine ?? 'Blender'}`,
      };
    }
    return fail('FAILED', `No working script after ${maxAttempts} attempts. Last problem: ${repair?.error.slice(0, 600) ?? 'unknown'}`, { attempts: maxAttempts, code, skillsUsed: skills.map((s) => s.id), via });
  } finally {
    rmSync(jobRoot, { recursive: true, force: true });
  }
}
