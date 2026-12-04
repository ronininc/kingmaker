// POSTERS ARE MADE IN BLENDER.
//
// Until 2026-10-06 every "make a poster / flyer / banner" went to the deterministic SVG composer
// (poster-design-engine.ts): a ~3 KB template, and — because its file name is a hash of its bytes — the SAME file
// for every repeat of the same request, reported each time as if new work had been done ("a poster for a bakery
// called Sweet Spot" ×5 → sweet-spot-poster-3da2565868.svg every time). Blender was reachable only for a football
// or a car, and the skill library never informed a poster.
//
// This lane routes a poster through the EXISTING Titan Blender path (titan-media-production.produceTitanMediaArtifact
// → voice-sidecar/blender_titan_worker.py, preset "poster_studio") — no new renderer:
//   BRIEF     the same parsed, grounded, operator-directed brief the vector engine draws from (resolvePosterBrief);
//   SKILLS    the operator's Blender skills direct the render (poster-skill-direction.ts): light rig, lens, framing,
//             backdrop, engine, samples, grade, HDRI, type face — each value read from a skill's own text;
//   ASSETS    aaa-render-sources points at Poly Haven: its CC0 studio HDRI comes through the HDRI lane (cached);
//   RENDER    under the shared heavy slot (one heavy process at a time); EEVEE on an 8 GB machine;
//   VARIATION a repeat of the same request is a NEW render — variation N, with the earlier one named — never the
//             old file handed back as new work.
// The SVG composer stays as the labelled fallback when Blender is missing, switched off, or fails.

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import { join } from 'node:path';
import { resolveBlenderBin } from './blender-resolver.js';
import { acquireHdri, HDRI_PRESETS, type HdriResult } from './hdri-environment-lane.js';
import { posterLayoutFamily, rendersFromSpec, type PosterBrief } from './poster-design-engine.js';
import { describeSkillDirection, directPosterRender, type PosterDirectionInput, type PosterSkillDirection } from './poster-skill-direction.js';
import { produceTitanMediaArtifact, resolveBlenderWorker, type TitanMediaProductionRequest, type TitanMediaProductionResult } from './titan-media-production.js';
import { nominalHostMemoryBytes } from './device-tier-capability-router.js';
import { getGeneratedMediaDir } from '../utils/runtime-paths.js';

/** SOLOMON_POSTER_RENDERER=vector pins posters to the SVG composer (an operator switch; the suites that assert the
 *  vector output use it too). Anything else — or unset — renders posters in Blender when Blender is here. */
export const POSTER_RENDERER_ENV = 'SOLOMON_POSTER_RENDERER' as const;

/** A poster, flyer, banner, sign… renders in Blender. A logo/badge/crest stays vector: a mark has to scale, and an
 *  operator-described mark (rings, colours, mascot) is drawn exactly as described by the spec renderer. */
export function posterGoesToBlender(brief: PosterBrief): boolean {
  return posterLayoutFamily(brief.kind) !== 'emblem' && !rendersFromSpec(brief);
}

/** pinned = the operator chose vector (not a failure, so the result is not labelled a fallback). */
export function blenderPosterLaneStatus(env: NodeJS.ProcessEnv = process.env): { available: boolean; pinned: boolean; reason: string } {
  if (String(env[POSTER_RENDERER_ENV] ?? '').trim().toLowerCase() === 'vector') {
    return { available: false, pinned: true, reason: `posters are pinned to the vector composer (${POSTER_RENDERER_ENV}=vector)` };
  }
  if (!resolveBlenderBin()) return { available: false, pinned: false, reason: 'Blender is not installed on this machine' };
  if (!resolveBlenderWorker()) return { available: false, pinned: false, reason: "Titan's Blender worker (blender_titan_worker.py) is missing from this install" };
  return { available: true, pinned: false, reason: 'Blender and the Titan worker are present' };
}

