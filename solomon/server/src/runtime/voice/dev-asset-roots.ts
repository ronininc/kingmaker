import { existsSync } from 'node:fs';
import path from 'node:path';

/** Dev-only asset resolution across a primary checkout and nested worktrees. */
export function resolveDevAssetRoot(repoRoot: string, directoryName: string, envKey: string): string {
  const explicit = String(process.env[envKey] ?? '').trim();
  if (explicit) return path.resolve(explicit);

  let cursor = path.resolve(repoRoot);
  for (let depth = 0; depth < 10; depth += 1) {
    const candidate = path.join(cursor, directoryName);
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return path.join(repoRoot, directoryName);
}

