// GOVERNED PLUGIN SURFACE — the Hermes "plugin system" part, WRAPPED natively
// (SOLOMON_HERMES_ADOPTION_PLAN.md §4: WRAP "Governed extension surface"). A plugin is third-party code, so
// loading one crosses four gates, all fail-closed, before a single line of it runs:
//   1. MANIFEST — strict shape (id / version / capabilities / permissions / entry / sha256); anything
//      malformed or unknown is refused.
//   2. PERMISSIONS — an ALLOWLIST, not a denylist: a plugin may declare only side-effect-free, read-scoped
//      permissions. Anything else (network, database, filesystem write, credentials, money, shell, or any
//      permission this surface does not know) refuses the load.
//   3. INTEGRITY — the entry file must hash to the manifest's sha256 (pinned bytes) and pass the static
//      behavioural screen; BOTH are re-checked at every invoke, because the plugin dir stays writable.
//   4. CAPABILITY GRANT — an injected authorizer (identity / capability permission / policy) must grant every
//      capability the plugin declares for this principal. No authorizer → nothing loads.
// Execution reuses the node-pack containment (child process, scrubbed env, code generation disabled, hard
// timeout) and reports that containment level verbatim — it is NOT an OS sandbox and never claims to be.
// A loaded plugin capability can be handed to the governed subagent orchestrator as an executor.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { describeScreening, runNodePackContained, screenNodePackSource, type NodePackContainment } from './node-pack-containment.js';
import type { Principal, SubtaskExecutor, GovernanceDecision } from './governed-subagent-orchestrator.js';

export const PLUGIN_MANIFEST_FILE = 'solomon-plugin.json';

/** The ONLY permissions a plugin may declare. Everything else is refused (fail-closed allowlist). */
export const PLUGIN_ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(['compute_only', 'read_upload_context', 'projection_readonly', 'crm_readonly']);

export interface GovernedPluginManifest {
  id: string;
  version: string;
  displayName: string;
  capabilities: string[];
  permissions: string[];
  entry: string;
  sha256: string;
}

export type PluginGrant = (manifest: GovernedPluginManifest, capability: string, principal: Principal) => GovernanceDecision | Promise<GovernanceDecision>;

export interface PluginInvocation { value: unknown; containment: NodePackContainment; capability: string; pluginId: string; entrySha256: string }

export interface GovernedPlugin {
  manifest: GovernedPluginManifest;
  dir: string;
  grantedCapabilities: string[];
  invoke(capability: string, input: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<PluginInvocation>;
}

const ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const CAP_RE = /^[a-z0-9][a-z0-9.:-]{1,80}$/;

export function validatePluginManifest(raw: unknown): GovernedPluginManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('FAIL_CLOSED: plugin manifest is not an object.');
  const m = raw as Record<string, unknown>;
  const str = (k: string): string => {
    const v = m[k];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`FAIL_CLOSED: plugin manifest is missing "${k}".`);
    return v.trim();
  };
  const arr = (k: string, re?: RegExp): string[] => {
    const v = m[k];
    if (!Array.isArray(v) || !v.length || v.some((x) => typeof x !== 'string' || !x.trim() || (re && !re.test(x.trim())))) throw new Error(`FAIL_CLOSED: plugin manifest field "${k}" must be a non-empty array of valid strings.`);
    return [...new Set(v.map((x) => String(x).trim()))];
  };
  const manifest: GovernedPluginManifest = {
    id: str('id'), version: str('version'), displayName: str('displayName'),
    capabilities: arr('capabilities', CAP_RE), permissions: arr('permissions'), entry: str('entry'), sha256: str('sha256').toLowerCase(),
  };
  if (!ID_RE.test(manifest.id)) throw new Error('FAIL_CLOSED: plugin id must be a lowercase slug.');
  if (manifest.entry !== basename(manifest.entry) || !manifest.entry.endsWith('.mjs')) throw new Error('FAIL_CLOSED: plugin entry must be a bare .mjs file inside the plugin directory.');
  if (!/^[0-9a-f]{64}$/.test(manifest.sha256)) throw new Error('FAIL_CLOSED: plugin sha256 must be a 64-hex digest.');
  const refused = manifest.permissions.filter((p) => !PLUGIN_ALLOWED_PERMISSIONS.has(p));
  if (refused.length) throw new Error(`FAIL_CLOSED: plugin "${manifest.id}" declares permissions outside the allowlist: ${refused.join(', ')}.`);
  return manifest;
}

