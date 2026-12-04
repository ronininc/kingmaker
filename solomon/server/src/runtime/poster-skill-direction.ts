// A POSTER'S BLENDER RENDER, DIRECTED BY THE OPERATOR'S BLENDER SKILLS.
//
// Owner, 2026-10-06: "the posters didn't get made in Blender with any kind of intricate skill despite the fact that
// Solomon has access to every single skill I have." The skill library was synced (194 Blender skills, 39 Titan) but
// only codegen, fabrication and the CRM bots ever read it; the create lane never did.
//
// Each piece of work Blender does for a poster is one JOB (studio set-up, light rig, camera, render engine, grade,
// assets, mood). Each job asks the library (skill-library.skillsForEngine — the same serving call codegen uses) for
// the skills that fit it, and a READER for that skill pulls the concrete values out of the skill's own text: the
// studio-shot skill's "lens 85" and "half the key's energy", the lighting skill's Kelvin table, the rendering
// skill's sample table, the compositing skill's grade presets, aaa-render-sources' Poly Haven HDRIs. Edit a skill
// and the next poster changes; a value the skills do not state falls back to a named poster default. Every value
// records where it came from, so the result can say which skills shaped it and how.
//
// A skill the library returns that has no reader is reported as consulted, not applied. Nothing is invented: a job
// with no fitting skill (a "bakery" has no mood skill) says so.

import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { skillsForEngine, type EngineSkill } from './skill-library.js';
import type { KnowledgeEngineId } from './sovereign-knowledge-base.js';

export type PosterJobId = 'studio' | 'lighting' | 'camera' | 'render' | 'grade' | 'assets' | 'mood';
export interface PosterRenderJob { id: PosterJobId; engineId: KnowledgeEngineId; query: string; minOverlap?: number }

/** Where a value came from: a skill's name, or why no skill set it. */
export interface Directed<T> { value: T; from: string; evidence: string }

export interface PosterRenderDirectives {
  lighting: {
    keyEnergy: Directed<number>; fillRatio: Directed<number>; keyAzimuthDeg: Directed<number>; keyElevationDeg: Directed<number>;
    keyKelvin: Directed<number>; fillKelvin: Directed<number>; rimKelvin: Directed<number>; keySizeFactor: Directed<number>; fillSizeFactor: Directed<number>;
  };
  camera: { lensMm: Directed<number>; margin: Directed<number>; elevationDeg: Directed<number>; azimuthDeg: Directed<number>; fstop: Directed<number> };
  backdrop: { roughness: Directed<number> };
  world: { hdri: Directed<'studio' | null>; strength: Directed<number>; hideBackground: Directed<boolean> };
  render: { engine: Directed<'CYCLES' | 'BLENDER_EEVEE'>; samples: Directed<number>; requested: { engine: string; samples: number; from: string } | null };
  grade: { look: Directed<string>; glareThreshold: Directed<number>; balance: Directed<{ lift: number[]; gamma: number[]; gain: number[] } | null> };
  style: { titleFont: Directed<'display_sans' | 'serif_bold'>; cues: string[] };
}

export interface PosterSkillDirection {
  /** What the library returned for each job (skill ids, best first). */
  consulted: Array<{ job: PosterJobId; skills: string[] }>;
  /** The skills whose text set at least one value, and which values. */
  applied: Array<{ skill: string; job: PosterJobId; set: string[] }>;
  directives: PosterRenderDirectives;
}

// ── THE JOBS ───────────────────────────────────────────────────────────────────────────────────────────────────
/** The render jobs a poster asks the library about. Mood is the request's own words (kicker, taste) — never invented. */
export function posterRenderJobs(moodWords: string): PosterRenderJob[] {
  const jobs: PosterRenderJob[] = [
    { id: 'studio', engineId: 'blender', query: 'studio product shot: backdrop, three-point lighting, camera framing and a final render' },
    { id: 'lighting', engineId: 'blender', query: 'three-point lighting key fill rim light HDRI color temperature' },
    { id: 'camera', engineId: 'blender', query: 'camera lens framing composition shot' },
    { id: 'render', engineId: 'blender', query: 'rendering Cycles Eevee samples denoising color management' },
    { id: 'grade', engineId: 'blender', query: 'compositing glare color grade' },
    { id: 'assets', engineId: 'titan', query: 'AAA render HDRI lighting real textures materials product render' },
  ];
  const mood = String(moodWords ?? '').replace(/\s+/g, ' ').trim();
  if (mood) jobs.push({ id: 'mood', engineId: 'blender', query: mood.slice(0, 300), minOverlap: 1 });
  return jobs;
}

