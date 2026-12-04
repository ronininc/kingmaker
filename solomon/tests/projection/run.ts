#!/usr/bin/env tsx
// Proof: the axis-projection core — vector/axis projection, cameras (axonometric, oblique, orthographic,
// perspective), multi-view technical drawings with hidden lines and dimensions, isometric scenes,
// homography / corner-pin projection mapping, 4D (tesseract) projection and holographic display layouts.
// Hermetic: pure functions, no network, no randomness. Writes demo artifacts to a temp dir and prints their paths.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HOLO_VIEW_SIZE, ISOMETRIC_DRAWING_SCALE, ISOMETRIC_PITCH, IDENTITY4,
  applyHomography, boxMesh, cabinet, cavalier, cssMatrix3d, dimetric, dot, hologramStyle, homographyFrom4, hypercubeInner,
  hypercubeSvg, invertHomography, isoFaceColors, isoPaintersOrder, isometric, isometricSceneSvg, length, lightFieldQuilt,
  lookAt, mat3Multiply, mat4Apply, mat4Multiply, mat4Point, meshWireframeInner, multiviewSvg, orthographic, peppersGhostLayout,
  perspective, prismMesh, project4to3, projectMesh, projectMeshView, projectOntoPlane, projectPoint3, projectionMapHtml,
  quiltCameraAngles, rejection, rotate4, rotationY, scalarProjection, standardView, tesseract, trimetric, vectorProjection,
  type IsoBox, type Mesh, type Plane4, type Quad, type Vec2, type Vec3, type Vec4,
} from '../../server/src/runtime/projection/index.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const nearAll = (a: readonly number[], b: readonly number[], eps = 1e-9) => a.length === b.length && a.every((v, i) => near(v, b[i], eps));
const throws = (fn: () => unknown): string => { try { fn(); return ''; } catch (e) { return String((e as Error).message ?? e); } };
const fmt = (a: readonly number[]) => '[' + a.map((v) => Number(v.toFixed(6))).join(', ') + ']';

// ── well-formedness: starts with <svg, balanced tags, no NaN / Infinity / undefined, nothing past 3 decimals ──
function wellFormed(markup: string): string {
  if (!markup.startsWith('<svg')) return 'does not start with <svg';
  if (!markup.trimEnd().endsWith('</svg>')) return 'does not end with </svg>';
  if (/NaN|Infinity|undefined|\[object/.test(markup)) return 'contains NaN / Infinity / undefined';
  if (/\d\.\d{4,}/.test(markup)) return 'has a number with more than 3 decimals: ' + /\d+\.\d{4,}/.exec(markup)![0];
  const tag = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g;
  const stack: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = tag.exec(markup))) {
    const [, closing, name, , selfClosing] = m;
    if (closing) { if (stack.pop() !== name) return `unbalanced </${name}>`; } else if (!selfClosing) stack.push(name);
  }
  if (stack.length) return `unclosed <${stack[stack.length - 1]}>`;
  if (/[<>]/.test(markup.replace(tag, ''))) return 'stray < or > outside a tag';
  return '';
}
const svgChecks: string[] = [];
const wf = (name: string, markup: string) => {
  const problem = wellFormed(markup);
  svgChecks.push(name);
  check(`PJ-XML ${name} is well-formed SVG`, problem === '', problem);
};

// ── helpers for reading the drawing back out of the SVG ──
function viewGroup(svg: string, view: string): string {
  const start = svg.indexOf(`<g class="view" data-view="${view}"`);
  if (start < 0) return '';
  const rest = svg.slice(start + 10);
  const stops = ['<g class="view"', '<g class="dimensions"', '<g class="title-block"'].map((s) => rest.indexOf(s)).filter((i) => i >= 0);
  return svg.slice(start, start + 10 + (stops.length ? Math.min(...stops) : rest.length));
}
const edgeLines = (group: string, cls: 'visible' | 'hidden') =>
  [...group.matchAll(new RegExp(`<line class="edge ${cls}" x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"`, 'g'))].map((m) => [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]);
function viewBox(svg: string, view: string) {
  const m = new RegExp(`<g class="view" data-view="${view}" data-x="([^"]+)" data-y="([^"]+)" data-width="([^"]+)" data-height="([^"]+)"`).exec(svg);
  return m ? { x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) } : null;
}
const luminance = (hex: string) => { const n = parseInt(hex.slice(1), 16); return 0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255); };

