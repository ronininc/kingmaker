// ARTCRAFT JOBS — the pipeline tasks Solomon drives through ArtCraft CLIs, as pure step plans.
//
// A job is a short list of steps. Each step is ONE contained CLI invocation (artcraft-runner); a later step
// may read an earlier step's JSON output (FilmCraft's imported item id, PhotoCraft's image size). Every job
// ends with a verification read through the same app (PDF info, media probe, image info) and the output's
// magic bytes, so "done" is what the file on disk says, never what the CLI claimed.
//
// Pure: nothing here spawns, writes the ledger or touches the network. Scripts a step needs (PrintCraft's
// tool script, FilmCraft's JSONL) are returned as files for the engine to write into the job directory.
//
// The argv, command ids and parameters below are the ones the 2026-10-06 sandbox evaluation ran against the
// pinned commits in artcraft-apps.ts. A later upstream version may rename a command; the step then fails
// with the CLI's own error and nothing is reported as produced.

import { basename, extname, join } from 'node:path';
import type { ArtcraftAppId } from './artcraft-apps.js';

/** FilmCraft time base: ticks per second (filmcraft-cli help, VALUES). */
export const FILMCRAFT_TICKS_PER_SECOND = 254_016_000_000;

export type ArtcraftJob =
  /** PrintCraft: a PDF deliverable (proposal, thesis) from a plain-text file. WRITE. */
  | { kind: 'pdf-from-text'; textPath: string; title: string; author: string; header: string | null }
  /** PrintCraft: what is in a PDF. READ. */
  | { kind: 'pdf-info'; pdfPath: string }
  /** PhotoCraft: a 1080×1350 (4:5) carousel image from a photo, centre-cropped, auto-toned, optional headline. WRITE. */
  | { kind: 'carousel-image'; imagePath: string; headline: string | null }
  /** FilmCraft: a vertical 1080×1920 reel cut from a longer clip, captions burned in when a caption file is given. WRITE. */
  | { kind: 'reel-cut'; clipPath: string; startSeconds: number; seconds: number; captionsPath: string | null }
  /** FilmCraft: media facts. READ. */
  | { kind: 'media-probe'; mediaPath: string }
  /** VectorCraft: a 1280×720 thumbnail card with a one- or two-line headline, PNG + SVG. WRITE. */
  | { kind: 'thumbnail-card'; line1: string; line2: string | null }
  /** DesignCraft: a Letter one-pager (headline band + body), PDF + PNG preview. WRITE. */
  | { kind: 'one-pager'; headline: string; body: string; title: string }
  /** EffectCraft: a 1080×1920 reel title card (headline, fade-in) rendered to H.264. WRITE. */
  | { kind: 'title-card'; line1: string; line2: string | null; seconds: number }
  /** LightCraft: copy a photo folder into Solomon's media library (an album per folder) and export 1080 px previews. WRITE. */
  | { kind: 'library-ingest'; folderPath: string; libraryDir: string; album: string };

export type ArtcraftJobKind = ArtcraftJob['kind'];

export const ARTCRAFT_JOB_APP: Record<ArtcraftJobKind, ArtcraftAppId> = {
  'pdf-from-text': 'printcraft',
  'pdf-info': 'printcraft',
  'carousel-image': 'photocraft',
  'reel-cut': 'filmcraft',
  'media-probe': 'filmcraft',
  'thumbnail-card': 'vectorcraft',
  'one-pager': 'designcraft',
  'library-ingest': 'lightcraft',
  'title-card': 'effectcraft',
};

/** Jobs that write a file. Every one needs the operator's go-ahead; reads run on the asking turn. */
export const ARTCRAFT_WRITE_JOBS: ReadonlySet<ArtcraftJobKind> = new Set<ArtcraftJobKind>(['pdf-from-text', 'carousel-image', 'reel-cut', 'thumbnail-card', 'one-pager', 'library-ingest', 'title-card']);

export type OutputCheck = 'pdf' | 'png' | 'jpeg' | 'mp4' | 'svg' | 'jpeg-dir';

export interface ArtcraftOutput {
  role: string;
  /** File name inside the job directory. */
  file: string;
  mime: string;
  check: OutputCheck;
  /** Pixel size a PNG (IHDR) or MP4 (video track header) must have. */
  expect?: { width: number; height: number };
}

