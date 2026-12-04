// DIMOS LOCAL SPATIAL MEMORY — the ROOM-SCALE half of the two-scale world model (God's Eye is the
// planet-scale half). Where God's Eye streams OSM tiles of a city, DIMOS holds a persistent, metric,
// CAMERA-INDEPENDENT map of a local space: the landmarks in a room/site as ground truth that survives
// across observations, rather than a per-frame view that dies when the camera moves.
//
// THE KEY IDEA — CAMERA-INDEPENDENCE. A raw sensor gives you per-frame detections tied to one camera
// pose. That is not a map. Here the MAP is the persistent object; an Observation (a pose + the things
// detected from it) is transient and gets INTEGRATED: each detection is associated with an existing
// landmark of the same class within a small radius (so two observations of the same chair from two
// different poses converge to ONE landmark, its position the running mean), or it seeds a new landmark.
// Query the map spatially (near a point, inside a box) regardless of which camera saw what.
//
// MEMPALACE + STREAMING, at room scale. Landmarks persist in the governance SQLite (like the other
// stores), namespaced by `space` so two rooms/sites never cross-contaminate. A voxel index makes
// neighbour queries cheap, and evictOutsideBox() drops the active working set outside a region — the
// same streaming/compaction doctrine God's Eye applies to tiles, applied to local space.
//
// SENSOR IS GATED, STRUCTURE IS NOT. The map accepts observations from ANY source; the real RGB-D/SLAM
// front-end is a separate, config-held adapter (resolveSlamSource) that reports honestly that no sensor
// is wired on this machine. So this structure runs + is provable today; the live sensor lights up later.

import type { DatabaseSync } from 'node:sqlite';
import { getGovernanceStorage } from '../storage/db.js';

export type Vec3 = [number, number, number];

export interface Pose {
  /** Sensor position in the space's local metric frame (metres). */
  position: Vec3;
  /** Optional orientation quaternion [x, y, z, w] — retained for provenance, not used for association. */
  orientation?: [number, number, number, number];
  /** Observation time (ms). The map takes its time from the caller — no clock here, so it is deterministic. */
  t: number;
}

export interface Detection {
  /** Semantic class of the detected thing ('chair', 'door', 'wall-corner', …). */
  label: string;
  /** Position in the space's local metric frame (metres) — the sensor front-end has already put the
   *  detection into the MAP frame; the memory itself is camera-independent. */
  position: Vec3;
  /** Optional extent (metres) and detection confidence in [0, 1]. */
  extent?: Vec3;
  confidence?: number;
}

export interface Observation {
  pose: Pose;
  detections: Detection[];
}

export interface Landmark {
  id: string;
  label: string;
  /** Running mean of associated detections' positions. */
  position: Vec3;
  extent: Vec3 | null;
  /** Fused confidence in [0, 1]. */
  confidence: number;
  observationCount: number;
  firstSeen: number;
  lastSeen: number;
}

export interface GeoBox3 { min: Vec3; max: Vec3; }

export interface SpatialMemoryOptions {
  /** Detections of the same label within this many metres fuse into one landmark. Default 0.5 m. */
  associationRadius?: number;
  /** Voxel size (metres) for the neighbour index. Default 1.0 m. */
  cellSize?: number;
  /** Persist landmarks to the governance SQLite (namespaced by space). Default true; fail-open. */
  persist?: boolean;
}

const DEFAULT_ASSOCIATION_RADIUS = 0.5;
const DEFAULT_CELL_SIZE = 1.0;

