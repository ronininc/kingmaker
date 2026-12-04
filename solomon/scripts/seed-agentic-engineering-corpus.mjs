// SEED THE AGENTIC-ENGINEERING FIELD into Solomon's local corpus.
//
// Copies the repo-committed knowledge-seeds/agentic-engineering/<cluster>/claims.json into the
// corpus dir that server/src/runtime/local-corpus.ts reads (SOLOMON_CORPUS_DIR ?? (SOLOMON_DATA_DIR
// ?? ~/.solomon)/knowledge/sources) under <corpusDir>/agentic-engineering/<cluster>/, and renders a
// human-readable <cluster>.md beside each so findInCorpus can show a passage (a raw JSON array is
// legible to the FTS scan but not to a person). This is DATA ENTRY of Solomon's own paraphrased
// knowledge — nothing here reaches the network, nothing is deleted, and a receipt makes it resumable.
//
//   node --experimental-sqlite scripts/seed-agentic-engineering-corpus.mjs
//
// Idempotent: a cluster whose target claims.json matches the seed (by content) is skipped; changed or
// missing clusters are (re)written. Mirrors the corpus-dir resolution EXACTLY so the seed and the
// runtime never disagree about where the field lives.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_DIR = join(HERE, '..', 'knowledge-seeds', 'agentic-engineering');
const FIELD = 'agentic-engineering';

// ── corpus dir: mirror local-corpus.ts corpusDir() exactly ──────────────────────────────
function corpusDir() {
  return (
    process.env.SOLOMON_CORPUS_DIR
    ?? join(process.env.SOLOMON_DATA_DIR ?? join(process.env.HOME ?? homedir(), '.solomon'), 'knowledge', 'sources')
  );
}

/** Render a cluster's claims as a readable Markdown passage (one bullet per claim, with its source). */
function renderClusterMarkdown(cluster, claims) {
  const lines = [
    `# Agentic engineering — ${cluster}`,
    '',
    `${claims.length} claims. Each is Solomon's own paraphrase of a primary source (never a quote), with`,
    'attribution and how Solomon applies it when delegating to Claude or Codex.',
    '',
  ];
  for (const c of claims) {
    const s = c.source ?? {};
    lines.push(`- ${c.claim}`);
    lines.push(`  - source: ${s.title ?? '(untitled)'} — ${s.org ?? ''}${s.url ? ` — ${s.url}` : ''}`);
    if (c.solomonApplication) lines.push(`  - apply: ${c.solomonApplication}`);
  }
  return `${lines.join('\n')}\n`;
}

function main() {
  if (!existsSync(SEED_DIR)) {
    process.stderr.write(`seed dir missing: ${SEED_DIR}\n`);
    process.exit(1);
  }
  const clusters = readdirSync(SEED_DIR).filter((name) => existsSync(join(SEED_DIR, name, 'claims.json')));
  if (clusters.length === 0) {
    process.stderr.write('no clusters with claims.json found — refusing to seed an empty field\n');
    process.exit(1);
  }
  const root = corpusDir();
  const fieldRoot = join(root, FIELD);
  mkdirSync(fieldRoot, { recursive: true });

  let installed = 0;
  let skipped = 0;
  let totalClaims = 0;
  const receipt = { field: FIELD, seededAtIso: new Date().toISOString(), clusters: {} };

  for (const cluster of clusters.sort()) {
    const seedClaimsPath = join(SEED_DIR, cluster, 'claims.json');
    const seedBody = readFileSync(seedClaimsPath, 'utf8');
    let claims;
    try {
      claims = JSON.parse(seedBody);
    } catch (error) {
      process.stderr.write(`skipping ${cluster}: claims.json is not valid JSON (${error instanceof Error ? error.message : String(error)})\n`);
      continue;
    }
    if (!Array.isArray(claims) || claims.length === 0) {
      process.stderr.write(`skipping ${cluster}: claims.json is not a non-empty array\n`);
      continue;
    }
    totalClaims += claims.length;
    receipt.clusters[cluster] = claims.length;

    const targetDir = join(fieldRoot, cluster);
    mkdirSync(targetDir, { recursive: true });
    const targetClaimsPath = join(targetDir, 'claims.json');
    const targetMdPath = join(targetDir, `${cluster}.md`);

    const current = existsSync(targetClaimsPath) ? readFileSync(targetClaimsPath, 'utf8') : null;
    if (current === seedBody && existsSync(targetMdPath)) {
      skipped += 1;
      process.stdout.write(`  = ${cluster} (${claims.length} claims, unchanged)\n`);
      continue;
    }
    writeFileSync(targetClaimsPath, seedBody);
    writeFileSync(targetMdPath, renderClusterMarkdown(cluster, claims));
    // Carry SOURCES.md through when present (its own attribution passage).
    const seedSources = join(SEED_DIR, cluster, 'SOURCES.md');
    if (existsSync(seedSources)) writeFileSync(join(targetDir, 'SOURCES.md'), readFileSync(seedSources, 'utf8'));
    installed += 1;
    process.stdout.write(`  + ${cluster} (${claims.length} claims)\n`);
  }

  // Receipt (dotfile → skipped by the corpus reader; makes the install auditable + resumable).
  const receiptsDir = join(root, '.receipts');
  mkdirSync(receiptsDir, { recursive: true });
  writeFileSync(join(receiptsDir, `${FIELD}.json`), `${JSON.stringify(receipt, null, 2)}\n`);

  process.stdout.write(`\nagentic-engineering: ${installed} installed, ${skipped} unchanged · ${totalClaims} claims into ${fieldRoot}\n`);
}

main();
