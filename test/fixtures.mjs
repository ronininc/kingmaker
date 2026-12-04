// TEST FIXTURES ONLY. The scanner and push runner below stand in for two
// things this package must never do itself in a test:
//   - Scripture Armor's real scan (the armor lane's verdict over real bytes), and
//   - a real `git push` to GitHub (a live outward act — never in a suite).
// The fixture scanner returns an explicit verdict object; the fixture push
// runner only RECORDS its invocation. The fixture binding record is written
// the way the owner-grant import writes it at install — as data in a temp
// state dir — and fixtures never touch a real installation.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OWNER_COPY_FORMAT, OWNER_COPY_BOUND_VIA } from '../src/owner-copy.mjs';
import { UPDATE_CONFIG_FORMAT } from '../src/update-push.mjs';

export const INSTALL_ID = 'install-origin-0001';
export const OWNER_FINGERPRINT = 'aa11'.repeat(16); // 64 lowercase hex chars
export const OTHER_FINGERPRINT = 'bb22'.repeat(16);
export const FIXTURE_REMOTE = 'fixture:kingmaker-line (never a real remote)';

// Writes the binding record exactly as the owner-grant import drops it.
export function writeBinding(stateDir, { installationId = INSTALL_ID, signerFingerprint = OWNER_FINGERPRINT, ...overrides } = {}) {
  const record = {
    format: OWNER_COPY_FORMAT,
    installationId,
    signerFingerprint,
    boundVia: OWNER_COPY_BOUND_VIA,
    boundAt: '2026-10-31T00:00:00.000Z',
    ...overrides,
  };
  writeFileSync(join(stateDir, 'owner-copy.json'), JSON.stringify(record, null, 2) + '\n');
  return record;
}

export function writeConfig(stateDir, { remote = FIXTURE_REMOTE, branch = 'main' } = {}) {
  const config = { format: UPDATE_CONFIG_FORMAT, remote, branch };
  writeFileSync(join(stateDir, 'update-push.config.json'), JSON.stringify(config, null, 2) + '\n');
  return config;
}

export function fixtureScanner(verdict = 'green') {
  return {
    fixture: true,
    calls: [],
    scan({ digest, manifest }) {
      this.calls.push({ digest, fileCount: manifest.fileCount });
      return verdict === 'green'
        ? { verdict: 'green', detail: 'fixture scan: clean' }
        : { verdict: 'red', detail: 'fixture scan: planted defect' };
    },
  };
}

export function fixturePushRunner(result = { ok: true, detail: 'fixture push recorded' }) {
  return {
    fixture: true,
    calls: [],
    async push(args) {
      this.calls.push(args);
      return result;
    },
  };
}
