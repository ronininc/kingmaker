// Which source produced a piece of evidence. A dirty checkout is never described as its commit.
import { execFileSync } from 'node:child_process';

export function sourceVersion(repo) {
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = git('rev-parse', '--verify', 'HEAD^{commit}'), changed = git('status', '--porcelain', '--untracked-files=normal').split('\n').filter(Boolean).length;
  return { schema: 'kingmaker.source-version/1', commit, tree: git('rev-parse', 'HEAD^{tree}'), clean: changed === 0, uncommittedPaths: changed };
}
