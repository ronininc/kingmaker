import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function gitCommonRoot(repoRoot) {
  const result = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--show-toplevel', '--git-common-dir'], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  const lines = String(result.stdout ?? '').trim().split(/\r?\n/);
  const common = lines[1] ? path.resolve(repoRoot, lines[1]) : null;
  return common ? path.dirname(common) : null;
}

/**
 * Resolve a git-ignored Solomon development asset root consistently from a
 * primary checkout or a nested git worktree. Packaged runtime code must never
 * call this; packaging copies the selected assets into Contents/Resources.
 */
export function resolveSolomonDevAssetRoot(repoRoot, directoryName, envKey, env = process.env) {
  const explicit = String(env[envKey] ?? '').trim();
  if (explicit) return path.resolve(explicit);

  const candidates = [path.join(repoRoot, directoryName)];
  let cursor = path.resolve(repoRoot);
  for (let depth = 0; depth < 10; depth += 1) {
    candidates.push(path.join(cursor, directoryName));
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  const commonRoot = gitCommonRoot(repoRoot);
  if (commonRoot) candidates.unshift(path.join(commonRoot, directoryName));

  return candidates.find((candidate) => existsSync(candidate)) ?? path.join(repoRoot, directoryName);
}

/** Resolve one development file that may have been built in the primary checkout. */
export function resolveSolomonDevFile(repoRoot, relativePath, envKey) {
  const explicit = String(process.env[envKey] ?? '').trim();
  if (explicit) return path.resolve(explicit);
  let cursor = path.resolve(repoRoot);
  for (let depth = 0; depth < 10; depth += 1) {
    const candidate = path.join(cursor, relativePath);
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  const commonRoot = gitCommonRoot(repoRoot);
  const commonCandidate = commonRoot ? path.join(commonRoot, relativePath) : null;
  return commonCandidate && existsSync(commonCandidate) ? commonCandidate : path.join(repoRoot, relativePath);
}
