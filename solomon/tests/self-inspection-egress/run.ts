#!/usr/bin/env tsx
// Proves the self-inspection route derives its cloud-egress posture from the ACTUAL operator transcript.
// The prompt embeds `Operator asked: ${transcript}`, so a self-inspection question carrying customer PII
// ("what's broken with the request for john@example.com?") must NOT be escalated to the cloud NIM tier. The
// route previously hardcoded containsSensitiveData:false + preferNim:true, egressing that transcript. It now
// scans the transcript (scanForCustomerData) and, when it carries customer data, keeps the answer LOCAL.
import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
  const { __lastReasoningInvocation, __resetReasoningCapture } = await import('../../server/src/runtime/inference/reasoning-router.js');
  initDb();

  const ctx = (transcript: string) => ({ tenantId: 'sie-tenant', userId: 'sie-user', conversationId: 'sie-conv', transcript });

  // A self-inspection question that carries customer PII → must stay local (no escalation, no NIM).
  __resetReasoningCapture();
  await planRoute('introspection', ctx("what's broken with the request for john@example.com?"));
  const sensitive = __lastReasoningInvocation();
  assert.ok(sensitive, 'the self-inspection path invoked the reasoner');
  assert.equal(sensitive!.options.containsSensitiveData, true, 'a transcript carrying customer PII is flagged sensitive');
  assert.equal(sensitive!.options.allowEscalation, false, 'a sensitive self-inspection transcript must not be escalated to the cloud tier');
  assert.equal(sensitive!.options.preferNim, false, 'a sensitive self-inspection transcript must not prefer the cloud NIM tier');

  // A clean self-inspection question (no customer data) may still use the cloud tier for quality.
  __resetReasoningCapture();
  await planRoute('introspection', ctx('why is native internet unproven?'));
  const clean = __lastReasoningInvocation();
  assert.ok(clean, 'the clean self-inspection path invoked the reasoner');
  assert.equal(clean!.options.containsSensitiveData, false, 'a clean transcript is not flagged sensitive');
  assert.equal(clean!.options.allowEscalation, true, 'a clean self-inspection transcript may escalate for quality');

  console.log('SELF_INSPECTION_EGRESS PASS · a self-inspection transcript carrying customer PII stays on the local model (no cloud escalation); a clean one may still use the cloud tier');
}

main().catch((error) => { console.error(error); process.exit(1); });
