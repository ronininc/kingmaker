#!/usr/bin/env tsx
/**
 * HERMES TMPDIR SCOPE — Codex finding hermes:tenant-tmpdir (comment 3826247327).
 *
 * Both Seatbelt profiles used to grant `(allow file-read* (subpath "/private/var/folders"))`.
 * /private/var/folders is the SHARED per-user macOS temp hierarchy: every tenant's temp
 * uploads/runtime files live there, and all tenants run as the same OS user, so a scoped
 * per-tenant HERMES_HOME does NOT constrain temp reads — an allowlisted read_file / spawned
 * read helper could reach ANOTHER tenant's temp files. The fix scopes temp CONTENT reads to a
 * tenant-specific TMPDIR passed as a sandbox parameter (mirroring HERMES_HOME) and removes the
 * bare /private/var/folders grant, keeping only the narrow dyld cache path the runtime needs.
 *
 * This is a STATIC proof: it PARSES both real .sb profiles (never a hardcoded copy) with the
 * same subpath-aware SBPL evaluator shape used by tests/hermes-hardening, and asserts:
 *   1. Neither profile grants file-read* over the bare /private/var/folders subtree.
 *   2. Temp CONTENT reads ARE allowed under a tenant-specific TMPDIR parameter (HERMES_TMPDIR).
 *   3. A read of ANOTHER tenant's temp dir under /private/var/folders is DENIED.
 *   4. The narrow /private/var/db/dyld runtime cache path is still readable (runtime not broken).
 *
 * Run: cd tests/hermes-tmpdir-scope && npx tsx run.ts     (or: npx tsx tests/hermes-tmpdir-scope/run.ts)
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WRAP = resolve(__dirname, '../../hermes-wrapper');
const SB_STRICT = resolve(WRAP, 'sandbox/hermes-deny.sb');
const SB_SCRATCH = resolve(WRAP, 'sandbox/hermes-deny-with-scratch.sb');

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}
function readSafe(p: string): string {
  try { return existsSync(p) ? readFileSync(p, 'utf8') : ''; } catch { return ''; }
}

// --- Minimal subpath-aware SBPL evaluator (mirrors tests/hermes-hardening) ---------------------
interface SbplRule { action: 'deny' | 'allow'; selector: string; subpathParam?: string; subpathLiteral?: string; }
function parseSbpl(rawSrc: string): SbplRule[] {
  // Strip SBPL comments (`;` to end-of-line) FIRST — otherwise a comment that mentions a form like
  // "(allow file-read*) ..." is mis-parsed as a real blanket rule, inverting the whole evaluation.
  const src = rawSrc.replace(/;[^\n]*/g, '');
  const rules: SbplRule[] = [];
  // Match each top-level (allow ...) / (deny ...) form, balancing parens so nested
  // filters like (subpath (param "X")) are captured whole.
  const re = /\((allow|deny)\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    let depth = 0, i = m.index, end = -1;
    for (; i < src.length; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) continue;
    const form = src.slice(m.index, end + 1);
    const action = m[1] as 'allow' | 'deny';
    const sel = form.match(/\((?:allow|deny)\s+([a-z0-9*-]+)/);
    const selector = sel ? sel[1] : '';
    const paramSp = form.match(/subpath\s*\(\s*param\s*"([^"]+)"\s*\)/);
    const literalSp = paramSp ? null : form.match(/subpath\s+"([^"]+)"/);
    rules.push({ action, selector, subpathParam: paramSp ? paramSp[1] : undefined, subpathLiteral: literalSp ? literalSp[1] : undefined });
    re.lastIndex = end + 1;
  }
  return rules;
}
/** Selector match: file-read* covers file-read-data etc.; exact otherwise. */
function selMatches(ruleSel: string, op: string): boolean {
  if (ruleSel === op) return true;
  if (ruleSel.endsWith('*')) return op.startsWith(ruleSel.slice(0, -1));
  if (ruleSel === 'default') return true;
  return false;
}
/** Last matching rule wins; a subpath-filtered rule only applies to paths under its base. */
function sbplEval(rules: SbplRule[], op: string, path: string, params: Record<string, string>): 'allow' | 'deny' {
  let verdict: 'allow' | 'deny' = 'deny';
  for (const r of rules) {
    if (!selMatches(r.selector, op)) continue;
    if (r.subpathParam || r.subpathLiteral) {
      const base = r.subpathParam ? params[r.subpathParam] : r.subpathLiteral;
      if (!base || !path || !path.startsWith(base)) continue; // subpath filter fails -> rule inert
    }
    verdict = r.action;
  }
  return verdict;
}

function run(): void {
  const strictSrc = readSafe(SB_STRICT);
  const scratchSrc = readSafe(SB_SCRATCH);
  check('profiles exist', strictSrc.length > 0 && scratchSrc.length > 0, `strict=${strictSrc.length}B scratch=${scratchSrc.length}B`);

  for (const [name, src] of [['strict', strictSrc], ['scratch', scratchSrc]] as const) {
    const rules = parseSbpl(src);

    // (1) No read grant over the bare shared /private/var/folders subtree.
    const bareFolders = rules.some(r =>
      r.action === 'allow' && selMatches(r.selector, 'file-read-data') &&
      r.subpathLiteral === '/private/var/folders');
    check(`${name}: NO file-read* grant over bare /private/var/folders`, !bareFolders,
      bareFolders ? 'FOUND broad shared-temp read grant (finding open)' : 'shared-temp read grant removed');

    // (2) A tenant-specific TMPDIR parameter scopes temp reads.
    const tmpParamRule = rules.find(r =>
      r.action === 'allow' && selMatches(r.selector, 'file-read-data') && !!r.subpathParam &&
      r.subpathParam !== 'HERMES_HOME');
    check(`${name}: temp reads scoped to a tenant-specific TMPDIR parameter`, !!tmpParamRule,
      tmpParamRule ? `param=${tmpParamRule.subpathParam}` : 'no param-scoped temp read rule');

    const TMP = '/private/var/folders/aa/tenantA-XXXX/T';
    const params: Record<string, string> = { HERMES_HOME: '/tenants/tenantA/.hermes' };
    if (tmpParamRule?.subpathParam) params[tmpParamRule.subpathParam] = TMP;

    // (2b) THIS tenant's own temp file is readable.
    check(`${name}: ALLOWS reads under this tenant's own TMPDIR`,
      sbplEval(rules, 'file-read-data', `${TMP}/upload.bin`, params) === 'allow', 'own temp -> allow');

    // (3) ANOTHER tenant's temp dir (sibling under /private/var/folders) is DENIED.
    check(`${name}: DENIES reads of ANOTHER tenant's temp under /private/var/folders`,
      sbplEval(rules, 'file-read-data', '/private/var/folders/bb/tenantB-YYYY/T/secret.bin', params) === 'deny',
      'cross-tenant temp -> deny');

    // (4) Narrow dyld runtime cache still readable (runtime not broken).
    check(`${name}: still ALLOWS the narrow /private/var/db/dyld runtime cache`,
      sbplEval(rules, 'file-read-data', '/private/var/db/dyld/dyld_shared_cache_arm64e', params) === 'allow',
      'dyld cache -> allow');
  }

  const failed = results.filter(r => !r.pass);
  console.log(`\n${failed.length ? '✗ FAIL' : '✓ PASS'}  (${results.length - failed.length}/${results.length})`);
  if (failed.length) { for (const f of failed) console.log(`   FAILED: ${f.test} — ${f.detail}`); process.exit(1); }
}

run();
