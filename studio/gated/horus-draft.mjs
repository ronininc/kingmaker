// Prepare a draft reply for one synthetic inbox thread. The result is text bound
// to a thread; there is no recipient, no transport and no send function here.
import { sha256 } from './owner-gate.mjs';

export function threadsFromFixture(html) {
  return [...html.matchAll(/<p>Thread ([A-Z]\d{2}) · ([^<]+)<\/p>[\s\S]*?<textarea id="([a-z-]+)"[^>]*maxlength="(\d+)"/g)]
    .map(([, id, person, field, max]) => ({ id, person, field, maxLength: Number(max) }));
}
export function prepareDraft({ threads, threadId, text }) {
  const found = threads.filter(t => t.id === threadId);
  if (found.length !== 1) throw Error('DRAFT_THREAD_NOT_FOUND');
  const clean = typeof text === 'string' ? text.replace(/\r\n?/g, '\n').trim() : '';
  if (!clean || clean.length > found[0].maxLength || /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(clean)) throw Error('DRAFT_TEXT_REFUSED');
  return Object.freeze({ schema: 'kingmaker.synthetic-draft/1', threadId, field: found[0].field, text: clean, textSha256: sha256(clean), sent: false });
}
