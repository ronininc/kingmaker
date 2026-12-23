// Host-side review of one finished CRM board job: ties the signed grant, the
// exact container image and the durable receipt together. Reads only.
import { checkedGrant, grantBytes, hash, previewReceipt } from '../agnostic-crm-container/protocol.mjs';
import { canonical, exactKeys } from './owner-gate.mjs';

export function reviewCrmJob({ packet, authority, durable, image }) {
  const grant = checkedGrant(packet, authority), expected = previewReceipt(grant), problems = [];
  if (!/^[a-z0-9][a-z0-9._:/-]{1,253}@sha256:[a-f0-9]{64}$/.test(image ?? '')) throw Error('CRM_IMAGE_DIGEST_REQUIRED');
  if (!exactKeys(durable, ['grantSha256', 'image', 'receipt', 'observedAt'])) problems.push('RECEIPT_SHAPE');
  else {
    if (durable.image !== image) problems.push('DIFFERENT_CONTAINER_IMAGE');
    if (durable.grantSha256 !== hash(grantBytes(grant))) problems.push('DIFFERENT_GRANT');
    if (canonical(durable.receipt) !== canonical(expected)) problems.push('RECEIPT_CONTENT');
    if (!Number.isSafeInteger(durable.observedAt) || durable.observedAt > grant.expiresAt) problems.push('OBSERVED_AFTER_EXPIRY');
  }
  return { schema: 'studio-crm-host-review/1', jobId: grant.jobId, image, ok: !problems.length, problems, result: problems.length ? null : expected.result, writes: 0, ownerReviewRequired: true };
}