// ── HERO ──────────────────────────────────────────────────────────────────────────────────────────────────────
export type PosterHero = 'donut' | 'football' | 'medallion';
const HERO_VOCAB: Array<{ hero: PosterHero; re: RegExp; what: string }> = [
  { hero: 'donut', re: /\b(?:bakery|bakeries|bakeshop|donuts?|doughnuts?|pastr(?:y|ies)|patisserie|panader[ií]a|desserts?|cafe|café|coffee shop)\b/i, what: 'a glazed doughnut' },
  { hero: 'football', re: /\b(?:football|nfl|gridiron)\b/i, what: 'a regulation football' },
];

/** The hero prop: one the request's own words call for, else the subject's monogram on a struck medallion. */
export function posterHeroFor(brief: PosterBrief, transcript: string): { hero: PosterHero; why: string } {
  // The business's NAME never picks the prop ("Sweet Spot" could be a nail salon): only what it is, as the request says.
  const name = brief.subject.toLowerCase();
  const words = `${brief.kicker} ${transcript.toLowerCase().split(name).join(' ')}`;
  for (const entry of HERO_VOCAB) {
    const hit = entry.re.exec(words);
    if (hit) return { hero: entry.hero, why: `${entry.what}, because the request says "${hit[0].toLowerCase()}"` };
  }
  return { hero: 'medallion', why: `a medallion struck with "${brief.monogram}", because no prop in the library fits the request` };
}

// ── VARIATION LEDGER ─────────────────────────────────────────────────────────────────────────────────────────
interface LedgerEntry { variation: number; sha256: string; path: string; at: string; engine: string }
interface Ledger { version: 1; posters: Record<string, LedgerEntry[]> }
const LEDGER_FILE = 'poster-renders.json';
const LEDGER_KEEP = 20;

function ledgerPath(): string { return join(getGeneratedMediaDir(), LEDGER_FILE); }
function readLedger(): Ledger {
  try {
    const parsed = JSON.parse(readFileSync(ledgerPath(), 'utf8')) as Ledger;
    if (parsed?.version === 1 && parsed.posters && typeof parsed.posters === 'object') return parsed;
  } catch { /* first poster */ }
  return { version: 1, posters: {} };
}
function writeLedger(ledger: Ledger): void {
  mkdirSync(getGeneratedMediaDir(), { recursive: true });
  const target = ledgerPath();
  writeFileSync(`${target}.tmp`, JSON.stringify(ledger, null, 1) + '\n', 'utf8');
  renameSync(`${target}.tmp`, target);
}
/** What makes two requests "the same poster": the words and colours it is drawn from. */
export function posterKey(brief: PosterBrief): string {
  // Colours are left out on purpose: the palette is derived from fetched references, so it may shift between asks;
  // the same words are the same poster, and a new colour way is a new take of it.
  const basis = JSON.stringify([brief.kind, brief.subject, brief.titleLines, brief.kicker, brief.location, brief.secondaryLines ?? []]);
  return `${slug(brief.subject)}-${brief.kind}-${createHash('sha256').update(basis).digest('hex').slice(0, 10)}`;
}
const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'poster';

