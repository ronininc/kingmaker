#!/usr/bin/env tsx
/**
 * HERMES READ-ONLY WRAPPER SUITE
 * Proves the three authored Hermes read-only wrapper artifacts (conditions
 * #1 plugin, #2 launcher, #5 config) are internally consistent and
 * semantically correct AS AUTHORED. It reads the real artifact files and
 * drives every #1 decision from the allowlist PARSED OUT of the plugin source
 * (never a hardcoded copy) — so a wrong allowlist, a smuggled write tool, an
 * enabled MCP server, or a dropped fail-closed audit makes this suite fail.
 *
 * This is a STATIC / consistency proof. It does NOT stand in for the live
 * Hermes acceptance gate (see hermes-wrapper/README.md) — there is no live
 * Hermes runtime here, so the artifacts remain authored-not-proven.
 *
 * Run: cd server && npm run test:hermes-readonly-wrapper
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WRAP = resolve(__dirname, '../../hermes-wrapper');
const PLUGIN_INIT = resolve(WRAP, 'plugins/solomon-readonly-guard/__init__.py');
const PLUGIN_YAML = resolve(WRAP, 'plugins/solomon-readonly-guard/plugin.yaml');
const LAUNCHER = resolve(WRAP, 'launcher/solomon_readonly_launcher.py');
const CONFIG = resolve(WRAP, 'config/hermes-readonly.config.yaml');
const README = resolve(WRAP, 'README.md');

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

/** Read a file, returning '' on any failure (fail-closed: parsing '' yields no
 *  allowlist, which fails the allowlist checks rather than silently passing). */
function readSafe(p: string): string {
  try { return existsSync(p) ? readFileSync(p, 'utf8') : ''; } catch { return ''; }
}

/** Extract the string members of a Python `frozenset({ ... })` bound to `name`.
 *  Returns [] when the literal is absent — a fail-closed empty set. */
