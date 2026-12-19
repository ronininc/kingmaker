import { createHash, verify } from 'node:crypto';
import { createJobDispatcher } from './job-dispatcher.mjs';
import { createDurableJobPool } from './durable-job-pool.mjs';

const sha = x => createHash('sha256').update(x).digest('hex');
const validId = x => typeof x === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(x);
export const approvalBytes = a => Buffer.from(JSON.stringify([
  'kingmaker-hermes-twin-v1', a.instanceId, a.tenantId, a.orderId, a.textSha256, a.expiresAt,
]));
export const receiptBytes = r => Buffer.from(JSON.stringify([
  'hermes-observer-twin-v1', r.instanceId, r.tenantId, r.orderId, r.jobId, r.textSha256,
  r.attempt, r.transportCalls, r.outputSha256,
]));
const authentic = (key, bytes, sig) => {
  try { return typeof sig === 'string' && verify(null, bytes, key, Buffer.from(sig, 'base64url')); }
  catch { return false; }
};

// Call only from the owning Kingmaker session *after* its authenticated approval.
// This is not registered at the automation inbox and creates no network listener.
export function createGovernedHermesIssuer({ queuePath, instanceId, tenantId,
  approvalKey, observerKey, runObserved, runSerial = task => task(), now = Date.now }) {
  if (!validId(instanceId) || !validId(tenantId) || typeof runObserved !== 'function' ||
      approvalKey?.asymmetricKeyType !== 'ed25519' || observerKey?.asymmetricKeyType !== 'ed25519' ||
      approvalKey.export({ type: 'spki', format: 'der' }).equals(observerKey.export({ type: 'spki', format: 'der' }))) {
    throw new Error('UNTRUSTED_TWIN_CONFIGURATION');
  }
  let running = false;
  const pool = createDurableJobPool({ path: queuePath, maxAttempts: 1, now });
  return {
    async issue({ text, approval }) {
      if (!approval || typeof text !== 'string' || text !== text.trim() || !text || text.length > 4000 ||
          approval.instanceId !== instanceId || approval.tenantId !== tenantId || !validId(approval.orderId) ||
          approval.textSha256 !== sha(text) || !Number.isSafeInteger(approval.expiresAt) ||
          approval.expiresAt <= now() || !authentic(approvalKey, approvalBytes(approval), approval.signature)) {
        throw new Error('EXACT_OWNER_APPROVAL_REQUIRED');
      }
      if (running) throw new Error('KINGMAKER_ISSUER_BUSY');
      running = true;
      try {
        return await runSerial(async () => {
          if (approval.expiresAt <= now()) throw Error('STUDIO_WEBSITE_APPROVAL_EXPIRED');
          const orderId = approval.orderId;
          const scope = { instanceId, tenantId, orderId, textSha256: sha(text) };
          const jobId = 'kmh_' + sha(JSON.stringify([instanceId, tenantId, orderId])).slice(0,40);
          const q = pool.submit({ text, idempotencyKey: jobId, adapter: jobId, jobId, attempts: 1 });
          if (q.duplicate) return q;  // no retry on lost evidence, crash or replay
          const dispatcher = createJobDispatcher({ pool, workerId: 'kingmaker-native',
            adapters: { [jobId]: async ({ id, text: leasedText, attempt, signal }) => {
              if (id !== jobId || sha(leasedText) !== scope.textSha256 || attempt !== 1 ||
                  approval.expiresAt <= now() || signal.aborted) throw new Error('LEASE_SCOPE_MISMATCH');
              const r = await runObserved({ ...scope, jobId, text: leasedText, attempt, signal, providerApproval: approval, authorizationExpiresAt: approval.expiresAt });
              if (!r || r.instanceId !== instanceId || r.tenantId !== tenantId ||
                  r.orderId !== orderId || r.jobId !== jobId || r.textSha256 !== scope.textSha256 ||
                  r.attempt !== 1 || r.transportCalls !== 1 || !/^[a-f0-9]{64}$/.test(r.outputSha256 ?? '') ||
                  !authentic(observerKey, receiptBytes(r), r.signature)) throw new Error('UNVERIFIED_HERMES_RECEIPT');
              return { kind: 'observed-hermes', reviewRequired: true, ...scope, jobId,
                attempt: r.attempt, transportCalls: r.transportCalls, outputSha256: r.outputSha256,
                observerSignature: r.signature };
            } },
          });
          return await dispatcher.runOne();
        });
      } finally { running = false; }
    },
    events: () => pool.events(),
  };
}
