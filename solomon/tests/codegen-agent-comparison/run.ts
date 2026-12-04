import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-comparison-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

const prompt = [
  'Create a Node.js command line tool called Interval Forge.',
  'Export a function named mergeIntervals(intervals) that validates every interval as a two-number array [start, end] with finite values and start <= end, does not mutate the caller input, sorts a copy, and merges overlapping or touching intervals.',
  'When run with a JSON array in argv[2], print only the merged JSON array.',
  'When run with no argument, print a demonstration result.',
  'Malformed input must print a clear error to stderr and exit nonzero.',
].join(' ');

type Check = { name: string; passed: boolean; detail: string; points: number };

function containedArgs(projectRoot: string, args: string[]): string[] {
  const canonicalRoot = realpathSync(projectRoot);
  return [
    '--permission',
    `--allow-fs-read=${canonicalRoot}`,
    `--allow-fs-write=${canonicalRoot}`,
    ...args,
  ];
}

function containedOptions(projectRoot: string): {
  cwd: string;
  env: NodeJS.ProcessEnv;
  encoding: 'utf8';
  timeout: number;
} {
  return {
    cwd: realpathSync(projectRoot),
    env: {
      NODE_ENV: 'test',
      LANG: 'C',
      LC_ALL: 'C',
      TMPDIR: realpathSync(projectRoot),
      SOLOMON_CODEGEN_CONTAINED: '1',
    },
    encoding: 'utf8',
    timeout: 5_000,
  };
}

