// THE STAGE: runs a scene script in Blender and gives back its pictures. In a sandbox: no network, no writes outside its folder,
// none of the owner's keys. A real try starts its own Blender. The hundreds of small ones between tries go to a Blender that stays open.
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunner } from './bug-loop.mjs';
import { minimalEnv } from './child-env.mjs';

export const HARNESS = fileURLToPath(new URL('../assets/render/harness.py', import.meta.url)), FILE = 'scene.py';
const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`, errorOf = (out) => { const m = /KM_ERROR\n([\s\S]*?)(?:\nKM_END|$)/.exec(out); return (m ? m[1] : out.split('\n').filter((l) => /error|did not finish|killed/i.test(l)).slice(-6).join('\n') || (/KM_|Saved/.test(out) ? '' : out.slice(-600))).trim().slice(0, 1500); };

/** One Blender that stays open and takes one job after another. It is started again when it breaks, hangs or has made many. */
function standing({ argv, cwd, env, timeoutMs, signal, many = 150 }) {
  let child = null, made = 0, waiting = 0, works = false, line = Promise.resolve();
  const drop = () => { const c = child; child = null; made = 0; if (c) { try { process.kill(-c.pid, 'SIGKILL'); } catch { c.kill('SIGKILL'); } } };
  signal?.addEventListener('abort', drop, { once: true });
  const ask = (job) => new Promise((done) => {
    if (signal?.aborted) { done({ code: 130, out: '', ms: 0, stopped: true }); return; }
    if (made >= many) drop(); if (!child) { child = spawn(argv[0], argv.slice(1), { cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'], env }); child.unref(); child.on('error', () => {}); child.stdin.on('error', () => {}); }
    const c = child, t0 = Date.now(); let out = ''; made += 1;
    const end = (code, more = '') => { clearTimeout(timer); c.stdout.off('data', take); c.stderr.off('data', take); c.off('exit', gone); if (code !== 0 && child === c && more) drop(); done({ code, out: out + more, ms: Date.now() - t0, stopped: signal?.aborted ?? false }); };
    const take = (d) => { out += d; if (out.length > 400_000) out = out.slice(-200_000); if (/^KM_END$/m.test(out)) { works = true; end(/^KM_OK /m.test(out) ? 0 : 1); } }, gone = () => { if (child === c) { child = null; made = 0; } setTimeout(() => end(1, '\nBlender ended by itself.'), 20); };
    const timer = setTimeout(() => { drop(); end(124, `\nThe scene did not finish in ${timeoutMs / 1000} seconds.`); }, timeoutMs);
    c.stdout.on('data', take); c.stderr.on('data', take); c.once('exit', gone); c.stdin.write(`${JSON.stringify(job)}\n`);
  });
  return { get waiting() { return waiting; }, get works() { return works; }, run: (job) => { waiting += 1; const r = line.then(() => ask(job)); line = r.then(() => { waiting -= 1; }); return r; }, close: drop };
}

/** Runs a scene and renders the frames asked. `blender` is the start of a command that runs a Python file in Blender. `quick` asks for a standing one. */
/** `shelf()` gives the names and files a scene may use besides code (lib/render-shelf.mjs). */
export function createStage({ blender, box, sandbox, timeoutMs, signal, standing: count = 0, shelf = () => ({}) }) {
  const real = realpathSync(box), tmp = join(real, 'tmp'); mkdirSync(tmp, { recursive: true });
  const run = createRunner({ root: box, sandbox, timeoutMs, signal }), crew = Array.from({ length: count }, () => standing({ argv: [...(sandbox ? sandbox.wrap(real) : []), ...blender, HARNESS, '--', '--stay'], cwd: real, env: minimalEnv({ set: { HOME: tmp, TMPDIR: tmp, NO_COLOR: '1', PYTHONDONTWRITEBYTECODE: '1' } }), timeoutMs, signal })); let n = 0;
  const stage = async (code, { width, height, fps, length, frames, samples, blend = false, gpu = false, pieces = 2, quick = false }) => {
    const dir = join(real, `r${n += 1}`), out = join(dir, 'out'); mkdirSync(out, { recursive: true }); writeFileSync(join(dir, FILE), code); const job = { script: join(dir, FILE), out, width, height, fps, length, frames, samples, denoise: true, gpu, pieces, map: [48, 27], shelf: shelf(), blend: blend ? join(out, 'scene.blend') : null }; writeFileSync(join(dir, 'job.json'), JSON.stringify(job));
    const one = quick && crew.length ? crew.reduce((a, b) => (b.waiting < a.waiting ? b : a)) : null, alone = () => run(`${blender.map(sh).join(' ')} ${sh(HARNESS)} -- ${sh(join(dir, 'job.json'))}`, dir); let r = one ? await one.run(job) : await alone();
    // A Blender that can not stay open here is not asked to again: each small one then starts its own.
    if (one && !one.works && !r.stopped && r.code === 1) { for (const c of crew.splice(0)) c.close(); r = await alone(); } const ok = r.code === 0 && /^KM_OK /m.test(r.out);
    return { ok, dir, out, ms: r.ms, stopped: r.stopped, error: ok ? null : r.code === 124 ? 'The scene took too long to build or render. Use fewer objects, less subdivision and no simulation.' : errorOf(r.out) || 'Blender ended by itself, with no error and no picture. A compositor or a very heavy object can do that: leave out the newest addition or make it lighter.', pictures: ok ? readdirSync(out).filter((f) => f.endsWith('.png')).sort().map((f) => join(out, f)) : [], facts: ok ? JSON.parse(/^KM_OK (.*)$/m.exec(r.out)[1]) : null };
  };
  stage.close = () => { for (const c of crew) c.close(); }; return stage;
}
