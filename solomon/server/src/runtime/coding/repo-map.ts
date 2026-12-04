/**
 * Solomon Local Coding — REPO MAP (Aider-style, regex-grade).
 *
 * A 1.5B-3B local coder cannot read a repository; it can read ~1K tokens of
 * well-chosen context. The repo map is that context: a bounded walk of the
 * working tree, a regex symbol pass (TS/JS/Python/Go), files ranked by how many
 * of the request's terms they share, and a rendering cut to a token budget.
 *
 * Honest limits, stated rather than implied:
 *   - symbols come from line regexes, NOT a parser — nested/multi-line
 *     declarations and exotic syntax are missed, and a commented-out declaration
 *     can be picked up;
 *   - ranking is lexical term overlap (path + symbol names + a capped content
 *     hit count), NOT a reference graph / PageRank as in Aider;
 *   - token cost is estimated (chars/4), not tokenised.
 * It never executes anything and never reads outside the given root; symlinks
 * are not followed.
 */

import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export interface RepoWalkLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxDepth: number;
  maxTotalBytes: number;
}

export const DEFAULT_REPO_WALK_LIMITS: RepoWalkLimits = {
  maxFiles: 2000,
  maxFileBytes: 256 * 1024,
  maxDepth: 12,
  maxTotalBytes: 16 * 1024 * 1024,
};

/** Directories that are never part of the source a model should see. */
export const REPO_WALK_SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.turbo', '.cache',
  '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache', '.pytest_cache', 'target', 'vendor', '.idea', '.vscode',
]);

const TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.json', '.md', '.txt',
  '.html', '.css', '.scss', '.yml', '.yaml', '.toml', '.sh', '.sql', '.rs', '.java', '.rb', '.php', '.c', '.h', '.cpp', '.hpp',
]);

export interface RepoFileEntry {
  /** POSIX-style path relative to the walk root. */
  path: string;
  size: number;
}

export interface RepoWalkResult {
  files: RepoFileEntry[];
  /** Files seen but not admitted (too big, over the count/byte cap). */
  skippedFiles: number;
  truncated: boolean;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

/** Bounded, symlink-free walk of text source files under `root`. Deterministic (sorted). */
export function walkRepoFiles(root: string, limits: Partial<RepoWalkLimits> = {}): RepoWalkResult {
  const bounds = { ...DEFAULT_REPO_WALK_LIMITS, ...limits };
  const files: RepoFileEntry[] = [];
  let skippedFiles = 0;
  let totalBytes = 0;
  let truncated = false;
  const visit = (directory: string, depth: number): void => {
    if (truncated || depth > bounds.maxDepth) return;
    let entries: string[];
    try {
      entries = readdirSync(directory).sort();
    } catch {
      return;
    }
    for (const name of entries) {
      if (truncated) return;
      const absolute = join(directory, name);
      let stat;
      try { stat = lstatSync(absolute); } catch { continue; }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        if (REPO_WALK_SKIP_DIRS.has(name)) continue;
        visit(absolute, depth + 1);
        continue;
      }
      if (!stat.isFile() || !TEXT_EXTENSIONS.has(extensionOf(name))) continue;
      if (stat.size > bounds.maxFileBytes || totalBytes + stat.size > bounds.maxTotalBytes) {
        skippedFiles += 1;
        continue;
      }
      if (files.length >= bounds.maxFiles) {
        truncated = true;
        return;
      }
      totalBytes += stat.size;
      files.push({ path: toPosix(relative(root, absolute)), size: stat.size });
    }
  };
  visit(root, 0);
  return { files, skippedFiles, truncated };
}

export type RepoSymbolKind = 'function' | 'class' | 'interface' | 'type' | 'const' | 'enum' | 'method' | 'struct';

export interface RepoSymbol {
  name: string;
  kind: RepoSymbolKind;
  /** 1-based line. */
  line: number;
  /** The declaration line, trimmed and capped, so the model sees the signature. */
  signature: string;
}

type SymbolRule = { re: RegExp; kind: RepoSymbolKind };

