#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  acceptParticipationReceipt,
  coordinateUniversalParticipation,
  ENGINE_PARTICIPATION_PATHS,
  listEngineParticipationRegistrations,
} from '../../server/src/runtime/universal-participation.js';

const record = coordinateUniversalParticipation({
  tenantId: 'tenant-a', userId: 'user-a', query: 'Draft an email about the CAD project, but do not send it.', traceId: 'trace-a', issuedAt: '2026-07-21T00:00:00.000Z',
  connectors: [{ id: 'gmail', available: true, terms: 'gmail|email' }, { id: 'clover', available: false, terms: 'clover|merchant' }],
  projects: [{ id: 'cad-project', referenceText: 'CAD enclosure geometry project' }, { id: 'unrelated-project', referenceText: 'restaurant inventory' }],
  engineInvocations: [
    { participantId: 'truth-envelope', registeredPath: ENGINE_PARTICIPATION_PATHS['truth-envelope'], invocationId: 'trace-a:truth-envelope' },
    { participantId: 'evidence', registeredPath: ENGINE_PARTICIPATION_PATHS.evidence, invocationId: 'trace-a:evidence' },
  ],
});

assert.equal(record.coverage.engines, '2/13');
assert.equal(record.coverage.connectors, '1/2');
assert.equal(record.coverage.projects, '1/2');
assert.equal(record.coverage.total, '4/17');
assert.equal(record.availability.engines, '13/13');
assert.equal(record.availability.connectors, '1/2');
assert.equal(record.receipts.every((receipt) => receipt.envelopeId === record.envelope.envelopeId && receipt.externalActionPerformed === false), true);
assert.deepEqual(record.contributors, ['truth-envelope', 'evidence']);
console.log('PASS UPR-01 coverage counts only observed engine invocations and relevant ready references');

assert.equal(record.receipts.find((receipt) => receipt.participantId === 'gmail')?.disposition, 'PRELOAD');
assert.equal(record.receipts.find((receipt) => receipt.participantId === 'clover')?.disposition, 'BLOCK');
assert.equal(record.receipts.find((receipt) => receipt.participantId === 'cad-project')?.disposition, 'REFERENCE');
assert.equal(record.receipts.find((receipt) => receipt.participantId === 'unrelated-project')?.disposition, 'ABSTAIN');
const cadReceipt = record.receipts.find((receipt) => receipt.participantId === 'cad-fabrication');
assert.equal(cadReceipt?.disposition, 'ABSTAIN');
assert.equal(cadReceipt?.executionObserved, false);
assert.match(cadReceipt?.reason ?? '', /no matching invocation receipt/i);
console.log('PASS UPR-02 lexical relevance never becomes an engine contribution');

const receipt = record.receipts[0]!;
assert.equal(acceptParticipationReceipt(record, receipt), true);
assert.equal(acceptParticipationReceipt(record, { ...receipt, envelopeVersion: receipt.envelopeVersion + 1 }), false);
assert.equal(acceptParticipationReceipt(record, { ...receipt, envelopeId: 'stale' }), false);
console.log('PASS UPR-03 stale or superseded participation results are rejected');

const otherTenant = coordinateUniversalParticipation({ tenantId: 'tenant-b', userId: 'user-a', query: 'same', traceId: 'trace-a', issuedAt: '2026-07-21T00:00:00.000Z' });
assert.notEqual(otherTenant.envelope.envelopeId, record.envelope.envelopeId);
console.log('PASS UPR-04 envelope identity is tenant-bound');

assert.equal(record.heavyWorkStarted, true);
assert.match(record.disclosure, /matching registered-path invocation receipt/i);
const forged = coordinateUniversalParticipation({
  tenantId: 'tenant-a', userId: 'user-a', query: 'debug this code', traceId: 'trace-forged',
  engineInvocations: [{ participantId: 'codegen', registeredPath: 'fake/codegen.run', invocationId: 'forged' }],
});
assert.equal(forged.receipts.find((item) => item.participantId === 'codegen')?.disposition, 'ABSTAIN');
assert.equal(forged.coverage.engines, '0/13');
console.log('PASS UPR-05 forged or path-mismatched invocation claims are rejected');

const many = Array.from({ length: 250 }, (_, index) => ({ id: `project-${index}`, referenceText: `bounded project memory ${index}` }));
const started = performance.now();
const largeRecord = coordinateUniversalParticipation({ tenantId: 'tenant-a', userId: 'user-a', query: 'ordinary question', traceId: 'trace-large', projects: many });
const elapsed = performance.now() - started;
assert.equal(largeRecord.coverage.projects, '0/250');
assert.equal(largeRecord.availability.projects, '250/250');
assert.ok(elapsed < 50, `coordination took ${elapsed.toFixed(2)}ms`);
console.log(`PASS UPR-06 bounded acknowledgement remains a lightweight routing pass (${elapsed.toFixed(2)}ms for 250 projects)`);

const registrations = listEngineParticipationRegistrations();
assert.equal(registrations.length, 13);
assert.equal(registrations.every((item) => item.available && item.registeredPath.includes('.')), true);
console.log('PASS UPR-07 engine availability is derived from registered callable implementation paths');

const evaluateSource = readFileSync('server/src/routes/evaluate.ts', 'utf8');
const participationAt = evaluateSource.indexOf('universalParticipation: buildRuntimeUniversalParticipation');
const personaAt = evaluateSource.indexOf('applyPersonaRenderer', participationAt);
const auditAt = evaluateSource.indexOf('storeExecutionDecisionRecord', participationAt);
assert.ok(participationAt > 0 && personaAt > participationAt && auditAt > personaAt);
assert.ok(evaluateSource.slice(evaluateSource.indexOf('function returnPreservedScaleDecision'), evaluateSource.indexOf('const solomonRawBodyV3')).includes('universalParticipation'));
console.log('PASS UPR-08 canonical and compatibility responses attach participation before persona and audit persistence');