// ── THE DRAFT (poster defaults, each one named) ────────────────────────────────────────────────────────────────
const DEFAULT = 'poster-default';
const dv = <T>(value: T, evidence: string, from = DEFAULT): Directed<T> => ({ value, from, evidence });

function draftDirectives(): PosterRenderDirectives {
  return {
    lighting: {
      keyEnergy: dv(800, 'no skill stated a key power'),
      fillRatio: dv(0.5, 'no skill stated a fill ratio'),
      keyAzimuthDeg: dv(-45, 'no skill placed the key'),
      keyElevationDeg: dv(45, 'no skill placed the key'),
      keyKelvin: dv(3200, 'no skill gave a key temperature'),
      fillKelvin: dv(5500, 'no skill gave a fill temperature'),
      rimKelvin: dv(6500, 'no skill gave a rim temperature'),
      keySizeFactor: dv(1, 'no skill sized the key'),
      fillSizeFactor: dv(1.5, 'no skill sized the fill'),
    },
    camera: {
      lensMm: dv(85, 'no skill gave a lens'),
      margin: dv(1.2, 'no skill gave a framing margin'),
      // A poster's type must read square-on: the camera stays near-frontal whatever a product-turnaround skill says.
      elevationDeg: dv(8, 'type must read square-on, so the camera stays near eye level', 'poster-constraint'),
      azimuthDeg: dv(0, 'type must read square-on, so the camera stays frontal', 'poster-constraint'),
      fstop: dv(11, 'the headline and the hero must both be sharp, so depth of field stays deep', 'poster-constraint'),
    },
    backdrop: { roughness: dv(0.9, 'no skill gave a backdrop finish') },
    world: {
      hdri: dv<'studio' | null>(null, 'no skill named an HDRI source'),
      strength: dv(0.5, 'no skill gave an HDRI strength'),
      hideBackground: dv(true, 'the sweep fills the frame'),
    },
    render: { engine: dv<'CYCLES' | 'BLENDER_EEVEE'>('BLENDER_EEVEE', 'no skill chose an engine'), samples: dv(64, 'no skill gave a sample count'), requested: null },
    grade: { look: dv('AgX - Medium High Contrast', 'no skill chose a look'), glareThreshold: dv(1.2, 'no skill set the glare'), balance: dv(null, 'no grade preset applied') },
    style: { titleFont: dv<'display_sans' | 'serif_bold'>('display_sans', 'a bold display face reads at poster distance'), cues: [] },
  };
}

// ── READERS: one per skill, pulling values out of that skill's own text ───────────────────────────────────────
type Draft = PosterRenderDirectives;
interface ReadContext { skill: EngineSkill; text: string; refs: (name: string) => string; set: (path: string) => void; moodWords: string }
type Reader = (d: Draft, c: ReadContext) => void;

const quote = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 160);
/** The text of one bullet ("- Key: …") up to the next bullet or numbered step. */
function bullet(text: string, label: string): string {
  return new RegExp(`-\\s*${label}:([\\s\\S]*?)(?=\\n\\s*-\\s|\\n\\s*\\d+\\.|$)`, 'i').exec(text)?.[1] ?? '';
}
function kelvinTable(text: string): Array<{ mood: string; kelvin: number; tone: string }> {
  const rows: Array<{ mood: string; kelvin: number; tone: string }> = [];
  for (const m of text.matchAll(/^\|\s*([A-Za-z/ ]+?)\s*\|\s*(\d{4})K\+?\s*\|\s*([^|\n]+?)\s*\|/gm)) rows.push({ mood: m[1]!, kelvin: Number(m[2]), tone: m[3]!.toLowerCase() });
  return rows;
}

