import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const serverSrc = path.join(root, 'server', 'src');
const allowedRuntime = new Set(['server/src/storage/db.ts']);

// The governance scan is authoritative over COMMITTED source only. A build/codegen/test
// step that transiently scaffolds a .ts file into server/src (and does not clean it up)
// must NOT flip this scan's count and block an aggregate — the "aggregate-ordering flake"
// where connector-/final-storage-governance failed in-sequence while passing standalone.
// So restrict the walk to git-tracked files. In CI the checkout is fully tracked, so
// coverage is identical; if git is unavailable, fall back to scanning every .ts (the
// original behavior) so nothing breaks in a non-git context.
function gitTrackedServerSrc() {
  try {
    const res = spawnSync('git', ['-C', root, 'ls-files', '--', 'server/src'], { encoding: 'utf8' });
    if (res.status !== 0 || !res.stdout) return null;
    const set = new Set();
    for (const line of res.stdout.split(/\r?\n/)) {
      const rel = line.trim();
      if (rel.endsWith('.ts')) set.add(path.join(root, rel));
    }
    return set.size > 0 ? set : null;
  } catch {
    return null;
  }
}

// Sanctioned isolated stores — purpose-built SQLite databases that are SEPARATE from the
// canonical governance DB BY DESIGN, not ungoverned mutations of governed state. Each owns
// its own file + schema and never writes governance-authoritative state, so routing it
// through the shared governed-mutation layer would be wrong — for the vault, a SECURITY
// REGRESSION. They stay VISIBLE in the report as SANCTIONED_ISOLATED_STORE (not hidden), and
// the scan still blocks on any OTHER unauthorized direct mutation or new DatabaseSync.
const sanctionedIsolatedStores = new Map([
  ['server/src/storage/credentials-vault.ts',
    'Operator credential vault: physically-isolated, AES-256-GCM-sealed store with its own key independent of the governance key (defense in depth). Routing it through the shared governance DB would leak credential material into mutation-event payloads and couple the vault key to the governance key.'],
  ['server/src/runtime/universal-connector-descriptor.ts',
    'Non-authoritative connector-descriptor cache: stores only login-field heuristics and URL hints, never credentials and never governance-authoritative state. Self-contained descriptor substrate consumed by the governed login lane.'],
  ['server/src/runtime/knowledge-index.ts',
    'Read-only FTS5 knowledge library shards built by solomon:index-knowledge: every DatabaseSync handle is opened with { readOnly: true }, so the module cannot mutate any state, governance-authoritative or otherwise. Physically separate per-field .db files under the knowledge index directory, never the governance DB.'],
  ['server/src/mobile-backend/d1-shard-router.ts',
    'Cloudflare D1 mobile-backend shard router: operates exclusively on injected D1DatabaseLike handles — Cloudflare D1, a physically separate runtime from the node:sqlite canonical governance DB — and never opens or mutates the node:sqlite governance store. Its own writes are shard-ROUTING metadata (shard_catalog / shard_routes); the D1 governance hash-chain (d1_governance_heads / d1_governed_mutation_events) is enforced per-tenant by the atomic db.batch([...entity, audit, head]) entity path this router directs traffic to. The scan flags its .batch()/.run() only because D1 shares those method names with node:sqlite, not because it mutates governed node:sqlite state.'],
]);

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function rel(file) {
  return path.relative(root, file).replace(/\\/g, '/');
}

function lineFor(source, index) {
  return source.slice(0, index).split(/\r?\n/).length;
}

