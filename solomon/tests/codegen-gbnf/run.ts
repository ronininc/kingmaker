#!/usr/bin/env tsx
/**
 * CodeGen GBNF proof — the manifest JSON schemas as llama.cpp GBNF grammars, a
 * recognizer that checks candidates against them, and the llama.cpp-compatible
 * provider path that sends the grammar. Hermetic: no model; the llama.cpp
 * server is a localhost stub (llama.cpp itself is NOT installed here, so these
 * checks prove the grammar and the wiring, not a live grammar-constrained decode).
 *
 *   GB-01..02  both manifest schemas convert to GBNF with a root rule, and the
 *              emitted grammar parses back through the recognizer's own parser;
 *   GB-03..06  valid manifests are accepted: compact, pretty-printed, escapes
 *              (quotes, backslashes, \n, \u00XX, astral code points), edit manifests;
 *   GB-07..12  malformed ones are rejected: missing required key, wrong type,
 *              trailing garbage, raw control char in a string, unterminated string,
 *              prose around the JSON;
 *   GB-13      round trip: 200 generated manifests (random content incl. escapes)
 *              are grammar-accepted AND parse through parseModelFileManifest to the
 *              same files;
 *   GB-14      grammar ⊂ parser, not equal: a grammar-valid but path-unsafe manifest
 *              is still refused by the parser (the grammar checks shape only);
 *   GB-15..16  the recognizer handles hand-written GBNF (alternation, ranges,
 *              {m,n}) and refuses bad grammars / left recursion honestly;
 *   GB-17..19  with SOLOMON_LOCAL_CODING_BACKEND=llamacpp the provider POSTs to
 *              /completion carrying the exact grammar, parses a valid reply, and
 *              fails CLOSED on a reply that violates the grammar;
 *   GB-20      the default (Ollama) backend never sends a grammar field.
 *   GB-21      number/integer/boolean primitives: exponents with any digits are
 *              accepted, malformed numbers are rejected, and an unsupported schema
 *              keyword is refused loudly instead of approximated.
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gbnfAccepts, jsonSchemaToGbnf, parseGbnf } from '../../server/src/runtime/coding/gbnf.js';
import {
  EDIT_MANIFEST_GBNF, FILE_MANIFEST_GBNF, OLLAMA_EDIT_MANIFEST_FORMAT, OLLAMA_FILE_MANIFEST_FORMAT,
  localCodingDecodeConstraint, localModelCodingProvider,
} from '../../server/src/runtime/coding/local-model-provider.js';
import { parseModelFileManifest } from '../../server/src/runtime/codegen-file-manifest.js';

let passed = 0;
const TOTAL = 21;
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}

// Deterministic PRNG so the round-trip corpus is reproducible.
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

async function main(): Promise<void> {
  console.log('\n  CODEGEN GBNF\n');
  const fileGrammar = jsonSchemaToGbnf(OLLAMA_FILE_MANIFEST_FORMAT as never);
  const editGrammar = jsonSchemaToGbnf(OLLAMA_EDIT_MANIFEST_FORMAT as never);
  ok('GB-01 both manifest schemas convert to GBNF with a root rule (and the provider exports the same text)',
    /^root ::= /m.test(fileGrammar) && /^root ::= /m.test(editGrammar) && fileGrammar === FILE_MANIFEST_GBNF && editGrammar === EDIT_MANIFEST_GBNF,
    `${fileGrammar.split('\n').length - 1} / ${editGrammar.split('\n').length - 1} rules`);
  const parsedFile = parseGbnf(fileGrammar);
  const parsedEdit = parseGbnf(editGrammar);
  ok('GB-02 the emitted grammars parse back cleanly', parsedFile.ok && parsedEdit.ok, JSON.stringify([parsedFile.ok || parsedFile.error, parsedEdit.ok || parsedEdit.error]));
  console.log(`\n${fileGrammar}`);

  const compact = JSON.stringify({ files: [{ path: 'src/index.js', content: 'export const x = 1;\n' }] });
  ok('GB-03 a compact file manifest is accepted', gbnfAccepts(fileGrammar, compact).ok);
  const pretty = JSON.stringify({ files: [{ path: 'src/a.js', content: 'a' }, { path: 'src/b.js', content: 'b' }] }, null, 2);
  ok('GB-04 a pretty-printed multi-file manifest is accepted', gbnfAccepts(fileGrammar, pretty).ok, gbnfAccepts(fileGrammar, pretty).error ?? '');
  const escapes = JSON.stringify({ files: [{ path: 'src/q.js', content: 'const s = "a\\"b";\n\ttab\u0001   😀 back\\slash /' }] });
  ok('GB-05 escapes (quote, backslash, newline, tab, \\u0001, U+2028, astral) are accepted', gbnfAccepts(fileGrammar, escapes).ok, gbnfAccepts(fileGrammar, escapes).error ?? '');
  const editOnly = JSON.stringify({ edits: [{ path: 'src/index.js', old: 'return 1;', new: 'return 2;' }] });
  const editAndFiles = JSON.stringify({ edits: [{ path: 'src/index.js', old: 'a', new: 'b' }], files: [{ path: 'src/new.js', content: 'x' }] });
  ok('GB-06 edit manifests (edits only; edits + new files) are accepted by the edit grammar, refused by the file grammar',
    gbnfAccepts(editGrammar, editOnly).ok && gbnfAccepts(editGrammar, editAndFiles).ok && !gbnfAccepts(fileGrammar, editOnly).ok);

  const reject = (label: string, grammar: string, text: string): void => {
    const result = gbnfAccepts(grammar, text);
    ok(label, !result.ok, result.error ?? 'accepted?!');
  };
  reject('GB-07 missing required "content" is rejected', fileGrammar, '{"files":[{"path":"a.js"}]}');
  reject('GB-08 wrong type (content as number) is rejected', fileGrammar, '{"files":[{"path":"a.js","content":42}]}');
  reject('GB-09 trailing garbage after the manifest is rejected', fileGrammar, `${compact} and some prose`);
  reject('GB-10 a raw (unescaped) newline inside a JSON string is rejected', fileGrammar, '{"files":[{"path":"a.js","content":"line1\nline2"}]}');
  reject('GB-11 an unterminated string is rejected', fileGrammar, '{"files":[{"path":"a.js","content":"abc}]}');
  reject('GB-12 prose/markdown fences around the JSON are rejected', fileGrammar, `\`\`\`json\n${compact}\n\`\`\``);

  // Round trip over a generated corpus.
  const rand = prng(20260929);
  const alphabet = ['a', 'Z', '0', ' ', '\n', '\t', '"', '\\', '/', '{', '}', '[', ']', ':', ',', '\u0000', '\u001f', '\u007f', 'é', '中', '😀', ' '];
  let roundTrips = 0;
  let firstFailure = '';
  for (let n = 0; n < 200; n += 1) {
    const fileCount = 1 + Math.floor(rand() * 3);
    const files = Array.from({ length: fileCount }, (_, index) => ({
      path: `src/m${n}_${index}.js`,
      content: Array.from({ length: Math.floor(rand() * 120) }, () => alphabet[Math.floor(rand() * alphabet.length)]).join(''),
    }));
    const text = JSON.stringify({ files }, null, rand() < 0.5 ? 2 : undefined);
    const accepted = gbnfAccepts(fileGrammar, text);
    const parsed = parseModelFileManifest(text);
    const same = parsed.ok && JSON.stringify(parsed.files) === JSON.stringify(files);
    if (accepted.ok && same) roundTrips += 1;
    else if (!firstFailure) firstFailure = `#${n}: accepted=${accepted.ok}(${accepted.error ?? ''}) parsed=${parsed.ok}`;
  }
  ok('GB-13 200 generated manifests are grammar-accepted AND parse to the same files', roundTrips === 200, firstFailure || `${roundTrips}/200`);

  const unsafe = JSON.stringify({ files: [{ path: '../../etc/passwd', content: 'x' }] });
  const unsafeParse = parseModelFileManifest(unsafe);
  ok('GB-14 the grammar checks SHAPE only: a traversal path is grammar-valid but still refused by the parser',
    gbnfAccepts(fileGrammar, unsafe).ok && !unsafeParse.ok && /UNSAFE_PATH/.test(unsafeParse.ok ? '' : unsafeParse.error),
    unsafeParse.ok ? 'parsed?!' : unsafeParse.error);

  const handWritten = 'root ::= greeting " " name ("!" | "?"){1,3}\ngreeting ::= "hi" | "hello"\nname ::= [A-Z] [a-z]{1,8}\n';
  ok('GB-15 a hand-written grammar (alternation, ranges, {m,n}) accepts and rejects correctly',
    gbnfAccepts(handWritten, 'hello Ada!!').ok && gbnfAccepts(handWritten, 'hi Bob?').ok
      && !gbnfAccepts(handWritten, 'hello ada!').ok && !gbnfAccepts(handWritten, 'hi Bob!!!!').ok);
  const leftRecursive = gbnfAccepts('root ::= root "a" | "a"\n', 'aaa');
  const undefinedRule = parseGbnf('root ::= missing\n');
  ok('GB-16 bad grammars are refused honestly (left recursion, undefined rule, no root)',
    !leftRecursive.ok && /LEFT_RECURSION/.test(leftRecursive.error ?? '')
      && !undefinedRule.ok && /undefined rule/.test(undefinedRule.ok ? '' : undefinedRule.error)
      && !parseGbnf('start ::= "a"\n').ok,
    `${leftRecursive.error} | ${undefinedRule.ok ? '' : undefinedRule.error}`);

  // llama.cpp-compatible provider wiring against a localhost stub.
  const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
  let reply = compact;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
      seen.push({ url: String(req.url), body });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/completion') res.end(JSON.stringify({ content: reply }));
      else res.end(JSON.stringify({ response: reply }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const llamaEnv = { SOLOMON_LOCAL_CODING_MODEL: 'stub-gguf', SOLOMON_LOCAL_CODING_MODEL_URL: url, SOLOMON_LOCAL_CODING_BACKEND: 'llamacpp' } as NodeJS.ProcessEnv;
    const ctx = { repoRoot: process.cwd(), env: llamaEnv };
    const good = await localModelCodingProvider.generateAsync!({ kind: 'GENERATE', intent: 'write a module', outputPath: 'src/index.js' }, ctx);
    ok('GB-17 llamacpp backend POSTs /completion carrying the exact file-manifest grammar',
      seen.length === 1 && seen[0].url === '/completion' && seen[0].body.grammar === FILE_MANIFEST_GBNF && localCodingDecodeConstraint(llamaEnv).constraint === 'GBNF_GRAMMAR',
      `url=${seen[0]?.url} grammarSent=${typeof seen[0]?.body.grammar}`);
    ok('GB-18 a grammar-valid reply is parsed into the manifest and labelled as GBNF-decoded',
      good.ok && good.changes[0]?.path === 'src/index.js' && /GBNF grammar/.test(good.reason), good.reason);
    reply = `Sure! ${compact}`;
    const bad = await localModelCodingProvider.generateAsync!({ kind: 'GENERATE', intent: 'write a module', outputPath: 'src/index.js', outputMode: 'edits' }, ctx);
    ok('GB-19 a reply that violates the grammar fails CLOSED (even though the lenient parser could salvage it)',
      !bad.ok && /violated the edit manifest GBNF grammar/.test(bad.reason) && seen[1]?.body.grammar === EDIT_MANIFEST_GBNF && parseModelFileManifest(reply).ok,
      bad.reason);
    reply = compact;
    const ollamaEnv = { SOLOMON_LOCAL_CODING_MODEL: 'stub', SOLOMON_LOCAL_CODING_MODEL_URL: url } as NodeJS.ProcessEnv;
    const viaOllama = await localModelCodingProvider.generateAsync!({ kind: 'GENERATE', intent: 'write a module', outputPath: 'src/index.js' }, { repoRoot: process.cwd(), env: ollamaEnv });
    const last = seen[seen.length - 1];
    ok('GB-20 the default Ollama backend sends the JSON-schema format and never a grammar field',
      viaOllama.ok && last.url === '/api/generate' && !('grammar' in last.body) && typeof last.body.format === 'object' && localCodingDecodeConstraint(ollamaEnv).grammarField === false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const numeric = jsonSchemaToGbnf({ type: 'object', properties: { n: { type: 'number' }, i: { type: 'integer' }, b: { type: 'boolean' } }, required: ['n', 'i', 'b'] });
  const accepts = ['{"n":1.5e10,"i":0,"b":true}', '{"n":-0.25,"i":-42,"b":false}', '{"n":6.02E+23,"i":7,"b":true}', '{"n":1e-300,"i":10,"b":false}']
    .every((text) => gbnfAccepts(numeric, text).ok);
  const rejects = ['{"n":1e,"i":0,"b":true}', '{"n":.5,"i":0,"b":true}', '{"n":1,"i":1.5,"b":true}', '{"n":1,"i":0,"b":"true"}', '{"n":01,"i":0,"b":true}']
    .every((text) => !gbnfAccepts(numeric, text).ok);
  let refused = '';
  try { jsonSchemaToGbnf({ type: 'string', pattern: '^[a-z]+$' } as never); } catch (error) { refused = error instanceof Error ? error.message : String(error); }
  ok('GB-21 number/integer/boolean primitives accept valid JSON numbers (any exponent digits) and reject malformed ones; unsupported keywords are refused',
    accepts && rejects && /GBNF_UNSUPPORTED_SCHEMA_KEYWORD:pattern/.test(refused), `accepts=${accepts} rejects=${rejects} ${refused}`);

  console.log(`\n  CODEGEN GBNF: ${passed}/${TOTAL} PASSED\n`);
  assert.equal(passed, TOTAL);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