const READERS: Record<string, Reader> = {
  // claude-blender/blender-studio-shot — the product hero shot procedure.
  'blender-studio-shot': (d, { skill, text, set }) => {
    const from = skill.name;
    const key = bullet(text, 'Key');
    const fill = bullet(text, 'Fill');
    const rim = bullet(text, 'Rim');
    const energy = /energy\s*~?\s*(\d{2,5})/i.exec(key);
    if (energy) { d.lighting.keyEnergy = dv(Number(energy[1]), quote(`Key: ${key}`), from); set('lighting.keyEnergy'); }
    const az = /~?(\d{1,2})°\s*front-left/i.exec(key);
    if (az) { d.lighting.keyAzimuthDeg = dv(-Number(az[1]), quote(`Key: ${key}`), from); set('lighting.keyAzimuthDeg'); }
    if (/size\s*≈\s*D\b/.test(key)) { d.lighting.keySizeFactor = dv(1, quote(`Key: ${key}`), from); set('lighting.keySizeFactor'); }
    if (/half the key/i.test(fill)) { d.lighting.fillRatio = dv(0.5, quote(`Fill: ${fill}`), from); set('lighting.fillRatio'); }
    const fillSize = /size\s*≈\s*(\d+(?:\.\d+)?)\s*[×x]\s*D/.exec(fill);
    if (fillSize) { d.lighting.fillSizeFactor = dv(Number(fillSize[1]), quote(`Fill: ${fill}`), from); set('lighting.fillSizeFactor'); }
    if (/\bwarm\b/i.test(key)) d.style.cues.push('studio-shot:warm-key');
    if (/\bcool\b/i.test(rim)) d.style.cues.push('studio-shot:cool-rim');
    const lens = /`lens`\s*(\d{2,3})/.exec(text);
    if (lens) { d.camera.lensMm = dv(Number(lens[1]), quote(lens[0]), from); set('camera.lensMm'); }
    const margin = /`margin`\s*(\d+(?:\.\d+)?)/.exec(text);
    if (margin) { d.camera.margin = dv(Number(margin[1]), quote(margin[0]), from); set('camera.margin'); }
    const rough = /roughness\s*(\d*\.\d+|\d)/i.exec(text);
    if (rough) { d.backdrop.roughness = dv(Number(rough[1]), quote(rough[0]), from); set('backdrop.roughness'); }
    const final = /Final[^\n]*?\b(CYCLES|EEVEE)\b[^\n]*?(\d{2,4})\s*samples/i.exec(text);
    if (final) {
      const engine = final[1]!.toUpperCase() === 'CYCLES' ? 'CYCLES' : 'BLENDER_EEVEE';
      d.render.engine = dv(engine, quote(final[0]), from);
      d.render.samples = dv(Number(final[2]), quote(final[0]), from);
      set('render.engine'); set('render.samples');
    }
  },
  // blender-skills/lighting — three-point table, Kelvin table, HDRI workflow.
  lighting: (d, { skill, text, set }) => {
    const from = skill.name;
    const keyRow = /^\|\s*Key\s*\|[^|\n]*\|\s*(\d{1,2})°\s*above,\s*(\d{1,2})°\s*side/im.exec(text);
    if (keyRow) { d.lighting.keyElevationDeg = dv(Number(keyRow[1]), quote(keyRow[0]), from); set('lighting.keyElevationDeg'); }
    if (d.lighting.fillRatio.from === DEFAULT) {
      const fillRow = /^\|\s*Fill\s*\|[^|\n]*\|[^|\n]*?(\d)\/(\d)\s*[–-]\s*(\d)\/(\d)/im.exec(text);
      if (fillRow) {
        // Higher contrast asked for → the darker end of the skill's own range.
        const contrast = d.style.cues.includes('mood:contrast');
        const ratio = contrast ? Number(fillRow[3]) / Number(fillRow[4]) : Number(fillRow[1]) / Number(fillRow[2]);
        d.lighting.fillRatio = dv(ratio, quote(fillRow[0]), from); set('lighting.fillRatio');
      }
    }
    const rows = kelvinTable(text);
    const pick = (tone: RegExp) => rows.find((r) => tone.test(r.tone) || tone.test(r.mood.toLowerCase()));
    const warm = pick(/warm white|tungsten/);
    const neutral = pick(/neutral/);
    const cool = pick(/cool white|overcast/);
    if (warm) { d.lighting.keyKelvin = dv(warm.kelvin, `${warm.mood} ${warm.kelvin}K — ${warm.tone} (a warm key)`, from); set('lighting.keyKelvin'); }
    if (neutral) { d.lighting.fillKelvin = dv(neutral.kelvin, `${neutral.mood} ${neutral.kelvin}K — ${neutral.tone}`, from); set('lighting.fillKelvin'); }
    if (cool) { d.lighting.rimKelvin = dv(cool.kelvin, `${cool.mood} ${cool.kelvin}K — ${cool.tone} (a cool rim)`, from); set('lighting.rimKelvin'); }
    const strength = /strength\s*\((\d*\.?\d+)\s*[–-]\s*(\d*\.?\d+)/i.exec(text);
    if (strength) {
      // "Supplement with area lights": the rig carries the key, so the HDRI sits at the low end of the range.
      d.world.strength = dv(Number(strength[1]), quote(strength[0]), from); set('world.strength');
    }
    if (/hide hdri in background/i.test(text)) { d.world.hideBackground = dv(true, 'Hide HDRI in background if using solid color', from); set('world.hideBackground'); }
  },
  // blender-skills/camera-cinematography — the lens guide.
  'camera-cinematography': (d, { skill, text, set }) => {
    const hero = /^\|\s*Portrait\s*\/\s*hero\s*\|\s*(\d{2,3})\s*[–-]\s*(\d{2,3})\s*mm/im.exec(text);
    if (!hero) return;
    if (d.camera.lensMm.from === DEFAULT) { d.camera.lensMm = dv(Number(hero[1]), quote(hero[0]), skill.name); set('camera.lensMm'); }
    else if (Number(hero[1]) <= d.camera.lensMm.value && d.camera.lensMm.value <= Number(hero[2])) set('camera.lensMm (agrees)');
  },
  // blender-skills/rendering — engine table, sample table, AgX look.
  rendering: (d, { skill, text, set, moodWords }) => {
    const from = skill.name;
    const look = /AgX Look\s*\|\s*([A-Za-z ]+?)\s+default;\s*([A-Za-z ]+?)\s+if reference is punchy/i.exec(text);
    if (look) {
      const punchy = d.style.cues.includes('mood:contrast') || /\b(?:punchy|bold|high[- ]contrast|dramatic)\b/i.test(moodWords);
      d.grade.look = dv(`AgX - ${(punchy ? look[2] : look[1])!.trim()}`, quote(look[0]), from); set('grade.look');
    }
    if (d.render.engine.from === DEFAULT && /\|\s*Cycles\s*\|\s*Final quality/i.test(text)) { d.render.engine = dv('CYCLES', '| Cycles | Final quality, realistic, portfolio |', from); set('render.engine'); }
    const samples = /^\|\s*Samples\s*\|\s*(\d+)\s*[–-]\s*(\d+)\s*\|\s*(\d+)\s*[–-]\s*(\d+)/im.exec(text);
    if (samples && d.render.samples.from === DEFAULT) { d.render.samples = dv(Number(samples[3]), quote(samples[0]), from); set('render.samples'); }
  },
  // blender-skills/compositing — glare rule + grade presets (references/grade-presets.md).
  compositing: (d, { skill, text, refs, set, moodWords }) => {
    const from = skill.name;
    const glare = /Glare\s*\(fog glow[^)]*sparingly\)/i.exec(text);
    if (glare) { d.grade.glareThreshold = dv(1.2, `${quote(glare[0])} — only highlights above display white bloom`, from); set('grade.glareThreshold'); }
    const presets = refs('grade-presets.md');
    const rows = [...presets.matchAll(/^\|\s*([A-Za-z ]+?)\s*\|\s*([^|\n]+?)\s*\|/gm)].map((m) => ({ look: m[1]!.trim(), moves: m[2]!.trim() })).filter((r) => !/^(look|-+)$/i.test(r.look));
    const wanted = /\b(?:cinematic|cool|moody)\b/i.test(moodWords) ? /cinematic cool/i
      : /\bneon\b/i.test(moodWords) ? /neon/i : /neutral product/i;
    const row = rows.find((r) => wanted.test(r.look));
    if (!row) return;
    const balance = { lift: [1, 1, 1], gamma: [1, 1, 1], gain: [1, 1, 1] };
    if (/cyan shadows/i.test(row.moves)) balance.lift = [0.97, 1.0, 1.03];
    if (/warm highlights/i.test(row.moves)) balance.gain = [1.04, 1.0, 0.96];
    if (/magenta/i.test(row.moves)) balance.gamma = [1.03, 0.98, 1.03];
    const neutral = balance.lift.every((v) => v === 1) && balance.gain.every((v) => v === 1) && balance.gamma.every((v) => v === 1);
    d.grade.balance = dv(neutral ? null : balance, `Grade preset "${row.look}": ${row.moves}`, from); set('grade.balance');
  },
  // aaa-render-sources — the open-source asset pack; Poly Haven HDRIs are CC0.
  'aaa-render-sources': (d, { skill, text, set }) => {
    const row = /Poly Haven[^\n]*HDRIs[^\n]*CC0/i.exec(text);
    if (!row) return;
    d.world.hdri = dv<'studio' | null>('studio', `${quote(row[0]).slice(0, 120)} — the HDRI lane's studio preset is the product-shot light`, skill.name); set('world.hdri');
  },
};

