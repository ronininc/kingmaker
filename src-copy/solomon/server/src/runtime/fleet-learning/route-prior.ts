// FLEET ROUTE PRIOR: what the fleet learned about routing, in the form Solomon's local intent classifier
// (learned-voice-intent.ts, multinomial Naive Bayes) can add to its own counts.
//
// Naive Bayes is a natural fit for learning across instances: its whole model is counts, and counts from many
// instances add up. Kingmaker averages the clipped per-instance counts (FedAvg over sufficient statistics),
// so the prior keeps the weight of ONE typical instance however large the fleet grows, and a device's own
// operator corrections still outweigh the fleet on that device.
//
// A prior reaches the live classifier only after this device has trialled it on its own records and it
// graduated (return-path.ts). Until then nothing here changes routing.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { FleetRoute } from './packet.js';
import { getDataRoot } from '../../utils/runtime-paths.js';

export interface FleetRoutePrior {
  classifier: 'voice-intent-nb-v1';
  /** The signed bundle it came from (provenance; the adoption record links back to it). */
  bundleId: string;
  routes: Array<{ route: FleetRoute; docs: number; tokens: Array<{ t: string; n: number }> }>;
}

/** Where an instance keeps its fleet-learning state (identity, contribution log, adopted priors, trials). */
export function fleetLearningDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SOLOMON_FLEET_LEARNING_DIR) return resolve(env.SOLOMON_FLEET_LEARNING_DIR);
  return join(getDataRoot(), 'fleet-learning');
}

const adoptedPriorPath = (dir: string) => join(dir, 'adopted', 'route-prior.json');

let cache: { path: string; mtimeMs: number; prior: FleetRoutePrior | null } | null = null;

/** The prior this device adopted, or null. Re-read only when the file changes (called on every turn). */
export function readAdoptedRoutePrior(dir: string = fleetLearningDataDir()): FleetRoutePrior | null {
  const path = adoptedPriorPath(dir);
  try {
    if (!existsSync(path)) { cache = { path, mtimeMs: 0, prior: null }; return null; }
    const mtimeMs = statSync(path).mtimeMs;
    if (cache && cache.path === path && cache.mtimeMs === mtimeMs) return cache.prior;
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as FleetRoutePrior;
    const prior = parsed && parsed.classifier === 'voice-intent-nb-v1' && Array.isArray(parsed.routes) ? parsed : null;
    cache = { path, mtimeMs, prior };
    return prior;
  } catch {
    return null; // a damaged file never breaks a turn: the classifier simply runs without the fleet prior
  }
}

export function writeAdoptedRoutePrior(prior: FleetRoutePrior, dir: string = fleetLearningDataDir()): string {
  const path = adoptedPriorPath(dir);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(prior, null, 2), 'utf8');
  renameSync(tmp, path);
  cache = null;
  return path;
}