export interface StepResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ArtcraftStep {
  label: string;
  /** Arguments after the binary. */
  args: string[];
  timeoutMs: number;
  /** True for the long encode that must hold the heavy slot on the 8 GB box. */
  heavy?: boolean;
  /** Files the engine writes into the job directory before this step runs (a script built from earlier results). */
  writeFiles?: Array<{ name: string; content: string }>;
}

/** The next step, given the results so far; null when the job's steps are done; { error } to stop honestly. */
export type StepFactory = (prior: StepResult[], jobDir: string) => ArtcraftStep | null | { error: string };

export interface ArtcraftJobPlan {
  app: ArtcraftAppId;
  kind: ArtcraftJobKind;
  write: boolean;
  /** Files the engine writes into the job directory before the first step. */
  files: Array<{ name: string; content: string }>;
  /** Input files the child must read. */
  inputs: string[];
  /** Solomon-owned folders the child may also write (outside the job directory). */
  writable?: string[];
  /** The job's steps, one at a time. */
  next: StepFactory;
  outputs: ArtcraftOutput[];
  /** RAM the heavy step peaks at (measured in the evaluation), for the heavy-slot admission. */
  heavyEstimateMb: number | null;
  /** One line for the read-back: exactly what will be made. */
  describe: string;
  /** Checks the app's own verification read against what was asked; the reason when it does not match. */
  verify?: (results: StepResult[]) => string | null;
}

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────────

/** The last JSON value a CLI printed (they print one result per step, sometimes pretty-printed). */
export function lastJson(stdout: string): unknown {
  const text = stdout.trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch { /* several values */ }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line.startsWith('{') || line.startsWith('[')) {
      try { return JSON.parse(line); } catch { /* a pretty-printed block: try from its start */ }
    }
    if (lines[i].startsWith('{')) {
      try { return JSON.parse(lines.slice(i).join('\n')); } catch { /* keep looking */ }
    }
  }
  return null;
}

function obj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Characters PrintCraft's text import cannot draw (outside WinAnsi) print as "?". The common ones are folded
 *  to ASCII first; anything else is counted so the receipt can say so. */
const WINANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
const ASCII_FOLD: Record<string, string> = {
  '\u2192': '->', '\u2190': '<-', '\u2194': '<->', '\u21d2': '=>', '\u2713': '[x]', '\u2714': '[x]', '\u2717': 'x', '\u2718': 'x',
  '\u2248': '~', '\u2264': '<=', '\u2265': '>=', '\u2260': '!=', '\u2212': '-', '\u2605': '*', '\u2606': '*', '\u25aa': '*', '\u25e6': '-',
  '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2015': '--', '\u2009': ' ', '\u202f': ' ', '\u200b': '',
};

export function winAnsiSafe(text: string): { text: string; unprintable: number } {
  let unprintable = 0;
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\n' || ch === '\t' || ch === '\r' || (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WINANSI_EXTRA.has(ch)) { out += ch; continue; }
    const folded = ASCII_FOLD[ch];
    if (folded !== undefined) { out += folded; continue; }
    unprintable += 1;
    out += '?';
  }
  return { text: out, unprintable };
}

export function safeStem(path: string): string {
  return basename(path, extname(path)).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'artcraft';
}

const step = (label: string, args: string[], timeoutMs: number, heavy = false): ArtcraftStep => ({ label, args, timeoutMs, ...(heavy ? { heavy } : {}) });

// ── plans ───────────────────────────────────────────────────────────────────────────────────────────

export function planArtcraftJob(job: ArtcraftJob, jobDir: string, readText: (path: string) => string = () => ''): ArtcraftJobPlan {
  switch (job.kind) {
    case 'pdf-from-text': return planPdfFromText(job, jobDir, readText);
    case 'pdf-info': return {
      app: 'printcraft', kind: job.kind, write: false, files: [], inputs: [job.pdfPath], outputs: [], heavyEstimateMb: null,
      describe: `read ${basename(job.pdfPath)} with PrintCraft`,
      next: (prior) => (prior.length ? null : step('info', ['info', job.pdfPath], 30_000)),
    };
    case 'carousel-image': return planCarousel(job);
    case 'reel-cut': return planReel(job, jobDir, readText);
    case 'media-probe': return {
      app: 'filmcraft', kind: job.kind, write: false, files: [], inputs: [job.mediaPath], outputs: [], heavyEstimateMb: null,
      describe: `probe ${basename(job.mediaPath)} with FilmCraft`,
      next: (prior) => (prior.length ? null : step('probe', ['--compact', 'probe', job.mediaPath], 30_000)),
    };
    case 'thumbnail-card': return planThumbnail(job, jobDir);
    case 'one-pager': return planOnePager(job, jobDir);
    case 'library-ingest': return planIngest(job, jobDir);
    case 'title-card': return planTitleCard(job, jobDir);
  }
}