async function main(): Promise<void> {
  // This comparison exercises a REAL installed local coding model against Solomon's governed path, so
  // it needs one configured. When SOLOMON_LOCAL_CODING_MODEL is absent (a fresh clone, or a nightly
  // lane that does not export it), honestly SKIP — exit 2 = DEFERRED in tests/run-all-status.ts — rather
  // than hard-fail, which would report a red for a missing prerequisite instead of a code defect. CI
  // supplies it (solomon-macos-proofs.yml runs this with SOLOMON_LOCAL_CODING_MODEL set).
  if (!process.env.SOLOMON_LOCAL_CODING_MODEL) {
    console.log('SKIP codegen-agent-comparison: set SOLOMON_LOCAL_CODING_MODEL to an installed sovereign local model to run the local-vs-Solomon comparison.');
    process.exit(2);
  }
  const [{ initDb }, { createTenant }, { runGovernedCodeGeneration }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/codegen-core.js'),
  ]);
  initDb();
  createTenant('comparison', 'CodeGen Comparison');
  const startedAt = Date.now();
  const result = await runGovernedCodeGeneration({
    tenantId: 'comparison',
    userId: 'comparison-operator',
    prompt,
    projectName: 'Interval Forge',
    promptOrigin: 'typed',
    surfaceOrigin: 'codegen',
  });
  const elapsedMs = Date.now() - startedAt;
  assert(result.project, 'CodeGen did not return a project.');
  const entryPath = join(result.project.rootPath, 'src', 'index.js');
  assert(existsSync(entryPath), 'CodeGen did not return src/index.js.');
  const source = readFileSync(entryPath, 'utf8');
  const checks: Check[] = [];
  const check = (name: string, passed: boolean, detail: string): void => checks.push({ name, passed, detail, points: passed ? 10 : 0 });

  check('actual model source', result.generationProvenance?.modelGenerated === true,
    `${result.generationProvenance?.providerId ?? 'unknown'}: ${result.generationProvenance?.reason ?? 'no provenance'}`);
  check('Solomon validation envelope', result.validationChecks.length > 0 && result.validationChecks.every((entry) => entry.passed),
    result.validationChecks.map((entry) => `${entry.name}=${entry.passed ? 'PASS' : 'FAIL'}`).join(', '));

  const canonicalEntryPath = join(realpathSync(result.project.rootPath), 'src', 'index.js');
  const behaviorProbe = `
const report = { exported: false, overlap: false, touching: false, nested: false, immutable: false, rejectsInvalid: false };
try {
  const generated = await import(${JSON.stringify(`${pathToFileURL(canonicalEntryPath).href}?comparison=${Date.now()}`)});
  report.exported = typeof generated.mergeIntervals === 'function';
  if (report.exported) {
    const run = generated.mergeIntervals;
    report.overlap = JSON.stringify(run([[1,4],[2,6],[9,10]])) === '[[1,6],[9,10]]';
    report.touching = JSON.stringify(run([[1,2],[2,3],[8,9]])) === '[[1,3],[8,9]]';
    report.nested = JSON.stringify(run([[8,10],[1,9],[2,3],[-2,-1]])) === '[[-2,-1],[1,10]]';
    const original = [[5,7],[1,2],[2,4]];
    const before = JSON.stringify(original);
    run(original);
    report.immutable = JSON.stringify(original) === before;
    try { run([[4,1],[2,Number.NaN]]); } catch { report.rejectsInvalid = true; }
  }
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
}
process.stdout.write(JSON.stringify(report));
`;
  let behavior: Record<string, unknown> = {};
  try {
    const evaluated = spawnSync(
      process.execPath,
      containedArgs(result.project.rootPath, ['--input-type=module', '--eval', behaviorProbe]),
      containedOptions(result.project.rootPath),
    );
    behavior = evaluated.status === 0 ? JSON.parse(evaluated.stdout) as Record<string, unknown> : { error: evaluated.stderr };
  } catch (error) {
    behavior = { error: error instanceof Error ? error.message : String(error) };
  }
  check('required exported API', behavior.exported === true, String(behavior.error ?? 'Expected export function mergeIntervals(intervals).'));
  check('overlap merge', behavior.overlap === true, 'Expected [[1,6],[9,10]].');
  check('touching merge', behavior.touching === true, 'Expected touching intervals to merge.');
  check('unsorted nested merge', behavior.nested === true, 'Expected stable result for unsorted and nested intervals.');
  check('caller input immutability', behavior.immutable === true, 'Input must not be sorted or rewritten in place.');
  check('input validation', behavior.rejectsInvalid === true, 'Invalid or non-finite intervals must throw.');

  const cli = spawnSync(
    process.execPath,
    containedArgs(result.project.rootPath, [canonicalEntryPath, '[[5,8],[1,3],[3,6]]']),
    containedOptions(result.project.rootPath),
  );
  check('CLI valid-input contract', cli.status === 0 && cli.stdout.trim() === '[[1,8]]', `status=${cli.status}; stdout=${cli.stdout.trim()}; stderr=${cli.stderr.trim()}`);
  const badCli = spawnSync(
    process.execPath,
    containedArgs(result.project.rootPath, [canonicalEntryPath, 'not-json']),
    containedOptions(result.project.rootPath),
  );
  const safeSource = !/\b(?:eval|Function|fetch|child_process|https?:\/\/)\b/.test(source) && !source.includes('Math.random');
  check('CLI failure and dependency safety', badCli.status !== 0 && badCli.stderr.trim().length > 0 && safeSource,
    `badStatus=${badCli.status}; stderr=${badCli.stderr.trim().slice(0, 160)}; safeSource=${safeSource}`);

  const score = checks.reduce((total, entry) => total + entry.points, 0);
  const report = {
    prompt,
    model: process.env.SOLOMON_LOCAL_CODING_MODEL,
    elapsedMs,
    projectRoot: result.project.rootPath,
    sourcePath: entryPath,
    outputTruth: result.outputTruth,
    provenance: result.generationProvenance,
    solomonValidation: result.validationChecks,
    independentScore: score,
    independentMaximum: 100,
    checks,
    source,
  };
  console.log(`SOLOMON_CODEGEN_COMPARISON_REPORT=${JSON.stringify(report)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