function matchingBrace(source, openIndex) {
  let depth = 0;
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1] ?? '';

    if (lineComment) {
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === quote) {
        quote = '';
      }
      continue;
    }
    if (char === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      continue;
    }
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function matchingParen(source, openIndex) {
  let depth = 0;
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let index = openIndex; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1] ?? '';

    if (lineComment) {
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === quote) {
        quote = '';
      }
      continue;
    }
    if (char === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      continue;
    }
    if (char === '(') depth += 1;
    if (char === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

// Governed-mutation wrappers whose callback is an argument (paren-delimited).
// These must be paren-matched — NOT brace-matched — so a concise braceless
// arrow callback `(db) => db.prepare(...).run(...)` is recognized as governed.
// (Brace-matching mis-scoped braceless arrows to the next `{` in the file and
// produced false "unauthorized direct mutation" reports on genuinely-governed
// getGovernanceStorage().write/transaction/storage.write/transaction calls.)
const PAREN_MATCHED_KINDS = new Set([
  'GOVERNED_VIA_WITH_GOVERNED_MUTATION',
  'GOVERNED_VIA_D1_GOVERNED_MUTATION',
  'GOVERNED_VIA_ISOLATED_STORAGE_MUTATION',
  'GOVERNED_VIA_STORAGE_WRITE',
  'GOVERNED_VIA_STORAGE_TRANSACTION',
]);

function governedBlocks(source) {
  const blocks = [];
  const patterns = [
    { pattern: /withGovernedMutation\s*\(/g, kind: 'GOVERNED_VIA_WITH_GOVERNED_MUTATION' },
    { pattern: /withD1GovernedMutation\s*\(/g, kind: 'GOVERNED_VIA_D1_GOVERNED_MUTATION' },
    { pattern: /withFailClosed\s*\(/g, kind: 'GOVERNED_VIA_WITH_FAIL_CLOSED' },
    { pattern: /getGovernanceStorage\s*\(\s*\)\s*\.\s*write\s*\(/g, kind: 'GOVERNED_VIA_STORAGE_WRITE' },
    { pattern: /getGovernanceStorage\s*\(\s*\)\s*\.\s*transaction\s*\(/g, kind: 'GOVERNED_VIA_STORAGE_TRANSACTION' },
    { pattern: /\bstorage\s*\.\s*write\s*\(/g, kind: 'GOVERNED_VIA_STORAGE_WRITE' },
    { pattern: /\bstorage\s*\.\s*transaction\s*\(/g, kind: 'GOVERNED_VIA_STORAGE_TRANSACTION' },
    { pattern: /\b(?:this\s*\.\s*)?storage\s*\.\s*mutate\s*\(/g, kind: 'GOVERNED_VIA_ISOLATED_STORAGE_MUTATION' },
  ];

  for (const { pattern, kind } of patterns) {
    for (const match of source.matchAll(pattern)) {
      if (PAREN_MATCHED_KINDS.has(kind)) {
        // Every paren-matched pattern ends with the call's opening '(' — use it
        // directly. (indexOf('(', match.index) would wrongly select the earlier
        // '()' in `getGovernanceStorage().write(`.)
        const openParen = (match.index ?? 0) + match[0].length - 1;
        const closeParen = matchingParen(source, openParen);
        if (closeParen === -1) continue;
        blocks.push({ start: match.index ?? openParen, end: closeParen, kind });
        continue;
      }
      const open = source.indexOf('{', match.index ?? 0);
      if (open === -1) continue;
      const close = matchingBrace(source, open);
      if (close === -1) continue;
      blocks.push({ start: open, end: close, kind });
    }
  }
  return blocks;
}

// Identifiers bound to a node:sqlite prepared statement, e.g.
// `const insert = db.prepare(...)`. Their `.run(...)` IS a governed-DB mutation
// candidate. This is how split-form prepared statements stay detected.
function preparedStatementVars(source) {
  const vars = new Set();
  const re = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?[A-Za-z_$][\w$.]*\.prepare\s*\(/g;
  for (const match of source.matchAll(re)) vars.add(match[1]);
  return vars;
}

// The receiver immediately before a `.run(` / `.exec(` token.
function precedingReceiver(source, dotIndex) {
  let index = dotIndex - 1;
  while (index >= 0 && /\s/.test(source[index])) index -= 1;
  if (index < 0) return { kind: 'none' };
  if (source[index] === ')') return { kind: 'paren' };
  let end = index;
  while (index >= 0 && /[A-Za-z0-9_$]/.test(source[index])) index -= 1;
  if (end === index) return { kind: 'other' };
  return { kind: 'ident', ident: source.slice(index + 1, end + 1) };
}

function mutationCandidates(source) {
  const prepared = preparedStatementVars(source);
  const matches = [];
  // `.run(` is a governed-SQLite mutation ONLY when it executes a node:sqlite
  // prepared statement: either inline `db.prepare(...).run(` (receiver is `)`)
  // or a prepared-statement variable `<var>.run(`. node:sqlite exposes `.run()`
  // solely on StatementSync, so this cannot hide a genuine mutation. It DOES
  // exclude unrelated `.run()` APIs that are not the governed store — DuckDB
  // `connection.run(sql)` (a separate analytical store) and
  // AsyncLocalStorage `als.run(store, cb)` — which are not DB mutations at all.
  for (const match of source.matchAll(/\.run\s*\(/g)) {
    const index = match.index ?? 0;
    const receiver = precedingReceiver(source, index);
    if (receiver.kind === 'paren' || (receiver.kind === 'ident' && prepared.has(receiver.ident))) {
      matches.push({ index, token: match[0] });
    }
  }
  for (const match of source.matchAll(/\.batch\s*\(/g)) {
    matches.push({ index: match.index ?? 0, token: match[0] });
  }
  for (const match of source.matchAll(/\b(?:db|getDb\s*\(\s*\))\s*\.\s*exec\s*\(/g)) {
    matches.push({ index: match.index ?? 0, token: match[0] });
  }
  return matches.sort((a, b) => a.index - b.index);
}

// Backward paren match: from a ')' find its matching '('. A parameter list carries no strings or
// comments, so a plain depth counter is sufficient (and cheap) here.
function matchingParenBackward(source, closeIndex) {
  let depth = 0;
  for (let i = closeIndex; i >= 0; i -= 1) {
    const char = source[i];
    if (char === ')') depth += 1;
    else if (char === '(') { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

// The header of the innermost scope enclosing a mutation — either a `function name(params)`
// declaration OR an arrow `(params) => {` / `(params): T => {`. The helper-parameter check scans the
// result for a `db` parameter: a schema/mutation helper is commonly written as an ARROW —
// `const ensure = (db: DatabaseSync) => { db.prepare(...).run() }` — invoked INSIDE a governed block
// (getGovernanceStorage().transaction(...)); its `db` IS the governed handle, so its statements are
// governed, not unauthorized direct mutations. Recognizing only `function `-keyword headers (the old
// behavior) mis-flagged every such arrow helper (dimos-spatial-memory, geospatial-tile-cache).
// Constructor-owning stores (new DatabaseSync) are still detected independently, so widening the
// helper match can never hide a real writable store.
function enclosingFunctionHeader(source, index) {
  const parts = [];
  // (1) nearest `function `-keyword function whose body encloses the mutation.
  let floor = -1;
  const functionIndex = source.lastIndexOf('function ', index);
  if (functionIndex !== -1) {
    const openParen = source.indexOf('(', functionIndex);
    const openBrace = source.indexOf('{', functionIndex);
    if (openParen !== -1 && openBrace !== -1 && openParen < openBrace && openBrace <= index) {
      parts.push(source.slice(functionIndex, openBrace));
      // Arrows before an ENCLOSING function cannot also enclose the mutation (barring a function
      // nested inside an arrow — rare); bound the arrow scan there so it stays cheap.
      floor = functionIndex;
    }
  }
  // (2) EVERY block-bodied arrow `(params) => {` whose block encloses the mutation. The governed `db`
  // handle may be bound by ANY enclosing scope (an outer arrow OR the function above) while the
  // mutation sits inside an inner callback, so we COLLECT all enclosing arrow headers rather than let
  // the innermost win — otherwise an inner `.forEach((row) => {...})` whose params lack `db` would
  // mask the governed handle bound by its enclosing scope. Only a real block body counts: `=> {` with
  // whitespace-only between the arrow and its brace. An expression-bodied arrow like `(c) => c.name`
  // owns no brace and must never adopt an unrelated `{` (the bug that mis-flagged learned-search-store).
  let cursor = index;
  while (cursor > floor) {
    const arrow = source.lastIndexOf('=>', cursor);
    if (arrow === -1 || arrow <= floor) break;
    const braceStart = source.indexOf('{', arrow);
    if (braceStart !== -1 && /^\s*$/.test(source.slice(arrow + 2, braceStart))
      && braceStart <= index && matchingBrace(source, braceStart) >= index) {
      const closeParen = source.lastIndexOf(')', arrow);
      const openParenIx = closeParen === -1 ? -1 : matchingParenBackward(source, closeParen);
      if (openParenIx !== -1) parts.push(source.slice(openParenIx, arrow));
    }
    cursor = arrow - 1;
  }
  return parts.join('\n');
}

function mutationVerbNear(source, index) {
  const windowStart = Math.max(0, index - 900);
  const window = source.slice(windowStart, index).toUpperCase();
  if (/\bINSERT\b/.test(window)) return 'INSERT';
  if (/\bUPDATE\b/.test(window)) return 'UPDATE';
  if (/\bDELETE\b/.test(window)) return 'DELETE';
  if (/\bCREATE\b|\bALTER\b|\bDROP\b/.test(window)) return 'DDL';
  if (/\bBEGIN\b|\bCOMMIT\b|\bROLLBACK\b/.test(window)) return 'TRANSACTION_CONTROL';
  return 'UNKNOWN_MUTATION';
}

// A `new DatabaseSync(path, { readOnly: true })` connection is physically incapable of
// mutating: SQLite opens the file read-only and rejects every INSERT/UPDATE/DELETE/DDL on
// that handle. Such a constructor is a safe reader (e.g. the read side of a separate-by-
// design FTS5 knowledge index), NOT ungoverned mutation of governed state, so it must not
// be classified as NEEDS_GOVERNED_STORAGE_MIGRATION. A file is "constructor-owning" for
// governance purposes only when it opens at least one WRITABLE DatabaseSync. Any genuine
// `.run()/.exec()/.batch()` mutation is still detected independently below, so a read-only
// handle can never hide a real write; an unparseable constructor call fails closed (writable).
function opensWritableDatabase(source) {
  const re = /\bnew\s+DatabaseSync\s*\(/g;
  for (const match of source.matchAll(re)) {
    const open = source.indexOf('(', match.index ?? 0);
    if (open === -1) return true;
    const close = matchingParen(source, open);
    if (close === -1) return true;
    const args = source.slice(open, close + 1);
    if (!/readOnly\s*:\s*true/.test(args)) return true;
  }
  return false;
}

function classifyFile(relative, source) {
  const hasGetDb = /\bgetDb\s*\(/.test(source);
  const hasConstructor = opensWritableDatabase(source);
  const blocks = governedBlocks(source);
  const mutations = mutationCandidates(source)
    .map((candidate) => {
      const block = blocks.find((item) => candidate.index >= item.start && candidate.index <= item.end);
      const helperHeader = enclosingFunctionHeader(source, candidate.index);
      // A helper that receives a `db` handle is governed by its caller (which
      // opens the governed block). Match a `db` parameter with ANY type annotation
      // or default, not only the nominal DatabaseSync/D1DatabaseLike types — a
      // structural annotation like `db: { exec: (sql: string) => void }` is the
      // same governed handle, and enclosingFunctionHeader truncates at the first
      // `{`, leaving just `db:` to match. Constructor-owning stores (new
      // DatabaseSync) are still flagged independently, so this cannot hide them.
      const helperStatus = /\bdb\s*[:=]/.test(helperHeader)
        ? 'GOVERNED_DB_PARAMETER_HELPER'
        : null;
      return {
        line: lineFor(source, candidate.index),
        token: candidate.token.trim(),
        verb: mutationVerbNear(source, candidate.index),
        status: block?.kind ?? helperStatus ?? 'UNAUTHORIZED_DIRECT_MUTATION',
      };
    });
  const unauthorized = mutations.filter((mutation) => mutation.status === 'UNAUTHORIZED_DIRECT_MUTATION');

  let classification = 'FALSE_POSITIVE';
  if (allowedRuntime.has(relative)) {
    classification = 'GOVERNANCE_STORAGE_RUNTIME';
  } else if (sanctionedIsolatedStores.has(relative)) {
    classification = 'SANCTIONED_ISOLATED_STORE';
  } else if (hasConstructor) {
    classification = 'NEEDS_GOVERNED_STORAGE_MIGRATION';
  } else if (unauthorized.length > 0) {
    classification = 'NEEDS_GOVERNED_STORAGE_MIGRATION';
  } else if (mutations.length > 0) {
    classification = 'GOVERNED_MUTATION_PATH';
  } else if (hasGetDb) {
    classification = 'SAFE_READ_ONLY';
  }

  return {
    file: relative,
    classification,
    hasGetDb,
    hasConstructor,
    mutations,
    unauthorizedMutations: unauthorized,
    ...(sanctionedIsolatedStores.has(relative) ? { sanctionedReason: sanctionedIsolatedStores.get(relative) } : {}),
  };
}

const tracked = gitTrackedServerSrc();
const files = tracked ? walk(serverSrc).filter((f) => tracked.has(f)) : walk(serverSrc);
const classifications = files
  .map((file) => classifyFile(rel(file), fs.readFileSync(file, 'utf8')))
  .filter((entry) => (
    entry.file === 'server/src/storage/db.ts'
    || entry.hasGetDb
    || entry.hasConstructor
    || entry.mutations.length > 0
  ))
  .sort((a, b) => a.file.localeCompare(b.file));

const directDbAccessFiles = classifications
  .filter((entry) => !allowedRuntime.has(entry.file) && entry.hasGetDb)
  .map((entry) => entry.file);
const directDatabaseConstructorFiles = classifications
  .filter((entry) => !allowedRuntime.has(entry.file) && !sanctionedIsolatedStores.has(entry.file) && entry.hasConstructor)
  .map((entry) => entry.file);
const unauthorizedDirectMutationFiles = classifications
  .filter((entry) => !allowedRuntime.has(entry.file) && !sanctionedIsolatedStores.has(entry.file) && (entry.unauthorizedMutations.length > 0 || entry.hasConstructor))
  .map((entry) => entry.file);
// Sanctioned isolated stores stay VISIBLE in the report with their justification, so the
// governance surface stays truthful — these are acknowledged, not vanished.
const sanctionedIsolatedStoreFiles = classifications
  .filter((entry) => entry.classification === 'SANCTIONED_ISOLATED_STORE')
  .map((entry) => ({ file: entry.file, reason: entry.sanctionedReason }));
const readOnlyLegacyDbFiles = classifications
  .filter((entry) => entry.classification === 'SAFE_READ_ONLY')
  .map((entry) => entry.file);
const governedMutationFiles = classifications
  .filter((entry) => entry.classification === 'GOVERNED_MUTATION_PATH')
  .map((entry) => entry.file);

const ledgerPath = path.join(root, 'server/src/storage/ledger.ts');
const dbPath = path.join(root, 'server/src/storage/db.ts');
const governanceStoragePath = path.join(root, 'server/src/storage/governance-storage.ts');
const ledgerSource = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf8') : '';
const dbSource = fs.existsSync(dbPath) ? fs.readFileSync(dbPath, 'utf8') : '';
const governanceStorageSource = fs.existsSync(governanceStoragePath) ? fs.readFileSync(governanceStoragePath, 'utf8') : '';
const hashChainReady = ledgerSource.includes('previousHash')
  && ledgerSource.includes('verifyTenantChain')
  && ledgerSource.includes('chainedHash');
const merkleUpdateReady = dbSource.includes('governed_merkle_state')
  && dbSource.includes('computeMerkleRootFromLeaves')
  && dbSource.includes('verifyAuditChain')
  && governanceStorageSource.includes('withGovernedMutation');

const result = {
  scan: 'SOLOMON_STORAGE_GOVERNANCE_SCAN',
  classifications,
  directDbAccessFiles,
  directDatabaseConstructorFiles,
  readOnlyLegacyDbFiles,
  governedMutationFiles,
  sanctionedIsolatedStoreFiles,
  unauthorizedDirectMutationFiles,
  status: unauthorizedDirectMutationFiles.length > 0
    ? 'GOVERNANCE_STORAGE_PARTIAL'
    : 'GOVERNANCE_STORAGE_PASS',
  auditIntegrity: hashChainReady
    ? (merkleUpdateReady ? 'HASH_CHAIN_AND_MERKLE_READY' : 'HASH_CHAIN_READY_MERKLE_PROOF_SCAFFOLD_ONLY')
    : 'AUDIT_INTEGRITY_NOT_READY',
  disclosure: 'Read-only scanner for Solomon canonical SQLite governance. SAFE_READ_ONLY legacy getDb paths are reported separately; AsyncLocalStorage.run and the declared DuckDB derived-analytics connection are not classified as SQLite mutations. SANCTIONED_ISOLATED_STORE files (see sanctionedIsolatedStoreFiles) are purpose-built, separate-by-design databases — the encrypted operator credential vault and the non-authoritative connector-descriptor cache — that never mutate governance-authoritative state; each carries a documented reason and remains reported, not hidden. Release blocking is based on unauthorized direct mutation paths or direct DatabaseSync constructors outside the governed storage runtime and outside the sanctioned isolated stores.',
};

console.log(JSON.stringify(result, null, 2));
