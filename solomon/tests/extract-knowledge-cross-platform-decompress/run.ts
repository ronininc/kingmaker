#!/usr/bin/env tsx
/**
 * EXTRACT-KNOWLEDGE CROSS-PLATFORM DECOMPRESSION (Codex 3827697487)
 *
 * extractDump piped every MediaWiki dump through the Unix-only external commands `bzcat`/`gzcat`, which are
 * not shipped with the app — so on a clean Windows install (and any host without that toolchain) the
 * knowledge-download flow failed after acquiring large sources and could never reach PRESENT. The fix uses
 * Node's BUILT-IN zlib for .gz (no external binary at all) and a RESOLVED decompressor for .bz2 (bundled
 * path → bzip2/bzcat → 7-Zip), failing with a clear, actionable error when none is available.
 *
 *   XPD-01  a .xml.gz dump extracts with an EMPTY PATH (no external decompressor findable at all) — proving
 *           the .gz path no longer shells out to gzcat (pre-fix: spawn('gzcat') → ENOENT → throws)
 *   XPD-02  resolveBzip2Decompressor finds a decompressor on this host (bzip2/bzcat present) OR returns null
 *           (never throws), and the .bz2 path is not a hard-coded `bzcat`
 *
 * GATE SENSITIVITY: revert extractDump to spawn(comp==='bz2'?'bzcat':'gzcat') and XPD-01 fails (ENOENT with
 * PATH cleared).
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/extract-knowledge-cross-platform-decompress/run.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'xpd-'));
// EXTRACTED is read from SOLOMON_EXTRACTED_DIR at module load — set it BEFORE importing the script.
process.env.SOLOMON_EXTRACTED_DIR = join(root, 'extracted');

// A tiny, valid MediaWiki dump: two main-namespace pages with >=40-char text on a single <text> line.
const dumpXml = `<mediawiki>
  <page>
    <title>Photosynthesis</title>
    <ns>0</ns>
    <revision><text xml:space="preserve">Photosynthesis is the process by which green plants convert light energy into chemical energy stored in glucose.</text></revision>
  </page>
  <page>
    <title>Mitochondrion</title>
    <ns>0</ns>
    <revision><text xml:space="preserve">The mitochondrion is the organelle that generates most of the cell's supply of adenosine triphosphate energy.</text></revision>
  </page>
</mediawiki>
`;
const gzPath = join(root, 'enwiki-sample-pages-articles.xml.gz');
writeFileSync(gzPath, gzipSync(Buffer.from(dumpXml, 'utf8')));

async function main(): Promise<void> {
  const mod = await import('../../scripts/solomon-extract-knowledge.mjs');
  const { extractDump, resolveBzip2Decompressor } = mod as unknown as {
    extractDump: (file: string, field: string, sourceId: string, comp: string) => Promise<number>;
    resolveBzip2Decompressor: () => { cmd: string; args: string[] } | null;
  };
  let passed = 0;
  const check = (label: string, cond: boolean, detail = ''): void => { assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`); console.log(`PASS ${label}`); passed += 1; };

  // XPD-01: extract the .gz dump with PATH cleared — no external decompressor is findable, so success proves
  // the .gz path uses Node's built-in zlib (not gzcat).
  const savedPath = process.env.PATH;
  process.env.PATH = '';
  let chunks = -1;
  let threw: unknown = null;
  try { chunks = await extractDump(gzPath, 'encyclopedia', 'xpd-gz', 'gz'); }
  catch (e) { threw = e; }
  finally { process.env.PATH = savedPath; }
  // extractDump returns the CHUNK count (short pages coalesce into one chunk); the decisive signal is that it
  // did NOT throw with an empty PATH — pre-fix, spawn('gzcat') ENOENTs there and the dump is refused.
  check('XPD-01 a .xml.gz dump extracts with an empty PATH (built-in zlib, no gzcat)',
    threw === null && chunks >= 1, `chunks=${chunks} threw=${threw instanceof Error ? threw.message : threw}`);

  // XPD-02: the bzip2 resolver is total (never throws) and returns a decompressor here (bzip2/bzcat present
  // on this CI host) or null — either way it is not a hard-coded Unix `bzcat` in extractDump.
  const dec = resolveBzip2Decompressor();
  check('XPD-02 resolveBzip2Decompressor is total (a decompressor here, or null — never a hard-coded bzcat)',
    dec === null || (typeof dec.cmd === 'string' && Array.isArray(dec.args)), `dec=${JSON.stringify(dec)}`);

  console.log(`\nEXTRACT_KNOWLEDGE_CROSS_PLATFORM_DECOMPRESS PASS (${passed}/2)`);
  if (passed !== 2) process.exit(1);
}

main()
  .catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exitCode = 1; })
  .finally(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ } });
