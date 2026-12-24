// docs/CURRENT-VERSION.md is the page agents are told to trust, so it may not fall behind package.json or the README.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
test('the version page agrees with package.json and the README', () => {
  const page = read('docs/CURRENT-VERSION.md'), { version } = JSON.parse(read('package.json'));
  assert.equal(/This repository, `main` \| \*\*(\d+\.\d+\.\d+)/.exec(page)?.[1], version);
  assert.equal(/Published release \| \*\*(\d+\.\d+\.\d+)/.exec(page)?.[1], /Last published release: \[(\d+\.\d+\.\d+)\]/.exec(read('README.md'))?.[1]);
  assert.doesNotMatch(/## Which version is current\n([^\n]*)/.exec(read('AGENTS.md'))[1], /\d+\.\d+\.\d+/, 'AGENTS.md points to the page and states no version');
});