// Mood / style skills: their art direction is prose, so a small cue table reads it.
const STYLE_CUES: Array<{ cue: string; re: RegExp; apply: (d: Draft, from: string, evidence: string) => string[] }> = [
  { cue: 'warm', re: /\b(?:warm|cozy|wholesome|pastel|soft)\b/i, apply: (d, from, ev) => { d.style.titleFont = dv('serif_bold', ev, from); return ['style.titleFont']; } },
  { cue: 'contrast', re: /\b(?:high[- ]contrast|noir|chiaroscuro|deep shadows)\b/i, apply: (d, from, ev) => {
    d.style.cues.push('mood:contrast');
    d.grade.look = dv('AgX - High Contrast', ev, from);
    return ['grade.look'];
  } },
  { cue: 'graphic', re: /\b(?:flat fills|vector|graphic clarity|bold colors|readable shapes)\b/i, apply: (d, from, ev) => { d.style.titleFont = dv('display_sans', ev, from); return ['style.titleFont']; } },
];
const isStyleSkill = (name: string) => /-(?:style|mood)$|^(?:noir|vector|cartoon|comic)/i.test(name);

// ── THE 8 GB ADMISSION ────────────────────────────────────────────────────────────────────────────────────────
// Measured 2026-10-06 on the 8 GB M3 (swap ~9.5 of 10 GB): Cycles' first Metal kernel build ran past ten minutes
// before a 540×720 poster produced a pixel; the same poster rendered in EEVEE in 10–75 s. So a host with 8 GB or
// less renders the poster in EEVEE (the rendering skill's own "stylized / look dev" engine) and says so; a bigger
// host gets the engine and samples the skills asked for, capped so one poster cannot hold the heavy slot for long.
export const POSTER_EEVEE_SAMPLES = 64;
export const POSTER_CYCLES_MAX_SAMPLES = 256;

