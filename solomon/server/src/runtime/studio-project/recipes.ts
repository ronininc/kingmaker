// STARTER RECIPES — how Solomon drives each app headless to make one real file for the project.
//
// A recipe is the only per-app code in the lane: the inputs Solomon writes (an SVG, a GIMP script), the
// command lines the app runs, and the files it must leave behind. The runner does the rest (heat and memory
// guard, the single heavy-job door, timing, verification, records). Every app runs its own headless mode on
// this Mac: Blender --background, GIMP's batch console, Inkscape's export CLI, VectorCraft's CLI. Output is
// checked by reading the file itself (magic bytes, glTF header, PNG size), never by trusting an exit code.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type OutputKind = 'png' | 'glb' | 'svg' | 'pdf' | 'xcf';

export interface RecipeRun {
  /** Files Solomon writes before the app runs (its instructions to the app). */
  inputs: Array<{ path: string; content: string }>;
  /** One or more command lines, run in order; argv[0] is the app's binary. */
  commands: string[][];
  timeoutMs: number;
  /** What must exist afterwards. */
  expect: Array<{ path: string; kind: OutputKind }>;
}

export interface RecipeContext {
  projectTitle: string;
  bin: string;
  workDir: string;
  outDir: string;
  seed: number;
  /** 0 = full quality; 1 and 2 = lighter, for a busy Mac (host-guard.ts chooseTier). The pacer does the rest. */
  tier?: 0 | 1 | 2;
}

/** An in-process engine adapter's run (it admits, sandboxes and verifies itself), reported in the lane's terms. */
export interface EngineRecipeResult {
  ok: boolean;
  detail: string;
  outputs: OutputCheck[];
  ms: number;
  /** What the adapter recorded (receipt, containment, binary hash) for the process record. */
  record: Record<string, unknown>;
}

export interface StudioRecipe {
  id: string;
  /** What the step makes, in plain words for the plan and status. */
  makes: string;
  /** A command-line recipe: the runner admits, runs at background QoS and verifies. */
  prepare?(ctx: RecipeContext): RecipeRun;
  /** Or an existing engine adapter that runs itself (ArtCraft: sandboxed, admitted, receipted). */
  engine?(ctx: RecipeContext & { tenantId: string; userId: string; signal?: AbortSignal }): Promise<EngineRecipeResult>;
}

const here = dirname(fileURLToPath(import.meta.url));

/** The Blender game-asset worker: in the source tree under server/voice-sidecar; in a packaged runtime beside the
 *  bundled server (build-desktop-assets.mjs copies it there; the bundled server is one index.mjs in that folder). */
export function blenderGameAssetWorker(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates = [
    env.SOLOMON_BLENDER_GAME_ASSET_WORKER,
    join(here, 'blender_game_asset_worker.py'),
    resolve(here, '../../../voice-sidecar/blender_game_asset_worker.py'),
    join(process.cwd(), 'voice-sidecar', 'blender_game_asset_worker.py'),
    join(process.cwd(), 'server', 'voice-sidecar', 'blender_game_asset_worker.py'),
  ].filter((p): p is string => Boolean(p));
  return candidates.find((p) => existsSync(p)) ?? null;
}

const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c] as string));