function planPdfFromText(job: Extract<ArtcraftJob, { kind: 'pdf-from-text' }>, jobDir: string, readText: (path: string) => string): ArtcraftJobPlan {
  const out = `${safeStem(job.textPath)}.pdf`;
  const folded = winAnsiSafe(readText(job.textPath));
  const meta = (value: string) => winAnsiSafe(value).text.slice(0, 200);
  const script = [
    { tool: 'doc_create', args: { from: 'text', path: join(jobDir, 'body.txt'), name: meta(job.title) } },
    { tool: 'doc_set_info', args: { doc: 1, key: 'Title', value: meta(job.title) } },
    { tool: 'doc_set_info', args: { doc: 1, key: 'Author', value: meta(job.author) } },
    { tool: 'doc_header_footer', args: { doc: 1, ...(job.header ? { header_left: meta(job.header) } : {}), footer_right: 'Page <<1>>' } },
    { tool: 'doc_save', args: { doc: 1, path: join(jobDir, out) } },
  ];
  return {
    app: 'printcraft', kind: job.kind, write: true,
    files: [{ name: 'body.txt', content: folded.text }, { name: 'steps.json', content: JSON.stringify(script, null, 1) }],
    inputs: [], heavyEstimateMb: null,
    outputs: [{ role: 'pdf', file: out, mime: 'application/pdf', check: 'pdf' }],
    describe: `make ${out} from ${basename(job.textPath)} in PrintCraft, titled "${meta(job.title)}", with page numbers${folded.unprintable ? ` (${folded.unprintable} character${folded.unprintable === 1 ? '' : 's'} PrintCraft cannot draw will print as "?")` : ''}`,
    next: sequence([
      () => step('build', ['run', '--script', join(jobDir, 'steps.json'), '--root', jobDir], 60_000),
      () => step('verify', ['info', join(jobDir, out)], 30_000),
    ]),
    verify: (results) => {
      const info = obj(lastJson(results[results.length - 1]?.stdout ?? ''));
      if (!info || !(Number(info.pages) >= 1)) return 'PrintCraft could not read the PDF it wrote.';
      if (String(info.title ?? '') !== meta(job.title)) return `The PDF title reads "${String(info.title ?? '')}", not "${meta(job.title)}".`;
      return null;
    },
  };
}

/** Steps run one after another; each factory sees the results so far and may end the job early (null) or stop it. */
function sequence(factories: Array<(prior: StepResult[], jobDir: string) => ArtcraftStep | { error: string } | null>): StepFactory {
  return (prior, jobDir) => (prior.length < factories.length ? factories[prior.length](prior, jobDir) : null);
}

/** Centre 4:5 crop of a w×h image. */
export function centreCrop45(width: number, height: number): { x: number; y: number; width: number; height: number } {
  if (width * 5 > height * 4) {
    const w = Math.floor((height * 4) / 5);
    return { x: Math.floor((width - w) / 2), y: 0, width: w, height };
  }
  const h = Math.floor((width * 5) / 4);
  return { x: 0, y: Math.floor((height - h) / 2), width, height: h };
}