// ── SCENE SPEC (what the worker's poster_studio preset reads) ────────────────────────────────────────────────
export function posterSceneSpec(input: { brief: PosterBrief; hero: PosterHero; direction: PosterSkillDirection; variation: number; hdriPath: string | null }): Record<string, unknown> {
  const { brief, direction } = input;
  const d = direction.directives;
  const p = brief.palette;
  const v = Math.max(1, input.variation);
  // Variation 1 is the canonical frame; each repeat turns the camera, hero and HDRI a little so it is a new take.
  const turn = v === 1 ? 0 : (((v * 7) % 13) - 6);
  return {
    preset: 'poster_studio',
    title: brief.subject,
    titleLines: brief.titleLines,
    // A kicker that only repeats the headline ("a poster of a football" → FOOTBALL / FOOTBALL) is dropped.
    kicker: brief.kicker.toLowerCase() === brief.subject.toLowerCase() ? '' : brief.kicker,
    location: brief.location,
    secondary: brief.secondaryLines ?? [],
    monogram: brief.monogram,
    hero: input.hero,
    titleFont: d.style.titleFont.value,
    variation: v,
    palette: { ground: p.ground1, groundDeep: p.ground0, band: p.band, accent: p.accent, ink: p.ink, sub: p.sub, ...(p.confetti ? { confetti: p.confetti } : {}) },
    lighting: {
      keyEnergy: d.lighting.keyEnergy.value, fillRatio: d.lighting.fillRatio.value,
      keyAzimuthDeg: d.lighting.keyAzimuthDeg.value, keyElevationDeg: d.lighting.keyElevationDeg.value,
      keyKelvin: d.lighting.keyKelvin.value, fillKelvin: d.lighting.fillKelvin.value, rimKelvin: d.lighting.rimKelvin.value,
      keySizeFactor: d.lighting.keySizeFactor.value, fillSizeFactor: d.lighting.fillSizeFactor.value,
    },
    camera: { lensMm: d.camera.lensMm.value, margin: d.camera.margin.value, elevationDeg: d.camera.elevationDeg.value, azimuthDeg: d.camera.azimuthDeg.value + turn, fstop: d.camera.fstop.value },
    backdrop: { roughness: d.backdrop.roughness.value },
    world: { hdriPath: input.hdriPath, strength: d.world.strength.value, hideBackground: d.world.hideBackground.value, rotationDeg: (v - 1) * 40 },
    render: { engine: d.render.engine.value, samples: d.render.samples.value, denoise: true },
    // Strength 0.6 with the skill's highlight-only threshold: glare "sparingly" (compositing skill), not a halo on the type.
    grade: { look: d.grade.look.value, glare: { threshold: d.grade.glareThreshold.value, size: 0.4, strength: 0.6 }, ...(d.grade.balance.value ? { balance: d.grade.balance.value } : {}) },
  };
}

// ── RENDER ───────────────────────────────────────────────────────────────────────────────────────────────────
export interface BlenderPosterDeps {
  produce?: (request: TitanMediaProductionRequest) => Promise<TitanMediaProductionResult>;
  hdri?: () => Promise<HdriResult>;
  skillsFor?: PosterDirectionInput['skillsFor'];
  hostGb?: number;
  now?: () => number;
}

export interface BlenderPosterResult {
  ok: boolean;
  /** Why Blender did not produce the poster (absent on success). */
  failure?: string;
  imagePath: string | null;
  sha256: string | null;
  width: number;
  height: number;
  seconds: number;
  variation: number;
  /** The earlier render of this same poster, when this one is a repeat. */
  previous: { variation: number; sha256: string; path: string; at: string } | null;
  hero: { hero: PosterHero; why: string };
  direction: PosterSkillDirection;
  hdri: { slug: string; licence: string; cached: boolean } | { skipped: string } | null;
  engine: string | null;
  workerReport: TitanMediaProductionResult['workerReport'] | null;
}

export function hostMemoryGb(): number {
  return Math.round(nominalHostMemoryBytes(totalmem()) / 1024 ** 3);
}