/** The project's mark as plain SVG: a badge with the project's name, used by every vector app. */
export function projectMarkSvg(title: string): string {
  const name = title.replace(/\s+toolchain$/i, '').trim().toUpperCase().slice(0, 28) || 'STUDIO';
  const size = name.length > 18 ? 56 : name.length > 12 ? 68 : 84;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="512" viewBox="0 0 1024 512">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1b1f3a"/>
      <stop offset="0.62" stop-color="#7a2e4a"/>
      <stop offset="1" stop-color="#f0a04b"/>
    </linearGradient>
    <linearGradient id="sun" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffd27a"/>
      <stop offset="1" stop-color="#ff6b5a"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="512" rx="28" fill="url(#sky)"/>
  <circle cx="512" cy="350" r="122" fill="url(#sun)"/>
  <g fill="#1b1f3a">
    <rect x="390" y="352" width="244" height="11"/>
    <rect x="390" y="378" width="244" height="9"/>
    <rect x="390" y="400" width="244" height="7"/>
    <rect x="390" y="418" width="244" height="5"/>
  </g>
  <path d="M0 420 L170 300 L300 390 L430 270 L560 400 L700 310 L860 410 L1024 330 L1024 512 L0 512 Z" fill="#0e1024"/>
  <text x="512" y="150" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-weight="700" font-size="${size}" letter-spacing="6" fill="#fff4e0">${escapeXml(name)}</text>
  <text x="512" y="196" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="22" letter-spacing="10" fill="#ffd27a">MADE ON THIS MAC</text>
</svg>
`;
}

/**
 * GIMP 3 batch (Python): a tileable solid-noise texture, tinted, saved as GIMP's own .xcf and as PNG.
 * GIMP 3.2 has no plug-in-solid-noise (Script-Fu exits 70 on it, measured 2026-10-07); the GEGL filter is the
 * GIMP 3 way: Gimp.DrawableFilter 'gegl:noise-solid', merged, then colorize-hsl. Probed on 3.2.6: 30 s, 395 MB.
 */
export function gimpTexturePython(xcf: string, png: string, seed: number, size: number): string {
  const q = (v: string) => JSON.stringify(v);
  return [
    'import gi',
    "gi.require_version('Gimp', '3.0')",
    'from gi.repository import Gimp, Gio',
    `S = ${size}`,
    'img = Gimp.Image.new(S, S, Gimp.ImageBaseType.RGB)',
    "layer = Gimp.Layer.new(img, 'texture', S, S, Gimp.ImageType.RGB_IMAGE, 100, Gimp.LayerMode.NORMAL)",
    'img.insert_layer(layer, None, 0)',
    "f = Gimp.DrawableFilter.new(layer, 'gegl:noise-solid', 'solid noise')",
    'c = f.get_config()',
    `for k, v in (('x-size', 4.0), ('y-size', 4.0), ('detail', 6), ('tileable', True), ('seed', ${Math.trunc(seed)}), ('width', S), ('height', S)):`,
    '    c.set_property(k, v)',
    'layer.merge_filter(f)',
    'layer.colorize_hsl(28.0, 38.0, -8.0)',
    `assert Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, img, Gio.File.new_for_path(${q(xcf)}), None)`,
    `assert Gimp.file_save(Gimp.RunMode.NONINTERACTIVE, img, Gio.File.new_for_path(${q(png)}), None)`,
    'img.delete()',
  ].join('\n');
}

type ArtcraftJobRunner = typeof import('../artcraft/artcraft-engine.js').runArtcraftJob;
let artcraftJobRunner: ArtcraftJobRunner | null = null;
/** TEST ONLY: the ArtCraft adapter's job runner (the real one finds the CLI on disk and sandboxes it). */
export function __setArtcraftJobRunnerForTests(fn: ArtcraftJobRunner | null): void { artcraftJobRunner = fn; }

export const STUDIO_RECIPES: Record<string, StudioRecipe> = {
  'blender-game-prop': {
    id: 'blender-game-prop',
    makes: 'a game-ready prop (a wooden crate) as a glTF model, with a rendered preview',
    prepare: (ctx) => {
      const worker = blenderGameAssetWorker();
      if (!worker) throw new Error('the Blender game-asset worker (blender_game_asset_worker.py) is not on this machine');
      const png = join(ctx.outDir, 'crate-preview.png');
      const glb = join(ctx.outDir, 'crate.glb');
      // The model is the same at every tier; a busy Mac gets a smaller, quicker preview on fewer threads.
      // Tier 0 (measured 2026-10-07): 4 threads, 24 samples, 640x512 = 75-80 s, 323-344 MB peak on the 8 GB M3.
      const [w, h, samples, threads] = ([[640, 512, 24, 4], [480, 384, 16, 2], [320, 256, 8, 1]] as const)[ctx.tier ?? 0];
      return {
        inputs: [],
        commands: [[ctx.bin, '--background', '--factory-startup', '-t', String(threads), '--python', worker, '--',
          '--objecttype', 'crate', '--params', JSON.stringify({ seed: ctx.seed }),
          '--output', png, '--export', glb, '--width', String(w), '--height', String(h), '--samples', String(samples)]],
        timeoutMs: 15 * 60_000,
        expect: [{ path: glb, kind: 'glb' }, { path: png, kind: 'png' }],
      };
    },
  },
  'gimp-texture': {
    id: 'gimp-texture',
    makes: 'a tileable texture, saved as a GIMP project and a PNG',
    prepare: (ctx) => {
      const xcf = join(ctx.outDir, 'texture.xcf');
      const png = join(ctx.outDir, 'texture.png');
      const size = [1024, 768, 512][ctx.tier ?? 0];
      const scriptPath = join(ctx.workDir, 'texture.py');
      return {
        inputs: [{ path: scriptPath, content: `${gimpTexturePython(xcf, png, ctx.seed, size)}\n` }],
        commands: [[ctx.bin, '-i', '--no-data', '--no-fonts', '--batch-interpreter=python-fu-eval', '-b', `exec(open(${JSON.stringify(scriptPath)}).read())`, '--quit']],
        timeoutMs: 6 * 60_000,
        expect: [{ path: xcf, kind: 'xcf' }, { path: png, kind: 'png' }],
      };
    },
  },
  'inkscape-hud': {
    id: 'inkscape-hud',
    makes: 'the project mark as vector art, exported to PNG and PDF',
    prepare: (ctx) => {
      const svg = join(ctx.workDir, 'mark.svg');
      const png = join(ctx.outDir, 'mark-inkscape.png');
      const pdf = join(ctx.outDir, 'mark-inkscape.pdf');
      return {
        inputs: [{ path: svg, content: projectMarkSvg(ctx.projectTitle) }],
        commands: [
          [ctx.bin, '--export-type=png', `--export-filename=${png}`, `--export-width=${[1024, 768, 512][ctx.tier ?? 0]}`, svg],
          [ctx.bin, '--export-type=pdf', `--export-filename=${pdf}`, svg],
        ],
        timeoutMs: 5 * 60_000,
        expect: [{ path: png, kind: 'png' }, { path: pdf, kind: 'pdf' }],
      };
    },
  },
  'vectorcraft-card': {
    id: 'vectorcraft-card',
    makes: 'a 1280×720 title card with the project name, through ArtCraft VectorCraft (sandboxed, no network)',
    // The ArtCraft adapter (runtime/artcraft) owns VectorCraft: it finds the CLI, runs it in a network-denied
    // sandbox through the heavy-job door, verifies PNG and SVG and writes a receipt. The project only asks it.
    engine: async (ctx) => {
      const runArtcraftJob = artcraftJobRunner ?? (await import('../artcraft/artcraft-engine.js')).runArtcraftJob;
      const words = ctx.projectTitle.replace(/\s+toolchain$/i, '').trim().toUpperCase();
      const started = Date.now();
      const r = await runArtcraftJob(
        { kind: 'thumbnail-card', line1: words.slice(0, 40) || 'STUDIO', line2: 'MADE ON THIS MAC' },
        // The owner started this project (or approved its start): that is the go-ahead for its starter files.
        { tenantId: ctx.tenantId, userId: ctx.userId, operatorConfirmed: true, lane: 'background', ...(ctx.signal ? { signal: ctx.signal } : {}) },
        { outRoot: join(ctx.outDir, 'artcraft') },
      );
      const outputs = r.outputs.map((o) => verifyOutput(o.path, o.path.endsWith('.svg') ? 'svg' : 'png'));
      return {
        ok: r.status === 'PRODUCED' && outputs.length > 0 && outputs.every((o) => o.ok),
        detail: r.status === 'PRODUCED' ? r.spoken : `${r.status}: ${r.reason ?? r.spoken}`,
        outputs,
        ms: Date.now() - started,
        record: { adapter: r.adapterId, status: r.status, receiptPath: r.receiptPath, receiptSigned: r.receiptSigned, binarySha256: r.binarySha256, containment: r.containment, steps: r.steps },
      };
    },
  },
};

export interface OutputCheck {
  path: string;
  kind: OutputKind;
  ok: boolean;
  bytes: number;
  sha256: string | null;
  detail: string;
}

/** Read the produced file and check it is what it claims to be. */
export function verifyOutput(path: string, kind: OutputKind): OutputCheck {
  if (!existsSync(path)) return { path, kind, ok: false, bytes: 0, sha256: null, detail: 'missing' };
  const bytes = statSync(path).size;
  const buf = readFileSync(path);
  const sha256 = createHash('sha256').update(buf).digest('hex');
  const fail = (detail: string): OutputCheck => ({ path, kind, ok: false, bytes, sha256, detail });
  const pass = (detail: string): OutputCheck => ({ path, kind, ok: true, bytes, sha256, detail });
  if (bytes < 64) return fail(`only ${bytes} bytes`);
  switch (kind) {
    case 'png': {
      if (buf.readUInt32BE(0) !== 0x89504e47) return fail('not a PNG (bad signature)');
      const w = buf.readUInt32BE(16); const h = buf.readUInt32BE(20);
      if (!w || !h) return fail('PNG has no size');
      return pass(`PNG ${w}×${h}, ${Math.round(bytes / 1024)} KB`);
    }
    case 'glb': {
      if (buf.toString('ascii', 0, 4) !== 'glTF') return fail('not a glTF binary (bad magic)');
      const version = buf.readUInt32LE(4); const length = buf.readUInt32LE(8);
      if (version !== 2) return fail(`glTF version ${version}, expected 2`);
      if (length !== bytes) return fail(`glTF header says ${length} bytes, file has ${bytes}`);
      const jsonLen = buf.readUInt32LE(12);
      let meshes = 0;
      try { meshes = (JSON.parse(buf.toString('utf8', 20, 20 + jsonLen)).meshes ?? []).length; } catch { return fail('glTF JSON chunk unreadable'); }
      if (!meshes) return fail('glTF has no meshes');
      return pass(`glTF 2.0, ${meshes} mesh(es), ${Math.round(bytes / 1024)} KB`);
    }
    case 'pdf':
      return buf.toString('ascii', 0, 5) === '%PDF-' ? pass(`PDF ${buf.toString('ascii', 5, 8)}, ${Math.round(bytes / 1024)} KB`) : fail('not a PDF');
    case 'svg':
      return /<svg\b/.test(buf.toString('utf8', 0, Math.min(bytes, 4096))) ? pass(`SVG, ${Math.round(bytes / 1024)} KB`) : fail('not an SVG');
    case 'xcf':
      return buf.toString('ascii', 0, 9) === 'gimp xcf ' ? pass(`GIMP XCF (${buf.toString('ascii', 9, 13)}), ${Math.round(bytes / 1024)} KB`) : fail('not a GIMP XCF');
    default:
      return fail('unknown kind');
  }
}
