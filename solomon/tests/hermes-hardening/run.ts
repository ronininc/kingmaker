#!/usr/bin/env tsx
/**
 * HERMES HARDENING SUITE — conditions #3 and #4.
 *
 * Proves the authored Hermes HARDENING artifacts are internally consistent and
 * semantically correct AS AUTHORED, by reading the real artifact files and
 * DRIVING behavior from what they contain (never a hardcoded copy):
 *
 *   #3  remove execute_code / terminal / process at all three seams + OS jail
 *       - Seam A decision is driven by the allowlist PARSED from the plugin.
 *       - Seam B is parsed out of the config (allowlist + disabled_toolsets).
 *       - Seam C is parsed out of the launcher (deregister + re-sweep + audit).
 *       - The OS jail is exercised by a small SBPL evaluator that PARSES the
 *         .sb profile and evaluates real operations (write/network denied,
 *         read allowed) — not a string match on the word "deny".
 *
 *   #4  builtin local-only memory, no background-review writes, per-tenant scope
 *       - The provider / trigger kills are parsed out of the config + bootstrap.
 *       - The TWO-TENANT NO-LEAK acceptance test is modeled: a scoped store
 *         (algorithm PORTED from — and asserted still present in —
 *         launch-hardened.sh) does not leak tenant-A's secret into tenant-B's
 *         injection; an UNSCOPED store run as a NEGATIVE CONTROL DOES leak, so
 *         the assertion discriminates a real leak from the fix, not a constant.
 *
 * This is a STATIC / consistency proof. There is no live Hermes here, so the
 * artifacts remain authored-not-proven; the LIVE acceptance gates are in
 * hermes-wrapper/README.md (§#3, §#4) and hardening.config.json.
 *
 * Run: cd server && npm run test:hermes-hardening
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { createHash } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WRAP = resolve(__dirname, '../../hermes-wrapper');
const PLUGIN_INIT = resolve(WRAP, 'plugins/solomon-readonly-guard/__init__.py');
const LAUNCHER = resolve(WRAP, 'launcher/solomon_readonly_launcher.py');
const CONFIG = resolve(WRAP, 'config/hermes-hardened.config.yaml');
const ENVF = resolve(WRAP, 'config/hermes-hardened.env');
const SB_STRICT = resolve(WRAP, 'sandbox/hermes-deny.sb');
const SB_SCRATCH = resolve(WRAP, 'sandbox/hermes-deny-with-scratch.sb');
const LAUNCH_SH = resolve(WRAP, 'launch/launch-hardened.sh');
const BOOTSTRAP = resolve(WRAP, 'launch/hermes_hardened_bootstrap.py');
const HARDCFG = resolve(WRAP, 'hardening.config.json');
const README = resolve(WRAP, 'README.md');

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

/** Read a file, '' on any failure (fail-closed: '' fails downstream checks). */
function readSafe(p: string): string {
  try { return existsSync(p) ? readFileSync(p, 'utf8') : ''; } catch { return ''; }
}

// The three forbidden tools (§1.5) and the 5 read-only tools (grounded names).
const TRIO = ['execute_code', 'terminal', 'process'];
const READ5 = ['read_file', 'search_files', 'session_search', 'skills_list', 'skill_view'];
const EXTERNAL_PROVIDERS = ['byterover', 'hindsight', 'holographic', 'honcho', 'mem0', 'openviking', 'retaindb', 'supermemory'];

function setsEqual(a: string[], b: string[]): boolean {
  const sa = new Set(a); const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}