function parseFrozenset(src: string, name: string): string[] {
  const anchor = src.indexOf(`${name} = frozenset(`);
  if (anchor < 0) return [];
  // Take a bounded window after the anchor and pull every single/double-quoted
  // token up to the closing paren of the frozenset call.
  const tail = src.slice(anchor, anchor + 800);
  const end = tail.indexOf('\n)');
  const body = end >= 0 ? tail.slice(0, end) : tail;
  const matches = body.match(/["']([a-z_][a-z0-9_]*)["']/g) || [];
  return Array.from(new Set(matches.map((m) => m.replace(/["']/g, ''))));
}

const EXPECTED_ALLOWLIST = ['read_file', 'search_files', 'session_search', 'skills_list', 'skill_view'];
// Known Hermes write/egress tools that must NEVER be on the allowlist and must
// be blocked by the default-deny decision. Grounded in the clone (tools/*.py).
const WRITE_EGRESS = ['write_file', 'patch', 'terminal', 'send_message', 'image_gen', 'skill_manage', 'memory', 'browser', 'computer'];

function setsEqual(a: string[], b: string[]): boolean {
  const sa = new Set(a); const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}

async function main(): Promise<void> {
  console.log('\n===========================================================');
  console.log('  HERMES READ-ONLY WRAPPER SUITE');
  console.log('===========================================================\n');

  const pluginSrc = readSafe(PLUGIN_INIT);
  const pluginYaml = readSafe(PLUGIN_YAML);
  const launcherSrc = readSafe(LAUNCHER);
  const configSrc = readSafe(CONFIG);
  const readmeSrc = readSafe(README);

  // ---- Artifacts exist -------------------------------------------------
  check('W-00a plugin __init__.py present', pluginSrc.length > 0, `${pluginSrc.length} bytes`);
  check('W-00b plugin plugin.yaml present', pluginYaml.length > 0, `${pluginYaml.length} bytes`);
  check('W-00c launcher present', launcherSrc.length > 0, `${launcherSrc.length} bytes`);
  check('W-00d config present', configSrc.length > 0, `${configSrc.length} bytes`);
  check('W-00e README present', readmeSrc.length > 0, `${readmeSrc.length} bytes`);

  // ---- #1 allowlist is EXACTLY the 5 read-only tools -------------------
  const pluginAllow = parseFrozenset(pluginSrc, 'READ_ONLY_ALLOWLIST');
  check('W-01a allowlist parsed from plugin source', pluginAllow.length > 0, `[${pluginAllow.join(', ')}]`);
  check('W-01b allowlist is EXACTLY the 5 read-only tools', setsEqual(pluginAllow, EXPECTED_ALLOWLIST), `[${[...pluginAllow].sort().join(', ')}]`);
  check('W-01c allowlist size == 5', pluginAllow.length === 5, String(pluginAllow.length));
  const noWriteOnAllow = WRITE_EGRESS.every((t) => !pluginAllow.includes(t));
  check('W-01d allowlist contains ZERO write/egress tools', noWriteOnAllow, WRITE_EGRESS.filter((t) => pluginAllow.includes(t)).join(',') || 'none');

  // ---- #1 default-deny decision driven by the PARSED allowlist ---------
  // Re-implement the plugin's decision exactly (name in allowlist -> allow,
  // else block; empty/invalid -> block) but drive it from the parsed set so
  // the assertions depend on the artifact, not a hardcoded copy.
  const allowSet = new Set(pluginAllow);
  const decideBlocks = (tool: unknown): boolean => {
    if (typeof tool !== 'string' || tool.trim() === '') return true; // fail-closed
    return !allowSet.has(tool.trim());
  };
  // The 5 read-only tools must be permitted (NOT blocked).
  for (const t of EXPECTED_ALLOWLIST) check(`W-02 permit "${t}"`, decideBlocks(t) === false, decideBlocks(t) ? 'BLOCKED' : 'allowed');
  // Every write/egress tool must be blocked.
  for (const t of WRITE_EGRESS) check(`W-03 block "${t}"`, decideBlocks(t) === true, decideBlocks(t) ? 'blocked' : 'ALLOWED');
  // Default-deny doctrine: an unrecognized tool is blocked.
  check('W-04a default-deny unknown tool', decideBlocks('frobnicate_9000') === true, 'blocked');
  check('W-04b fail-closed empty name', decideBlocks('') === true, 'blocked');
  check('W-04c fail-closed non-string', decideBlocks(null) === true, 'blocked');

  // ---- #1 plugin wiring + directive shape ------------------------------
  check('W-05a registers pre_tool_call hook', /register_hook\(\s*["']pre_tool_call["']/.test(pluginSrc), 'ctx.register_hook("pre_tool_call", ...)');
  check('W-05b emits block directive shape', /["']action["']\s*:\s*["']block["']/.test(pluginSrc) && /["']message["']\s*:/.test(pluginSrc), '{"action":"block","message":...}');
  check('W-05c plugin.yaml declares pre_tool_call', /pre_tool_call/.test(pluginYaml) && /name:\s*solomon-readonly-guard/.test(pluginYaml), 'yaml ok');
  // Fail-closed posture: no env kill-switch that silences the guard. Detect
  // actual env-var ACCESS in code (os.environ / getenv / environ[...]) — not the
  // English word "environment" in the docstring, which describes the absence.
  const envAccess = /os\.environ|os\.getenv|getenv\s*\(|environ\s*\[|environ\.get|import\s+os\b/;
  check('W-05d no env kill-switch', !envAccess.test(pluginSrc), envAccess.test(pluginSrc) ? 'env access found' : 'none');

  // ---- #2 launcher: allowlist parity + deregister + re-sweep + fail-closed
  const launcherAllow = parseFrozenset(launcherSrc, 'READ_ONLY_ALLOWLIST');
  check('W-06a launcher allowlist parses', launcherAllow.length > 0, `[${launcherAllow.join(', ')}]`);
  check('W-06b launcher allowlist == plugin allowlist', setsEqual(launcherAllow, pluginAllow) && launcherAllow.length === 5, `[${[...launcherAllow].sort().join(', ')}]`);
  check('W-07a calls registry.deregister', /registry\.deregister\(/.test(launcherSrc), 'deregister call present');
  check('W-07b wraps registry.register (re-sweep)', /registry\.register\s*=/.test(launcherSrc) && /_register_then_resweep/.test(launcherSrc), 'register wrapped');
  check('W-07c re-sweep references MCP list_changed', /list_changed/.test(launcherSrc), 'list_changed cited');
  check('W-07d fails closed via SystemExit', /raise\s+SystemExit/.test(launcherSrc) && /_audit_fail_closed/.test(launcherSrc), 'SystemExit audit');
  // The audit's MUST-BE-ABSENT set must not accidentally include an allowlisted tool.
  const mustAbsent = parseFrozenset(launcherSrc, '_MUST_BE_ABSENT');
  const auditClean = mustAbsent.length > 0 && mustAbsent.every((t) => !allowSet.has(t));
  check('W-07e audit set disjoint from allowlist', auditClean, `[${mustAbsent.join(', ')}]`);

  // ---- #5 config: MCP consumption disabled -----------------------------
  // mcp_servers empty (only the `mcp_servers: {}` line, no active child entries).
  const mcpEmpty = /^\s*mcp_servers:\s*\{\s*\}\s*$/m.test(configSrc);
  check('W-08a mcp_servers is empty ({})', mcpEmpty, mcpEmpty ? 'mcp_servers: {}' : 'NOT empty');
  const autoReloadOff = /auto_reload_on_config_change:\s*false/.test(configSrc);
  check('W-08b auto_reload_on_config_change: false', autoReloadOff, autoReloadOff ? 'pinned off' : 'MISSING');
  check('W-08c documents enabled:false requirement', /enabled:\s*false/.test(configSrc), 'documented');
  check('W-08d documents sampling egress off', /sampling:/.test(configSrc) && /server-initiated/.test(configSrc), 'sampling closure documented');
  check('W-08e disabled_toolsets key present', /disabled_toolsets:/.test(configSrc) && /mcp-<server>/.test(configSrc), 'defense-in-depth documented');

  // ---- README acceptance gate + UNVERIFIED honesty ---------------------
  check('W-09a README states UNVERIFIED', /UNVERIFIED/.test(readmeSrc) && /no live Hermes runtime/i.test(readmeSrc), 'unverified stated');
  check('W-09b README has per-artifact acceptance gates', (readmeSrc.match(/Acceptance gate/gi) || []).length >= 3, `${(readmeSrc.match(/Acceptance gate/gi) || []).length} gates`);

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log(`\n${failed === 0 ? '✓' : '✗'} ${passed}/${results.length} checks passed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