function dist2(a: Vec3, b: Vec3): number {
  const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

function cellKey(p: Vec3, cellSize: number): string {
  return `${Math.floor(p[0] / cellSize)}:${Math.floor(p[1] / cellSize)}:${Math.floor(p[2] / cellSize)}`;
}

/** Noisy-OR confidence fusion, bounded to [0, 1]: two weak sightings of the same thing reinforce. */
function fuseConfidence(a: number, b: number): number {
  return Math.min(1, 1 - (1 - clamp01(a)) * (1 - clamp01(b)));
}
function clamp01(v: number): number { return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0; }

export interface SpatialMemory {
  /** Integrate one observation into the persistent map (camera-independent association). Returns how
   *  many detections updated an existing landmark vs. seeded a new one. */
  integrate(observation: Observation): { updated: number; created: number };
  /** Landmarks within `radius` metres of a point. */
  near(point: Vec3, radius: number): Landmark[];
  /** Landmarks whose position is inside an axis-aligned box. */
  inBox(box: GeoBox3): Landmark[];
  /** Drop the ACTIVE working set outside a box (they remain persisted) — room-scale streaming/compaction. */
  evictOutsideBox(box: GeoBox3): number;
  all(): Landmark[];
  stats(): { space: string; landmarks: number; observations: number };
}

/**
 * Open (and hydrate) the spatial memory for a `space`. Landmarks already persisted for that space are
 * loaded into the active map, so integration associates against the full history — the map is durable
 * and camera-independent. Fail-open: if persistence is unavailable, the map still works in memory.
 */
export function openSpatialMemory(space: string, options: SpatialMemoryOptions = {}): SpatialMemory {
  const associationRadius = options.associationRadius ?? DEFAULT_ASSOCIATION_RADIUS;
  const assocR2 = associationRadius * associationRadius;
  const cellSize = options.cellSize ?? DEFAULT_CELL_SIZE;
  const persist = options.persist !== false;

  const landmarks = new Map<string, Landmark>();
  const cells = new Map<string, Set<string>>();
  let seq = 0;
  let observations = 0;

  const indexAdd = (lm: Landmark): void => {
    const key = cellKey(lm.position, cellSize);
    let set = cells.get(key);
    if (!set) { set = new Set(); cells.set(key, set); }
    set.add(lm.id);
  };
  const indexRemove = (lm: Landmark): void => {
    const set = cells.get(cellKey(lm.position, cellSize));
    if (set) { set.delete(lm.id); if (set.size === 0) cells.delete(cellKey(lm.position, cellSize)); }
  };

  const ensure = (db: DatabaseSync): void => {
    db.prepare(`CREATE TABLE IF NOT EXISTS dimos_landmark (
      space TEXT NOT NULL,
      id TEXT NOT NULL,
      label TEXT NOT NULL,
      x REAL NOT NULL, y REAL NOT NULL, z REAL NOT NULL,
      ex REAL, ey REAL, ez REAL,
      confidence REAL NOT NULL,
      obs_count INTEGER NOT NULL,
      first_seen INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      PRIMARY KEY (space, id)
    )`).run();
    db.prepare(`CREATE INDEX IF NOT EXISTS dimos_landmark_space ON dimos_landmark (space)`).run();
  };

  const writeThrough = (lm: Landmark): void => {
    if (!persist) return;
    try {
      getGovernanceStorage().transaction('dimos.upsert', (db): null => {
        ensure(db);
        db.prepare(`INSERT OR REPLACE INTO dimos_landmark
          (space, id, label, x, y, z, ex, ey, ez, confidence, obs_count, first_seen, last_seen)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          space, lm.id, lm.label, lm.position[0], lm.position[1], lm.position[2],
          lm.extent?.[0] ?? null, lm.extent?.[1] ?? null, lm.extent?.[2] ?? null,
          lm.confidence, lm.observationCount, lm.firstSeen, lm.lastSeen,
        );
        return null;
      });
    } catch {
      // fail-open: persistence is durability, never a dependency for the live map.
    }
  };

  // Hydrate from persisted landmarks so association sees the full history across process restarts.
  if (persist) {
    try {
      const rows = getGovernanceStorage().transaction('dimos.load', (db): Array<Record<string, unknown>> => {
        ensure(db);
        return db.prepare(`SELECT * FROM dimos_landmark WHERE space = ?`).all(space) as Array<Record<string, unknown>>;
      });
      for (const row of rows) {
        const hasExtent = row.ex != null && row.ey != null && row.ez != null;
        const lm: Landmark = {
          id: String(row.id), label: String(row.label),
          position: [Number(row.x), Number(row.y), Number(row.z)],
          extent: hasExtent ? [Number(row.ex), Number(row.ey), Number(row.ez)] : null,
          confidence: Number(row.confidence), observationCount: Number(row.obs_count),
          firstSeen: Number(row.first_seen), lastSeen: Number(row.last_seen),
        };
        landmarks.set(lm.id, lm);
        indexAdd(lm);
        const m = /(\d+)$/.exec(lm.id);
        if (m) seq = Math.max(seq, Number(m[1]) + 1);
      }
    } catch {
      // fail-open: an unavailable store just means we start with an empty in-memory map.
    }
  }

  const nearestSameLabel = (label: string, position: Vec3): Landmark | null => {
    // Search the detection's cell and its 26 neighbours (association radius ≤ one cell by default).
    const span = Math.max(1, Math.ceil(associationRadius / cellSize));
    const [cx, cy, cz] = [Math.floor(position[0] / cellSize), Math.floor(position[1] / cellSize), Math.floor(position[2] / cellSize)];
    let best: Landmark | null = null;
    let bestD2 = assocR2;
    for (let dx = -span; dx <= span; dx++) {
      for (let dy = -span; dy <= span; dy++) {
        for (let dz = -span; dz <= span; dz++) {
          const set = cells.get(`${cx + dx}:${cy + dy}:${cz + dz}`);
          if (!set) continue;
          for (const id of set) {
            const lm = landmarks.get(id);
            if (!lm || lm.label !== label) continue;
            const d2 = dist2(lm.position, position);
            if (d2 <= bestD2) { bestD2 = d2; best = lm; }
          }
        }
      }
    }
    return best;
  };

  return {
    integrate(observation: Observation): { updated: number; created: number } {
      let updated = 0, created = 0;
      const t = observation?.pose?.t ?? 0;
      for (const det of observation?.detections ?? []) {
        if (!det || !Array.isArray(det.position) || det.position.length < 3) continue;
        const pos: Vec3 = [Number(det.position[0]), Number(det.position[1]), Number(det.position[2])];
        if (!pos.every(Number.isFinite)) continue;
        const conf = clamp01(det.confidence ?? 0.5);
        const existing = nearestSameLabel(det.label, pos);
        if (existing) {
          indexRemove(existing);
          const n = existing.observationCount;
          existing.position = [
            (existing.position[0] * n + pos[0]) / (n + 1),
            (existing.position[1] * n + pos[1]) / (n + 1),
            (existing.position[2] * n + pos[2]) / (n + 1),
          ];
          existing.observationCount = n + 1;
          existing.confidence = fuseConfidence(existing.confidence, conf);
          existing.lastSeen = Math.max(existing.lastSeen, t);
          if (det.extent && det.extent.every(Number.isFinite)) existing.extent = [det.extent[0], det.extent[1], det.extent[2]];
          indexAdd(existing);
          writeThrough(existing);
          updated += 1;
        } else {
          const lm: Landmark = {
            id: `${space}-lm${seq++}`,
            label: det.label,
            position: pos,
            extent: det.extent && det.extent.every(Number.isFinite) ? [det.extent[0], det.extent[1], det.extent[2]] : null,
            confidence: conf,
            observationCount: 1,
            firstSeen: t,
            lastSeen: t,
          };
          landmarks.set(lm.id, lm);
          indexAdd(lm);
          writeThrough(lm);
          created += 1;
        }
      }
      observations += 1;
      return { updated, created };
    },

    near(point: Vec3, radius: number): Landmark[] {
      const r2 = radius * radius;
      const out: Landmark[] = [];
      for (const lm of landmarks.values()) if (dist2(lm.position, point) <= r2) out.push(lm);
      return out.sort((a, b) => dist2(a.position, point) - dist2(b.position, point));
    },

    inBox(box: GeoBox3): Landmark[] {
      const out: Landmark[] = [];
      for (const lm of landmarks.values()) {
        const p = lm.position;
        if (p[0] >= box.min[0] && p[0] <= box.max[0] && p[1] >= box.min[1] && p[1] <= box.max[1] && p[2] >= box.min[2] && p[2] <= box.max[2]) out.push(lm);
      }
      return out;
    },

    evictOutsideBox(box: GeoBox3): number {
      let evicted = 0;
      for (const lm of [...landmarks.values()]) {
        const p = lm.position;
        const inside = p[0] >= box.min[0] && p[0] <= box.max[0] && p[1] >= box.min[1] && p[1] <= box.max[1] && p[2] >= box.min[2] && p[2] <= box.max[2];
        if (!inside) { indexRemove(lm); landmarks.delete(lm.id); evicted += 1; }
      }
      return evicted;
    },

    all(): Landmark[] { return [...landmarks.values()]; },
    stats() { return { space, landmarks: landmarks.size, observations }; },
  };
}

// ── SLAM SENSOR ADAPTER (config-held) ────────────────────────────────────────────────────────────
// The spatial memory above is source-agnostic. The real RGB-D/LiDAR SLAM front-end that would PRODUCE
// observations from a live sensor is a separate concern, and there is no depth sensor wired on this
// machine — so it is honestly config-held, never a faked point cloud. When a sensor is configured, this
// resolves to it and its observations flow into openSpatialMemory unchanged.

export interface SlamSourceStatus {
  available: boolean;
  code: 'READY' | 'CONFIG_HOLD';
  reason: string;
}

export function resolveSlamSource(env: NodeJS.ProcessEnv = process.env): SlamSourceStatus {
  const configured = String(env.SOLOMON_SLAM_SENSOR ?? '').trim();
  if (configured) {
    return { available: true, code: 'READY', reason: `SLAM sensor configured: ${configured}. Its observations integrate into the spatial memory.` };
  }
  return {
    available: false,
    code: 'CONFIG_HOLD',
    reason: 'No RGB-D/LiDAR SLAM sensor is configured (SOLOMON_SLAM_SENSOR unset). The spatial-memory MAP is ready and accepts observations from any source; live sensor capture is held until a sensor is wired — no synthetic point cloud is fabricated.',
  };
}