function main() {
  const demoDir = process.env.SOLOMON_PROJECTION_DEMO_DIR ?? mkdtempSync(join(tmpdir(), 'solomon-projection-'));
  mkdirSync(demoDir, { recursive: true });
  const artifacts: string[] = [];
  const save = (file: string, body: string) => { const p = join(demoDir, file); writeFileSync(p, body); artifacts.push(p); };

  // ═══════════════ vectors ═══════════════
  const v1 = vectorProjection([3, 4, 0], [1, 0, 0]);
  check('PJ-01 vector projection of (3,4,0) onto (1,0,0) = (3,0,0), scalar 3', nearAll(v1, [3, 0, 0]) && near(scalarProjection([3, 4, 0], [1, 0, 0]), 3), fmt(v1));
  check('PJ-01 the axis need not be unit length: onto (2,0,0) still (3,0,0) and scalar 3', nearAll(vectorProjection([3, 4, 0], [2, 0, 0]), [3, 0, 0]) && near(scalarProjection([3, 4, 0], [2, 0, 0]), 3));
  check('PJ-01 rejection of (3,4,0) from (1,0,0) = (0,4,0)', nearAll(rejection([3, 4, 0], [1, 0, 0]), [0, 4, 0]));
  const diag: Vec3 = [1, 1, 0], vv: Vec3 = [1, 2, 3];
  const along = vectorProjection(vv, diag), rej = rejection(vv, diag);
  check('PJ-02 oblique axis: scalar = 3/√2, projection (1.5,1.5,0), rejection ⟂ axis, parts sum to v',
    near(scalarProjection(vv, diag), 3 / Math.SQRT2) && nearAll(along, [1.5, 1.5, 0]) && near(dot(rej, diag), 0) && nearAll([along[0] + rej[0], along[1] + rej[1], along[2] + rej[2]], vv), fmt(rej));
  const inPlane = projectOntoPlane([1, 2, 3], [0, 1, 0]);
  check('PJ-03 projection onto the plane y=0 removes the normal component: (1,2,3) → (1,0,3)', nearAll(inPlane, [1, 0, 3]) && near(dot(inPlane, [0, 1, 0]), 0), fmt(inPlane));
  const tilted = projectOntoPlane([4, 5, 6], [1, 2, 2]);
  check('PJ-03 tilted plane: result is ⟂ to the normal and |v|² = |in-plane|² + |along-normal|²',
    near(dot(tilted, [1, 2, 2]), 0) && near(dot(tilted, tilted) + scalarProjection([4, 5, 6], [1, 2, 2]) ** 2, dot([4, 5, 6], [4, 5, 6])), fmt(tilted));
  check('PJ-04 2D and 4D vectors project too', nearAll(vectorProjection([3, 4], [0, 2]), [0, 4]) && nearAll(vectorProjection([1, 2, 3, 4], [0, 0, 0, 1]), [0, 0, 0, 4]));
  for (const [name, fn] of [
    ['scalarProjection', () => scalarProjection([1, 2, 3], [0, 0, 0])],
    ['vectorProjection', () => vectorProjection([1, 2, 3], [0, 0, 0])],
    ['rejection', () => rejection([1, 2, 3], [0, 0, 0])],
    ['projectOntoPlane', () => projectOntoPlane([1, 2, 3], [0, 0, 0])],
  ] as const) {
    const msg = throws(fn);
    check(`PJ-05 ${name} with a zero-length axis/normal throws a clear error`, /zero-length/.test(msg), msg);
  }
  check('PJ-06 rotationY(90°) turns +Z toward +X (right-handed)', nearAll(mat4Point(rotationY(Math.PI / 2), [0, 0, 1]), [1, 0, 0, 1]));

  // ═══════════════ cameras ═══════════════
  const iso = isometric();
  const sx = projectPoint3(iso, [1, 0, 0]), sy = projectPoint3(iso, [0, 1, 0]), sz = projectPoint3(iso, [0, 0, 1]);
  const lx = Math.hypot(sx.x, sx.y), ly = Math.hypot(sy.x, sy.y), lz = Math.hypot(sz.x, sz.y);
  check('PJ-07 isometric: the three unit axes project to equal screen lengths (1e-9)', near(lx, ly) && near(ly, lz) && near(lx, Math.sqrt(2 / 3)), `${lx.toFixed(9)} ${ly.toFixed(9)} ${lz.toFixed(9)}`);
  const cosAngle = (a: { x: number; y: number }, b: { x: number; y: number }) => (a.x * b.x + a.y * b.y) / (Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y));
  check('PJ-07 …and they are 120° apart on screen (cos = −½ for each pair)', near(cosAngle(sx, sy), -0.5) && near(cosAngle(sy, sz), -0.5) && near(cosAngle(sx, sz), -0.5));
  check('PJ-07 Y points up, X down-right, Z down-left (y-up screen coordinates)', near(sy.x, 0) && sy.y > 0 && sx.x > 0 && sx.y < 0 && sz.x < 0 && sz.y < 0);
  check('PJ-07 pitch is arctan(1/√2) ≈ 35.264°', near((ISOMETRIC_PITCH * 180) / Math.PI, 35.26438968, 1e-7), String((ISOMETRIC_PITCH * 180) / Math.PI));
  const rows = [0, 1, 2].map((r) => iso.slice(r * 4, r * 4 + 3));
  check('PJ-08 the isometric view is a pure rotation (orthonormal rows)', near(dot(rows[0], rows[0]), 1) && near(dot(rows[1], rows[1]), 1) && near(dot(rows[2], rows[2]), 1) && near(dot(rows[0], rows[1]), 0) && near(dot(rows[1], rows[2]), 0));
  check('PJ-08 full-length isometric drawing: scaled by √(3/2) each axis is exactly 1 long', near(lx * ISOMETRIC_DRAWING_SCALE, 1));
  const di = dimetric(0.4), dX = projectPoint3(di, [1, 0, 0]), dY = projectPoint3(di, [0, 1, 0]), dZ = projectPoint3(di, [0, 0, 1]);
  check('PJ-09 dimetric: X and Z foreshorten equally, Y differs', near(Math.hypot(dX.x, dX.y), Math.hypot(dZ.x, dZ.y)) && !near(Math.hypot(dX.x, dX.y), Math.hypot(dY.x, dY.y), 1e-3));
  const tri = trimetric(0.5, 0.3), tX = projectPoint3(tri, [1, 0, 0]), tY = projectPoint3(tri, [0, 1, 0]), tZ = projectPoint3(tri, [0, 0, 1]);
  const tl = [tX, tY, tZ].map((p) => Math.hypot(p.x, p.y));
  check('PJ-09 trimetric: three different axis lengths', !near(tl[0], tl[1], 1e-3) && !near(tl[1], tl[2], 1e-3) && !near(tl[0], tl[2], 1e-3), fmt(tl));
  check('PJ-09 trimetric(0, 0) is the front view (identity)', nearAll(trimetric(0, 0), IDENTITY4));
  const cav = cavalier(), cab = cabinet();
  const cavBack = projectPoint3(cav, [0, 0, -1]), cabBack = projectPoint3(cab, [0, 0, -1]);
  check('PJ-10 cavalier: receding axis length 1 at 45°', near(Math.hypot(cavBack.x, cavBack.y), 1) && near(Math.atan2(cavBack.y, cavBack.x), Math.PI / 4), fmt([cavBack.x, cavBack.y]));
  check('PJ-10 cabinet: receding axis length 0.5', near(Math.hypot(cabBack.x, cabBack.y), 0.5), fmt([cabBack.x, cabBack.y]));
  const cab30 = projectPoint3(cabinet((30 * Math.PI) / 180), [0, 0, -2]);
  check('PJ-10 cabinet at 30°: 2 units of depth recede 1.0 at 30°', near(Math.hypot(cab30.x, cab30.y), 1) && near(Math.atan2(cab30.y, cab30.x), Math.PI / 6));
  check('PJ-10 oblique keeps the front plane true: X and Y unit vectors project to length 1 at 0° and 90°',
    nearAll([projectPoint3(cav, [1, 0, 0]).x, projectPoint3(cav, [1, 0, 0]).y, projectPoint3(cav, [0, 1, 0]).x, projectPoint3(cav, [0, 1, 0]).y], [1, 0, 0, 1]));

  const ortho = orthographic(-4, 4, -3, 3, 1, 21);
  const nearC = mat4Point(ortho, [-4, -3, -1]), farC = mat4Point(ortho, [4, 3, -21]);
  check('PJ-11 orthographic: near corner → NDC (−1,−1,−1), far corner → (+1,+1,+1)', nearAll(nearC, [-1, -1, -1, 1]) && nearAll(farC, [1, 1, 1, 1]), `${fmt(nearC)} ${fmt(farC)}`);
  const fov = Math.PI / 2, persp = perspective(fov, 2, 1, 10);
  const pNear = projectPoint3(persp, [-2, -1, -1]), pFar = projectPoint3(persp, [20, 10, -10]);
  check('PJ-12 perspective: near-plane corner → NDC (−1,−1,−1), far-plane corner → (+1,+1,+1)',
    nearAll([pNear.x, pNear.y, pNear.depth], [-1, -1, -1]) && nearAll([pFar.x, pFar.y, pFar.depth], [1, 1, 1]), `${fmt([pNear.x, pNear.y, pNear.depth])} ${fmt([pFar.x, pFar.y, pFar.depth])}`);
  const known = projectPoint3(perspective(Math.PI / 2, 1, 1, 10), [1, 1, -2]);
  check('PJ-12 perspective divide: (1,1,−2) with fov 90°, aspect 1, near 1, far 10 → (0.5, 0.5, 1/9)', nearAll([known.x, known.y, known.depth], [0.5, 0.5, 1 / 9]), fmt([known.x, known.y, known.depth]));
  const double = projectPoint3(perspective(Math.PI / 2, 1, 1, 10), [1, 1, -4]);
  check('PJ-12 twice as far → half the size on screen', near(double.x, known.x / 2) && near(double.y, known.y / 2));
  check('PJ-12 a point behind the camera throws instead of mirroring', /behind/.test(throws(() => projectPoint3(perspective(Math.PI / 2, 1, 1, 10), [0, 0, 1]))));
  check('PJ-12 bad perspective parameters throw', /near/.test(throws(() => perspective(1, 1, 0, 10))) && /fov/.test(throws(() => perspective(0, 1, 1, 10))));
  const la = lookAt([0, 0, 5], [0, 0, 0]);
  check('PJ-13 lookAt: the eye maps to the origin and the target to (0,0,−5)', nearAll(mat4Point(la, [0, 0, 5]), [0, 0, 0, 1]) && nearAll(mat4Point(la, [0, 0, 0]), [0, 0, -5, 1]));
  check('PJ-13 lookAt with up parallel to the view direction throws', /parallel/.test(throws(() => lookAt([0, 5, 0], [0, 0, 0], [0, 1, 0]))));
  check('PJ-13 top view: the part\'s back (−Z) is at the top of the page; right view: its front (+Z) is on the left',
    near(projectPoint3(standardView('top'), [0, 0, -1]).y, 1) && near(projectPoint3(standardView('right'), [0, 0, 1]).x, -1));
  check('PJ-13 front view is the identity rotation', nearAll(standardView('front'), IDENTITY4));
  check('PJ-13 mat4Multiply is associative with identity', nearAll(mat4Multiply(IDENTITY4, iso), iso) && nearAll(mat4Apply(iso, [1, 0, 0, 0]).slice(0, 2), [sx.x, sx.y]));

  // ═══════════════ homography / projection mapping ═══════════════
  const src: Quad = [[0, 0], [1920, 0], [1920, 1080], [0, 1080]];
  const dst: Quad = [[212.5, 140], [1710, 98.25], [1822.75, 990.5], [160, 1043.125]];
  const H = homographyFrom4(src, dst);
  const cornerErr = Math.max(...src.map((p, i) => { const q = applyHomography(H, p); return Math.hypot(q[0] - dst[i][0], q[1] - dst[i][1]); }));
  check('PJ-14 homography maps all 4 source corners onto the destination within 1e-9', cornerErr < 1e-9, `worst corner error ${cornerErr.toExponential(2)}`);
  const Hinv = invertHomography(H);
  const prod = mat3Multiply(H, Hinv);
  const identErr = Math.max(...prod.map((v, i) => Math.abs(v - (i % 4 === 0 ? 1 : 0))));
  check('PJ-14 H · H⁻¹ ≈ identity (1e-9)', identErr < 1e-9, `worst entry error ${identErr.toExponential(2)}`);
  const sample: Vec2[] = [[960, 540], [100, 100], [1800, 1000], [0, 540], [1920, 0]];
  const back = Math.max(...sample.map((p) => { const q = applyHomography(Hinv, applyHomography(H, p)); return Math.hypot(q[0] - p[0], q[1] - p[1]); }));
  check('PJ-14 mapping a point out and back returns it (1e-9)', back < 1e-9, back.toExponential(2));
  const inside = (q: Quad, p: Vec2) => {
    const s = q.map((a, i) => { const b = q[(i + 1) % 4]; return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]); });
    return s.every((v) => v > 0) || s.every((v) => v < 0);
  };
  const centre = applyHomography(H, [960, 540]), quarter = applyHomography(H, [480, 270]), nearEdge = applyHomography(H, [1900, 1060]);
  check('PJ-15 points inside the source map inside the destination quad', inside(dst, centre) && inside(dst, quarter) && inside(dst, nearEdge), fmt([...centre, ...quarter, ...nearEdge]));
  check('PJ-15 a point outside the source maps outside the destination', !inside(dst, applyHomography(H, [2400, 540])));
  check('PJ-15 straight lines stay straight (midpoint of a source edge lies on the mapped edge)', (() => {
    const m = applyHomography(H, [960, 0]), a = dst[0], b = dst[1];
    return Math.abs((b[0] - a[0]) * (m[1] - a[1]) - (b[1] - a[1]) * (m[0] - a[0])) < 1e-6;
  })());
  const idH = homographyFrom4([[0, 0], [10, 0], [10, 5], [0, 5]], [[0, 0], [10, 0], [10, 5], [0, 5]]);
  check('PJ-16 identical quads → identity homography', nearAll(idH, [1, 0, 0, 0, 1, 0, 0, 0, 1], 1e-12), fmt(idH));
  const shiftH = homographyFrom4([[0, 0], [10, 0], [10, 5], [0, 5]], [[3, 4], [13, 4], [13, 9], [3, 9]]);
  check('PJ-16 a pure shift → translation (3,4)', nearAll(shiftH, [1, 0, 3, 0, 1, 4, 0, 0, 1], 1e-10), fmt(shiftH));
  const colSrc = throws(() => homographyFrom4([[0, 0], [1, 0], [2, 0], [3, 0]], dst));
  const colDst = throws(() => homographyFrom4(src, [[0, 0], [1, 1], [2, 2], [3, 3]]));
  const triangle = throws(() => homographyFrom4(src, [[0, 0], [10, 0], [20, 0], [5, 5]]));
  const same = throws(() => homographyFrom4([[1, 1], [1, 1], [1, 1], [1, 1]], dst));
  check('PJ-17 collinear / degenerate input throws (source, destination, three-on-a-line, coincident)', /collinear|degenerate/.test(colSrc) && /collinear|degenerate/.test(colDst) && /collinear|degenerate/.test(triangle) && /no area/.test(same), [colSrc, colDst, triangle, same].join(' | '));
  const css = cssMatrix3d(H);
  const cssNums = (/^matrix3d\((.*)\)$/.exec(css)?.[1] ?? '').split(',').map((s) => Number(s.trim()));
  check('PJ-18 cssMatrix3d has 16 finite numbers', cssNums.length === 16 && cssNums.every(Number.isFinite), css);
  const applyCss = (m: number[], p: Vec2): Vec2 => {
    // column-major: element (row r, col c) is m[c * 4 + r]
    const x = m[0] * p[0] + m[4] * p[1] + m[12], y = m[1] * p[0] + m[5] * p[1] + m[13], w = m[3] * p[0] + m[7] * p[1] + m[15];
    return [x / w, y / w];
  };
  const cssErr = Math.max(...src.map((p, i) => { const q = applyCss(cssNums, p); return Math.hypot(q[0] - dst[i][0], q[1] - dst[i][1]); }));
  check('PJ-18 the matrix3d, read column-major with the perspective divide, pins the element corners to the quad (1e-6)', cssErr < 1e-6, cssErr.toExponential(2));
  check('PJ-18 the z row/column is identity so the element stays flat', cssNums[10] === 1 && cssNums[2] === 0 && cssNums[6] === 0 && cssNums[8] === 0 && cssNums[9] === 0 && cssNums[11] === 0 && cssNums[14] === 0);

  const wall: Quad = [[210, 120], [1010, 60], [1080, 640], [170, 700]];
  const mapHtml = projectionMapHtml({ surfaceQuad: wall, contentWidth: 1280, contentHeight: 720, contentHtml: '<div class="pattern">PROJECTION TEST</div>', title: 'Wall <A>' });
  const mapNums = (/transform: matrix3d\(([^)]*)\)/.exec(mapHtml)?.[1] ?? '').split(',').map((s) => Number(s.trim()));
  const mapCorners: Quad = [[0, 0], [1280, 0], [1280, 720], [0, 720]];
  const mapErr = Math.max(...mapCorners.map((p, i) => { const q = applyCss(mapNums, p); return Math.hypot(q[0] - wall[i][0], q[1] - wall[i][1]); }));
  check('PJ-19 projectionMapHtml is a self-contained page whose element lands on the wall quad (1e-6)', /^<!doctype html>/.test(mapHtml) && mapHtml.includes('PROJECTION TEST') && mapNums.length === 16 && mapErr < 1e-6, `corner error ${mapErr.toExponential(2)}`);
  check('PJ-19 black page, transform-origin 0 0, title escaped, deterministic', /background: #000/.test(mapHtml) && /transform-origin: 0 0/.test(mapHtml) && mapHtml.includes('<title>Wall &lt;A&gt;</title>')
    && mapHtml === projectionMapHtml({ surfaceQuad: wall, contentWidth: 1280, contentHeight: 720, contentHtml: '<div class="pattern">PROJECTION TEST</div>', title: 'Wall <A>' }));
  check('PJ-19 projectionMapHtml rejects a degenerate quad and a zero-size element', /collinear|degenerate/.test(throws(() => projectionMapHtml({ surfaceQuad: [[0, 0], [1, 1], [2, 2], [3, 3]], contentWidth: 10, contentHeight: 10, contentHtml: '' }))) && /positive/.test(throws(() => projectionMapHtml({ surfaceQuad: wall, contentWidth: 0, contentHeight: 10, contentHtml: '' }))));

  // ═══════════════ 4D ═══════════════
  const tess = tesseract();
  const degree = new Array<number>(16).fill(0);
  for (const [a, b] of tess.edges) { degree[a]++; degree[b]++; }
  const edgeLen = (rotated: Vec4[]) => tess.edges.map(([a, b]) => length(rotated[a].map((v, i) => v - rotated[b][i])));
  check('PJ-20 tesseract: 16 vertices (every coordinate ±1), 32 edges, every vertex degree 4',
    tess.vertices.length === 16 && tess.vertices.every((v) => v.every((c) => c === 1 || c === -1)) && tess.edges.length === 32 && degree.every((d) => d === 4), `${tess.vertices.length}v ${tess.edges.length}e`);
  check('PJ-20 all 16 vertices are distinct and every edge has length 2 and differs in one coordinate',
    new Set(tess.vertices.map((v) => v.join(','))).size === 16 && edgeLen(tess.vertices as Vec4[]).every((l) => l === 2));
  const planes: Plane4[] = ['xy', 'xz', 'xw', 'yz', 'yw', 'zw'];
  let worst = 0;
  for (const p of planes) for (const a of [0.3, 1.1, 2.9]) {
    const R = rotate4(p, a);
    worst = Math.max(worst, ...edgeLen(tess.vertices.map((v) => mat4Apply(R, v))).map((l) => Math.abs(l - 2)));
  }
  let composed: number[] = [...IDENTITY4];
  planes.forEach((p, i) => { composed = mat4Multiply(rotate4(p, 0.37 + i * 0.21), composed); });
  worst = Math.max(worst, ...edgeLen(tess.vertices.map((v) => mat4Apply(composed, v))).map((l) => Math.abs(l - 2)));
  check('PJ-21 rotate4 preserves every edge length (all six planes, several angles, and a composition) within 1e-9', worst < 1e-9, worst.toExponential(2));
  const zw = tess.vertices.map((v) => mat4Apply(rotate4('zw', 0.8), v));
  check('PJ-22 a zw rotation leaves every vertex\'s x and y unchanged (1e-12) but moves z/w', tess.vertices.every((v, i) => near(v[0], zw[i][0], 1e-12) && near(v[1], zw[i][1], 1e-12)) && tess.vertices.some((v, i) => !near(v[2], zw[i][2], 1e-3)));
  check('PJ-22 rotate4(xy, 90°) sends +x to +y', nearAll(mat4Apply(rotate4('xy', Math.PI / 2), [1, 0, 0, 0]), [0, 1, 0, 0]));
  check('PJ-22 unknown plane throws', /unknown rotation plane/.test(throws(() => rotate4('ab' as Plane4, 1))));
  const farW = project4to3([1, 1, 1, 1], { mode: 'perspective', wDistance: 3 }), nearW = project4to3([1, 1, 1, -1], { mode: 'perspective', wDistance: 3 });
  check('PJ-23 perspective 4→3 shrinks points with larger w: w=+1 → ×0.75, w=−1 → ×1.5', length(farW) < length(nearW) && nearAll(farW, [0.75, 0.75, 0.75]) && nearAll(nearW, [1.5, 1.5, 1.5]), `${length(farW).toFixed(4)} < ${length(nearW).toFixed(4)}`);
  check('PJ-23 w=0 is unscaled; orthographic simply drops w', nearAll(project4to3([1, 2, 3, 0], { mode: 'perspective', wDistance: 3 }), [1, 2, 3]) && nearAll(project4to3([1, 2, 3, 9], { mode: 'orthographic' }), [1, 2, 3]));
  check('PJ-23 a point at or behind the 4D eye throws', /4D eye/.test(throws(() => project4to3([1, 1, 1, -3], { mode: 'perspective', wDistance: 3 }))));

  const rotations = [{ plane: 'xw' as const, angle: 0.6 }, { plane: 'zw' as const, angle: 0.4 }, { plane: 'xy' as const, angle: 0.25 }];
  const hyperIso = hypercubeSvg({ rotations });
  wf('hypercube (isometric, depth cue)', hyperIso);
  const opacities = new Set([...hyperIso.matchAll(/stroke-opacity="([^"]+)"/g)].map((m) => m[1])), widths = new Set([...hyperIso.matchAll(/stroke-width="([^"]+)"/g)].map((m) => m[1]));
  check('PJ-24 hypercubeSvg: 32 edges, stroke opacity AND width vary with w-depth', (hyperIso.match(/<line /g) ?? []).length === 32 && opacities.size > 4 && widths.size > 4, `${opacities.size} opacities, ${widths.size} widths`);
  const flat = hypercubeSvg({ rotations, depthCue: false });
  wf('hypercube (no depth cue)', flat);
  check('PJ-24 depthCue:false gives uniform strokes', !/stroke-opacity/.test(flat) && new Set([...flat.matchAll(/<line [^>]*stroke-width="([^"]+)"/g)].map((m) => m[1])).size === 1);
  const hyperPersp = hypercubeSvg({ rotations, camera: 'perspective' });
  wf('hypercube (perspective camera)', hyperPersp);
  check('PJ-24 isometric and perspective cameras draw different pictures; both are deterministic', hyperPersp !== hyperIso && hyperPersp === hypercubeSvg({ rotations, camera: 'perspective' }) && hyperIso === hypercubeSvg({ rotations }));
  const coords = [...hyperPersp.matchAll(/ [xy][12]="([^"]+)"/g)].map((m) => Number(m[1]));
  check('PJ-24 every drawn point stays inside the 400x400 canvas (fit does not depend on the frame)', coords.every((c) => c >= 0 && c <= 400), `${Math.min(...coords)}..${Math.max(...coords)}`);
  check('PJ-24 wDistance ≤ 2 would put a vertex at the 4D eye, so it throws', /exceed 2/.test(throws(() => hypercubeSvg({ rotations, wDistance: 2 }))));

  // ═══════════════ technical drawing ═══════════════
  const box = boxMesh(60, 40, 30);
  const faceOutward = box.faces.every((f) => {
    const [a, b, c] = f.map((i) => box.vertices[i]);
    const n = [(b[1] - a[1]) * (c[2] - b[2]) - (b[2] - a[2]) * (c[1] - b[1]), (b[2] - a[2]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[2] - b[2]), (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])];
    const centroid = f.reduce((s, i) => s.map((v, k) => v + box.vertices[i][k] / f.length), [0, 0, 0]);
    return dot(n, [centroid[0] - 30, centroid[1] - 20, centroid[2] - 15]) > 0;
  });
  check('PJ-30 boxMesh(60,40,30): 8 vertices, 6 faces, every face wound counter-clockwise from outside', box.vertices.length === 8 && box.faces.length === 6 && faceOutward);
  check('PJ-30 builders reject nonsense', /positive/.test(throws(() => boxMesh(0, 1, 1))) && /at least 3/.test(throws(() => prismMesh([[0, 0], [1, 0]], 1))) && /zero area/.test(throws(() => prismMesh([[0, 0], [1, 1], [2, 2]], 1))));

  const front = projectMeshView(box, 'front');
  check('PJ-31 box front view is a 60 x 40 rectangle: 4 visible edges, 0 hidden',
    near(front.max[0] - front.min[0], 60) && near(front.max[1] - front.min[1], 40) && front.visible.length === 4 && front.hidden.length === 0, `${front.visible.length} visible, ${front.hidden.length} hidden`);
  const rectEdges = front.visible.map((s) => `${Math.min(s.a[0], s.b[0])},${Math.min(s.a[1], s.b[1])},${Math.max(s.a[0], s.b[0])},${Math.max(s.a[1], s.b[1])}`).sort();
  check('PJ-31 the four solid lines are exactly the four sides of that rectangle', JSON.stringify(rectEdges) === JSON.stringify(['0,0,0,40', '0,0,60,0', '0,40,60,40', '60,0,60,40']), rectEdges.join(' '));
  for (const [view, w, h] of [['top', 60, 30], ['right', 30, 40]] as const) {
    const e = projectMeshView(box, view);
    check(`PJ-31 box ${view} view is ${w} x ${h} with 4 visible and no duplicate dashed edges`, near(e.max[0] - e.min[0], w) && near(e.max[1] - e.min[1], h) && e.visible.length === 4 && e.hidden.length === 0, `${e.visible.length}v ${e.hidden.length}h`);
  }
  const isoBox = projectMeshView(box, 'iso');
  check('PJ-31 box isometric: 9 visible edges (3 faces), 3 hidden — the back corner\'s three edges',
    isoBox.visible.length === 9 && isoBox.hidden.length === 3, `${isoBox.visible.length}v ${isoBox.hidden.length}h`);

  const third = multiviewSvg(box, { angle: 'third', title: 'Block 60x40x30' });
  wf('multiview box third-angle', third);
  const frontGroup = viewGroup(third, 'front');
  const solid = edgeLines(frontGroup, 'visible'), dashed = edgeLines(frontGroup, 'hidden');
  const xs = solid.flatMap((l) => [l[0], l[2]]), ys = solid.flatMap((l) => [l[1], l[3]]);
  check('PJ-32 SVG front view of the box: exactly 4 solid lines, no dashed lines (back edges not duplicated)', solid.length === 4 && dashed.length === 0, `${solid.length} solid, ${dashed.length} dashed`);
  check('PJ-32 …and those lines span a rectangle of w x h × scale (auto scale 3 px/unit → 180 x 120)',
    near(Math.max(...xs) - Math.min(...xs), 180, 1e-6) && near(Math.max(...ys) - Math.min(...ys), 120, 1e-6), `${Math.max(...xs) - Math.min(...xs)} x ${Math.max(...ys) - Math.min(...ys)}`);
  const scaled = multiviewSvg(box, { angle: 'third', scale: 2 });
  wf('multiview box, explicit scale', scaled);
  const sg = edgeLines(viewGroup(scaled, 'front'), 'visible');
  check('PJ-32 an explicit scale is honoured (2 px/unit → 120 x 80)', near(Math.max(...sg.flatMap((l) => [l[0], l[2]])) - Math.min(...sg.flatMap((l) => [l[0], l[2]])), 120, 1e-6));
  check('PJ-33 deterministic: two calls give byte-identical SVG', third === multiviewSvg(box, { angle: 'third', title: 'Block 60x40x30' }));

  const dimLabels = [...third.matchAll(/<text class="dim-label"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  check('PJ-34 dimension labels carry the true overall sizes in the mesh units: 60 / 40 / 30 mm', dimLabels.length === 3 && dimLabels.includes('60 mm') && dimLabels.includes('40 mm') && dimLabels.includes('30 mm'), dimLabels.join(', '));
  check('PJ-34 each dimension has two extension lines, a dimension line and two arrowheads',
    (third.match(/class="dim-ext"/g) ?? []).length === 6 && (third.match(/class="dim-line"/g) ?? []).length === 3 && (third.match(/class="dim-arrow"/g) ?? []).length === 6);
  const fractional = multiviewSvg(boxMesh(12.5, 7.25, 3.125), { angle: 'third', units: 'in' });
  wf('multiview fractional box, inches', fractional);
  const fracLabels = [...fractional.matchAll(/<text class="dim-label"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  check('PJ-34 fractional sizes and a custom unit: 12.5 in / 7.25 in / 3.125 in', fracLabels.includes('12.5 in') && fracLabels.includes('7.25 in') && fracLabels.includes('3.125 in'), fracLabels.join(', '));
  check('PJ-34 dimensions:false draws none', !/class="dim"/.test(multiviewSvg(box, { angle: 'third', dimensions: false })));
  check('PJ-34 title block states the projection and the title', /Block 60x40x30/.test(third) && /THIRD-ANGLE PROJECTION/.test(third) && /FIRST-ANGLE PROJECTION/.test(multiviewSvg(box, { angle: 'first' })));
  check('PJ-34 a title with markup characters is escaped', multiviewSvg(box, { angle: 'third', title: 'A&B <rev 2>' }).includes('A&amp;B &lt;rev 2&gt;'));

  const four: Array<'front' | 'top' | 'right' | 'iso'> = ['front', 'top', 'right', 'iso'];
  const t4 = multiviewSvg(box, { angle: 'third', views: four }), f4 = multiviewSvg(box, { angle: 'first', views: four });
  wf('multiview box third-angle + iso', t4);
  wf('multiview box first-angle + iso', f4);
  const T = Object.fromEntries(four.map((v) => [v, viewBox(t4, v)!])), F = Object.fromEntries(four.map((v) => [v, viewBox(f4, v)!]));
  check('PJ-35 third angle: top ABOVE front (same x), right to the RIGHT of front (same y)',
    T.top.y + T.top.h < T.front.y && near(T.top.x, T.front.x) && T.right.x > T.front.x + T.front.w && near(T.right.y, T.front.y), JSON.stringify([T.top, T.front, T.right]));
  check('PJ-35 first angle: top BELOW front (same x), right to the LEFT of front (same y)',
    F.top.y > F.front.y + F.front.h && near(F.top.x, F.front.x) && F.right.x + F.right.w < F.front.x && near(F.right.y, F.front.y), JSON.stringify([F.top, F.front, F.right]));
  check('PJ-35 swapping the standard is a mirror: third.top is above where first.top is below, third.right right where first.right left', T.top.y < T.front.y && F.top.y > F.front.y && T.right.x > T.front.x && F.right.x < F.front.x);
  const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const noOverlap = (V: Record<string, { x: number; y: number; w: number; h: number }>) => four.every((a, i) => four.slice(i + 1).every((b) => !overlap(V[a], V[b])));
  check('PJ-35 no two views overlap, in either layout, with the isometric view in the free quadrant', noOverlap(T) && noOverlap(F) && T.iso.x > T.front.x && T.iso.y < T.front.y && F.iso.x < F.front.x && F.iso.y > F.front.y);
  check('PJ-35 the isometric view carries no dashed lines', edgeLines(viewGroup(t4, 'iso'), 'hidden').length === 0 && edgeLines(viewGroup(t4, 'iso'), 'visible').length === 9);
  check('PJ-35 a views list without iso draws only those views', !/data-view="iso"/.test(third) && /data-view="top"/.test(third) && !/data-view="front"/.test(multiviewSvg(box, { angle: 'third', views: ['top'] })));

  // Convex hexagonal prism — the shape the rule is exact for. Hexagon turned 15° so no hidden edge sits on a visible one.
  const hexagon: Vec2[] = Array.from({ length: 6 }, (_, k): Vec2 => [20 * Math.cos(((15 + 60 * k) * Math.PI) / 180), 20 * Math.sin(((15 + 60 * k) * Math.PI) / 180)]);
  const hex = prismMesh(hexagon, 30);
  const hexFront = projectMeshView(hex, 'front');
  check('PJ-36 hex prism, end-on view: the 6 sides of the outline are solid, the back cap coincides and is not repeated', hexFront.visible.length === 6 && hexFront.hidden.length === 0, `${hexFront.visible.length}v ${hexFront.hidden.length}h`);
  const hexRight = projectMeshView(hex, 'right');
  const hiddenY = hexRight.hidden.map((s) => s.a[1]).sort((a, b) => a - b);
  check('PJ-36 hex prism, side view: exactly 2 dashed edges — the far-side corner edges, 30 long, at y = −5.176 and +14.142',
    hexRight.hidden.length === 2 && hexRight.hidden.every((s) => near(Math.abs(s.a[0] - s.b[0]), 30, 1e-9) && near(s.a[1], s.b[1])) && near(hiddenY[0], -20 * Math.sin((15 * Math.PI) / 180), 1e-9) && near(hiddenY[1], 20 * Math.sin((45 * Math.PI) / 180), 1e-9), fmt(hiddenY));
  check('PJ-36 …the visible edges there are the 4 near-side corner edges plus the two end-cap lines (6), none duplicated', hexRight.visible.length === 6, String(hexRight.visible.length));
  check('PJ-36 …and no dashed line lies on top of a solid one (cap edges hiding behind the silhouette are clipped away)',
    hexRight.hidden.every((h) => !hexRight.visible.some((v) => near(Math.abs(h.a[0] - h.b[0]), 0, 1e-9) && near(h.a[0], v.a[0], 1e-9) && near(v.a[0], v.b[0], 1e-9))));
  check('PJ-36 hex prism, top view also shows 2 dashed far-side edges', projectMeshView(hex, 'top').hidden.length === 2);
  const hexSvg = multiviewSvg(hex, { angle: 'third', title: 'Hex prism', views: four });
  wf('multiview hex prism', hexSvg);
  check('PJ-36 the dashed edges reach the SVG as stroke-dasharray lines', edgeLines(viewGroup(hexSvg, 'right'), 'hidden').length === 2 && /stroke-dasharray="6 4"/.test(viewGroup(hexSvg, 'right')));

  // The documented limit: an edge that borders a front-facing face is drawn solid even if another part stands in front of it.
  const uShape = prismMesh([[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3]], 2);
  const uRight = projectMeshView(uShape, 'right');
  const atY1 = uRight.visible.filter((s) => near(s.a[1], 1) && near(s.b[1], 1) && near(Math.abs(s.a[0] - s.b[0]), 2));
  check('PJ-37 LIMIT non-convex U-section: the notch\'s inner edge at y=1 is really hidden behind the right arm, yet the rule draws it SOLID — the hidden-line rule is exact only for convex solids',
    atY1.length === 1 && uRight.hidden.every((s) => !(near(s.a[1], 1) && near(s.b[1], 1))), `${atY1.length} solid segment(s) at y=1`);
  check('PJ-37 the same U-section end-on is still right (its outline is not affected by the limit)', projectMeshView(uShape, 'front').visible.length === 8);

  const mesh2: Mesh = { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], faces: [[0, 1, 5]] };
  check('PJ-38 a face pointing at a vertex that does not exist throws', /does not exist/.test(throws(() => multiviewSvg(mesh2, { angle: 'third' }))));
  check('PJ-38 an unknown angle standard throws', /'third' or 'first'/.test(throws(() => multiviewSvg(box, { angle: 'second' as 'third' }))));
  const triBox: Mesh = { vertices: box.vertices, faces: box.faces.flatMap((f) => [[f[0], f[1], f[2]], [f[0], f[2], f[3]]]) };
  const triFront = projectMesh(triBox, standardView('front'));
  check('PJ-38 a box built from triangles draws the same 4 edges (coplanar seams are not edges)', triFront.visible.length === 4 && triFront.hidden.length === 0, `${triFront.visible.length}v`);

  // ═══════════════ isometric scenes ═══════════════
  const trio: IsoBox[] = [{ x: 0, y: 0, z: 0, w: 1, h: 1, d: 1 }, { x: 2, y: 0, z: 2, w: 1, h: 1, d: 1 }, { x: 0, y: 1, z: 0, w: 1, h: 1, d: 1 }];
  check('PJ-40 painter\'s order is back-to-front by x+z then y: A(0,0,0), C stacked on A, B(2,0,2) nearest → [A, C, B]', JSON.stringify(isoPaintersOrder(trio)) === JSON.stringify([0, 2, 1]), JSON.stringify(isoPaintersOrder(trio)));
  const row: IsoBox[] = [4, 3, 2, 1, 0].map((i) => ({ x: i * 2, y: 0, z: 0, w: 1, h: 1, d: 1 }));
  check('PJ-40 boxes handed over front-to-back come out back-to-front (smaller x first)', JSON.stringify(isoPaintersOrder(row)) === JSON.stringify([4, 3, 2, 1, 0]));
  const tie: IsoBox[] = [{ x: 0, y: 0, z: 1, w: 1, h: 1, d: 1 }, { x: 1, y: 0, z: 0, w: 1, h: 1, d: 1 }, { x: 0, y: 0, z: 1, w: 1, h: 1, d: 1 }];
  check('PJ-41 ties are deterministic (equal key → input order)', JSON.stringify(isoPaintersOrder(tie)) === JSON.stringify(isoPaintersOrder(tie)) && isoPaintersOrder(tie).filter((i) => i !== 1).join() === '0,2');

  const rugAndDesk: IsoBox[] = [{ x: 1, y: 0, z: 1, w: 1, h: 1, d: 1 }, { x: 0, y: 0, z: 0, w: 4, h: 0.04, d: 4 }];
  check('PJ-41 boxes whose volumes overlap (a desk standing in its rug) fall back to the key: rug (x+z=0) first, desk after — whatever order they were listed in',
    JSON.stringify(isoPaintersOrder(rugAndDesk)) === JSON.stringify([1, 0]) && JSON.stringify(isoPaintersOrder([...rugAndDesk].reverse())) === JSON.stringify([0, 1]), JSON.stringify(isoPaintersOrder(rugAndDesk)));
  const diagonal: IsoBox[] = [{ x: 0, y: 0, z: 2, w: 1, h: 1, d: 1 }, { x: 2, y: 0, z: 0, w: 1, h: 1, d: 1 }];
  check('PJ-41 diagonal neighbours (each behind the other along a different axis) never cover each other and fall to the key, deterministically', JSON.stringify(isoPaintersOrder(diagonal)) === JSON.stringify([0, 1]));
  const office = officeScene();
  const behind = (a: IsoBox, b: IsoBox) => a.x + a.w <= b.x + 1e-9 || a.z + a.d <= b.z + 1e-9 || a.y + a.h <= b.y + 1e-9;
  const order = isoPaintersOrder(office), pos = new Map(order.map((idx, p) => [idx, p]));
  let violations = 0, pairs = 0;
  for (let i = 0; i < office.length; i++) for (let j = 0; j < office.length; j++) {
    if (i !== j && behind(office[i], office[j]) && !behind(office[j], office[i])) { pairs++; if (pos.get(i)! > pos.get(j)!) violations++; }
  }
  check(`PJ-42 office scene (${office.length} boxes): every box that must be behind another is drawn first (${pairs} ordered pairs, 0 violations)`, violations === 0 && order.length === office.length && new Set(order).size === office.length, `${violations} violations`);
  const officeSvg = isometricSceneSvg({ boxes: office, tile: 28 });
  wf('isometric office', officeSvg);
  const drawn = [...officeSvg.matchAll(/<g class="box" data-index="(\d+)" data-order="(\d+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
  check('PJ-42 the SVG draws boxes in exactly that order', drawn.length === office.length && drawn.every(([idx, o], k) => o === k && idx === order[k]));
  check('PJ-43 output is identical across two calls, and across a reshuffled input list (same picture, different input order)', officeSvg === isometricSceneSvg({ boxes: office, tile: 28 })
    && stripIndices(isometricSceneSvg({ boxes: [...office].reverse(), tile: 28 })) === stripIndices(officeSvg));
  check('PJ-44 three faces per box (top, left, right)', (officeSvg.match(/class="face-top"/g) ?? []).length === office.length && (officeSvg.match(/class="face-left"/g) ?? []).length === office.length && (officeSvg.match(/class="face-right"/g) ?? []).length === office.length);
  const shades = isoFaceColors('#4a7bd0');
  check('PJ-44 shading: top is lightest, left darker, right darkest, all derived from the fill', luminance(shades.top) > luminance('#4a7bd0') && luminance('#4a7bd0') > luminance(shades.left) && luminance(shades.left) > luminance(shades.right), JSON.stringify(shades));
  const oneBox = isometricSceneSvg({ boxes: [{ x: 0, y: 0, z: 0, w: 1, h: 1, d: 1, fill: '#4a7bd0' }], tile: 32 });
  const faceFill = (cls: string) => new RegExp(`class="${cls}" points="[^"]*" fill="(#[0-9a-f]{6})"`).exec(oneBox)![1];
  check('PJ-44 …and the SVG uses exactly those colours', faceFill('face-top') === shades.top && faceFill('face-left') === shades.left && faceFill('face-right') === shades.right);
  const topPts = /class="face-top" points="([^"]+)"/.exec(oneBox)![1].split(' ').map((p) => p.split(',').map(Number));
  check('PJ-45 the X axis runs down-right at 30° (one unit = tile·(cos30°, sin30°) = (27.713, 16) px) and Z runs down-left',
    near(topPts[1][0] - topPts[0][0], 32 * Math.cos(Math.PI / 6), 1e-3) && near(topPts[1][1] - topPts[0][1], 16, 1e-3) && near(topPts[3][0] - topPts[0][0], -32 * Math.cos(Math.PI / 6), 1e-3) && near(topPts[3][1] - topPts[0][1], 16, 1e-3), JSON.stringify(topPts));
  wf('isometric single box', oneBox);
  check('PJ-46 all labels sit in one final group after every box, so no furniture drawn later can hide a room name',
    (officeSvg.match(/class="label"/g) ?? []).length === office.filter((b) => b.label).length && officeSvg.lastIndexOf('class="box"') < officeSvg.indexOf('<g class="labels"'));
  check('PJ-46 labels render, are escaped, and an unlabelled box has none', isometricSceneSvg({ boxes: [{ x: 0, y: 0, z: 0, w: 2, h: 1, d: 1, label: 'R&D <lab>' }] }).includes('R&amp;D &lt;lab&gt;') && !/class="label"/.test(oneBox));
  check('PJ-46 bad boxes and fills throw', /positive/.test(throws(() => isometricSceneSvg({ boxes: [{ x: 0, y: 0, z: 0, w: 0, h: 1, d: 1 }] }))) && /fill must be/.test(throws(() => isometricSceneSvg({ boxes: [{ x: 0, y: 0, z: 0, w: 1, h: 1, d: 1, fill: 'blue' }] }))));
  wf('isometric empty scene', isometricSceneSvg({ boxes: [] }));

  // ═══════════════ holographic ═══════════════
  const asked: string[] = [];
  const ppg = peppersGhostLayout({ size: 1000, render: (view) => { asked.push(view); return `<circle class="probe-${view}" cx="200" cy="200" r="50" fill="#fff"/>`; } });
  wf('Pepper\'s ghost layout', ppg);
  const groups = [...ppg.matchAll(/<g class="ppg-view" data-view="(\w+)" data-rotation="(-?\d+)" transform="translate\(([-\d.]+) ([-\d.]+)\) rotate\((-?\d+)\)"/g)]
    .map((m) => ({ view: m[1], rot: Number(m[2]), x: Number(m[3]), y: Number(m[4]), tr: Number(m[5]) }));
  const G = Object.fromEntries(groups.map((g) => [g.view, g]));
  check('PJ-50 Pepper\'s ghost: four view groups with rotations front 0, back 180, left 90, right −90 (data and transform agree)',
    groups.length === 4 && G.front?.rot === 0 && G.back?.rot === 180 && G.left?.rot === 90 && G.right?.rot === -90 && groups.every((g) => g.rot === g.tr), JSON.stringify(groups.map((g) => [g.view, g.rot])));
  check('PJ-50 front sits at the bottom, back at the top, left/right on the sides, centred', G.front.y > 500 && G.back.y < 500 && near(G.front.x, 500) && near(G.back.x, 500) && G.left.x < 500 && G.right.x > 500 && near(G.left.y, 500) && near(G.right.y, 500));
  check('PJ-50 each view is rendered exactly once, with its own name, on a black square', JSON.stringify(asked.slice().sort()) === JSON.stringify(['back', 'front', 'left', 'right']) && (ppg.match(/probe-/g) ?? []).length === 4 && /<rect class="ppg-background"[^>]*fill="#000000"/.test(ppg) && /width="1000" height="1000"/.test(ppg));
  check('PJ-50 the centre footprint is empty (no view overlaps it)', (() => {
    const v = 340; // size * 0.34
    return [G.front, G.back, G.left, G.right].every((g) => { const reach = g.view === 'front' || g.view === 'back' ? Math.abs(g.y - 500) - v / 2 : Math.abs(g.x - 500) - v / 2; return reach >= 140 - 1e-6; });
  })());
  check('PJ-50 deterministic', ppg === peppersGhostLayout({ size: 1000, render: (view) => `<circle class="probe-${view}" cx="200" cy="200" r="50" fill="#fff"/>` }));
  check('PJ-50 bad size throws', /positive/.test(throws(() => peppersGhostLayout({ size: 0, render: () => '' }))));

  const renderedAt: number[] = [];
  const quilt = lightFieldQuilt({ renderAt: (a) => { renderedAt.push(a); return `<rect width="10" height="10" fill="#fff"/>`; }, tileWidth: 105, tileHeight: 140 });
  wf('light-field quilt 48 views', quilt);
  const tiles = [...quilt.matchAll(/<svg class="lf-tile" data-index="(\d+)" data-col="(\d+)" data-row="(\d+)" data-angle="(-?[\d.]+)" x="([\d.]+)" y="([\d.]+)"/g)]
    .map((m) => ({ i: Number(m[1]), col: Number(m[2]), row: Number(m[3]), angle: Number(m[4]), x: Number(m[5]), y: Number(m[6]) }));
  const cone = (40 * Math.PI) / 180;
  check('PJ-51 quilt: 48 views in 8 columns × 6 rows = 48 tiles, sized columns·tile × rows·tile (840 × 840)', tiles.length === 48 && /width="840" height="840"/.test(quilt) && /data-rows="6"/.test(quilt) && tiles.every((t, k) => t.i === k));
  check('PJ-51 order: view 0 is the BOTTOM-LEFT tile at the leftmost camera angle (−cone/2 = −0.349 rad)', tiles[0].x === 0 && tiles[0].y === 5 * 140 && tiles[0].col === 0 && tiles[0].row === 0 && near(tiles[0].angle, -cone / 2, 1e-3), JSON.stringify(tiles[0]));
  check('PJ-51 order: left to right along a row, then up — view 7 bottom-right, view 8 starts the row above, last view top-right at +cone/2',
    tiles[7].x === 7 * 105 && tiles[7].y === 700 && tiles[8].x === 0 && tiles[8].y === 560 && tiles[47].x === 735 && tiles[47].y === 0 && near(tiles[47].angle, cone / 2, 1e-3), JSON.stringify([tiles[7], tiles[8], tiles[47]]));
  check('PJ-51 camera angle rises with the view index (evenly spaced across the cone) and renderAt was called with exactly those angles in order',
    tiles.every((t, k) => k === 0 || t.angle > tiles[k - 1].angle) && renderedAt.length === 48 && nearAll(renderedAt, quiltCameraAngles(48, cone), 1e-12) && near(renderedAt[1] - renderedAt[0], cone / 47, 1e-12));
  const small = lightFieldQuilt({ renderAt: () => '', views: 10, columns: 4, tileWidth: 10, tileHeight: 10 });
  wf('light-field quilt, partial last row', small);
  check('PJ-52 a partial last row: 10 views in 4 columns → 3 rows, 10 tiles; one view is dead centre',
    (small.match(/class="lf-tile"/g) ?? []).length === 10 && /data-rows="3"/.test(small) && quiltCameraAngles(1, cone)[0] === 0);
  check('PJ-52 bad quilt parameters throw', /integer/.test(throws(() => lightFieldQuilt({ renderAt: () => '', views: 0 }))) && /columns/.test(throws(() => lightFieldQuilt({ renderAt: () => '', columns: 0 }))) && /viewCone/.test(throws(() => lightFieldQuilt({ renderAt: () => '', viewCone: 4 }))));
  check('PJ-52 deterministic', quilt === lightFieldQuilt({ renderAt: () => `<rect width="10" height="10" fill="#fff"/>`, tileWidth: 105, tileHeight: 140 }));

  const inner = '<circle class="unique-marker" cx="50" cy="50" r="20" fill="#ffffff"/>';
  const holo = hologramStyle(inner, { width: 200, height: 200 });
  wf('hologram style', holo);
  check('PJ-53 hologramStyle: black field, cyan and magenta offset copies, glow filter, scanline pattern, content defined once',
    /class="holo-background"[^>]*fill="#000000"/.test(holo) && /class="holo-cyan"/.test(holo) && /class="holo-magenta"/.test(holo) && /<filter id="holo-glow"/.test(holo) && /<pattern id="holo-scan"/.test(holo)
    && /translate\(-2\.5 0\)/.test(holo) && /translate\(2\.5 0\)/.test(holo) && (holo.match(/unique-marker/g) ?? []).length === 1 && (holo.match(/<use /g) ?? []).length === 3);
  check('PJ-53 deterministic, and the id prefix is configurable and validated', holo === hologramStyle(inner, { width: 200, height: 200 }) && hologramStyle(inner, { idPrefix: 'a1' }).includes('id="a1-glow"') && /idPrefix/.test(throws(() => hologramStyle(inner, { idPrefix: 'bad id"' }))));

  // ═══════════════ demo artifacts ═══════════════
  const bracketPolygon: Vec2[] = [[0, 0], [80, 0], [80, 18], [56, 40], [0, 40]];
  const convexPolygon = bracketPolygon.every((a, i) => { const b = bracketPolygon[(i + 1) % 5], c = bracketPolygon[(i + 2) % 5]; return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) > 0; });
  check('PJ-60 the demo bracket section is convex (so its hidden-line drawing is exact)', convexPolygon);
  const bracket = prismMesh(bracketPolygon, 36);
  const bracketThird = multiviewSvg(bracket, { angle: 'third', views: four, title: 'Wedge bracket (convex demo part)' });
  const bracketFirst = multiviewSvg(bracket, { angle: 'first', views: four, title: 'Wedge bracket (convex demo part)' });
  wf('demo bracket third-angle', bracketThird);
  wf('demo bracket first-angle', bracketFirst);
  save('bracket-3view-iso-third-angle.svg', bracketThird);
  save('bracket-3view-iso-first-angle.svg', bracketFirst);
  save('office-floor-isometric.svg', officeSvg);

  const frame = hypercubeInner({ rotations: [{ plane: 'xw', angle: 0.7 }, { plane: 'zw', angle: 0.45 }, { plane: 'xy', angle: 0.2 }], size: 400 });
  const tesseractHolo = hologramStyle(frame, { width: 400, height: 400 });
  wf('demo tesseract hologram', tesseractHolo);
  save('tesseract-hologram-frame.svg', tesseractHolo);

  // yw + xy mix y into the rotation; without them the object is mirror-symmetric in y and opposite sides would be the same picture.
  const ghostFor = (azimuth: number) => hypercubeInner({ rotations: [{ plane: 'xw', angle: 0.7 }, { plane: 'yw', angle: 0.5 }, { plane: 'zw', angle: 0.45 }, { plane: 'xy', angle: 0.2 }, { plane: 'xz', angle: azimuth }], size: HOLO_VIEW_SIZE, stroke: '#7fe7ff' });
  const ghostViews = (view: 'front' | 'back' | 'left' | 'right') => ghostFor({ front: 0, right: Math.PI / 2, back: Math.PI, left: (3 * Math.PI) / 2 }[view] + 0.5);
  const ghost = peppersGhostLayout({ size: 1000, render: ghostViews });
  check('PJ-54 the tesseract Pepper\'s ghost shows four genuinely different sides (front, back, left, right are four distinct drawings)', new Set((['front', 'back', 'left', 'right'] as const).map(ghostViews)).size === 4);
  wf('demo tesseract Pepper\'s ghost', ghost);
  save('tesseract-peppers-ghost.svg', ghost);

  const cubeMesh = boxMesh(2, 2, 2);
  const cubeQuilt = lightFieldQuilt({
    tileWidth: 210, tileHeight: 280,
    renderAt: (angle) => meshWireframeInner(cubeMesh, trimetric(Math.PI / 4 + angle, ISOMETRIC_PITCH), { width: 210, height: 280, stroke: '#7fe7ff' }),
  });
  wf('demo 48-view quilt of an isometric box', cubeQuilt);
  check('PJ-61 the quilt\'s first and last tiles really show different views of the box (the camera moved)', (() => {
    const tilesSvg = cubeQuilt.split('<svg class="lf-tile"').slice(1);
    return tilesSvg[0] !== tilesSvg[47] && new Set(tilesSvg.map((t) => t.replace(/^[^>]*>/, ''))).size === 48;
  })());
  save('box-lightfield-quilt-48.svg', cubeQuilt);

  const mapDemo = projectionMapHtml({
    surfaceQuad: wall, contentWidth: 1280, contentHeight: 720, title: 'Projection map demo',
    contentHtml: '<div style="width:1280px;height:720px;box-sizing:border-box;border:12px solid #0ff;background:repeating-linear-gradient(0deg,#123 0 79px,#0ff 79px 81px),repeating-linear-gradient(90deg,#123 0 79px,#0ff 79px 81px);color:#fff;font:64px Helvetica,Arial,sans-serif;display:flex;align-items:center;justify-content:center">PROJECTION MAP 1280 x 720</div>',
  });
  check('PJ-62 projection-map demo page built', /^<!doctype html>/.test(mapDemo) && /matrix3d\(/.test(mapDemo));
  save('projection-map-wall.html', mapDemo);

  check('PJ-63 every SVG this suite produced was checked for well-formedness', svgChecks.length >= 20, `${svgChecks.length} SVG outputs`);
  check('PJ-63 all 7 demo artifacts were written', artifacts.length === 7 && artifacts.every((p) => p.startsWith(demoDir)), `${artifacts.length} files`);

  const failed = results.filter((x) => !x.pass);
  console.log(`\nDemo artifacts (${demoDir}):`);
  for (const p of artifacts) console.log('  ' + p);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length) {
    console.log('FAILED: ' + failed.map((x) => x.test).join('; '));
    process.exitCode = 1;
  } else console.log('PROJECTION_PASS\n');
}

/** data-index and data-order differ by input order; the picture itself (the sequence of polygons) must not. */
function stripIndices(svg: string): string {
  return svg.replace(/ data-index="\d+"/g, '');
}

/** An office floor: shell, three rooms, desks with monitors, a meeting table and a glass storefront. y is up; no two boxes overlap. */
function officeScene(): IsoBox[] {
  const FLOOR = 0.2, ZONE = 0.04, TOP = FLOOR + ZONE, WALL = 2.4;
  const wall = '#d4dce6', partition = '#c3cfdc', timber = '#b98b5e', screen = '#2d3748';
  const desk = (x: number, z: number, label: string): IsoBox[] => [
    { x, y: TOP, z, w: 1.3, h: 0.75, d: 1, fill: timber, label },
    { x: x + 0.35, y: TOP + 0.75, z: z + 0.1, w: 0.6, h: 0.5, d: 0.1, fill: screen },
  ];
  return [
    { x: 0, y: 0, z: 0, w: 16, h: FLOOR, d: 12, fill: '#e8e2d4' },
    // back (z = 0) and left (x = 0) walls, each with a doorway gap
    { x: 0, y: FLOOR, z: 0, w: 7, h: WALL, d: 0.2, fill: wall },
    { x: 9, y: FLOOR, z: 0, w: 7, h: WALL, d: 0.2, fill: wall },
    { x: 0, y: FLOOR, z: 0.2, w: 0.2, h: WALL, d: 5, fill: wall },
    { x: 0, y: FLOOR, z: 7.2, w: 0.2, h: WALL, d: 4.8, fill: wall },
    // partitions between reception | open office | meeting room, each with a door gap
    ...[6, 10.5].flatMap((x): IsoBox[] => [
      { x, y: FLOOR, z: 0.2, w: 0.2, h: WALL, d: 2.2, fill: partition },
      { x, y: FLOOR, z: 3.8, w: 0.2, h: WALL, d: 2.4, fill: partition },
    ]),
    // room floors
    { x: 0.4, y: FLOOR, z: 0.5, w: 5.4, h: ZONE, d: 5.5, fill: '#d9e8f5', label: 'Reception' },
    { x: 6.4, y: FLOOR, z: 0.5, w: 3.9, h: ZONE, d: 5.5, fill: '#e3f1dc', label: 'Open office' },
    { x: 10.9, y: FLOOR, z: 0.5, w: 4.9, h: ZONE, d: 5.5, fill: '#f6e6d0', label: 'Meeting' },
    // reception desk
    { x: 1, y: TOP, z: 4.3, w: 3, h: 0.9, d: 1, fill: '#a77b4f', label: 'Front desk' },
    // open office: four desks with monitors
    ...desk(6.7, 0.9, 'D1'), ...desk(8.8, 0.9, 'D2'), ...desk(6.7, 4.2, 'D3'), ...desk(8.8, 4.2, 'D4'),
    // meeting table with six chairs
    { x: 12, y: TOP, z: 2.3, w: 2.8, h: 0.75, d: 1.6, fill: '#8b6b4a', label: 'Table' },
    ...[12.3, 13.2, 14.1].flatMap((x): IsoBox[] => [
      { x, y: TOP, z: 1.6, w: 0.5, h: 0.5, d: 0.5, fill: '#4a5568' },
      { x, y: TOP, z: 4.1, w: 0.5, h: 0.5, d: 0.5, fill: '#4a5568' },
    ]),
    // storefront along the +Z edge: low glass panes, a door, and a sign band above the panes
    ...[0, 1, 2, 3].map((i): IsoBox => ({ x: 1 + i * 3.4, y: FLOOR, z: 11.8, w: 3, h: 1.1, d: 0.15, fill: '#a9d6f0' })),
    { x: 14.6, y: FLOOR, z: 11.8, w: 1.3, h: 2.1, d: 0.15, fill: '#7fb3d5', label: 'Door' },
    { x: 4.4, y: FLOOR + 1.1, z: 11.75, w: 7.2, h: 0.6, d: 0.2, fill: '#2b6cb0', label: 'STOREFRONT' },
  ];
}

main();