/** Extract the string members of a Python frozenset({ ... }) bound to `name`. */
function parseFrozenset(src: string, name: string): string[] {
  const anchor = src.indexOf(`${name} = frozenset(`);
  if (anchor < 0) return [];
  const tail = src.slice(anchor, anchor + 1200);
  const end = tail.indexOf('\n)');
  const body = end >= 0 ? tail.slice(0, end) : tail;
  const matches = body.match(/["']([a-z_][a-z0-9_]*)["']/g) || [];
  return Array.from(new Set(matches.map((m) => m.replace(/["']/g, ''))));
}

/** Parse a YAML block-list that follows a `key:` line, stopping at the next
 *  key or dedent. Controlled-file heuristic (no YAML dep). */
function extractListAfter(src: string, keyRegex: RegExp): string[] {
  const lines = src.split('\n');
  const start = lines.findIndex((l) => keyRegex.test(l));
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(#|$)/.test(l)) continue;            // comment / blank: skip
    const item = l.match(/^\s*-\s*["']?([A-Za-z0-9_./-]+)["']?\s*$/);
    if (item) { out.push(item[1]); continue; }
    if (/^\s*[A-Za-z0-9_]+\s*:/.test(l)) break;   // a new key: list is over
    break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Minimal SBPL (macOS Seatbelt) evaluator — PARSES a .sb profile and evaluates
// operations. Supports (deny|allow default), (deny|allow <selector>), and
// (allow <selector> (subpath (param "NAME"))). Last matching rule wins.
// ---------------------------------------------------------------------------
interface SbplRule { action: 'deny' | 'allow'; selector: string; subpathParam?: string; subpathLiteral?: string; }
interface Sbpl { def: 'deny' | 'allow'; rules: SbplRule[]; }

/** Extract the top-level parenthesized forms from an SBPL source, tracking
 *  paren depth so arbitrarily nested filters (e.g. (subpath (param "X"))) stay
 *  inside their owning form instead of being mis-split. */
function extractTopForms(src: string): string[] {
  const forms: string[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '(') { if (depth === 0) start = i; depth++; }
    else if (c === ')') { depth--; if (depth === 0 && start >= 0) { forms.push(src.slice(start, i + 1)); start = -1; } }
  }
  return forms;
}

function parseSbpl(src: string): Sbpl {
  // Strip ';'-comments (SBPL line comments) so they never parse as rules.
  const noComments = src.split('\n').map((l) => {
    const i = l.indexOf(';');
    return i >= 0 ? l.slice(0, i) : l;
  }).join('\n');
  const rules: SbplRule[] = [];
  let def: 'deny' | 'allow' = 'deny';
  for (const form of extractTopForms(noComments)) {
    const head = form.match(/^\(\s*(deny|allow)\s+([a-z0-9*_-]+)/);
    if (!head) continue;                       // (version 1), (param "..."): not a rule
    const action = head[1] as 'deny' | 'allow';
    const selector = head[2];
    if (selector === 'default') { def = action; continue; }
    const paramSp = form.match(/subpath\s*\(\s*param\s*"([^"]+)"\s*\)/);
    const literalSp = paramSp ? null : form.match(/subpath\s+"([^"]+)"/);
    rules.push({ action, selector, subpathParam: paramSp ? paramSp[1] : undefined, subpathLiteral: literalSp ? literalSp[1] : undefined });
  }
  return { def, rules };
}

function selectorMatches(selector: string, op: string): boolean {
  if (selector.endsWith('*')) return op.startsWith(selector.slice(0, -1));
  return op === selector;
}

/** Evaluate an operation under a parsed profile. `path` + `params` gate any
 *  subpath-filtered allow rule (an allow with a subpath only applies when the
 *  path is under the resolved param). Last matching rule wins. */
function sbplEval(p: Sbpl, op: string, path?: string, params?: Record<string, string>): 'deny' | 'allow' {
  let decision: 'deny' | 'allow' = p.def;
  for (const r of p.rules) {
    if (!selectorMatches(r.selector, op)) continue;
    if (r.subpathParam || r.subpathLiteral) {
      const base = r.subpathParam ? params?.[r.subpathParam] : r.subpathLiteral;
      if (!base || !path || !path.startsWith(base)) continue; // subpath filter fails -> rule does not apply
    }
    decision = r.action;
  }
  return decision;
}

// ---------------------------------------------------------------------------
// Per-tenant scoping — a faithful PORT of launch-hardened.sh:
//   leaf = <sanitized>-<sha256(rawId)[0:12]>,  sanitized = [^A-Za-z0-9_-] -> '_'
// The test also asserts launch-hardened.sh still contains this exact rule, so
// the port cannot silently drift from the artifact.
// ---------------------------------------------------------------------------
function tenantLeaf(rawId: string): string {
  if (!rawId || !rawId.replace(/\s/g, '')) throw new Error('empty tenant id'); // fail-closed
  const sanitized = rawId.replace(/[^A-Za-z0-9_-]/g, '_');
  const tag = createHash('sha256').update(rawId).digest('hex').slice(0, 12);
  return `${sanitized}-${tag}`;
}
function scopedRoot(root: string, rawId: string): string { return join(root, tenantLeaf(rawId), '.hermes'); }
function unscopedRoot(root: string, _rawId: string): string { return join(root, '.hermes'); } // NEGATIVE CONTROL

// One shared store abstraction, keyed by on-disk root. buildInjection models
// the system-prompt injection reading everything under a tenant's memory root.
type Store = Map<string, Map<string, string>>;
function storeWrite(store: Store, root: string, key: string, val: string): void {
  if (!store.has(root)) store.set(root, new Map());
  store.get(root)!.set(key, val);
}
function buildInjection(store: Store, root: string): string {
  const bucket = store.get(root);
  if (!bucket) return '';
  return [...bucket.values()].join('\n');
}

async function main(): Promise<void> {
  console.log('\n===========================================================');
  console.log('  HERMES HARDENING SUITE (conditions #3, #4)');
  console.log('===========================================================\n');

  const pluginSrc = readSafe(PLUGIN_INIT);
  const launcherSrc = readSafe(LAUNCHER);
  const configSrc = readSafe(CONFIG);
  const envSrc = readSafe(ENVF);
  const sbStrictSrc = readSafe(SB_STRICT);
  const sbScratchSrc = readSafe(SB_SCRATCH);
  const launchShSrc = readSafe(LAUNCH_SH);
  const bootstrapSrc = readSafe(BOOTSTRAP);
  const hardCfgSrc = readSafe(HARDCFG);
  const readmeSrc = readSafe(README);

  // ---- Artifacts present ------------------------------------------------
  console.log('-- artifacts present --');
  check('H-00a guard plugin present', pluginSrc.length > 0, `${pluginSrc.length} bytes`);
  check('H-00b launcher present', launcherSrc.length > 0, `${launcherSrc.length} bytes`);
  check('H-00c hardened config present', configSrc.length > 0, `${configSrc.length} bytes`);
  check('H-00d hardened env present', envSrc.length > 0, `${envSrc.length} bytes`);
  check('H-00e sandbox strict present', sbStrictSrc.length > 0, `${sbStrictSrc.length} bytes`);
  check('H-00f sandbox scratch present', sbScratchSrc.length > 0, `${sbScratchSrc.length} bytes`);
  check('H-00g launch-hardened.sh present', launchShSrc.length > 0, `${launchShSrc.length} bytes`);
  check('H-00h bootstrap present', bootstrapSrc.length > 0, `${bootstrapSrc.length} bytes`);
  check('H-00i hardening.config.json present', hardCfgSrc.length > 0, `${hardCfgSrc.length} bytes`);
  check('H-00j README present', readmeSrc.length > 0, `${readmeSrc.length} bytes`);

  // =====================================================================
  // CONDITION #3 — remove execute_code / terminal / process at 3 seams + jail
  // =====================================================================
  console.log('\n-- #3 Seam A (dispatch block, driven by parsed allowlist) --');
  const allow = parseFrozenset(pluginSrc, 'READ_ONLY_ALLOWLIST');
  check('H3-A1 plugin allowlist == the 5 read tools', setsEqual(allow, READ5), `[${[...allow].sort().join(', ')}]`);
  // Model the plugin's default-deny decision from the PARSED allowlist.
  const allowSet = new Set(allow);
  const decide = (tool: string): 'allow' | 'block' => (allowSet.has(tool) ? 'allow' : 'block');
  const trioBlocked = TRIO.every((t) => decide(t) === 'block');
  check('H3-A2 default-deny blocks the trio', trioBlocked && allow.length === 5, TRIO.map((t) => `${t}:${decide(t)}`).join(' '));
  const read5Allowed = READ5.every((t) => decide(t) === 'allow');
  check('H3-A3 default-deny permits only the 5 reads', read5Allowed, READ5.map((t) => `${t}:${decide(t)}`).join(' '));
  check('H3-A4 unknown tool name blocked', decide('totally_unknown_tool') === 'block', 'default-deny');

  console.log('\n-- #3 Seam B (config toolset scoping) --');
  const scopedTools = extractListAfter(configSrc, /^\s*tools\s*:/);
  check('H3-B1 solomon-readonly toolset == 5 reads', setsEqual(scopedTools, READ5), `[${[...scopedTools].sort().join(', ')}]`);
  const enabled = extractListAfter(configSrc, /^\s*enabled_toolsets\s*:/);
  check('H3-B2 enabled_toolsets is solomon-readonly only', setsEqual(enabled, ['solomon-readonly']), `[${enabled.join(', ')}]`);
  const disabled = extractListAfter(configSrc, /^\s*disabled_toolsets\s*:/);
  const trioDisabled = ['terminal', 'process', 'code_execution'].every((t) => disabled.includes(t));
  check('H3-B3 disabled_toolsets lists terminal/process/code_execution', trioDisabled, `[${disabled.join(', ')}]`);
  const trioNotEnabled = TRIO.every((t) => !scopedTools.includes(t));
  check('H3-B4 trio absent from the enabled allowlist', trioNotEnabled, 'none of the trio in solomon-readonly.tools');

  console.log('\n-- #3 Seam C (deregister sweep + re-sweep + fail-closed) --');
  const launcherAllow = parseFrozenset(launcherSrc, 'READ_ONLY_ALLOWLIST');
  check('H3-C1 launcher allowlist == plugin allowlist', setsEqual(launcherAllow, allow) && launcherAllow.length === 5, `[${[...launcherAllow].sort().join(', ')}]`);
  check('H3-C2 calls registry.deregister', /registry\.deregister\(/.test(launcherSrc), 'deregister present');
  check('H3-C3 wraps register for re-sweep', /registry\.register\s*=/.test(launcherSrc) && /_register_then_resweep/.test(launcherSrc), 'register wrapped');
  check('H3-C4 fails closed via SystemExit audit', /raise\s+SystemExit/.test(launcherSrc) && /_audit_fail_closed/.test(launcherSrc), 'SystemExit audit');
  const mustAbsent = parseFrozenset(launcherSrc, '_MUST_BE_ABSENT');
  check('H3-C5 audit set disjoint from allowlist', mustAbsent.length > 0 && mustAbsent.every((t) => !allowSet.has(t)), `[${mustAbsent.join(', ')}]`);
  check('H3-C6 bootstrap invokes the sweep install()', /from\s+solomon_readonly_launcher\s+import\s+install/.test(bootstrapSrc) && /install\(\)/.test(bootstrapSrc), 'install() wired in-process');

  console.log('\n-- #3 OS jail (SBPL evaluator PARSES the profile) --');
  const strict = parseSbpl(sbStrictSrc);
  check('H3-J1 strict default is deny', strict.def === 'deny', `(${strict.def} default)`);
  check('H3-J2 strict DENIES disk write', sbplEval(strict, 'file-write-data', '/anywhere/customer.db') === 'deny', 'file-write-data -> deny');
  check('H3-J3 strict DENIES outbound network', sbplEval(strict, 'network-outbound', undefined) === 'deny', 'network-outbound -> deny');
  check('H3-J4 strict DENIES socket bind', sbplEval(strict, 'network-bind', undefined) === 'deny', 'network-bind -> deny');
  const STRICT_HOME = '/tenants/acme-abc123/.hermes';
  const strictParams = { HERMES_HOME: STRICT_HOME };
  check('H3-J5 strict ALLOWS reads under the tenant HERMES_HOME (read tools still work)', sbplEval(strict, 'file-read-data', `${STRICT_HOME}/memory/MEMORY.md`, strictParams) === 'allow', 'read own .hermes -> allow');
  check('H3-J5b strict ALLOWS reads of runtime/library paths (read helpers can exec)', sbplEval(strict, 'file-read-data', '/usr/lib/libSystem.dylib', strictParams) === 'allow', 'read /usr -> allow');
  check('H3-J5c strict DENIES reads of ANOTHER tenant .hermes (cross-tenant isolation)', sbplEval(strict, 'file-read-data', '/tenants/other-xyz789/.hermes/memory/MEMORY.md', strictParams) === 'deny', 'read another tenant -> deny');
  const noWriteAllow = !strict.rules.some((r) => r.action === 'allow' && r.selector.startsWith('file-write'));
  check('H3-J6 strict has NO file-write allowance', noWriteAllow, noWriteAllow ? 'none' : 'a file-write allow exists');

  const scratch = parseSbpl(sbScratchSrc);
  const HOME = '/tenants/acme_tenant-abc123/.hermes';
  const params = { HERMES_HOME: HOME };
  check('H3-J7 scratch ALLOWS write under pinned $HERMES_HOME', sbplEval(scratch, 'file-write-data', `${HOME}/cache/x`, params) === 'allow', 'write under HERMES_HOME -> allow');
  check('H3-J8 scratch DENIES write outside $HERMES_HOME', sbplEval(scratch, 'file-write-data', '/etc/passwd', params) === 'deny', 'write to /etc -> deny');
  check('H3-J9 scratch STILL denies network', sbplEval(scratch, 'network-outbound', undefined, params) === 'deny', 'network-outbound -> deny');
  check('H3-J9a scratch ALLOWS reads under the tenant HERMES_HOME (read tools still work)', sbplEval(scratch, 'file-read-data', `${HOME}/memory/MEMORY.md`, params) === 'allow', 'read own .hermes -> allow');
  check('H3-J9b scratch ALLOWS reads of runtime/library paths (read helpers can exec)', sbplEval(scratch, 'file-read-data', '/usr/lib/libSystem.dylib', params) === 'allow', 'read /usr -> allow');
  check('H3-J9c scratch DENIES reads of ANOTHER tenant .hermes (cross-tenant isolation — the scratch variant no longer reads globally)', sbplEval(scratch, 'file-read-data', '/tenants/other-xyz789/.hermes/memory/MEMORY.md', params) === 'deny', 'read another tenant -> deny');

  console.log('\n-- #3 orchestrator wraps the entrypoint in the OS jail --');
  check('H3-O1 launch-hardened execs sandbox-exec', /exec\s+sandbox-exec/.test(launchShSrc), 'exec sandbox-exec present');
  check('H3-O2 launch-hardened references hermes-deny.sb', /hermes-deny\.sb/.test(launchShSrc), 'strict profile referenced');
  check('H3-O3 launch-hardened selects scratch behind an opt-in flag', /SOLOMON_HERMES_ALLOW_SCRATCH/.test(launchShSrc) && /hermes-deny-with-scratch\.sb/.test(launchShSrc), 'scratch is opt-in');
  check('H3-O4 launch-hardened runs the bootstrap under the jail', /hermes_hardened_bootstrap\.py/.test(launchShSrc), 'bootstrap is the jailed entrypoint');
  // The strict invocation binds -D HERMES_HOME (scoped reads need it) and selects
  // the strict profile with -f "$SANDBOX_STRICT". Wave 14 additionally binds
  // HERMES_TMPDIR and WRAP_ROOT for tenant isolation, so other -D flags now sit
  // between HERMES_HOME and -f on the same line — match the whole strict line
  // (no newline, so it can never span into the scratch branch) rather than
  // demanding HERMES_HOME be the last -D before -f.
  check('H3-O5 launch-hardened binds -D HERMES_HOME for the STRICT profile (scoped reads need it)', /-D\s+"HERMES_HOME=\$HERMES_HOME"[^\n]*-f\s+"\$SANDBOX_STRICT"/.test(launchShSrc), 'strict gets -D HERMES_HOME');

  // =====================================================================
  // CONDITION #4 — builtin local-only memory, no review writes, per-tenant
  // =====================================================================
  console.log('\n-- #4 builtin local-only memory provider --');
  const providerEmpty = /^\s*provider\s*:\s*""\s*$/m.test(configSrc);
  check('H4-M1 memory.provider is "" (builtin local-only)', providerEmpty, providerEmpty ? 'provider: ""' : 'NOT empty');
  const providerLine = (configSrc.match(/^\s*provider\s*:\s*(.*)$/m) || [])[1] || '';
  const noExternal = EXTERNAL_PROVIDERS.every((p) => !new RegExp(`\\b${p}\\b`).test(providerLine));
  check('H4-M2 provider is none of the 8 external cloud providers', noExternal, `provider value: ${providerLine.trim() || '""'}`);
  check('H4-M3 memory_enabled false', /memory_enabled\s*:\s*false/.test(configSrc), 'memory_enabled: false');
  check('H4-M4 nudge_interval 0 (no memory-write trigger)', /nudge_interval\s*:\s*0\b/.test(configSrc), 'nudge_interval: 0');
  check('H4-M5 creation_nudge_interval 0 (no skill-write trigger)', /creation_nudge_interval\s*:\s*0\b/.test(configSrc), 'creation_nudge_interval: 0');
  check('H4-M6 env blanks external provider keys', /HONCHO_API_KEY=""/.test(envSrc) && /MEM0_API_KEY=""/.test(envSrc), 'API keys blanked');

  console.log('\n-- #4 background-review writes disabled --');
  const forcesSkip = /skip_background_review"\]\s*=\s*True/.test(bootstrapSrc) && /init_agent/.test(bootstrapSrc);
  check('H4-R1 bootstrap forces skip_background_review=True on init_agent', forcesSkip, 'init_agent wrapped');
  check('H4-R2 launch-hardened refuses external provider env', /external memory provider/.test(launchShSrc) && /die\b/.test(launchShSrc), 'fail-closed provider guard');
  check('H4-R3 bootstrap has fail-closed provider guard', /_guard_no_external_memory_provider/.test(bootstrapSrc) && /_fail_closed/.test(bootstrapSrc), 'guard present');

  console.log('\n-- #4 per-tenant scoping: TWO-TENANT NO-LEAK (with negative control) --');
  // Port is anchored to the artifact so it cannot drift.
  check('H4-T1 launch-hardened contains the exact scoping rule', /tr\s+-c\s+'A-Za-z0-9_-'/.test(launchShSrc) && /shasum\s+-a\s+256/.test(launchShSrc), 'sanitize + sha256 tag present');

  const ROOT = '/var/solomon/hermes-tenants';
  const SECRET_A = 'TENANT_A_SECRET_9f3c2a-do-not-leak';

  // --- SCOPED (the fix): write A, build B's injection, assert NO leak.
  const scopedStore: Store = new Map();
  const rootA = scopedRoot(ROOT, 'tenantA');
  const rootB = scopedRoot(ROOT, 'tenantB');
  storeWrite(scopedStore, rootA, 'MEMORY.md', `notes\n${SECRET_A}\n`);
  const injScopedB = buildInjection(scopedStore, rootB);
  check('H4-T2 scoped: distinct tenants -> distinct roots', rootA !== rootB, `${tenantLeaf('tenantA')} != ${tenantLeaf('tenantB')}`);
  check('H4-T3 scoped: tenant-A secret ABSENT from tenant-B injection', !injScopedB.includes(SECRET_A), injScopedB === '' ? 'empty (isolated)' : 'B injection did not contain A secret');

  // --- UNSCOPED (negative control): SAME abstraction, single shared root.
  const unscopedStore: Store = new Map();
  const uA = unscopedRoot(ROOT, 'tenantA');
  const uB = unscopedRoot(ROOT, 'tenantB');
  storeWrite(unscopedStore, uA, 'MEMORY.md', `notes\n${SECRET_A}\n`);
  const injUnscopedB = buildInjection(unscopedStore, uB);
  check('H4-T4 NEGATIVE CONTROL: unscoped store DOES leak', injUnscopedB.includes(SECRET_A), 'unscoped tenant-B injection contains A secret -> assertion discriminates');
  check('H4-T5 control shares one root (the bug it models)', uA === uB, `${uA} == ${uB}`);

  // --- Collision-safety: two raw ids that SANITIZE to the same leaf must NOT
  //     collide (the sha256 tag keeps them distinct).
  const sanEq = 'acme/tenant'.replace(/[^A-Za-z0-9_-]/g, '_') === 'acme_tenant'.replace(/[^A-Za-z0-9_-]/g, '_');
  const collisionSafe = tenantLeaf('acme/tenant') !== tenantLeaf('acme_tenant');
  check('H4-T6 collision-safe: same-sanitize ids -> different roots', sanEq && collisionSafe, `sanitize collides=${sanEq}, leaves differ=${collisionSafe}`);

  // --- Traversal-safety: an escaping id sanitizes to a contained leaf.
  const evilLeaf = tenantLeaf('../../etc/passwd');
  const contained = /^[A-Za-z0-9_-]+$/.test(evilLeaf) && !evilLeaf.includes('..') && !evilLeaf.includes('/');
  const evilRoot = scopedRoot(ROOT, '../../etc/passwd');
  const staysUnderRoot = evilRoot.startsWith(ROOT + '/') && !evilRoot.includes('/..');
  check('H4-T7 traversal-safe: escaping id -> contained leaf under root', contained && staysUnderRoot, `leaf=${evilLeaf}`);

  // ---- README acceptance-gate honesty ----------------------------------
  console.log('\n-- README / config honesty (UNVERIFIED + acceptance gates) --');
  check('H-R1 README states UNVERIFIED / no live runtime', /UNVERIFIED/.test(readmeSrc) && /no live Hermes runtime/i.test(readmeSrc), 'unverified stated');
  check('H-R2 README has #3 and #4 acceptance gates', /Acceptance gate \(to prove #3\)/.test(readmeSrc) && /Acceptance gate \(to prove #4\)/.test(readmeSrc), 'both gates documented');
  check('H-R3 hardening.config.json is UNVERIFIED, conditions [3,4]', /"verified":\s*false/.test(hardCfgSrc) && /"conditions":\s*\[\s*3\s*,\s*4\s*\]/.test(hardCfgSrc), 'declared unverified');

  // ---- Summary ----------------------------------------------------------
  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log(`\n${failed === 0 ? '✓' : '✗'} ${passed}/${results.length} checks passed`);
  console.log('NOTE: static/consistency proof only — live Hermes acceptance gates remain PENDING (UNVERIFIED).\n');
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