function checkEntry(dir: string, manifest: GovernedPluginManifest): { entryPath: string; source: string; sha: string } {
  const entryPath = join(dir, manifest.entry);
  if (!existsSync(entryPath) || !statSync(entryPath).isFile()) throw new Error(`FAIL_CLOSED: plugin "${manifest.id}" entry is missing.`);
  const bytes = readFileSync(entryPath);
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (sha !== manifest.sha256) throw new Error(`FAIL_CLOSED: plugin "${manifest.id}" entry hash does not match its manifest.`);
  const source = bytes.toString('utf8');
  const screening = screenNodePackSource(source);
  if (screening.refused) throw new Error(`FAIL_CLOSED: plugin "${manifest.id}" uses dangerous APIs and was refused: ${describeScreening(screening)}.`);
  return { entryPath, source, sha };
}

/** Load a plugin directory through all four gates. Throws FAIL_CLOSED on any failure; nothing runs until invoke. */
export async function loadGovernedPlugin(dirInput: string, opts: { principal: Principal; grant?: PluginGrant }): Promise<GovernedPlugin> {
  const dir = resolve(dirInput);
  const manifestPath = join(dir, PLUGIN_MANIFEST_FILE);
  if (!existsSync(manifestPath)) throw new Error(`FAIL_CLOSED: ${PLUGIN_MANIFEST_FILE} is missing from ${dir}.`);
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch { throw new Error('FAIL_CLOSED: plugin manifest is not valid JSON.'); }
  const manifest = validatePluginManifest(raw);
  checkEntry(dir, manifest);
  if (!opts.grant) throw new Error('FAIL_CLOSED: no capability authorizer was supplied, so no plugin may load.');
  const granted: string[] = [];
  for (const capability of manifest.capabilities) {
    let d: GovernanceDecision;
    try { d = await opts.grant(manifest, capability, opts.principal); }
    catch (error) { d = { allowed: false, reason: `authorizer error: ${error instanceof Error ? error.message : String(error)}` }; }
    if (!d?.allowed) throw new Error(`FAIL_CLOSED: capability "${capability}" of plugin "${manifest.id}" was not granted: ${d?.reason ?? 'no decision'}.`);
    granted.push(capability);
  }
  return {
    manifest, dir, grantedCapabilities: granted,
    async invoke(capability, input, invokeOpts = {}) {
      if (!granted.includes(capability)) throw new Error(`FAIL_CLOSED: plugin "${manifest.id}" has no granted capability "${capability}".`);
      // Re-verify the bytes that will actually load (the directory stays writable after load).
      const { entryPath, source, sha } = checkEntry(dir, manifest);
      const contained = await runNodePackContained({
        entryPath,
        payload: { capability, input: input ?? {}, uploadedContext: { files: [], contextText: '' }, internetMode: 'OFF' },
        screening: screenNodePackSource(source),
        timeoutMs: invokeOpts.timeoutMs,
      });
      return { value: contained.value, containment: contained.containment, capability, pluginId: manifest.id, entrySha256: sha };
    },
  };
}

/** Expose a granted plugin capability to the governed subagent orchestrator. */
export function pluginExecutor(plugin: GovernedPlugin, capability: string, opts: { timeoutMs?: number } = {}): SubtaskExecutor<Record<string, unknown>, PluginInvocation> {
  return async (task, ctx) => {
    if (ctx.signal.aborted) throw new Error('cancelled before plugin start');
    const out = await plugin.invoke(capability, task.input ?? {}, { timeoutMs: opts.timeoutMs ?? task.timeoutMs });
    return { output: out, usageUnits: 1 };
  };
}
