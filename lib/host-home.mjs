// lib/host-home.mjs — where Kingmaker's home is, resolved the same way the host resolves it.
//
// Standalone-companion replacement for the host's lib/kingmaker-home.mjs (the companion never imports host
// core by path — the app's layout changes between versions). Same rules, same folders:
//   state dir  = $SOL_GHOST_HOME, else ~/Library/Application Support/sol-ghost
//   home       = $KINGMAKER_HOME, else <state dir>/Files
//   homeFolder(key) = <home>/<FOLDERS[key] ?? key>, made when missing.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const FOLDERS = { ads: 'Ads & Reels', reports: 'Reports', field: 'Field', phone: 'Phone', pictures: 'Pictures', documents: 'Documents', bench: 'Bench' };

const stateDir = (env, home) => String(env.SOL_GHOST_HOME ?? '').trim() || join(home, 'Library', 'Application Support', 'sol-ghost');
export const kingmakerHome = (env = process.env, home = homedir()) => String(env.KINGMAKER_HOME ?? '').trim() || join(stateDir(env, home), 'Files');

/** A folder in Kingmaker's home (made when missing). 'Office' is not a FOLDERS key, so it passes through. */
export function homeFolder(key, { env = process.env, home = homedir(), make = true } = {}) {
  const dir = join(kingmakerHome(env, home), FOLDERS[key] ?? key);
  if (make) mkdirSync(dir, { recursive: true });
  return dir;
}
