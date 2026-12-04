// HOLOGRAPHIC DISPLAY OUTPUT. These displays show a PROJECTION of a scene, so everything here lays out or
// styles renders made with the other modules; it does not draw a scene itself.
//
//   Pepper's ghost  — a four-sided clear pyramid sits on a flat screen; the screen shows the scene from four
//                     sides and each side's reflection floats in the pyramid. peppersGhostLayout() lays the
//                     four views out around the pyramid footprint, each rotated so its "up" points at the centre.
//   Light-field     — a Looking Glass-style display wants a QUILT: many tiny views of the scene from cameras
//                     spread across a view cone. lightFieldQuilt() tiles them in the convention those displays use.
//   Preview look    — hologramStyle() is a screen preview only: chromatic offset, glow, scanlines, on black.
//
// Content callbacks draw in a fixed coordinate box and return SVG INNER content (no <svg> wrapper):
//   peppersGhostLayout:  render(view) draws in a HOLO_VIEW_SIZE x HOLO_VIEW_SIZE box (hypercubeInner's default).
//   lightFieldQuilt:     renderAt(angle) draws in a tileWidth x tileHeight box.

import { svgNumber } from './svg-util.js';

/** Side of the square box a Pepper's-ghost view is authored in. */
export const HOLO_VIEW_SIZE = 400;

export type PyramidView = 'front' | 'back' | 'left' | 'right';

export interface PeppersGhostOptions {
  render: (view: PyramidView) => string;
  /** Side of the whole square layout in px. */
  size: number;
}

/**
 * Screen position of each view and the rotation that points its "up" at the pyramid centre
 * (SVG rotation, clockwise-positive): front at the bottom upright, back at the top turned 180°,
 * left at the left edge turned +90°, right at the right edge turned −90°.
 */
const PYRAMID_SIDES: ReadonlyArray<{ view: PyramidView; rotation: number; at: (size: number, v: number, m: number) => [number, number] }> = [
  { view: 'front', rotation: 0, at: (s, v, m) => [s / 2, s - m - v / 2] },
  { view: 'back', rotation: 180, at: (s, v, m) => [s / 2, m + v / 2] },
  { view: 'left', rotation: 90, at: (s, v, m) => [m + v / 2, s / 2] },
  { view: 'right', rotation: -90, at: (s, v, m) => [s - m - v / 2, s / 2] },
];

export function peppersGhostLayout(opts: PeppersGhostOptions): string {
  const { size } = opts;
  if (!(Number.isFinite(size) && size > 0)) throw new RangeError('projection: Pepper\'s ghost size must be a positive number');
  const v = size * 0.34, m = size * 0.02;
  const centre = size - 2 * (v + m);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${svgNumber(size)}" height="${svgNumber(size)}" viewBox="0 0 ${svgNumber(size)} ${svgNumber(size)}">`);
  out.push(`<rect class="ppg-background" x="0" y="0" width="${svgNumber(size)}" height="${svgNumber(size)}" fill="#000000"/>`);
  out.push(`<rect class="ppg-footprint" x="${svgNumber(v + m)}" y="${svgNumber(v + m)}" width="${svgNumber(centre)}" height="${svgNumber(centre)}" fill="#000000" stroke="#1c1c1c" stroke-width="1"/>`);
  for (const side of PYRAMID_SIDES) {
    const [cx, cy] = side.at(size, v, m);
    out.push(`<g class="ppg-view" data-view="${side.view}" data-rotation="${side.rotation}" transform="translate(${svgNumber(cx)} ${svgNumber(cy)}) rotate(${side.rotation})">`
      + `<svg x="${svgNumber(-v / 2)}" y="${svgNumber(-v / 2)}" width="${svgNumber(v)}" height="${svgNumber(v)}" viewBox="0 0 ${HOLO_VIEW_SIZE} ${HOLO_VIEW_SIZE}" overflow="hidden">`
      + opts.render(side.view)
      + '</svg></g>');
  }
  out.push('</svg>');
  return out.join('\n');
}

export interface LightFieldQuiltOptions {
  /** Inner SVG for the scene seen by a camera `cameraAngleRad` off centre (negative = left of centre). */
  renderAt: (cameraAngleRad: number) => string;
  /** Default 48. */
  views?: number;
  /** Default 8. */
  columns?: number;
  /** Total angle the cameras sweep, radians. Default 40°. */
  viewCone?: number;
  /** Default 420 x 560 (a Looking Glass Portrait 8 x 6 quilt is 3360 x 3360). */
  tileWidth?: number;
  tileHeight?: number;
}

/**
 * Camera angle of each view, evenly spread across the cone from −cone/2 (view 0, the leftmost camera) to
 * +cone/2 (the last view, the rightmost). A single view is dead centre.
 */
