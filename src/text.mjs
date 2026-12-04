// text.mjs — deterministic tokenisation shared by classification + scoring.
// No randomness, no locale dependence, no external dependencies.

export const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'our', 'your', 'their', 'from',
  'into', 'when', 'what', 'how', 'why', 'can', 'should', 'would', 'will',
  'are', 'was', 'were', 'has', 'have', 'had', 'not', 'but', 'all', 'any',
  'per', 'via', 'use', 'using', 'used', 'make', 'made', 'get', 'set', 'new',
  'need', 'needs', 'want', 'help', 'please', 'task', 'work', 'working',
  'before', 'after', 'over', 'under', 'about', 'across', 'between', 'within',
  'without', 'against', 'through', 'during', 'each', 'other', 'more', 'most',
  'some', 'such', 'than', 'then', 'them', 'they', 'its', 'it', 'in', 'on',
  'of', 'to', 'a', 'an', 'is', 'be', 'or', 'as', 'at', 'by', 'we', 'you',
]);

// Two-letter domain tokens that carry real meaning in this registry.
const SHORT_OK = new Set(['ai', 'ml', 'ui', 'ux', 'sql', 'api', 'css', 'go', 'db', 'ci', 'cd', 'sre', 'qa', 'c']);

// Alias normalisation: surface forms a requester actually types -> the
// canonical token the registry's desk names / purposes use.
export const ALIASES = new Map(Object.entries({
  postgresql: 'postgres',
  postgresgl: 'postgres',
  k8s: 'kubernetes',
  js: 'javascript',
  ts: 'typescript',
  golang: 'go',
  'c#': 'csharp',
  'c++': 'cpp',
  dotnet: 'dotnet',
  '.net': 'dotnet',
  llms: 'llm',
  mlops: 'mlops',
  cicd: 'ci',
  'ci/cd': 'ci',
  e2e: 'end',
  optimisation: 'optimization',
  optimise: 'optimize',
  optimised: 'optimized',
  optimisation_: 'optimization',
  authn: 'authentication',
  authz: 'authorization',
  idempotency: 'idempotent',
  authorisation: 'authorization',
  organisation: 'organization',
}));

// Tokens whose trailing "s" is not a plural. Includes registry proper
// names (desk core tokens are matched raw, so a stemmed task token would
// silently miss them): postgres, chaos, and the -js ecosystem names.
const NO_STEM = new Set(['kubernetes', 'business', 'devops', 'access', 'process', 'status', 'analysis', 'series', 'postgres', 'chaos', 'nestjs', 'nextjs', 'solidjs', 'express']);

/** Light, symmetric stemming: applied identically to task text and to
 *  registry text, so "payments" (task) meets "payment" (desk) and
 *  "policies" meets "policy". Deliberately conservative. */
export function stem(tok) {
  if (NO_STEM.has(tok) || tok.length <= 4) return tok;
  if (tok.endsWith('ies')) return tok.slice(0, -3) + 'y';
  if (/(xes|ches|shes|sses|zes)$/.test(tok)) return tok.slice(0, -2);
  if (tok.endsWith('s') && !tok.endsWith('ss') && !tok.endsWith('us') && !tok.endsWith('is')) return tok.slice(0, -1);
  return tok;
}

export function normalizeToken(tok) {
  const t = tok.toLowerCase();
  return stem(ALIASES.get(t) ?? t);
}

/** Split free text into normalised content tokens (order preserved, de-duplicated by caller as needed). */
export function tokenize(text) {
  if (!text) return [];
  const raw = String(text).toLowerCase().split(/[^a-z0-9#+.]+/);
  const out = [];
  for (let tok of raw) {
    tok = tok.replace(/^\.+|\.+$/g, '');
    if (!tok) continue;
    tok = normalizeToken(tok);
    if (STOPWORDS.has(tok)) continue;
    if (tok.length < 2) { if (!SHORT_OK.has(tok)) continue; }
    else if (tok.length === 2 && !SHORT_OK.has(tok)) continue;
    out.push(tok);
  }
  return out;
}

export function tokenSet(text) {
  return new Set(tokenize(text));
}

/** Token -> occurrence count map for a text (used for definition-body frequency scoring). */
export function tokenCounts(text) {
  const m = new Map();
  for (const t of tokenize(text)) m.set(t, (m.get(t) ?? 0) + 1);
  return m;
}

/** Desk name -> its tokens, e.g. "postgres-expert" -> ["postgres","expert"]. */
export function nameTokens(name) {
  return String(name).toLowerCase().split('-').filter(Boolean);
}

const ROLE_SUFFIXES = new Set([
  'expert', 'pro', 'specialist', 'engineer', 'developer', 'architect',
  'master', 'manager', 'analyst', 'reviewer', 'designer', 'tester',
  'administrator', 'admin', 'coordinator', 'orchestrator', 'optimizer',
  'responder', 'consultant', 'scientist', 'fixer', 'mapper', 'organizer',
  'installer', 'distributor', 'detective', 'auditor', 'writer', 'researcher',
  'marketer', 'synthesizer',
]);

/** The desk's core (domain) tokens: name tokens minus generic role suffixes. */
export function coreTokens(name) {
  const toks = nameTokens(name);
  const core = toks.filter((t) => !ROLE_SUFFIXES.has(t));
  return core.length ? core : toks;
}
