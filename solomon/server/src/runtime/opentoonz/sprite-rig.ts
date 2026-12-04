// SPRITE RIG — the deterministic cut-out character OpenToonz animates.
//
// What this is, honestly: a PROCEDURAL pixel-art rig, not a generative model. The request's subject
// picks an archetype (knight, wizard, ninja, robot, skeleton, goblin, adventurer — else a plain
// adventurer, said so in the result), each archetype is a fixed set of hand-authored pixel parts in
// its own palette, and the action (walk / run / idle) is a keyframed cycle on those parts. OpenToonz
// does the animation itself: the parts are separate levels on a pegbar hierarchy (torso → head / arms
// / thighs → shins, front arm → weapon) and tcomposer interpolates the keyframes and composites every
// frame. Nothing here invents a subject it cannot draw; the archetype that was used is always reported.
//
// Pure and deterministic: the same request yields the same parts, keyframes and therefore the same
// scene bytes. Units: "art px" are final sprite pixels; the parts are drawn at `supersample` and the
// camera renders at cell*supersample, then the pack step folds each block back to one art pixel.

import { createRgbaImage, type RgbaImage } from './png-rgba.js';

export type SpriteArchetypeId = 'knight' | 'wizard' | 'ninja' | 'robot' | 'skeleton' | 'goblin' | 'adventurer';
export type SpriteAction = 'walk' | 'run' | 'idle';

export interface SpriteSpec {
  /** The subject as the operator said it ("knight"). */
  subject: string;
  archetype: SpriteArchetypeId;
  /** True when no archetype keyword matched and the plain adventurer stands in. */
  archetypeFallback: boolean;
  action: SpriteAction;
  frames: number;
  fps: number;
  /** Final sprite cell edge in pixels. */
  cell: number;
  /** Render supersampling factor (camera renders cell*supersample). */
  supersample: number;
  /** Filesystem-safe base name, e.g. "knight_walk". */
  slug: string;
}

export const SPRITE_LIMITS = Object.freeze({ minFrames: 4, maxFrames: 48, defaultFrames: 12, minFps: 4, maxFps: 30, defaultFps: 12, cell: 64, supersample: 4 });

const ARCHETYPE_WORDS: Array<[SpriteArchetypeId, RegExp]> = [
  ['knight', /\b(?:knight|paladin|crusader|templar|squire|armou?red\s+(?:warrior|soldier))\b/i],
  ['wizard', /\b(?:wizard|mage|sorcer(?:er|ess)|warlock|witch|necromancer|magician|druid)\b/i],
  ['ninja', /\b(?:ninja|assassin|rogue|thief|shinobi)\b/i],
  ['robot', /\b(?:robot|android|droid|mech|cyborg|automaton)\b/i],
  ['skeleton', /\b(?:skeleton|skeletal|undead|lich|bones)\b/i],
  ['goblin', /\b(?:goblin|orc|ogre|troll|zombie|kobold|imp)\b/i],
  ['adventurer', /\b(?:adventurer|hero|warrior|soldier|villager|farmer|ranger|explorer|character|player)\b/i],
];

const ACTION_WORDS: Array<[SpriteAction, RegExp]> = [
  ['run', /\b(?:run|running|runs|sprint|sprinting|dash|dashing|jog|jogging)\b/i],
  ['idle', /\b(?:idle|idling|breath(?:e|ing)|stand(?:ing)?|still|waiting)\b/i],
  ['walk', /\b(?:walk|walking|walks|stroll|strolling|march|marching|step|stepping)\b/i],
];

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