export function quiltCameraAngles(views: number, viewCone: number): number[] {
  if (views === 1) return [0];
  return Array.from({ length: views }, (_, i) => -viewCone / 2 + (viewCone * i) / (views - 1));
}

/**
 * ORDER: view 0 is the BOTTOM-LEFT tile; views run left to right along the bottom row, then continue on the
 * row above, so the last view is at the top-right. Camera angle rises with the view index, so within a row
 * the camera moves from left to right and each row up repeats the sweep a little further along.
 */
export function lightFieldQuilt(opts: LightFieldQuiltOptions): string {
  const views = opts.views ?? 48, columns = opts.columns ?? 8;
  const cone = opts.viewCone ?? (40 * Math.PI) / 180;
  const tw = opts.tileWidth ?? 420, th = opts.tileHeight ?? 560;
  if (!(Number.isInteger(views) && views >= 1)) throw new RangeError('projection: quilt views must be a positive integer');
  if (!(Number.isInteger(columns) && columns >= 1)) throw new RangeError('projection: quilt columns must be a positive integer');
  if (!(cone > 0 && cone < Math.PI)) throw new RangeError('projection: quilt viewCone must be in (0, π) radians');
  if (!(tw > 0 && th > 0)) throw new RangeError('projection: quilt tile size must be positive');
  const rows = Math.ceil(views / columns);
  const width = columns * tw, height = rows * th;
  const angles = quiltCameraAngles(views, cone);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${svgNumber(width)}" height="${svgNumber(height)}" viewBox="0 0 ${svgNumber(width)} ${svgNumber(height)}" data-views="${views}" data-columns="${columns}" data-rows="${rows}" data-view-cone="${svgNumber(cone)}">`);
  out.push(`<rect class="lf-background" x="0" y="0" width="${svgNumber(width)}" height="${svgNumber(height)}" fill="#000000"/>`);
  for (let i = 0; i < views; i++) {
    const col = i % columns, rowFromBottom = Math.floor(i / columns);
    const x = col * tw, y = (rows - 1 - rowFromBottom) * th;
    out.push(`<svg class="lf-tile" data-index="${i}" data-col="${col}" data-row="${rowFromBottom}" data-angle="${svgNumber(angles[i])}" x="${svgNumber(x)}" y="${svgNumber(y)}" width="${svgNumber(tw)}" height="${svgNumber(th)}" viewBox="0 0 ${svgNumber(tw)} ${svgNumber(th)}" overflow="hidden">`
      + opts.renderAt(angles[i]) + '</svg>');
  }
  out.push('</svg>');
  return out.join('\n');
}

export interface HologramStyleOptions {
  width?: number;
  height?: number;
  /** Prefix for the ids this wrapper defines; change it if two wrapped images share one page. Default 'holo'. */
  idPrefix?: string;
}

/**
 * On-screen preview of a "hologram look" around SVG inner content: black field, magenta and cyan copies
 * offset a few px either way, a glow on the main copy, and fine scanlines over the top. Not a display format.
 */
export function hologramStyle(svgInner: string, opts: HologramStyleOptions = {}): string {
  const w = opts.width ?? HOLO_VIEW_SIZE, h = opts.height ?? HOLO_VIEW_SIZE, p = opts.idPrefix ?? 'holo';
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(p)) throw new RangeError('projection: idPrefix must start with a letter and use only letters, digits, - and _');
  const W = svgNumber(w), H = svgNumber(h);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    '<defs>',
    `<filter id="${p}-glow" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur in="SourceGraphic" stdDeviation="2.2" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`,
    `<filter id="${p}-cyan"><feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0.9  0 0 0 0 1  0 0 0 1 0"/></filter>`,
    `<filter id="${p}-magenta"><feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 0.1  0 0 0 0 0.9  0 0 0 1 0"/></filter>`,
    `<pattern id="${p}-scan" width="4" height="4" patternUnits="userSpaceOnUse"><rect x="0" y="0" width="4" height="1.4" fill="#000000" fill-opacity="0.35"/></pattern>`,
    `<g id="${p}-src">${svgInner}</g>`,
    '</defs>',
    `<rect class="holo-background" x="0" y="0" width="${W}" height="${H}" fill="#000000"/>`,
    `<use class="holo-magenta" href="#${p}-src" transform="translate(-2.5 0)" filter="url(#${p}-magenta)" opacity="0.6" style="mix-blend-mode:screen"/>`,
    `<use class="holo-cyan" href="#${p}-src" transform="translate(2.5 0)" filter="url(#${p}-cyan)" opacity="0.6" style="mix-blend-mode:screen"/>`,
    `<use class="holo-main" href="#${p}-src" filter="url(#${p}-glow)"/>`,
    `<rect class="holo-scanlines" x="0" y="0" width="${W}" height="${H}" fill="url(#${p}-scan)" pointer-events="none"/>`,
    '</svg>',
  ].join('\n');
}