const JS_RULES: SymbolRule[] = [
  { re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*[<(]/, kind: 'function' },
  { re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  { re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: 'interface' },
  { re: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^=]*>)?\s*=/, kind: 'type' },
  { re: /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/, kind: 'enum' },
  { re: /^\s*(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, kind: 'function' },
  { re: /^\s*export\s+const\s+([A-Za-z_$][\w$]*)\s*[:=]/, kind: 'const' },
];

const PY_RULES: SymbolRule[] = [
  { re: /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, kind: 'function' },
  { re: /^class\s+([A-Za-z_]\w*)/, kind: 'class' },
  { re: /^\s+(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, kind: 'method' },
];

const GO_RULES: SymbolRule[] = [
  { re: /^func\s+\([^)]*\)\s*([A-Za-z_]\w*)\s*[[(]/, kind: 'method' },
  { re: /^func\s+([A-Za-z_]\w*)\s*[[(]/, kind: 'function' },
  { re: /^type\s+([A-Za-z_]\w*)\s+struct\b/, kind: 'struct' },
  { re: /^type\s+([A-Za-z_]\w*)\s+interface\b/, kind: 'interface' },
  { re: /^type\s+([A-Za-z_]\w*)\s+/, kind: 'type' },
];

function rulesFor(path: string): SymbolRule[] | null {
  const ext = extensionOf(path);
  if (['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'].includes(ext)) return JS_RULES;
  if (ext === '.py') return PY_RULES;
  if (ext === '.go') return GO_RULES;
  return null;
}

const MAX_SYMBOLS_PER_FILE = 80;

/** Regex symbol pass. Returns [] for languages without rules. */
export function extractRepoSymbols(path: string, content: string): RepoSymbol[] {
  const rules = rulesFor(path);
  if (!rules) return [];
  const symbols: RepoSymbol[] = [];
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length && symbols.length < MAX_SYMBOLS_PER_FILE; index += 1) {
    const text = lines[index];
    if (!text.trim() || /^\s*(?:\/\/|#|\*|\/\*)/.test(text)) continue;
    for (const rule of rules) {
      const match = rule.re.exec(text);
      if (match?.[1]) {
        symbols.push({ name: match[1], kind: rule.kind, line: index + 1, signature: text.trim().replace(/\s*\{\s*$/, '').slice(0, 120) });
        break;
      }
    }
  }
  return symbols;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'make', 'add', 'fix', 'should', 'when', 'then', 'must',
  'use', 'using', 'are', 'was', 'not', 'but', 'all', 'any', 'can', 'has', 'have', 'its', 'our', 'your', 'you', 'new',
  'file', 'files', 'code', 'function', 'test', 'tests', 'return', 'returns', 'value', 'please', 'so', 'it', 'be', 'to',
]);

/** Split identifiers and prose into comparable lowercase terms (camelCase, snake_case, kebab-case aware). */
export function repoTerms(text: string): string[] {
  const spaced = String(text ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase();
  return spaced.split(/[^a-z0-9]+/).filter((term) => term.length >= 3 && !STOPWORDS.has(term));
}

export interface RankedRepoFile {
  path: string;
  score: number;
  symbols: RepoSymbol[];
}

/**
 * Rank files by term overlap with the intent: path terms weigh 3, symbol-name
 * terms 2, and raw content hits 1 each (capped at 5 per term) so a file that
 * merely mentions a word often cannot outrank the file that defines it.
 */
export function rankRepoFiles(root: string, files: RepoFileEntry[], intent: string): RankedRepoFile[] {
  const intentTerms = Array.from(new Set(repoTerms(intent)));
  const ranked: RankedRepoFile[] = [];
  for (const file of files) {
    let content = '';
    try { content = readFileSync(join(root, file.path), 'utf8'); } catch { continue; }
    const symbols = extractRepoSymbols(file.path, content);
    const pathTerms = new Set(repoTerms(file.path));
    const symbolTerms = new Set(symbols.flatMap((symbol) => repoTerms(symbol.name)));
    const lowered = content.toLowerCase();
    let score = 0;
    for (const term of intentTerms) {
      if (pathTerms.has(term)) score += 3;
      if (symbolTerms.has(term)) score += 2;
      let hits = 0;
      let from = lowered.indexOf(term);
      while (from >= 0 && hits < 5) {
        hits += 1;
        from = lowered.indexOf(term, from + term.length);
      }
      score += hits;
    }
    ranked.push({ path: file.path, score, symbols });
  }
  // Highest score first; source files with symbols before prose at equal score; then path for determinism.
  return ranked.sort((a, b) => (b.score - a.score) || ((b.symbols.length > 0 ? 1 : 0) - (a.symbols.length > 0 ? 1 : 0)) || a.path.localeCompare(b.path));
}

/** Approximate token cost. Deliberately simple and conservative (chars/4, rounded up). */
export function estimateTokens(text: string): number {
  return Math.ceil(String(text ?? '').length / 4);
}

export interface RepoMap {
  /** The rendered map, within the token budget. Empty when nothing was mapped. */
  text: string;
  /** Files actually rendered, in rank order. */
  files: string[];
  scannedFiles: number;
  skippedFiles: number;
  /** True when the budget or the walk cap cut the map short. */
  truncated: boolean;
  estimatedTokens: number;
  tokenBudget: number;
}

export const DEFAULT_REPO_MAP_TOKEN_BUDGET = 768;

/** Resolve the map budget: SOLOMON_CODEGEN_REPO_MAP_TOKENS when valid (bounded 64..8192), else the small-model default. */
export function repoMapTokenBudget(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(String(env.SOLOMON_CODEGEN_REPO_MAP_TOKENS ?? '').trim());
  if (Number.isFinite(raw) && raw > 0) return Math.max(64, Math.min(8192, Math.floor(raw)));
  return DEFAULT_REPO_MAP_TOKEN_BUDGET;
}

/**
 * Build a token-budgeted repo map for `intent`. Files with no intent overlap are
 * still listed (path only) when budget remains, so the model sees the layout.
 */
export function buildRepoMap(input: { root: string; intent: string; tokenBudget?: number; walkLimits?: Partial<RepoWalkLimits>; maxSymbolsPerFile?: number }): RepoMap {
  const tokenBudget = Math.max(32, Math.floor(input.tokenBudget ?? DEFAULT_REPO_MAP_TOKEN_BUDGET));
  const walk = walkRepoFiles(input.root, input.walkLimits);
  const ranked = rankRepoFiles(input.root, walk.files, input.intent);
  const maxSymbols = Math.max(1, input.maxSymbolsPerFile ?? 12);
  const header = 'Repository map (ranked by relevance; path, then line: declaration):';
  const blocks: string[] = [header];
  const rendered: string[] = [];
  let used = estimateTokens(header);
  let truncated = walk.truncated;
  // Reserve room for the trailing "omitted" note so the whole map stays inside the budget.
  const room = Math.max(0, tokenBudget - 16);
  for (const file of ranked) {
    const symbolLines = file.score > 0 ? file.symbols.slice(0, maxSymbols).map((symbol) => `  ${symbol.line}: ${symbol.signature}`) : [];
    const full = [`${file.path}:`, ...symbolLines].join('\n');
    const cost = estimateTokens(full) + 1;
    if (used + cost <= room) {
      blocks.push(full);
      rendered.push(file.path);
      used += cost;
      continue;
    }
    // Fall back to the bare path when the symbols do not fit.
    const bare = `${file.path}:`;
    const bareCost = estimateTokens(bare) + 1;
    if (used + bareCost <= room) {
      blocks.push(bare);
      rendered.push(file.path);
      used += bareCost;
      truncated = truncated || symbolLines.length > 0;
      continue;
    }
    truncated = true;
    break;
  }
  const omitted = ranked.length - rendered.length;
  if (omitted > 0) {
    const note = `(${omitted} more file(s) omitted by the token budget)`;
    blocks.push(note);
    used += estimateTokens(note);
  }
  const text = rendered.length ? blocks.join('\n') : '';
  return {
    text,
    files: rendered,
    scannedFiles: walk.files.length,
    skippedFiles: walk.skippedFiles,
    truncated,
    estimatedTokens: text ? used : 0,
    tokenBudget,
  };
}
