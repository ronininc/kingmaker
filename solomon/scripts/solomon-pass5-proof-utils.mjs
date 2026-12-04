import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const root = process.cwd();
export const proofDir = join(root, '.test-runtime', 'proofs');

export function assertInsideWorkspace(targetPath) {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(targetPath);
  if (!resolvedTarget.startsWith(`${resolvedRoot}\\`) && !resolvedTarget.startsWith(`${resolvedRoot}/`) && resolvedTarget !== resolvedRoot) {
    throw new Error(`Refusing to use path outside workspace: ${resolvedTarget}`);
  }
}

export function readJson(relativePath) {
  const absolutePath = join(root, relativePath);
  assertInsideWorkspace(absolutePath);
  if (!existsSync(absolutePath)) {
    throw new Error(`Required JSON file missing: ${absolutePath}`);
  }
  return JSON.parse(readFileSync(absolutePath, 'utf8'));
}

export function readText(relativePath) {
  const absolutePath = join(root, relativePath);
  assertInsideWorkspace(absolutePath);
  if (!existsSync(absolutePath)) {
    throw new Error(`Required file missing: ${absolutePath}`);
  }
  return readFileSync(absolutePath, 'utf8');
}

export function exists(relativePath) {
  const absolutePath = join(root, relativePath);
  assertInsideWorkspace(absolutePath);
  return existsSync(absolutePath);
}

export function mtimeMs(relativePath) {
  const absolutePath = join(root, relativePath);
  assertInsideWorkspace(absolutePath);
  return statSync(absolutePath).mtimeMs;
}

export function makeReport(failedStatus) {
  return {
    status: failedStatus,
    startedAt: new Date().toISOString(),
    completedAt: null,
    checks: [],
    blockers: [],
  };
}

export function addCheck(report, name, passed, detail, extra = {}) {
  report.checks.push({
    name,
    status: passed ? 'PASS' : 'FAIL',
    detail,
    ...extra,
  });
  if (!passed) report.blockers.push(`${name}: ${detail}`);
}

export function writeProof(fileName, report) {
  const proofPath = join(proofDir, fileName);
  assertInsideWorkspace(proofPath);
  mkdirSync(dirname(proofPath), { recursive: true });
  writeFileSync(proofPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return proofPath;
}

export function finalizeProof(fileName, report, passStatus, failStatus) {
  report.completedAt = new Date().toISOString();
  report.status = report.blockers.length === 0 ? passStatus : failStatus;
  const proofPath = writeProof(fileName, report);
  if (report.status !== passStatus) {
    console.error(`${report.status}: ${report.blockers.join('; ')}`);
    process.exitCode = 1;
  } else {
    console.log(`${passStatus}: report=${proofPath}`);
  }
}