function admit(d: Draft, hostGb: number): void {
  const asked = { engine: d.render.engine.value, samples: d.render.samples.value, from: d.render.engine.from };
  if (asked.engine !== 'CYCLES') {
    d.render.samples = dv(Math.min(d.render.samples.value, POSTER_EEVEE_SAMPLES), d.render.samples.evidence, d.render.samples.from);
    return;
  }
  if (hostGb <= 8) {
    d.render.requested = asked;
    d.render.engine = dv('BLENDER_EEVEE', `this machine has ${hostGb} GB: Cycles' first Metal kernel build alone outlasts a poster, so EEVEE renders it`, '8gb-admission');
    d.render.samples = dv(POSTER_EEVEE_SAMPLES, 'EEVEE poster samples on an 8 GB machine', '8gb-admission');
    return;
  }
  if (d.render.samples.value > POSTER_CYCLES_MAX_SAMPLES) {
    d.render.requested = asked;
    d.render.samples = dv(POSTER_CYCLES_MAX_SAMPLES, `capped from ${asked.samples} so one poster cannot hold the heavy slot for minutes`, 'heavy-slot-admission');
  }
}

// ── DIRECT ────────────────────────────────────────────────────────────────────────────────────────────────────
export interface PosterDirectionInput {
  /** The request's own descriptive words (kicker, the operator's visual taste) — used only for the mood job. */
  moodWords: string;
  /** This machine's nominal memory in GB (decides Cycles vs EEVEE). */
  hostGb: number;
  /** Test seam: the library call. Defaults to skill-library.skillsForEngine. */
  skillsFor?: (job: PosterRenderJob) => Promise<EngineSkill[]>;
  /** Test seam: read a skill's reference file. */
  readRef?: (skill: EngineSkill, name: string) => string;
}

