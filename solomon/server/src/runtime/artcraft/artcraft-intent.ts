// ArtCraft intent — "FilmCraft, cut this clip to 15 seconds with captions" → an ArtCraft job.
//
// Narrow by construction: the operator must NAME an ArtCraft app and ask it to do something. Nothing else in
// Solomon is rerouted here, so no working lane (the Clipper, Content Studio, the PDF reports, CodeGen) is
// replaced by an alpha. "What is FilmCraft?" or "find me tools like PrintCraft" are not jobs: discovery runs
// first in the router, and a question without an action verb is not matched.
//
// Inputs come from the ArtCraft inbox (<data root>/artcraft/inbox): a file named in the request, else the
// newest file of the right kind ("this clip", "this photo"). Pure apart from the injected inbox listing.

import { basename, extname } from 'node:path';
import type { ArtcraftAppId } from './artcraft-apps.js';
import type { ArtcraftJob } from './artcraft-jobs.js';

const APP_PATTERN = /\b(photo|vector|film|light|effect|print|design)\s?-?craft\b/i;
const ACTION_VERB = /\b(?:cut|trim|clip|make|create|generate|build|render|edit|resize|crop|lay\s+out|layout|design|draw|turn|convert|export|probe|inspect|check|read|open|ingest|import|give\s+me|do)\b/i;
const QUESTION_ONLY = /^\s*(?:what(?:'s| is| are)|who|why|is|are|does|do|can|could|should|would|how\s+(?:good|well|does|do|is))\b/i;
// "FilmCraft status" and "status of FilmCraft" are the install check too, but not "a status report" made by an app.
const STATUS = /\b(?:artcraft|crafting\s+apps)\b[^.?!]{0,40}\b(?:status|installed|ready|available|set\s*up|doctor)\b|\b(?:which|what)\s+(?:artcraft|crafting)\s+apps\b|\bis\s+(?:photo|vector|film|light|effect|print|design)\s?craft\s+(?:installed|ready|set\s*up|available)\b|\b(?:photo|vector|film|light|effect|print|design)\s?-?craft(?:'s)?\s+status\b(?!\s+(?:report|update|card|page|sheet|post|board|email|message))|\bstatus\s+(?:of|on|for)\s+(?:the\s+)?(?:photo|vector|film|light|effect|print|design)\s?-?craft\b/i;

const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.mxf']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.tif', '.tiff', '.webp', '.psd']);
const TEXT_EXT = new Set(['.txt', '.md', '.markdown']);
const CAPTION_EXT = ['.srt', '.vtt', '.transcript.json', '.json'];

export function namedArtcraftApp(transcript: string): ArtcraftAppId | null {
  const m = APP_PATTERN.exec(String(transcript ?? ''));
  return m ? (`${m[1].toLowerCase()}craft` as ArtcraftAppId) : null;
}

export function isArtcraftStatusRequest(transcript: string): boolean {
  return STATUS.test(String(transcript ?? ''));
}

/** Looking for software ("find tools like FilmCraft", "alternatives to PrintCraft") is discovery, not a job. */
const DISCOVERY = /\b(?:find|search|look(?:ing)?\s+for|recommend|suggest|alternatives?|similar\s+to|compare|versus|vs\.?)\b|\blike\s+(?:photo|vector|film|light|effect|print|design)\s?-?craft\b/i;

/** The operator named an ArtCraft app and asked it to act (or asked for the ArtCraft status). */
export function isArtcraftRequest(transcript: string): boolean {
  const t = String(transcript ?? '');
  if (isArtcraftStatusRequest(t)) return true;
  if (DISCOVERY.test(t)) return false;
  if (!namedArtcraftApp(t)) return false;
  // A read of a named file ("PrintCraft, what's in proposal.pdf") is the app's job, though it is phrased as a question.
  if (/\bwhat(?:'s|\s+is)\s+in\b/i.test(t) && /\.[A-Za-z0-9]{2,5}\b/.test(t)) return true;
  if (!ACTION_VERB.test(t.replace(/\bopen[-\s]source\b/gi, ' '))) return false;
  return !QUESTION_ONLY.test(t) || /\b(?:can|could|would)\s+you\b/i.test(t);
}

export interface InboxEntry { path: string; mtimeMs: number; isDir?: boolean }

export interface ArtcraftIntentDeps {
  inbox: string;
  /** Files in the inbox (non-recursive). */
  listInbox: () => InboxEntry[];
  /** Reads a text file (titles for PDFs and one-pagers). */
  readText: (path: string) => string;
  /** Solomon's persistent LightCraft library folder. */
  libraryDir: string;
}

export type ArtcraftIntent =
  | { kind: 'status' }
  | { kind: 'job'; app: ArtcraftAppId; job: ArtcraftJob }
  /** The app is named, but something it needs is missing: the spoken line says exactly what. */
  | { kind: 'needs'; app: ArtcraftAppId; spoken: string };

function quoted(t: string): string | null {
  const m = /["“”']([^"“”']{2,120})["“”']/.exec(t);
  return m ? m[1].trim() : null;
}

function afterSays(t: string): string | null {
  const m = /\b(?:that\s+says|saying|reading|with\s+the\s+(?:headline|title|text)|headline|titled)\s*:?\s+["“]?([^"”.!?]{2,80})/i.exec(t);
  return m ? m[1].trim() : null;
}

/** A file the operator named ("ep12.mp4", "proposal.txt") that is in the inbox, else the newest of the kind. */
function pickInput(t: string, deps: ArtcraftIntentDeps, exts: Set<string>): string | null {
  const files = deps.listInbox().filter((f) => exts.has(extname(f.path).toLowerCase()));
  const named = /([\w][\w .-]{0,80}\.[A-Za-z0-9]{2,8})\b/g;
  for (const m of t.matchAll(named)) {
    const wanted = m[1].trim().toLowerCase();
    // The match can carry the words before the name ("cut old.mov"): the name is its last word(s).
    const hit = files.find((f) => { const name = basename(f.path).toLowerCase(); return wanted === name || wanted.endsWith(` ${name}`); });
    if (hit) return hit.path;
  }
  const newest = [...files].sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
  return newest ? newest.path : null;
}

/** The asked length in seconds — never the start time ("starting at 8.8 seconds" is where, not how long). */
function secondsIn(t: string): number | null {
  const lengthOnly = t.replace(/\b(?:from|starting\s+at|start\s+at|at)\s+\d{1,4}(?::\d{2})?(?:\.\d+)?\s*(?:s|secs?|seconds?)?\b/gi, ' ');
  const m = /(\d{1,3}(?:\.\d+)?)\s*(?:-|\s)?(?:s|secs?|seconds?)\b/i.exec(lengthOnly);
  return m ? Number(m[1]) : null;
}

function startIn(t: string): number {
  const clock = /\b(?:from|starting\s+at|start\s+at|at)\s+(\d{1,2}):(\d{2})\b/i.exec(t);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  const secs = /\b(?:from|starting\s+at|start\s+at)\s+(\d{1,4}(?:\.\d+)?)\s*(?:s|secs?|seconds?)\b/i.exec(t);
  return secs ? Number(secs[1]) : 0;
}

function captionsFor(clip: string, deps: ArtcraftIntentDeps): string | null {
  const stem = basename(clip, extname(clip)).toLowerCase();
  const files = deps.listInbox();
  for (const ext of CAPTION_EXT) {
    const hit = files.find((f) => basename(f.path).toLowerCase() === `${stem}${ext}`);
    if (hit) return hit.path;
  }
  return null;
}

/** First non-empty line of a text file, without Markdown heading marks; else the file name. */
function titleOf(path: string, deps: ArtcraftIntentDeps): string {
  try {
    const line = deps.readText(path).split('\n').map((l) => l.replace(/^#+\s*/, '').replace(/[*_`]/g, '').trim()).find(Boolean);
    if (line) return line.slice(0, 120);
  } catch { /* fall back to the name */ }
  return basename(path, extname(path)).replace(/[-_]+/g, ' ');
}

/** Split a headline into at most two lines near the middle, for the thumbnail card. */
export function twoLines(text: string): [string, string | null] {
  const words = text.trim().split(/\s+/);
  if (text.length <= 22 || words.length < 2) return [text.trim(), null];
  let best = 1;
  let bestGap = Infinity;
  for (let i = 1; i < words.length; i += 1) {
    const gap = Math.abs(words.slice(0, i).join(' ').length - words.slice(i).join(' ').length);
    if (gap < bestGap) { bestGap = gap; best = i; }
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
}

export function parseArtcraftRequest(transcript: string, deps: ArtcraftIntentDeps): ArtcraftIntent | null {
  const t = String(transcript ?? '');
  if (isArtcraftStatusRequest(t)) return { kind: 'status' };
  const app = namedArtcraftApp(t);
  if (!app || !isArtcraftRequest(t)) return null;
  const inboxNote = `Put it in the ArtCraft inbox (${deps.inbox}) and ask again.`;
  switch (app) {
    case 'filmcraft': {
      const clip = pickInput(t, deps, VIDEO_EXT);
      if (/\b(?:probe|inspect|check|what(?:'s| is)\s+in)\b/i.test(t) && !/\b(?:cut|trim|reel)\b/i.test(t)) {
        return clip ? { kind: 'job', app, job: { kind: 'media-probe', mediaPath: clip } } : { kind: 'needs', app, spoken: `There is no video for FilmCraft to probe. ${inboxNote}` };
      }
      if (!clip) return { kind: 'needs', app, spoken: `There is no clip for FilmCraft to cut. ${inboxNote}` };
      const seconds = Math.min(90, Math.max(3, secondsIn(t) ?? 15));
      const wantsCaptions = /\b(?:captions?|subtitles?|subs)\b/i.test(t) && !/\b(?:no|without)\s+(?:captions?|subtitles?)\b/i.test(t);
      const captionsPath = wantsCaptions ? captionsFor(clip, deps) : null;
      if (wantsCaptions && !captionsPath) {
        return { kind: 'needs', app, spoken: `I need captions for ${basename(clip)}: a ${basename(clip, extname(clip))}.srt, .vtt or Clipper transcript .json beside it in the ArtCraft inbox. Or ask for the cut without captions.` };
      }
      return { kind: 'job', app, job: { kind: 'reel-cut', clipPath: clip, startSeconds: startIn(t), seconds, captionsPath } };
    }
    case 'printcraft': {
      if (/\b(?:what(?:'s| is)\s+in|read|inspect|check|open)\b/i.test(t) && /\.pdf\b|\bpdf\b/i.test(t) && !/\b(?:make|create|turn|generate|build)\b/i.test(t)) {
        const pdf = pickInput(t, deps, new Set(['.pdf']));
        return pdf ? { kind: 'job', app, job: { kind: 'pdf-info', pdfPath: pdf } } : { kind: 'needs', app, spoken: `There is no PDF for PrintCraft to read. ${inboxNote}` };
      }
      const text = pickInput(t, deps, TEXT_EXT);
      if (!text) return { kind: 'needs', app, spoken: `PrintCraft needs the text to turn into a PDF, as a .txt or .md file. ${inboxNote}` };
      const header = quoted(t);
      return { kind: 'job', app, job: { kind: 'pdf-from-text', textPath: text, title: titleOf(text, deps), author: 'Solomon', header } };
    }
    case 'photocraft': {
      const image = pickInput(t, deps, IMAGE_EXT);
      if (!image) return { kind: 'needs', app, spoken: `There is no photo for PhotoCraft to edit. ${inboxNote}` };
      return { kind: 'job', app, job: { kind: 'carousel-image', imagePath: image, headline: quoted(t) ?? afterSays(t) } };
    }
    case 'vectorcraft': {
      const headline = quoted(t) ?? afterSays(t);
      if (!headline) return { kind: 'needs', app, spoken: 'What should the thumbnail say? Put the words in quotes, like: VectorCraft, make a thumbnail that says "Why most restaurants fail".' };
      const [line1, line2] = twoLines(headline);
      return { kind: 'job', app, job: { kind: 'thumbnail-card', line1, line2 } };
    }
    case 'designcraft': {
      const text = pickInput(t, deps, TEXT_EXT);
      if (!text) return { kind: 'needs', app, spoken: `DesignCraft needs the one-pager's words as a .txt or .md file: the first line is the headline, the rest is the body. ${inboxNote}` };
      let lines: string[] = [];
      try { lines = deps.readText(text).split('\n').map((l) => l.replace(/^#+\s*/, '').trim()); } catch { /* reported below */ }
      const first = lines.findIndex(Boolean);
      const body = lines.slice(first + 1).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (first < 0 || !body) return { kind: 'needs', app, spoken: `${basename(text)} needs a headline on its first line and the body below it.` };
      const headline = quoted(t) ?? lines[first].slice(0, 60);
      return { kind: 'job', app, job: { kind: 'one-pager', headline, body, title: titleOf(text, deps) } };
    }
    case 'lightcraft': {
      const folders = deps.listInbox().filter((f) => f.isDir);
      const lower = t.toLowerCase();
      const named = folders.find((f) => lower.includes(basename(f.path).toLowerCase()));
      const folder = named ?? [...folders].sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
      if (!folder) return { kind: 'needs', app, spoken: `LightCraft needs a folder of photos. Put the folder in the ArtCraft inbox (${deps.inbox}) and ask again.` };
      const album = quoted(t) ?? basename(folder.path).replace(/[-_]+/g, ' ');
      return { kind: 'job', app, job: { kind: 'library-ingest', folderPath: folder.path, libraryDir: deps.libraryDir, album } };
    }
    case 'effectcraft': {
      const headline = quoted(t) ?? afterSays(t);
      if (!headline) return { kind: 'needs', app, spoken: 'What should the title card say? Put the words in quotes, like: EffectCraft, make a title card that says "Why most restaurants fail".' };
      const [line1, line2] = twoLines(headline);
      return { kind: 'job', app, job: { kind: 'title-card', line1, line2, seconds: Math.min(10, Math.max(1, secondsIn(t) ?? 3)) } };
    }
  }
}