export async function renderBlenderPoster(input: {
  brief: PosterBrief;
  transcript: string;
  tenantId: string;
  proofId: string;
  /** The request's own descriptive words (kicker, the operator's visual taste) for the mood skills. */
  moodWords: string;
  signal?: AbortSignal;
  deps?: BlenderPosterDeps;
}): Promise<BlenderPosterResult> {
  const deps = input.deps ?? {};
  const now = deps.now ?? Date.now;
  const started = now();
  const hero = posterHeroFor(input.brief, input.transcript);
  const direction = await directPosterRender({ moodWords: input.moodWords, hostGb: deps.hostGb ?? hostMemoryGb(), skillsFor: deps.skillsFor });

  // Assets: aaa-render-sources → Poly Haven CC0 studio HDRI, through the HDRI lane (cached after the first fetch).
  let hdri: BlenderPosterResult['hdri'] = null;
  let hdriPath: string | null = null;
  if (direction.directives.world.hdri.value === 'studio') {
    try {
      const got = await (deps.hdri ?? (() => acquireHdri({ slug: HDRI_PRESETS.studio!.slug, resolution: '2k' })))();
      if (got.acquired) { hdriPath = got.path; hdri = { slug: got.slug, licence: got.licence, cached: got.cached }; }
      else hdri = { skipped: got.reason };
    } catch (error) {
      hdri = { skipped: error instanceof Error ? error.message : String(error) };
    }
  }

  const key = posterKey(input.brief);
  const ledger = readLedger();
  const prior = ledger.posters[key] ?? [];
  const last = prior[prior.length - 1] ?? null;
  const variation = (last?.variation ?? 0) + 1;
  const family = posterLayoutFamily(input.brief.kind);
  const [width, height] = family === 'banner' ? [1920, 720] : [1080, 1440];
  const scene = posterSceneSpec({ brief: input.brief, hero: hero.hero, direction, variation, hdriPath });

  const produced = await (deps.produce ?? produceTitanMediaArtifact)({
    mediaKind: 'cinematic_still_png',
    scene: scene as TitanMediaProductionRequest['scene'],
    tenantId: input.tenantId,
    proofId: `${input.proofId}:poster:${key}:v${variation}`,
    width,
    height,
    timeoutMs: 240_000,
    signal: input.signal,
  });
  const seconds = Math.round((now() - started) / 100) / 10;
  const base = { width, height, seconds, variation, previous: last ? { variation: last.variation, sha256: last.sha256, path: last.path, at: last.at } : null, hero, direction, hdri, workerReport: produced.workerReport ?? null };
  if (produced.productionStatus !== 'PRODUCED' || !produced.artifact) {
    return { ok: false, failure: produced.failureReason ?? produced.productionStatus, imagePath: null, sha256: null, engine: null, ...base };
  }

  // Keep the poster with the other generated media, under a name that says what it is and which take.
  const dir = getGeneratedMediaDir();
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `${key.replace(/-[0-9a-f]{10}$/, '')}-v${variation}-${produced.artifact.sha256.slice(0, 10)}.png`);
  try { renameSync(produced.artifact.artifactPath, target); } catch {
    copyFileSync(produced.artifact.artifactPath, target);
    rmSync(produced.artifact.artifactPath, { force: true });
  }
  const engine = String(produced.workerReport?.render?.engine ?? direction.directives.render.engine.value);
  ledger.posters[key] = [...prior, { variation, sha256: produced.artifact.sha256, path: target, at: new Date(now()).toISOString(), engine }].slice(-LEDGER_KEEP);
  try { writeLedger(ledger); } catch { /* the poster exists; a ledger write failure only loses the repeat count */ }
  return { ok: true, imagePath: existsSync(target) ? target : null, sha256: produced.artifact.sha256, engine, ...base };
}

/** The operator-facing summary of a Blender poster: what ran, which skills shaped it, and whether it is a repeat. */
export function describeBlenderPoster(r: BlenderPosterResult, brief: PosterBrief): string {
  const engineWord = r.engine === 'CYCLES' ? 'Cycles' : 'EEVEE';
  const samples = r.workerReport?.render?.samples ?? r.direction.directives.render.samples.value;
  const parts = [`Rendered the ${brief.subject} ${brief.kind} in Blender (${engineWord}, ${samples} samples, ${r.seconds} s); hero: ${r.hero.why}.`];
  const skills = describeSkillDirection(r.direction);
  parts.push(skills ? `Directed by your Blender skills — ${skills}.` : 'No Blender skill in your library fit this one, so it used the poster defaults.');
  if (r.direction.directives.render.requested) {
    const asked = r.direction.directives.render.requested;
    parts.push(`${asked.from} asks for ${asked.engine === 'CYCLES' ? 'Cycles' : asked.engine} at ${asked.samples} samples; ${r.direction.directives.render.engine.evidence}.`);
  }
  if (r.hdri && 'skipped' in r.hdri) parts.push(`The CC0 studio HDRI was not available (${r.hdri.skipped}), so the light rig alone lit it.`);
  if (r.previous) parts.push(`This is take ${r.variation} of this poster — a new render, not the earlier file (take ${r.previous.variation} is proof ${r.previous.sha256.slice(0, 12)}).`);
  parts.push(`Saved to ${r.imagePath}. Proof ${String(r.sha256).slice(0, 12)}.`);
  return parts.join(' ');
}
