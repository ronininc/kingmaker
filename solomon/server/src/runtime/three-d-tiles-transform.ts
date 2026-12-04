// 3D TILES TRANSFORMS — the math to place MULTIPLE tiles correctly in one scene. Real tilesets position
// content in ECEF (Earth-Centered Earth-Fixed) metres — ~6.37e6 from Earth's centre — two ways, often
// mixed in one tileset: a per-tile 4x4 `transform` (composes down the tree), and/or a b3dm RTC_CENTER
// (the mesh's vertices are relative to that ECEF point). Rendered naively, every tile lands near the
// same 6.37e6 point and collapses under float precision. This module composes each tile's world matrix,
// finds its ECEF anchor, then RECENTERS the whole set about a shared origin and rotates it into the local
// ENU (east-north-up) tangent frame so the cluster sits near Blender's origin, at correct RELATIVE
// positions, upright. Pure: matrices in, placements out — no I/O.

/** Column-major 4x4, glTF/3D-Tiles convention (m[col*4 + row]). */
export type Mat4 = number[];
export type Vec3 = [number, number, number];

export function identityMat4(): Mat4 { return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }

/** result = a · b (apply b, then a), column-major. */
export function multiplyMat4(a: Mat4, b: Mat4): Mat4 {
  const r = new Array(16).fill(0) as Mat4;
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + row] * b[col * 4 + k];
      r[col * 4 + row] = s;
    }
  }
  return r;
}

export function translationMat4(v: Vec3): Mat4 { const m = identityMat4(); m[12] = v[0]; m[13] = v[1]; m[14] = v[2]; return m; }

/** Apply the full affine matrix to a point (w = 1). */
export function transformPoint(m: Mat4, p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

export function getTranslation(m: Mat4): Vec3 { return [m[12], m[13], m[14]]; }

/** Transpose the rotation (upper-left 3x3); for a pure rotation this is its inverse. Translation zeroed. */
export function transposeRotation(m: Mat4): Mat4 {
  return [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, 0, 0, 0, 1];
}

/** WGS84 semi-major radius — the sphere used for the (approximate) geodetic⇄ECEF pair below. */
export const EARTH_RADIUS_M = 6378137;

/** Spherical ECEF → geodetic lat/lon (radians). Exact enough for the ENU orientation basis. */
export function ecefToGeodetic(p: Vec3): { lat: number; lon: number } {
  return { lon: Math.atan2(p[1], p[0]), lat: Math.atan2(p[2], Math.hypot(p[0], p[1])) };
}

/** Spherical geodetic (radians) → ECEF, the exact inverse of ecefToGeodetic. Used to place an OSM
 *  origin in the same ECEF frame as the tiles so footprints and photogrammetry tiles co-register. */
export function geodeticToEcef(lat: number, lon: number, height = 0): Vec3 {
  const r = EARTH_RADIUS_M + height;
  return [r * Math.cos(lat) * Math.cos(lon), r * Math.cos(lat) * Math.sin(lon), r * Math.sin(lat)];
}

/** ENU→ECEF rotation (columns = East, North, Up) at a geodetic point — a pure rotation Mat4. */
export function enuToEcefRotation(lat: number, lon: number): Mat4 {
  const sLat = Math.sin(lat), cLat = Math.cos(lat), sLon = Math.sin(lon), cLon = Math.cos(lon);
  const east: Vec3 = [-sLon, cLon, 0];
  const north: Vec3 = [-sLat * cLon, -sLat * sLon, cLat];
  const up: Vec3 = [cLat * cLon, cLat * sLon, sLat];
  return [east[0], east[1], east[2], 0, north[0], north[1], north[2], 0, up[0], up[1], up[2], 0, 0, 0, 0, 1];
}

export interface TilePlacementInput {
  /** Composed world transform (root→tile), ECEF. */
  worldTransform: Mat4;
  /** b3dm RTC_CENTER, if any (mesh vertices are relative to it). */
  rtcCenter: Vec3 | null;
}

export interface TilePlacement {
  /** ECEF anchor of the tile (where it sits before recentering). */
  anchorEcef: Vec3;
  /** The matrix to apply to the imported mesh so it lands recentered + ENU-upright near Blender origin. */
  localMatrix: Mat4;
}

export interface RecenterResult {
  /** Shared ECEF origin (centroid of anchors) the scene is recentered about. */
  originEcef: Vec3;
  /** The chosen geodetic frame. */
  origin: { lat: number; lon: number };
  placements: TilePlacement[];
}

/** The ECEF point a tile's content sits at: its world transform applied to RTC_CENTER (or the transform's
 *  own translation when there is no RTC). This is what we average to find the recenter origin. */
export function tileAnchorEcef(input: TilePlacementInput): Vec3 {
  return input.rtcCenter ? transformPoint(input.worldTransform, input.rtcCenter) : getTranslation(input.worldTransform);
}

/**
 * Recenter a set of tiles about their shared centroid and rotate into the local ENU frame, producing a
 * per-tile matrix to apply to the imported mesh. localMatrix = ENUᵀ · translate(-origin) · worldTransform
 * · translate(RTC) — so a tile's mesh vertex ends up at ENUᵀ·(worldVertexEcef - origin): small, upright,
 * at the right relative spot. Empty input → an empty result (no origin invented).
 */
export function recenterTiles(tiles: TilePlacementInput[], options: { originEcef?: Vec3 } = {}): RecenterResult {
  const inputs = Array.isArray(tiles) ? tiles : [];
  if (inputs.length === 0) return { originEcef: options.originEcef ?? [0, 0, 0], origin: options.originEcef ? ecefToGeodetic(options.originEcef) : { lat: 0, lon: 0 }, placements: [] };
  const anchors = inputs.map(tileAnchorEcef);
  // Recenter about an EXPLICIT origin when given (so tiles align to an external frame, e.g. the OSM
  // footprint origin), else the anchors' own centroid.
  const originEcef: Vec3 = options.originEcef ?? [
    anchors.reduce((s, a) => s + a[0], 0) / anchors.length,
    anchors.reduce((s, a) => s + a[1], 0) / anchors.length,
    anchors.reduce((s, a) => s + a[2], 0) / anchors.length,
  ];
  const origin = ecefToGeodetic(originEcef);
  const enuInv = transposeRotation(enuToEcefRotation(origin.lat, origin.lon));
  const recenter = translationMat4([-originEcef[0], -originEcef[1], -originEcef[2]]);
  const enuRecenter = multiplyMat4(enuInv, recenter); // ENUᵀ · translate(-origin)

  const placements: TilePlacement[] = inputs.map((t, i) => {
    let m = t.worldTransform;
    if (t.rtcCenter) m = multiplyMat4(m, translationMat4(t.rtcCenter));
    return { anchorEcef: anchors[i], localMatrix: multiplyMat4(enuRecenter, m) };
  });
  return { originEcef, origin, placements };
}