/** Parse "make me an animated pixel sprite of a knight walking, 12 frames" into a sprite spec. Pure. */
export function parseSpriteRequest(transcript: string): SpriteSpec {
  const text = String(transcript ?? '').replace(/\s+/g, ' ').trim();
  const lower = text.toLowerCase();
  const frameMatch = /\b(\d{1,3})\s*-?\s*(?:frames?|frame\s+(?:loop|cycle|animation))\b/.exec(lower);
  const fpsMatch = /\b(\d{1,2})\s*(?:fps|frames?\s+(?:per|a)\s+second)\b/.exec(lower);
  const frames = frameMatch ? clampInt(Number(frameMatch[1]), SPRITE_LIMITS.minFrames, SPRITE_LIMITS.maxFrames) : SPRITE_LIMITS.defaultFrames;
  const fps = fpsMatch ? clampInt(Number(fpsMatch[1]), SPRITE_LIMITS.minFps, SPRITE_LIMITS.maxFps) : SPRITE_LIMITS.defaultFps;
  const action = ACTION_WORDS.find(([, re]) => re.test(lower))?.[0] ?? 'walk';
  const hit = ARCHETYPE_WORDS.find(([, re]) => re.test(lower));
  const archetype = hit?.[0] ?? 'adventurer';
  // Subject: the noun phrase after "of a/an/the" (or the archetype word itself), minus action/frame words.
  const ofPhrase = /\bof\s+(?:(?:an|a|the|my|our|some)\s+)?([a-z][a-z' -]{1,60}?)(?=\s+(?:walking|running|idle|idling|standing|breathing|sprinting|marching|that|who|with|in|for|at)\b|[,.;!?]|\s+\d|$)/i.exec(text);
  const archetypeWord = hit ? (hit[1].exec(text)?.[0] ?? archetype) : '';
  const subject = (ofPhrase?.[1]?.trim() || archetypeWord || 'character')
    .replace(/\b(?:animated|pixel|art|sprite|sheet|spritesheet|walk|run|idle|cycle|loop|animation)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 60) || archetype;
  const slugBase = (archetypeWord || subject || archetype).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || archetype;
  return {
    subject,
    archetype,
    archetypeFallback: !hit || (hit[0] === 'adventurer' && !/\badventurer\b/i.test(lower)),
    action,
    frames,
    fps,
    cell: SPRITE_LIMITS.cell,
    supersample: SPRITE_LIMITS.supersample,
    slug: `${slugBase}_${action}`,
  };
}

// ── Palettes ────────────────────────────────────────────────────────────────────────────────────────

type Rgb = [number, number, number];
type Theme = Record<string, string>; // key → #rrggbb

const OUTLINE = '#1b1f27';

const THEMES: Record<SpriteArchetypeId, Theme> = {
  knight: { headBase: '#9aa4b1', headHi: '#c9d1da', headDark: '#5d6673', accent: '#c0392b', body: '#9aa4b1', bodyHi: '#c9d1da', chest: '#c0392b', collar: '#d4af37', belt: '#5a3b22', buckle: '#d4af37', hip: '#6f7a88', shoulder: '#b3bcc7', sleeve: '#6f7a88', hand: '#9aa4b1', leg: '#7f8a98', legHi: '#b3bcc7', boot: '#4a3b2c', sole: '#2d241b', w: '#dfe6ee', wHi: '#ffffff', wGrip: '#5a3b22', wGuard: '#d4af37' },
  wizard: { headBase: '#f1c27d', headHi: '#ffe0b0', headDark: '#c9935a', accent: '#5b3fa0', accentDark: '#3b2a6e', band: '#e0c341', beard: '#e8e8e8', body: '#5b3fa0', bodyHi: '#7d5fc8', chest: '#e0c341', collar: '#e0c341', belt: '#3b2a6e', buckle: '#e0c341', hip: '#4a3288', shoulder: '#6a4cb4', sleeve: '#5b3fa0', hand: '#f1c27d', leg: '#4a3288', legHi: '#5b3fa0', boot: '#3d2b1f', sole: '#21170f', w: '#8b5a2b', wHi: '#b07a40', wGrip: '#8b5a2b', wGuard: '#4fd1ff' },
  ninja: { headBase: '#2b2f3a', headHi: '#3d4352', headDark: '#171a21', accent: '#e0ac69', eye: '#111111', body: '#2b2f3a', bodyHi: '#3d4352', chest: '#c0392b', collar: '#171a21', belt: '#c0392b', buckle: '#8e2a20', hip: '#232733', shoulder: '#3d4352', sleeve: '#2b2f3a', hand: '#171a21', leg: '#2b2f3a', legHi: '#3d4352', boot: '#171a21', sole: '#0d0f13', w: '#cfd8dc', wHi: '#ffffff', wGrip: '#c0392b', wGuard: '#d4af37' },
  robot: { headBase: '#8fa3b8', headHi: '#b9c8d8', headDark: '#56687a', accent: '#29d3ff', body: '#8fa3b8', bodyHi: '#b9c8d8', chest: '#29d3ff', collar: '#56687a', belt: '#3b4652', buckle: '#29d3ff', hip: '#56687a', shoulder: '#a7b8ca', sleeve: '#56687a', hand: '#8fa3b8', leg: '#6f8296', legHi: '#a7b8ca', boot: '#3b4652', sole: '#22292f', w: '#29d3ff', wHi: '#c8f4ff', wGrip: '#3b4652', wGuard: '#56687a' },
  skeleton: { headBase: '#e9e4d4', headHi: '#ffffff', headDark: '#b8b19c', eye: '#111111', body: '#e9e4d4', bodyHi: '#ffffff', chest: '#b8b19c', collar: '#b8b19c', belt: '#6b4f2a', buckle: '#9c7a54', hip: '#d5cfbc', shoulder: '#e9e4d4', sleeve: '#e9e4d4', hand: '#e9e4d4', leg: '#e9e4d4', legHi: '#ffffff', boot: '#b8b19c', sole: '#8a8470', w: '#9c7a54', wHi: '#c4a27a', wGrip: '#5a3b22', wGuard: '#6b4f2a' },
  goblin: { headBase: '#6aa84f', headHi: '#8fcf70', headDark: '#3f6b2e', eye: '#f4d03f', body: '#7a5a3a', bodyHi: '#9c7a54', chest: '#50391f', collar: '#50391f', belt: '#3d2b1f', buckle: '#9aa4b1', hip: '#6b4f2a', shoulder: '#6aa84f', sleeve: '#6aa84f', hand: '#3f6b2e', leg: '#50391f', legHi: '#7a5a3a', boot: '#3d2b1f', sole: '#21170f', w: '#8b5a2b', wHi: '#b07a40', wGrip: '#5a3b22', wGuard: '#5a3b22' },
  adventurer: { headBase: '#f1c27d', headHi: '#ffe0b0', headDark: '#c9935a', accent: '#6b3e1f', eye: '#1b1f27', body: '#3c8d3c', bodyHi: '#58b058', chest: '#26602a', collar: '#26602a', belt: '#5a3b22', buckle: '#d4af37', hip: '#6b4f2a', shoulder: '#3c8d3c', sleeve: '#3c8d3c', hand: '#f1c27d', leg: '#6b4f2a', legHi: '#8a6a3f', boot: '#3d2b1f', sole: '#21170f', w: '#cfd8dc', wHi: '#ffffff', wGrip: '#5a3b22', wGuard: '#d4af37' },
};

function hexToRgb(hex: string): Rgb {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
}

function shade([r, g, b]: Rgb, f: number): Rgb {
  return [Math.round(r * f), Math.round(g * f), Math.round(b * f)];
}

const FAR_SHADE = 0.68;

/** Every colour a sprite of this archetype can contain (near + far shade + outline). The pack step snaps to it. */
export function spritePalette(archetype: SpriteArchetypeId): Rgb[] {
  const seen = new Map<string, Rgb>();
  const add = (rgb: Rgb) => seen.set(rgb.join(','), rgb);
  add(hexToRgb(OUTLINE));
  for (const hex of Object.values(THEMES[archetype])) { const rgb = hexToRgb(hex); add(rgb); add(shade(rgb, FAR_SHADE)); }
  return [...seen.values()];
}

// ── Parts ───────────────────────────────────────────────────────────────────────────────────────────

type Rect = [number, number, number, number, string]; // x, y, w, h, colour key
type Point = [number, number];

export type RigSlot = 'armB' | 'thighB' | 'shinB' | 'torso' | 'head' | 'thighF' | 'shinF' | 'armF' | 'weapon';

export interface RigPart {
  slot: RigSlot;
  /** Level name inside the OpenToonz scene. */
  name: string;
  width: number;
  height: number;
  /** Rotation pivot in this part's image pixels (top-left origin, y down). */
  pivot: Point;
  /** Parent slot (null = the table). */
  parent: RigSlot | null;
  /** Where this part's pivot attaches, in the PARENT image's pixels. Root: unused. */
  joint: Point;
  /** Drawn pixels (art resolution), straight RGBA. */
  image: RgbaImage;
  /** Constant rotation (degrees) when no keyframes animate it. */
  restRotation: number;
}

interface PartTemplate { width: number; height: number; pivot: Point; rects: Rect[] }

const ARM: PartTemplate = { width: 6, height: 14, pivot: [3, 2], rects: [[1, 1, 4, 3, 'shoulder'], [2, 4, 2, 6, 'sleeve'], [1, 10, 4, 2, 'hand']] };
const THIGH: PartTemplate = { width: 7, height: 10, pivot: [3.5, 1.5], rects: [[1, 1, 5, 6, 'leg'], [1, 7, 5, 2, 'legHi']] };
const SHIN: PartTemplate = { width: 9, height: 11, pivot: [3.5, 1.5], rects: [[1, 1, 5, 6, 'leg'], [1, 7, 7, 2, 'boot'], [1, 9, 7, 1, 'sole']] };
const TORSO_BASE: Rect[] = [[2, 1, 8, 12, 'body'], [3, 1, 6, 1, 'collar'], [5, 2, 2, 8, 'chest'], [8, 2, 1, 7, 'bodyHi'], [2, 10, 8, 1, 'belt'], [6, 10, 1, 1, 'buckle'], [2, 11, 8, 2, 'hip']];
const TORSO: Omit<PartTemplate, 'rects'> = { width: 12, height: 15, pivot: [6, 13] };
const HEAD: Omit<PartTemplate, 'rects'> = { width: 12, height: 14, pivot: [6, 13] };
const TORSO_JOINTS = { neck: [6, 1.5] as Point, shoulderF: [6, 3.5] as Point, shoulderB: [5, 3.5] as Point, hipF: [6, 12] as Point, hipB: [5, 12] as Point };
const ARM_HAND: Point = [3, 11];
const THIGH_KNEE: Point = [3.5, 8.5];

const HEADS: Record<SpriteArchetypeId, Rect[]> = {
  knight: [[5, 1, 2, 1, 'accent'], [4, 2, 3, 1, 'accent'], [3, 3, 4, 1, 'accent'], [2, 4, 4, 1, 'accent'], [4, 5, 5, 1, 'headBase'], [3, 6, 7, 6, 'headBase'], [4, 6, 1, 4, 'headHi'], [6, 8, 4, 1, 'headDark'], [8, 10, 1, 1, 'headDark'], [5, 12, 3, 1, 'headDark']],
  wizard: [[6, 0, 1, 1, 'accent'], [5, 1, 3, 2, 'accent'], [4, 3, 5, 2, 'accent'], [2, 5, 9, 1, 'band'], [3, 6, 7, 5, 'headBase'], [7, 7, 1, 1, 'headDark'], [3, 6, 2, 3, 'beard'], [4, 10, 6, 2, 'beard'], [6, 12, 2, 1, 'beard']],
  ninja: [[4, 5, 5, 1, 'headBase'], [3, 6, 7, 6, 'headBase'], [5, 8, 5, 1, 'accent'], [8, 8, 1, 1, 'eye'], [2, 6, 1, 2, 'headDark'], [5, 12, 3, 1, 'headDark']],
  robot: [[6, 2, 1, 3, 'headDark'], [5, 1, 3, 1, 'accent'], [3, 5, 7, 7, 'headBase'], [3, 5, 7, 1, 'headHi'], [5, 7, 5, 2, 'accent'], [5, 12, 3, 1, 'headDark']],
  skeleton: [[4, 5, 5, 1, 'headBase'], [3, 6, 7, 5, 'headBase'], [4, 6, 1, 3, 'headHi'], [7, 7, 2, 2, 'eye'], [9, 9, 1, 1, 'headDark'], [5, 11, 4, 1, 'headDark'], [5, 12, 3, 1, 'headBase']],
  goblin: [[2, 6, 2, 2, 'headBase'], [4, 5, 5, 1, 'headBase'], [3, 6, 7, 6, 'headBase'], [4, 6, 1, 3, 'headHi'], [7, 8, 2, 1, 'eye'], [9, 10, 1, 1, 'headDark'], [5, 12, 3, 1, 'headDark']],
  adventurer: [[3, 4, 7, 2, 'accent'], [3, 6, 2, 3, 'accent'], [5, 6, 5, 6, 'headBase'], [7, 8, 1, 1, 'eye'], [5, 11, 4, 1, 'headDark'], [5, 12, 3, 1, 'headDark']],
};

const TORSO_EXTRA: Partial<Record<SpriteArchetypeId, Rect[]>> = {
  skeleton: [[3, 3, 6, 1, 'chest'], [3, 5, 6, 1, 'chest'], [3, 7, 6, 1, 'chest']],
  robot: [[4, 3, 4, 3, 'headDark'], [5, 4, 2, 1, 'chest']],
};

interface WeaponTemplate extends PartTemplate { restRotation: number }
const SWORD: WeaponTemplate = { width: 18, height: 7, pivot: [2.5, 3.5], restRotation: -25, rects: [[1, 3, 3, 1, 'wGrip'], [4, 1, 1, 5, 'wGuard'], [5, 2, 11, 3, 'w'], [5, 3, 11, 1, 'wHi'], [16, 3, 1, 1, 'w']] };
const KATANA: WeaponTemplate = { width: 18, height: 5, pivot: [2.5, 2.5], restRotation: -15, rects: [[1, 2, 3, 1, 'wGrip'], [4, 1, 1, 3, 'wGuard'], [5, 2, 12, 1, 'wHi'], [5, 1, 10, 1, 'w']] };
const STAFF: WeaponTemplate = { width: 5, height: 28, pivot: [2.5, 15], restRotation: 0, rects: [[1, 1, 3, 3, 'wGuard'], [2, 4, 1, 23, 'w'], [2, 4, 1, 2, 'wHi']] };
const CLUB: WeaponTemplate = { width: 15, height: 7, pivot: [2.5, 3.5], restRotation: -30, rects: [[1, 3, 5, 1, 'wGrip'], [6, 2, 5, 3, 'w'], [10, 1, 4, 5, 'w'], [11, 2, 2, 1, 'wHi']] };
const WEAPONS: Record<SpriteArchetypeId, WeaponTemplate | null> = {
  knight: SWORD, wizard: STAFF, ninja: KATANA, robot: null, skeleton: SWORD, goblin: CLUB, adventurer: SWORD,
};

function drawPart(template: { width: number; height: number; rects: Rect[] }, theme: Theme, factor: number): RgbaImage {
  const { width, height } = template;
  const keys: Array<string | null> = new Array(width * height).fill(null);
  for (const [x, y, w, h, key] of template.rects) {
    for (let yy = y; yy < y + h; yy += 1) for (let xx = x; xx < x + w; xx += 1) {
      if (xx >= 0 && yy >= 0 && xx < width && yy < height) keys[yy * width + xx] = key;
    }
  }
  const image = createRgbaImage(width, height);
  const outline = hexToRgb(OUTLINE);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const i = y * width + x;
    const key = keys[i];
    let rgb: Rgb | null = null;
    if (key) rgb = shade(hexToRgb(theme[key] ?? theme.body), factor);
    else if ((x > 0 && keys[i - 1]) || (x < width - 1 && keys[i + 1]) || (y > 0 && keys[i - width]) || (y < height - 1 && keys[i + width])) rgb = outline;
    if (!rgb) continue;
    image.data.set([rgb[0], rgb[1], rgb[2], 255], i * 4);
  }
  return image;
}

/** Build the archetype's cut-out rig: every part, in back-to-front column order. Pure. */
export function buildSpriteRig(archetype: SpriteArchetypeId): RigPart[] {
  const theme = THEMES[archetype];
  const weapon = WEAPONS[archetype];
  const part = (slot: RigSlot, template: PartTemplate, parent: RigSlot | null, joint: Point, factor: number, restRotation = 0): RigPart => ({
    slot, name: `${archetype}_${slot}`.toLowerCase(), width: template.width, height: template.height, pivot: template.pivot,
    parent, joint, image: drawPart(template, theme, factor), restRotation,
  });
  const torso: PartTemplate = { ...TORSO, rects: [...TORSO_BASE, ...(TORSO_EXTRA[archetype] ?? [])] };
  const head: PartTemplate = { ...HEAD, rects: HEADS[archetype] };
  const parts: RigPart[] = [
    part('armB', ARM, 'torso', TORSO_JOINTS.shoulderB, FAR_SHADE),
    part('thighB', THIGH, 'torso', TORSO_JOINTS.hipB, FAR_SHADE),
    part('shinB', SHIN, 'thighB', THIGH_KNEE, FAR_SHADE),
    part('torso', torso, null, [0, 0], 1),
    part('head', head, 'torso', TORSO_JOINTS.neck, 1),
    part('thighF', THIGH, 'torso', TORSO_JOINTS.hipF, 1),
    part('shinF', SHIN, 'thighF', THIGH_KNEE, 1),
    part('armF', ARM, 'torso', TORSO_JOINTS.shoulderF, 1),
  ];
  if (weapon) parts.push(part('weapon', weapon, 'armF', ARM_HAND, 1, weapon.restRotation));
  return parts;
}

// ── Geometry: image pixels → OpenToonz stage units ─────────────────────────────────────────────────

/** A point in a part's image pixels → OpenToonz's centre-origin, y-up coordinates (still art px). */
export function toCentred(part: { width: number; height: number }, [x, y]: Point): Point {
  return [x - part.width / 2, part.height / 2 - y];
}

/** Ground line and hip height (art px from the cell centre) that put the rest-pose sole on the ground. */
export function restHipHeight(parts: RigPart[], cell: number): { groundY: number; hipY: number } {
  const bySlot = new Map(parts.map((p) => [p.slot, p]));
  const torso = bySlot.get('torso')!;
  const thigh = bySlot.get('thighF')!;
  const shin = bySlot.get('shinF')!;
  const groundY = -cell / 2 + 6;
  // Rest pose (no rotation): walk down the chain from the torso pivot to the bottom edge of the shin.
  const hipJointDy = toCentred(torso, TORSO_JOINTS.hipF)[1] - toCentred(torso, torso.pivot)[1];
  const kneeDy = toCentred(thigh, THIGH_KNEE)[1] - toCentred(thigh, thigh.pivot)[1];
  const soleDy = -shin.height / 2 - toCentred(shin, shin.pivot)[1];
  const hipY = groundY - (hipJointDy + kneeDy + soleDy);
  return { groundY, hipY };
}

// ── Motion: keyframed cycles (OpenToonz interpolates between these) ─────────────────────────────────

export interface ChannelKey { frame: number; value: number }
export interface PartMotion { rot?: ChannelKey[]; y?: ChannelKey[] }

/** Five keys on the cycle's quarter points (frame N closes the loop back to frame 0). */
function cycle(frames: number, values: [number, number, number, number, number]): ChannelKey[] {
  return values.map((value, i) => ({ frame: (frames * i) / 4, value }));
}

/** The keyframes for an action. Rotations in degrees (CCW positive, facing right); torso y in art px. */
export function actionMotion(action: SpriteAction, frames: number, hipY: number): Partial<Record<RigSlot, PartMotion>> {
  if (action === 'idle') {
    return {
      torso: { y: cycle(frames, [hipY, hipY + 0.5, hipY + 1, hipY + 0.5, hipY]) },
      head: { rot: cycle(frames, [0, 1.5, 0, -1.5, 0]) },
      armF: { rot: cycle(frames, [2, 4, 2, 0, 2]) },
      armB: { rot: cycle(frames, [-2, -4, -2, 0, -2]) },
    };
  }
  if (action === 'run') {
    return {
      torso: { y: cycle(frames, [hipY, hipY + 2, hipY, hipY + 2, hipY]), rot: cycle(frames, [-8, -6, -8, -6, -8]) },
      thighF: { rot: cycle(frames, [38, 0, -32, 10, 38]) },
      thighB: { rot: cycle(frames, [-32, 10, 38, 0, -32]) },
      shinF: { rot: cycle(frames, [-10, -20, -30, -95, -10]) },
      shinB: { rot: cycle(frames, [-30, -95, -10, -20, -30]) },
      armF: { rot: cycle(frames, [-45, 0, 45, 0, -45]) },
      armB: { rot: cycle(frames, [45, 0, -45, 0, 45]) },
    };
  }
  return {
    torso: { y: cycle(frames, [hipY, hipY + 1, hipY, hipY + 1, hipY]) },
    thighF: { rot: cycle(frames, [22, 0, -22, 0, 22]) },
    thighB: { rot: cycle(frames, [-22, 0, 22, 0, -22]) },
    shinF: { rot: cycle(frames, [-2, -5, -12, -48, -2]) },
    shinB: { rot: cycle(frames, [-12, -48, -2, -5, -12]) },
    armF: { rot: cycle(frames, [-20, 0, 20, 0, -20]) },
    armB: { rot: cycle(frames, [20, 0, -20, 0, 20]) },
  };
}