function planCarousel(job: Extract<ArtcraftJob, { kind: 'carousel-image' }>): ArtcraftJobPlan {
  const out = `${safeStem(job.imagePath)}-carousel.jpg`;
  const headline = job.headline ? job.headline.slice(0, 80) : null;
  return {
    app: 'photocraft', kind: job.kind, write: true, files: [], inputs: [job.imagePath], heavyEstimateMb: null,
    outputs: [{ role: 'carousel', file: out, mime: 'image/jpeg', check: 'jpeg' }],
    describe: `make a 1080×1350 carousel image from ${basename(job.imagePath)} in PhotoCraft: centre crop to 4:5, auto tone${headline ? `, headline "${headline}"` : ''}`,
    next: sequence([
      () => step('measure', ['info', job.imagePath, '--compact'], 30_000),
      (prior, jobDir) => {
        const info = obj(lastJson(prior[0].stdout));
        const width = Number(info?.width);
        const height = Number(info?.height);
        if (!Number.isFinite(width) || !Number.isFinite(height) || width < 64 || height < 64) return { error: 'PhotoCraft could not read the image size.' };
        const crop = centreCrop45(width, height);
        const args = [
          'run', job.imagePath,
          '--cmd', 'image.crop', '--params', JSON.stringify(crop),
          '--cmd', 'image.imageSize', '--params', JSON.stringify({ width: 1080, height: 1350, resample: 'lanczos' }),
          '--cmd', 'image.autoTone',
        ];
        if (headline) args.push('--cmd', 'type.create', '--params', JSON.stringify({ x: 80, y: 1260, text: headline, size: 60, color: '#ffffff' }));
        args.push('--out', join(jobDir, out), '--format', 'jpg');
        return step('edit', args, 120_000);
      },
      (_prior, jobDir) => step('verify', ['info', join(jobDir, out), '--compact'], 30_000),
    ]),
    verify: (results) => {
      const info = obj(lastJson(results[results.length - 1]?.stdout ?? ''));
      return Number(info?.width) === 1080 && Number(info?.height) === 1350 ? null : `PhotoCraft reads the output as ${String(info?.width)}×${String(info?.height)}, not 1080×1350.`;
    },
  };
}

