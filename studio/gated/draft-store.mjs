// Private website drafts and their completion records. Drafts are kept by digest,
// so a record always points at the exact bytes that were produced.
import { mkdirSync, readFileSync, existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from './owner-gate.mjs';
import { readPrivateJson, writeOnce } from './gated-runner.mjs';

const jobId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{4,80}$/.test(value);
export function createDraftStore(root, { now = Date.now } = {}) {
  for (const dir of [root, join(root, 'drafts'), join(root, 'jobs')]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(dir); if (!st.isDirectory() || st.uid !== process.getuid() || st.mode & 0o077) throw Error('DRAFT_PRIVATE_FOLDER_REQUIRED');
  }
  const record = (job, stage) => join(root, 'jobs', `${job}.${stage}.json`);
  const read = path => existsSync(path) ? readPrivateJson(path, 4 * 1024 * 1024) : null;
  return Object.freeze({
    open(job, requestText) {
      if (!jobId(job) || typeof requestText !== 'string' || !requestText.trim() || requestText.length > 4000) throw Error('DRAFT_JOB_INVALID');
      writeOnce(record(job, 'open'), { job, requestSha256: sha256(requestText), openedAt: now() });
    },
    complete(job, html) {
      if (!jobId(job) || !read(record(job, 'open'))) throw Error('DRAFT_JOB_NOT_OPEN');
      if (typeof html !== 'string' || !html.trim() || Buffer.byteLength(html) > 2 * 1024 * 1024) throw Error('DRAFT_INVALID');
      const digest = sha256(html), path = join(root, 'drafts', `${digest}.json`);
      if (!existsSync(path)) writeOnce(path, { html });
      writeOnce(record(job, 'done'), { job, draftSha256: digest, completedAt: now(), published: false });
      return digest;
    },
    status(job) {
      if (!jobId(job)) throw Error('DRAFT_JOB_INVALID');
      const opened = read(record(job, 'open')), done = read(record(job, 'done'));
      if (!opened) return { state: 'unknown' };
      if (!done) return { state: 'open' };
      const html = read(join(root, 'drafts', `${done.draftSha256}.json`))?.html;
      return typeof html === 'string' && sha256(html) === done.draftSha256 ? { state: 'complete', draftSha256: done.draftSha256, published: false } : { state: 'draft-missing-or-changed' };
    },
    draft(digest) {
      if (!/^[a-f0-9]{64}$/.test(digest ?? '')) throw Error('DRAFT_INVALID');
      const html = read(join(root, 'drafts', `${digest}.json`))?.html;
      if (typeof html !== 'string' || sha256(html) !== digest) throw Error('DRAFT_MISSING_OR_CHANGED');
      return html;
    },
  });
}