function defaultReadRef(skill: EngineSkill, name: string): string {
  try {
    const file = join(dirname(skill.path), 'references', name);
    if (statSync(file).size > 200_000) return '';
    return readFileSync(file, 'utf8');
  } catch { return ''; }
}

export async function directPosterRender(input: PosterDirectionInput): Promise<PosterSkillDirection> {
  const d = draftDirectives();
  const consulted: PosterSkillDirection['consulted'] = [];
  const applied: PosterSkillDirection['applied'] = [];
  const seen = new Set<string>();
  const skillsFor = input.skillsFor ?? ((job: PosterRenderJob) => skillsForEngine({ engineId: job.engineId, task: job.query, limit: 3, maxChars: 20_000, minOverlap: job.minOverlap ?? 1 }));
  const readRef = input.readRef ?? defaultReadRef;
  // Mood first: its cues (high contrast, warm) steer how the lighting and rendering readers pick within their ranges.
  const jobs = posterRenderJobs(input.moodWords);
  const ordered = [...jobs.filter((j) => j.id === 'mood'), ...jobs.filter((j) => j.id !== 'mood')];
  for (const job of ordered) {
    let skills: EngineSkill[] = [];
    try { skills = await skillsFor(job); } catch { skills = []; }
    consulted.push({ job: job.id, skills: skills.map((s) => s.id) });
    for (const skill of skills) {
      // The library holds some skills twice (two install paths); a skill is read once.
      if (seen.has(skill.name)) continue;
      const set: string[] = [];
      const reader = READERS[skill.name];
      if (reader) {
        reader(d, { skill, text: skill.instructions, refs: (name) => readRef(skill, name), set: (p) => set.push(p), moodWords: input.moodWords });
      } else if (job.id === 'mood' && isStyleSkill(skill.name)) {
        const body = `${skill.description}\n${skill.instructions}`;
        for (const cue of STYLE_CUES) {
          const hit = cue.re.exec(body);
          if (hit) set.push(...cue.apply(d, skill.name, quote(body.slice(Math.max(0, hit.index - 40), hit.index + 80))));
        }
      }
      if (set.length) { seen.add(skill.name); applied.push({ skill: skill.name, job: job.id, set }); }
      // One applied skill per job: the best fit directs it; the rest stay listed as consulted.
      if (set.length && job.id !== 'mood') break;
    }
  }
  admit(d, input.hostGb);
  return { consulted, applied, directives: d };
}

/** A short spoken list of what the skills did ("blender-studio-shot (lens 85 mm, key 800 W), lighting (…)"). */
export function describeSkillDirection(direction: PosterSkillDirection): string {
  const d = direction.directives;
  const said = (skill: string): string[] => {
    const parts: string[] = [];
    const by = (v: Directed<unknown>) => v.from === skill;
    if (by(d.camera.lensMm)) parts.push(`${d.camera.lensMm.value} mm lens`);
    if (by(d.lighting.keyEnergy)) parts.push(`${d.lighting.keyEnergy.value} W key`);
    if (by(d.lighting.fillRatio)) parts.push(`fill at ${Math.round(d.lighting.fillRatio.value * 100)}% of the key`);
    if (by(d.lighting.keyKelvin)) parts.push(`${d.lighting.keyKelvin.value} K key, ${d.lighting.rimKelvin.value} K rim`);
    if (by(d.grade.look)) parts.push(d.grade.look.value);
    if (by(d.grade.glareThreshold)) parts.push('glare kept to highlights');
    if (by(d.grade.balance) && d.grade.balance.value) parts.push('colour grade');
    if (by(d.world.hdri) && d.world.hdri.value) parts.push('CC0 studio HDRI');
    if (by(d.style.titleFont)) parts.push(d.style.titleFont.value === 'serif_bold' ? 'serif type' : 'display type');
    if (by(d.render.engine) && !d.render.requested) parts.push(`${d.render.engine.value === 'CYCLES' ? 'Cycles' : 'EEVEE'} ${d.render.samples.value} samples`);
    return parts;
  };
  return direction.applied.map((a) => { const p = said(a.skill); return p.length ? `${a.skill} (${p.join(', ')})` : a.skill; }).join('; ');
}
