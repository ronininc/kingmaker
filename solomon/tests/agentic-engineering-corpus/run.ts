// PROOF — the agentic-engineering knowledge field is well-formed, registered, and installs into the
// local corpus where local-corpus.ts will read it. Hermetic: no network, no server, no Ollama. It
// seeds into a throwaway SOLOMON_CORPUS_DIR and asserts bootstrappedDocuments() sees the field.
//
//   npm run test:agentic-engineering-corpus

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrappedDocuments } from '../../server/src/runtime/local-corpus.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const SEED_DIR = join(ROOT, 'knowledge-seeds', 'agentic-engineering');
const FIELD = 'agentic-engineering';
const MIN_PER_CLUSTER = 10;
const MIN_TOTAL = 100;
const MAX_CLAIM_WORDS = 40;

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) { passed += 1; process.stdout.write(`  PASS ${name}\n`); }
  else { failed += 1; process.stdout.write(`  FAIL ${name}${detail ? ` — ${detail}` : ''}\n`); }
}

interface Claim {
  id: string; claim: string; credibility: string; topics: string[]; solomonApplication: string;
  source: { title: string; url: string; org: string; author?: string; date?: string; country?: string };
}

// ── 1. Every cluster's claims.json is well-formed ───────────────────────────────────────
const clusters = readdirSync(SEED_DIR).filter((name) => existsSync(join(SEED_DIR, name, 'claims.json'))).sort();
check('at least 6 clusters present', clusters.length >= 6, `found ${clusters.length}`);

const seenIds = new Set<string>();
let total = 0;
const CREDS = new Set(['PRIMARY', 'ACADEMIC', 'PRACTITIONER']);
for (const cluster of clusters) {
  let claims: Claim[] = [];
  let parsed = true;
  try { claims = JSON.parse(readFileSync(join(SEED_DIR, cluster, 'claims.json'), 'utf8')); } catch { parsed = false; }
  check(`${cluster}: claims.json parses as an array`, parsed && Array.isArray(claims));
  if (!parsed || !Array.isArray(claims)) continue;
  total += claims.length;
  check(`${cluster}: >= ${MIN_PER_CLUSTER} claims`, claims.length >= MIN_PER_CLUSTER, `has ${claims.length}`);

  let allFields = true; let allWords = true; let allHttps = true; let allCred = true; let idsOk = true;
  for (const c of claims) {
    if (!c.id || !c.claim || !c.source?.title || !c.source?.url || !c.source?.org || !Array.isArray(c.topics) || !c.solomonApplication) allFields = false;
    if (!c.id || seenIds.has(c.id)) idsOk = false; else seenIds.add(c.id);
    if (String(c.claim || '').trim().split(/\s+/).filter(Boolean).length > MAX_CLAIM_WORDS) allWords = false;
    if (!/^https:\/\//i.test(String(c.source?.url || ''))) allHttps = false;
    if (!CREDS.has(String(c.credibility))) allCred = false;
  }
  check(`${cluster}: every claim has all required fields`, allFields);
  check(`${cluster}: claim ids present and globally unique`, idsOk);
  check(`${cluster}: every claim <= ${MAX_CLAIM_WORDS} words`, allWords);
  check(`${cluster}: every source url is https`, allHttps);
  check(`${cluster}: credibility tier is valid`, allCred);
}
check(`>= ${MIN_TOTAL} claims total`, total >= MIN_TOTAL, `has ${total}`);

// ── 2. The field is registered with a compiling, correctly-scoped trigger ───────────────
const fields = JSON.parse(readFileSync(join(ROOT, 'contracts', 'knowledge-fields.json'), 'utf8'));
const entry = (fields.fields as Array<{ field: string; subdir?: string; triggers: string }>).find((f) => f.field === FIELD);
check('field registered in contracts/knowledge-fields.json', Boolean(entry));
if (entry) {
  let rx: RegExp | null = null;
  try { rx = new RegExp(entry.triggers, 'i'); } catch { rx = null; }
  check('trigger regex compiles', rx !== null);
  if (rx) {
    for (const phrase of ['claude code', 'multi-agent orchestration', 'prompt injection', 'how do I use the agent sdk']) {
      check(`trigger matches "${phrase}"`, rx.test(phrase));
    }
    check('trigger does NOT match "restaurant menu"', !rx.test('restaurant menu'));
    check('trigger does NOT match "the best taco in mesa"', !rx.test('the best taco in mesa'));
  }
}
check('doctrine doc present', existsSync(join(ROOT, 'docs', 'AGENTIC_ENGINEERING_DOCTRINE.md')));

// ── 3. Seeding installs the field where local-corpus.ts reads it ────────────────────────
const scratch = mkdtempSync(join(tmpdir(), 'agentic-corpus-'));
try {
  const corpusRoot = join(scratch, 'sources');
  execFileSync(process.execPath, ['--experimental-sqlite', join(ROOT, 'scripts', 'seed-agentic-engineering-corpus.mjs')], {
    env: { ...process.env, SOLOMON_CORPUS_DIR: corpusRoot },
    stdio: 'pipe',
  });
  check('seed wrote the field dir', existsSync(join(corpusRoot, FIELD)));
  check('seed rendered a cluster .md', clusters.every((c) => existsSync(join(corpusRoot, FIELD, c, `${c}.md`))));
  check('seed wrote a receipt', existsSync(join(corpusRoot, '.receipts', `${FIELD}.json`)));

  const docs = bootstrappedDocuments({ ...process.env, SOLOMON_CORPUS_DIR: corpusRoot } as NodeJS.ProcessEnv);
  const fieldDocs = docs.filter((d) => d.field === FIELD);
  check('bootstrappedDocuments() sees the agentic-engineering field', fieldDocs.length > 0, `saw ${fieldDocs.length}`);
  const md = fieldDocs.find((d) => d.path?.endsWith('.md') && d.text.toLowerCase().includes('agentic engineering'));
  check('a rendered .md passage is readable in the corpus', Boolean(md && md.text.toLowerCase().includes('agentic engineering')));

  // Idempotent re-run: second seed reports the clusters unchanged, still parses.
  const second = execFileSync(process.execPath, ['--experimental-sqlite', join(ROOT, 'scripts', 'seed-agentic-engineering-corpus.mjs')], {
    env: { ...process.env, SOLOMON_CORPUS_DIR: corpusRoot }, stdio: 'pipe',
  }).toString();
  check('re-seed is idempotent (reports unchanged)', /unchanged/.test(second));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

process.stdout.write(`\nAGENTIC ENGINEERING CORPUS: ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
