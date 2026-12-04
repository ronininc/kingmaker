// lib/submit-request.mjs — "Submit a request to Ronin Inc": the standard in-product request
// item, identical in every Ronin Inc product (the owner's order, 2026-11-05). This is the
// Kingmaker staging of that one standard; the contract below is the standard itself.
//
// THE STANDARD (defined once, here and in ~/workspace/submit-request-item-2026-11-05/SPEC.md):
//   • Label, verbatim: "Submit a request to Ronin Inc".
//   • Fields: request type (brain / method / tool / other), name of the thing, source (repo
//     URL or origin), description of what it does, license if known, free-text notes.
//   • Requester identity is PREFILLED from the product's own account (member identity +
//     registered email) and is never a form field: identity keys inside a submission's input
//     are ignored, so a request can only ever be filed under the signed-in member.
//   • On submit the request is recorded to the Ronin Inc CRM intake as PENDING OWNER GATE
//     with its product of origin. The gate is the owner personally — he verifies the weights
//     and the function and tests submissions in his own VMs. NOTHING auto-enters any library,
//     and there is no scanner gate on admission (rejected by the owner's explicit design).
//   • An acknowledgment email goes to the submitter's registered email; its copy is PENDING
//     OWNER REVIEW (drafted in the LB-plugins job's report) — this module never invents it.
//   • The confirmation the member sees says the request was received and is pending review.
//     No promise, no timeline. Silence after the acknowledgment means pending, never rejection.
//
// This build copy has no live CRM route wired: submit() always records the submission to the
// local outbox (Kingmaker home / Requests) in the exact intake record shape, and a transport
// (the CRM intake route) may be injected — the transport receives that same record and can
// never change its gate status.

import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { kingmakerHome } from './kingmaker-home.mjs';

export const SUBMIT_REQUEST_LABEL = 'Submit a request to Ronin Inc';
export const SUBMISSION_SCHEMA = 'ronin.submit-request/1';
export const GATE_STATUS = 'PENDING OWNER GATE';
export const REQUEST_TYPES = Object.freeze(['brain', 'method', 'tool', 'other']);

/** The form fields, in display order. Identity is deliberately absent — it is prefilled. */
export const REQUEST_FIELDS = Object.freeze([
  { key: 'type', label: 'Request type', required: true, enum: REQUEST_TYPES },
  { key: 'name', label: 'Name of the thing', required: true },
  { key: 'source', label: 'Source (repo URL or origin)', required: true },
  { key: 'description', label: 'What it does', required: true },
  { key: 'license', label: 'License, if known', required: false },
  { key: 'notes', label: 'Notes', required: false },
]);

const clean = (v) => String(v ?? '').trim();

/**
 * Pure: build the CRM-intake record from the product's account + the member's form input.
 * Throws an Error naming the first problem; a caller shows that name and records nothing.
 * Identity comes ONLY from `account` ({ memberId, email, name? }) — the product's own
 * signed-in account. Identity-shaped keys in `input` are never read.
 */
export function buildSubmission({ account, product, input = {}, now = new Date(), id = randomUUID() } = {}) {
  const memberId = clean(account?.memberId);
  const email = clean(account?.email);
  if (!memberId || !email) throw new Error('no signed-in member account to prefill the requester identity from');
  if (!clean(product)) throw new Error('product of origin is required');
  const type = clean(input.type);
  if (!REQUEST_TYPES.includes(type)) throw new Error(`request type must be one of: ${REQUEST_TYPES.join(', ')}`);
  const name = clean(input.name);
  if (!name) throw new Error('name of the thing is required');
  const source = clean(input.source);
  if (!source) throw new Error('source (repo URL or origin) is required');
  const description = clean(input.description);
  if (!description) throw new Error('a description of what it does is required');
  const submittedAt = (now instanceof Date ? now : new Date(now)).toISOString();
  return {
    schema: SUBMISSION_SCHEMA,
    id,
    submittedAt,
    productOfOrigin: clean(product),
    status: GATE_STATUS,
    gate: 'owner-personal',
    requester: { memberId, email, ...(clean(account?.name) ? { name: clean(account.name) } : {}) },
    request: {
      type,
      name,
      source,
      description,
      license: clean(input.license) || 'unknown',
      notes: clean(input.notes),
    },
    acknowledgment: { to: email, copyStatus: 'PENDING OWNER REVIEW' },
  };
}