function srtTime(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor(ms / 60_000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
}

/** Clipper-style captions (whisper.cpp JSON: transcription[].offsets.{from,to} ms + text) → SRT, in source time. */
export function whisperJsonToSrt(json: unknown): string | null {
  const segs = obj(json)?.transcription;
  if (!Array.isArray(segs)) return null;
  const cues = segs.map((seg) => {
    const o = obj(obj(seg)?.offsets);
    const text = String(obj(seg)?.text ?? '').trim();
    return { from: Number(o?.from) / 1000, to: Number(o?.to) / 1000, text };
  }).filter((c) => Number.isFinite(c.from) && Number.isFinite(c.to) && c.to > c.from && c.text);
  if (!cues.length) return null;
  return cues.map((c, i) => `${i + 1}\n${srtTime(c.from)} --> ${srtTime(c.to)}\n${c.text.toUpperCase()}\n`).join('\n');
}

function planReel(job: Extract<ArtcraftJob, { kind: 'reel-cut' }>, jobDir: string, readText: (path: string) => string): ArtcraftJobPlan {
  const out = `${safeStem(job.clipPath)}-reel-${Math.round(job.seconds)}s.mp4`;
  const project = join(jobDir, 'reel.fcproj');
  const end = job.startSeconds + job.seconds;
  // A Clipper transcript (whisper.cpp JSON) becomes an SRT in the job directory; .srt/.vtt are read in place.
  let captionFile = job.captionsPath;
  const files: Array<{ name: string; content: string }> = [];
  let captionError: string | null = null;
  if (job.captionsPath && /\.json$/i.test(job.captionsPath)) {
    let srt: string | null = null;
    try { srt = whisperJsonToSrt(JSON.parse(readText(job.captionsPath))); } catch { srt = null; }
    if (srt) { files.push({ name: 'captions.srt', content: srt }); captionFile = join(jobDir, 'captions.srt'); }
    else captionError = `${basename(job.captionsPath)} is not a whisper transcript with timed segments.`;
  }
  const captions = Boolean(captionFile);
  return {
    app: 'filmcraft', kind: job.kind, write: true, files,
    inputs: [job.clipPath, ...(job.captionsPath && captionFile === job.captionsPath ? [job.captionsPath] : [])],
    // Measured: 1.08–1.18 GB peak, ~50 s on 4 idle cores, for a 15 s 1080×1920 H.264 export with burned captions.
    heavyEstimateMb: 1200,
    outputs: [{ role: 'reel', file: out, mime: 'video/mp4', check: 'mp4' }],
    describe: `cut ${job.seconds} s from ${basename(job.clipPath)} starting at ${job.startSeconds} s into a 1080×1920 reel in FilmCraft${job.captionsPath ? `, captions from ${basename(job.captionsPath)} burned in` : ', no captions'}`,
    next: sequence([
      () => (captionError ? { error: captionError } : step('sequence', ['--compact', '--save-as', project, 'exec', 'file.newSequence', JSON.stringify({ name: 'Reel', width: 1080, height: 1920, fps: 30 })], 60_000)),
      () => step('import', ['--compact', '--project', project, '--save', 'import', job.clipPath], 120_000),
      (prior) => {
        const items = obj(lastJson(prior[1].stdout))?.items;
        const item = Array.isArray(items) ? Number(items[0]) : NaN;
        if (!Number.isInteger(item)) return { error: `FilmCraft did not import the clip: ${prior[1].stderr.slice(-200) || prior[1].stdout.slice(-200)}` };
        const lines = [
          { id: 'timeline.place', params: { item, track: 'V1', seconds: 0, insert: false } },
          { id: 'clip.fillFrame', params: {} },
          ...(captionFile ? [
            { id: 'captions.import', params: { path: captionFile, name: 'Captions' } },
            { id: 'captions.setStyle', params: { track: 'C1', size: 64, color: '#ffffff', background: true, backgroundColor: '#000000b0', align: 'center', anchor: 'bottom', margin: 0.2 } },
          ] : []),
        ];
        return {
          ...step('edit', ['--compact', '--project', project, '--save', 'run', join(jobDir, 'reel.jsonl')], 120_000),
          writeFiles: [{ name: 'reel.jsonl', content: `${lines.map((l) => JSON.stringify(l)).join('\n')}\n` }],
        };
      },
      () => step('export', ['--compact', '--project', project, 'exec', 'file.exportMedia', JSON.stringify({
        path: join(jobDir, out), format: 'h264', bitrateKbps: 8000, burnCaptions: captions, range: 'custom', startSeconds: job.startSeconds, endSeconds: end, wait: true,
      })], 15 * 60_000, true),
      () => step('verify', ['--compact', 'probe', join(jobDir, out)], 60_000),
    ]),
    verify: (results) => {
      const probe = obj(lastJson(results[results.length - 1]?.stdout ?? ''));
      const video = obj(probe?.video);
      const seconds = Number(probe?.duration) / FILMCRAFT_TICKS_PER_SECOND;
      if (Number(video?.width) !== 1080 || Number(video?.height) !== 1920) return `FilmCraft probes the reel as ${String(video?.width)}×${String(video?.height)}, not 1080×1920.`;
      if (!Number.isFinite(seconds) || Math.abs(seconds - job.seconds) > 0.25) return `The reel runs ${Number.isFinite(seconds) ? seconds.toFixed(2) : '?'} s, not ${job.seconds} s.`;
      return null;
    },
  };
}

function planThumbnail(job: Extract<ArtcraftJob, { kind: 'thumbnail-card' }>, jobDir: string): ArtcraftJobPlan {
  const line1 = job.line1.slice(0, 40);
  const line2 = job.line2 ? job.line2.slice(0, 40) : null;
  const stem = safeStem(line1.toLowerCase());
  const png = `${stem}-thumb.png`;
  const svg = `${stem}-thumb.svg`;
  const args = [
    'run',
    '--cmd', 'artboard.setProps', '--params', JSON.stringify({ index: 0, x: 0, y: 0, width: 1280, height: 720 }),
    '--cmd', 'shape.rectangle', '--params', JSON.stringify({ x: 0, y: 0, width: 1280, height: 720 }),
    '--cmd', 'paint.setFill', '--params', JSON.stringify({ color: '#10132a' }),
    '--cmd', 'paint.setStroke', '--params', JSON.stringify({ none: true }),
    '--cmd', 'shape.rectangle', '--params', JSON.stringify({ x: 80, y: 560, width: 360, height: 12 }),
    '--cmd', 'paint.setFill', '--params', JSON.stringify({ color: '#e0b84a' }),
    '--cmd', 'paint.setStroke', '--params', JSON.stringify({ none: true }),
    '--cmd', 'text.create', '--params', JSON.stringify({ x: 80, y: line2 ? 330 : 400, text: line1, size: 84, color: '#ffffff' }),
    ...(line2 ? ['--cmd', 'text.create', '--params', JSON.stringify({ x: 80, y: 440, text: line2, size: 84, color: '#e0b84a' })] : []),
    '--export', join(jobDir, png), '--export', join(jobDir, svg),
  ];
  return {
    app: 'vectorcraft', kind: job.kind, write: true, files: [], inputs: [], heavyEstimateMb: null,
    outputs: [{ role: 'thumbnail', file: png, mime: 'image/png', check: 'png', expect: { width: 1280, height: 720 } }, { role: 'thumbnail-vector', file: svg, mime: 'image/svg+xml', check: 'svg' }],
    describe: `make a 1280×720 thumbnail card in VectorCraft reading "${line1}${line2 ? ` / ${line2}` : ''}", as PNG and SVG`,
    next: sequence([() => step('draw', args, 60_000), () => step('verify', ['info', join(jobDir, svg)], 30_000)]),
  };
}

function planOnePager(job: Extract<ArtcraftJob, { kind: 'one-pager' }>, jobDir: string): ArtcraftJobPlan {
  const stem = safeStem(job.title.toLowerCase());
  const doc = join(jobDir, `${stem}.designcraft`);
  const pdf = `${stem}.pdf`;
  const png = `${stem}.png`;
  const headline = job.headline.slice(0, 60);
  const body = job.body.slice(0, 2400);
  // `$N.id` is DesignCraft's script reference to step N's result (crates/engine/src/script.rs).
  // The white swatch is "[Paper]": an unknown swatch name is accepted silently and the text then vanishes
  // from the PDF (found 2026-10-06; to be reported upstream).
  const script = [
    { command: 'file.new', params: { preset: 'Letter', margins: 54, title: job.title.slice(0, 120) } },
    { command: 'swatch.create', params: { name: 'Navy', color: '#10132a' } },
    { command: 'style.paragraph.create', params: { name: 'Head', chars: { size: 34, fill: '[Paper]' } } },
    { command: 'style.paragraph.create', params: { name: 'Body', chars: { size: 14 }, para: { spaceAfter: 10 } } },
    { command: 'frame.create', params: { rect: [0, 0, 612, 200], content: 'graphic' } },
    { command: 'object.fill', params: { swatch: 'Navy', ids: ['$4.id'] } },
    { command: 'frame.create', params: { rect: [54, 70, 558, 180], content: 'text', text: headline } },
    { command: 'text.placeCaret', params: { frame: '$6.id', point: [60, 80] } },
    { command: 'style.paragraph.apply', params: { name: 'Head' } },
    { command: 'frame.create', params: { rect: [54, 240, 558, 738], content: 'text', text: body } },
    { command: 'text.placeCaret', params: { frame: '$9.id', point: [60, 250] } },
    { command: 'style.paragraph.apply', params: { name: 'Body' } },
  ];
  return {
    app: 'designcraft', kind: job.kind, write: true, files: [{ name: 'onepager.json', content: JSON.stringify(script, null, 1) }],
    inputs: [], heavyEstimateMb: null,
    outputs: [{ role: 'one-pager', file: pdf, mime: 'application/pdf', check: 'pdf' }, { role: 'preview', file: png, mime: 'image/png', check: 'png', expect: { width: 1224, height: 1584 } }],
    describe: `lay out a Letter one-pager in DesignCraft headed "${headline}", as PDF with a PNG preview`,
    next: sequence([
      () => step('layout', ['script', join(jobDir, 'onepager.json'), '--save', doc, '--export', join(jobDir, pdf)], 60_000),
      // Reopen the saved document: the inspection says whether any text ran past its frame.
      () => step('verify', ['run', '--in', doc, '--cmd', 'document.inspect', '--scale', '2', '--export', join(jobDir, png)], 60_000),
      (prior) => {
        const inspected = prior[1].stdout.split('\n').map((line) => { try { return obj(JSON.parse(line)); } catch { return null; } }).find((v) => v && Array.isArray(v.stories));
        const stories = Array.isArray(inspected?.stories) ? inspected.stories as unknown[] : [];
        if (!stories.length) return { error: 'DesignCraft did not report the document after layout.' };
        if (stories.some((s) => obj(s)?.overset === true)) return { error: 'The body text does not fit on one page; shorten it and ask again.' };
        return null;
      },
    ]),
  };
}

function planIngest(job: Extract<ArtcraftJob, { kind: 'library-ingest' }>, jobDir: string): ArtcraftJobPlan {
  const previews = join(jobDir, 'previews');
  const album = job.album.slice(0, 80);
  return {
    app: 'lightcraft', kind: job.kind, write: true, files: [], inputs: [job.folderPath], writable: [job.libraryDir], heavyEstimateMb: null,
    outputs: [{ role: 'previews', file: 'previews', mime: 'image/jpeg', check: 'jpeg-dir' }],
    describe: `copy the photos in ${basename(job.folderPath)} into Solomon's LightCraft library as the album "${album}" (originals untouched) and export 1080 px previews`,
    next: sequence([
      () => step('import', ['run', '--library', job.libraryDir, 'library.import', `paths=${JSON.stringify([job.folderPath])}`, 'mode=copy', `albumName=${JSON.stringify(album)}`], 10 * 60_000),
      (prior) => {
        const result = obj(obj(lastJson(prior[0].stdout))?.result);
        const ids = Array.isArray(result?.imported) ? (result.imported as unknown[]).map(Number).filter(Number.isInteger) : [];
        const dupes = Array.isArray(result?.duplicates) ? result.duplicates.length : 0;
        if (!ids.length) return { error: dupes ? `every photo in ${basename(job.folderPath)} is already in the library.` : `no photos were imported from ${basename(job.folderPath)}.` };
        return step('previews', ['run', '--library', job.libraryDir, 'app.export', `ids=${JSON.stringify(ids)}`, `dir=${previews}`, 'format=jpeg', 'longEdge=1080', 'dontEnlarge=true'], 10 * 60_000);
      },
      () => step('verify', ['run', '--library', job.libraryDir, 'catalog.stats'], 60_000),
    ]),
    verify: (results) => {
      const imported = obj(obj(lastJson(results[0]?.stdout ?? ''))?.result)?.imported;
      const stats = obj(obj(lastJson(results[results.length - 1]?.stdout ?? ''))?.result);
      const count = Array.isArray(imported) ? imported.length : 0;
      return Number(stats?.photos) >= count && count > 0 ? null : 'LightCraft\'s catalog does not hold the imported photos.';
    },
  };
}

function planTitleCard(job: Extract<ArtcraftJob, { kind: 'title-card' }>, jobDir: string): ArtcraftJobPlan {
  const line1 = job.line1.slice(0, 40);
  const line2 = job.line2 ? job.line2.slice(0, 40) : null;
  const seconds = Math.min(10, Math.max(1, job.seconds));
  const stem = safeStem(line1.toLowerCase());
  const project = join(jobDir, 'title.ecproj');
  const out = `${stem}-title.mp4`;
  // After Effects-style script. Line breaks are "\n": EffectCraft draws AE's usual "\r" as a space (found
  // 2026-10-06; to be reported upstream). The text is a JSON string literal, so it cannot break out of the script.
  const script = [
    `var comp = app.project.items.addComp("Title", 1080, 1920, 1, ${seconds}, 30);`,
    'comp.layers.addSolid([0.06, 0.07, 0.16], "Background", 1080, 1920, 1);',
    `var t = comp.layers.addText(${JSON.stringify(line2 ? `${line1}\n${line2}` : line1)});`,
    'var st = t.property("ADBE Text Properties").property("ADBE Text Document");',
    'var doc = st.value;',
    'doc.fontSize = 96;',
    'doc.fillColor = [1, 1, 1];',
    'doc.justification = ParagraphJustification.CENTER_JUSTIFY;',
    'st.setValue(doc);',
    'var tr = t.property("ADBE Transform Group");',
    'tr.property("ADBE Position").setValue([540, 960]);',
    'var op = tr.property("ADBE Opacity");',
    'op.setValueAtTime(0, 0);',
    'op.setValueAtTime(0.6, 100);',
    'writeLn(comp.numLayers);',
  ].join('\n');
  return {
    app: 'effectcraft', kind: job.kind, write: true, files: [{ name: 'title.jsx', content: `${script}\n` }], inputs: [],
    // Measured: 339 MB peak, 5.1 s for a 3 s 1080×1920 card.
    heavyEstimateMb: 500,
    outputs: [{ role: 'title-card', file: out, mime: 'video/mp4', check: 'mp4', expect: { width: 1080, height: 1920 } }],
    describe: `render a ${seconds}-second 1080×1920 title card in EffectCraft reading "${line1}${line2 ? ` / ${line2}` : ''}", fading in`,
    next: sequence([
      () => step('compose', ['--empty', '--save-as', project, 'script', join(jobDir, 'title.jsx')], 60_000),
      () => step('render', ['--project', project, 'render', '--comp', 'Title', '--out', join(jobDir, out), '--format', 'h264'], 5 * 60_000, true),
    ]),
  };
}
