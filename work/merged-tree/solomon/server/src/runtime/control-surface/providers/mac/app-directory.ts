// APP DIRECTORY — resolve a spoken app name to an INSTALLED app, generically (WP3; CS_KEYS.appDirectory).
//
// No hard-coded app list decides what exists: the installed set is read from the filesystem roots
// (/Applications, /System/Applications, /System/Applications/Utilities, ~/Applications — injectable)
// plus the running apps (darwin only). Resolution order:
//   1. case-insensitive exact name;
//   2. a small alias table (chrome -> Google Chrome, vscode|code -> Visual Studio Code,
//      settings -> System Settings) — only when the alias target is actually installed;
//   3. a UNIQUE word-subset match ("chrome" ⊂ "Google Chrome");
//   4. Jaro-Winkler >= 0.92 (typos / ASR slips);
//   5. otherwise no app, with the nearest candidates to ask about.
// A bare ordinary phrase ("my mom") resolves to nothing — it never becomes an app or a URL.
import { readdirSync, statSync } from 'node:fs';
import { homedir, platform as osPlatform } from 'node:os';
import { join } from 'node:path';
import type { AppDirectory } from '../../contracts.js';
import { jaroWinkler } from './backend.js';

export const DEFAULT_APP_ROOTS: readonly string[] = Object.freeze([
  '/Applications', '/System/Applications', '/System/Applications/Utilities', join(homedir(), 'Applications'),
]);
export const APP_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  chrome: 'Google Chrome', 'google chrome': 'Google Chrome',
  vscode: 'Visual Studio Code', 'vs code': 'Visual Studio Code', code: 'Visual Studio Code',
  settings: 'System Settings', 'system preferences': 'System Settings', preferences: 'System Settings',
});
const JW_THRESHOLD = 0.92;
const CACHE_MS = 60_000;

const normalize = (s: string): string => String(s ?? '').normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}\s.+&-]/gu, ' ').replace(/\s+/g, ' ').trim()
  .replace(/^(?:the|my)\s+(?=\S+\s+app\b)/, '')
  .replace(/\s+(?:app|application)$/, '')
  .replace(/^the\s+/, '');
const words = (s: string): string[] => normalize(s).split(/[\s.-]+/).filter(Boolean);

export interface AppDirectoryOptions {
  roots?: string[];
  /** Running apps (darwin): injected so tests and non-Mac hosts stay hermetic. */
  runningApps?: () => Promise<string[]>;
  platform?: NodeJS.Platform;
}

export class FsAppDirectory implements AppDirectory {
  private readonly roots: string[];
  private readonly runningApps?: () => Promise<string[]>;
  private readonly platform: NodeJS.Platform;
  private cache: { at: number; apps: string[] } | null = null;

  constructor(opts: AppDirectoryOptions = {}) {
    this.roots = opts.roots ?? [...DEFAULT_APP_ROOTS];
    this.runningApps = opts.runningApps;
    this.platform = opts.platform ?? osPlatform();
  }

  async listInstalledApps(): Promise<string[]> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.apps;
    const found = new Set<string>();
    for (const root of this.roots) {
      let entries: string[] = [];
      try { entries = readdirSync(root); } catch { continue; }
      for (const name of entries) {
        if (!name.endsWith('.app')) continue;
        try { if (statSync(join(root, name)).isDirectory()) found.add(name.slice(0, -4)); } catch { /* unreadable */ }
      }
    }
    if (this.platform === 'darwin' && this.runningApps) {
      try { for (const app of await this.runningApps()) if (app) found.add(app); } catch { /* running list is best effort */ }
    }
    const apps = [...found].sort((a, b) => a.localeCompare(b));
    this.cache = { at: Date.now(), apps };
    return apps;
  }

  invalidate(): void { this.cache = null; }

  async resolveApp(spoken: string): Promise<{ app: string | null; candidates: string[]; score: number }> {
    const want = normalize(spoken);
    if (!want || want.length > 60) return { app: null, candidates: [], score: 0 };
    const apps = await this.listInstalledApps();
    const byNorm = new Map(apps.map((a) => [normalize(a), a] as const));

    const exact = byNorm.get(want);
    if (exact) return { app: exact, candidates: [exact], score: 1 };

    const alias = APP_ALIASES[want];
    if (alias && byNorm.has(normalize(alias))) return { app: byNorm.get(normalize(alias))!, candidates: [alias], score: 0.99 };

    const w = words(want);
    if (w.some((x) => x.length >= 3)) {
      const subset = apps.filter((a) => { const aw = new Set(words(a)); return w.every((x) => aw.has(x)); });
      if (subset.length === 1) return { app: subset[0], candidates: subset, score: 0.95 };
      if (subset.length > 1) return { app: null, candidates: subset.slice(0, 5), score: 0.95 };
    }

    const scored = apps.map((a) => ({ a, s: jaroWinkler(normalize(a), want) })).sort((x, y) => y.s - x.s);
    const top = scored[0];
    if (top && top.s >= JW_THRESHOLD && !(scored[1] && scored[1].s >= JW_THRESHOLD && scored[1].s === top.s)) {
      return { app: top.a, candidates: [top.a], score: Number(top.s.toFixed(3)) };
    }
    return { app: null, candidates: scored.filter((x) => x.s >= 0.8).slice(0, 3).map((x) => x.a), score: top ? Number(top.s.toFixed(3)) : 0 };
  }
}