/** Pure: the confirmation the member sees. Received + pending review; no promise, no timeline. */
export function confirmationFor(record) {
  return [
    `${SUBMIT_REQUEST_LABEL} — received.`,
    `Request ${record.id} (${record.request.type}: ${record.request.name}) is recorded and pending review.`,
    'There is no timeline for review, and a request is not accepted until Ronin Inc says so.',
  ].join('\n');
}

/** The tool registration: one descriptor in lib/tool-call.mjs shape, like socketTools(). */
export function submitRequestTools() {
  return [
    {
      type: 'function',
      function: {
        name: 'ronin_submit_request',
        description: `${SUBMIT_REQUEST_LABEL}: file a request for a brain, a method, a tool, or anything else with Ronin Inc, under the signed-in member's own identity. The request is recorded as ${GATE_STATUS}; filing it never admits anything into any library.`,
        parameters: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: [...REQUEST_TYPES], description: 'what kind of thing is being requested' },
            name: { type: 'string', description: 'the name of the thing' },
            source: { type: 'string', description: 'where it comes from: a repo URL or its origin' },
            description: { type: 'string', description: 'what it does' },
            license: { type: 'string', description: 'its license, if known' },
            notes: { type: 'string', description: 'anything else Ronin Inc should know' },
          },
          required: ['type', 'name', 'source', 'description'],
        },
      },
    },
  ];
}

/** Where queued submissions wait on this machine: Kingmaker home / Requests. */
export function requestsOutboxDir({ env = process.env, home } = {}) {
  return join(kingmakerHome(env, home), 'Requests');
}

/**
 * A submitter bound to one product surface. `account` is the product's signed-in account
 * (the prefill source). `transport(record)` is the CRM intake route when one is wired —
 * a LIVE transport must be the guarded one (lib/submit-transport-guard.mjs: destination
 * binding + egress-policy check + vault-daemon liveness, G7); without one the record
 * waits in the local outbox, marked delivery 'queued-local'.
 * The transport's result is recorded as delivery state only — it cannot change the
 * record's gate status, which stays PENDING OWNER GATE whatever the route answers.
 */
export function createSubmitter({ account, product, outboxDir, transport, now } = {}) {
  const dir = outboxDir ?? requestsOutboxDir();
  return {
    async submit(input = {}) {
      const record = buildSubmission({ account, product, input, now: typeof now === 'function' ? now() : now });
      mkdirSync(dir, { recursive: true });
      const line = JSON.stringify(record);
      appendFileSync(join(dir, 'requests-outbox.jsonl'), `${line}\n`);
      let delivery = 'queued-local';
      if (transport) {
        // Queue-first is the invariant: the record is already durable in the outbox, so a
        // transport that throws (or a guard that refuses, G7) can only ever change the
        // delivery state — never lose the submission, never move its gate status. A live
        // transport is wired through lib/submit-transport-guard.mjs, which never throws;
        // this catch keeps the same promise for any other injected transport.
        try {
          const receipt = await transport(record);
          delivery = receipt?.delivery ?? 'sent-to-crm-intake';
        } catch {
          delivery = 'queued-local';
        }
      }
      const digest = createHash('sha256').update(line).digest('hex');
      return { ok: true, record, delivery, digest, confirmation: confirmationFor(record) };
    },
  };
}

/** Execute the registered tool by name. Arguments are held to the registered schema first
 *  (lib/tool-call.mjs fitsSchema): a call that doesn't fit is refused, never run. */
export async function runSubmitRequestTool(submitter, name, args = {}) {
  const { fitsSchema } = await import('./tool-call.mjs');
  const tool = submitRequestTools().find((t) => t.function.name === name);
  if (!tool) return { ok: false, reason: `unknown submit-request tool: ${name}` };
  if (!fitsSchema(args, tool.function.parameters)) return { ok: false, reason: `arguments do not fit the registered schema of ${name}` };
  try {
    return await submitter.submit(args);
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e) };
  }
}
