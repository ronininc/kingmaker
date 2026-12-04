// FIND THE TOOLS — what exists for this goal, what is already on this Mac, and which ones the starter
// pipeline will drive.
//
// Sources, in order of trust: this Mac itself (the app bundle or binary is there), the Homebrew cask registry
// (read from brew's local API cache: version and download host, no web search), and Solomon's toolchain
// records (toolchain-data.ts, each with the source it was verified from). Live web search is not used here: it
// was bot-blocked on 2026-10-07, and web research is moving to the operator's signed-in Chrome.
//
// Picking is per role, in the order the goal's domain needs them: a tool Solomon can drive headless, preferring
// one the operator named, then one already installed, then a stable one over an alpha. One alpha app with a
// recipe (ArtCraft) may run BESIDE the stable pick as an evaluation for complex jobs, never instead of it.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { ARTCRAFT_APP_IDS, resolveArtcraftApp, type ArtcraftAppId } from '../artcraft/artcraft-apps.js';
import { STUDIO_RECIPES } from './recipes.js';
import type { FoundTool } from './store.js';
import { STUDIO_TOOLCHAIN, type StudioDomain, type StudioRole, type StudioToolRecord } from './toolchain-data.js';

export interface DiscoveryDeps {
  exists(path: string): boolean;
  /** cask token → version, from brew's registry. Empty when brew is not available. */
  brewCaskVersions(casks: string[]): Promise<Record<string, string>>;
  /** An installed command-line tool (ArtCraft CLIs: through the ArtCraft adapter's resolver). */
  installedCliBin(tool: StudioToolRecord): string | null;
}

export function brewBin(exists: (p: string) => boolean = existsSync): string | null {
  return ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'].find((p) => exists(p)) ?? null;
}

export const LIVE_DISCOVERY_DEPS: DiscoveryDeps = {
  exists: existsSync,
  brewCaskVersions: (casks) => new Promise((resolve) => {
    const brew = brewBin();
    if (!brew || casks.length === 0) return resolve({});
    execFile(brew, ['info', '--cask', '--json=v2', ...casks], {
      timeout: 30_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
      env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ANALYTICS: '1' },
    }, (error, stdout) => {
      if (error && !stdout) return resolve({});
      try {
        const out: Record<string, string> = {};
        for (const c of (JSON.parse(String(stdout)).casks ?? []) as Array<{ token?: string; version?: string }>) if (c.token && c.version) out[c.token] = c.version;
        resolve(out);
      } catch { resolve({}); }
    });
  }),
  // ArtCraft CLIs are found the way Solomon's ArtCraft adapter finds them (its resolver is the one source of truth).
  installedCliBin: (tool) => {
    if (!(ARTCRAFT_APP_IDS as readonly string[]).includes(tool.id)) return null;
    const install = resolveArtcraftApp(tool.id as ArtcraftAppId);
    return install.ok ? install.bin : null;
  },
};

export interface DiscoveryInput { domain: StudioDomain; named: StudioToolRecord[]; roles: StudioRole[] }

/** Is this record relevant to the goal at all? */
function relevant(tool: StudioToolRecord, input: DiscoveryInput): boolean {
  return input.domain.roles.includes(tool.role) || input.roles.includes(tool.role) || input.named.some((n) => n.id === tool.id);
}

export async function discoverTools(input: DiscoveryInput, deps: DiscoveryDeps = LIVE_DISCOVERY_DEPS, catalog: readonly StudioToolRecord[] = STUDIO_TOOLCHAIN): Promise<FoundTool[]> {
  const records = catalog.filter((t) => relevant(t, input));
  const casks = records.flatMap((t) => (t.install.kind === 'brew-cask' ? [t.install.cask] : []));
  const versions = await deps.brewCaskVersions(casks).catch(() => ({} as Record<string, string>));
  const roleOrder = [...new Set([...input.named.map((t) => t.role), ...input.domain.roles, ...input.roles])];

  const found: FoundTool[] = records.map((t) => {
    const cliBin = t.install.kind === 'github-cli-zip' ? deps.installedCliBin(t) : null;
    const bin = cliBin ?? t.detect.bins.find((b) => deps.exists(b)) ?? null;
    const installed = Boolean(bin) || t.detect.apps.some((a) => deps.exists(a));
    const registry = t.install.kind === 'brew-cask'
      ? { version: versions[t.install.cask] ?? null, from: versions[t.install.cask] ? `Homebrew cask "${t.install.cask}"` : 'Homebrew registry not readable here' }
      : t.install.kind === 'github-cli-zip'
        ? { version: t.install.version, from: `GitHub ${t.install.repo} release v${t.install.version} (checked ${t.verified.at})` }
        : null;
    const drivable = Boolean(t.driver && STUDIO_RECIPES[t.driver]);
    return {
      id: t.id, name: t.name, role: t.role, standsInFor: t.standsInFor, license: t.license, source: t.source, maturity: t.maturity,
      installed, bin, registry, drivable, picked: false, why: '', note: t.note ?? null,
    };
  });

  const byId = new Map(records.map((t) => [t.id, t] as const));
  const named = new Set(input.named.map((t) => t.id));
  for (const role of roleOrder) {
    const candidates = found.filter((f) => f.role === role && f.drivable);
    const stable = candidates.filter((f) => f.maturity === 'stable');
    const rank = (f: FoundTool) => (named.has(f.id) ? 0 : 4) + (f.installed ? 0 : 2) + (f.maturity === 'stable' ? 0 : 1);
    const pick = [...(stable.length ? stable : candidates)].sort((a, b) => rank(a) - rank(b))[0];
    if (pick && !pick.picked) {
      pick.picked = true;
      pick.why = named.has(pick.id) ? 'you named it' : pick.installed ? `already on this Mac; the ${role} step` : `the ${role} step; not installed yet, so I'll ask before installing it`;
    }
    const alpha = candidates.find((f) => f.maturity === 'alpha' && !f.picked);
    if (alpha && pick && alpha !== pick && !found.some((f) => f.picked && f.maturity === 'alpha')) {
      alpha.picked = true;
      alpha.why = `evaluated beside ${pick.name} for complex jobs (ArtCraft is early alpha; it never replaces a working tool)`;
    }
  }
  for (const f of found) {
    if (f.picked) continue;
    const rec = byId.get(f.id);
    f.why = !f.drivable
      ? (rec?.note ?? 'no headless recipe for it yet, so it is listed, not driven')
      : 'another tool covers this step';
  }
  return found;
}
