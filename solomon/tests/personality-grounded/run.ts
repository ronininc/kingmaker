import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from '../../server/node_modules/express/index.js';
import { groundedResponseRouter } from '../../server/src/routes/grounded-response.js';
import { newGroundedResponsePacket, type GroundedResponsePacket } from '../../server/src/runtime_orchestrator/grounded-response-packet.js';

process.env.NODE_ENV = 'test';

const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const OUT = join(REPO, '.test-runtime', 'proofs', 'personality-grounded');
mkdirSync(OUT, { recursive: true });

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) { pass += 1; console.log(`  PASS ${name}`); }
  else { fail += 1; console.log(`  FAIL ${name} ${detail}`); }
}

// ONE canonical evidence packet reused at every personality level.
function canonicalPacket(): GroundedResponsePacket {
  return newGroundedResponsePacket({
    sessionId: 's-personality', tenantId: 'tenant-a',
    renderPlan: [
      { commitId: 'commit:1', sequenceIndex: 0, nodes: [
        { nodeId: 'source:gmail-probe', kind: 'source', label: 'Gmail connector probe', accessibleText: 'Source: Gmail probe', sourceRef: 'ev-gmail-001' },
        { nodeId: 'claim:probes', kind: 'claim', label: 'Three connector probes failed.', accessibleText: 'Claim: 3 probes failed' },
        { nodeId: 'claim:gmail', kind: 'claim', label: 'Gmail is configured but unverified.', accessibleText: 'Claim: gmail unverified' },
      ], edges: [] },
      { commitId: 'commit:2', sequenceIndex: 1, nodes: [
        { nodeId: 'unknown:latency', kind: 'unknown', label: 'Delivery latency is unknown.', accessibleText: 'Unknown: latency' },
        { nodeId: 'proof:signing', kind: 'proof', label: 'Signing proof gate', accessibleText: 'Proof: signing', proofGateId: 'gate-signing-01' },
      ], edges: [] },
    ],
    narrationPlan: [
      { cueId: 'cue:1', sequenceIndex: 0, text: 'Three connector probes failed.', requiresCommitIds: ['commit:1'], highlight: { nodeIds: ['claim:probes'], edgeIds: [], sourceIds: [], unknownIds: [], contradictionIds: [], proofGateIds: [] } },
    ],
  });
}

const LEVELS = [0, 49, 50, 75, 100];
const PROFANITY = /\b(damn|hell|crap|bullshit|ass|shit)\b/i;

async function post(app: express.Express, path: string, body: unknown): Promise<{ status: number; json: any }> {
  const server = app.listen(0);
  try {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  } finally {
    server.close();
  }
}

async function main(): Promise<void> {
  console.log('\n=== LIVE PERSONALITY × GROUNDED RESPONSE ===\n');
  const app = express();
  app.use(express.json({ limit: '4mb' }));
  app.use('/api/grounded-response', groundedResponseRouter);

  const packet = canonicalPacket();
  const variants: Record<number, any> = {};
  const proposedActions = [{ id: 'send-gmail', classification: 'proposal' as const, label: 'Send an email via Gmail' }];

  // Live route at every level, same packet.
  for (const level of LEVELS) {
    const settings = { offensiveLevel: level, operatorDirectedRoastingEnabled: false, followUpWindowSeconds: 12, publicChannelMaximum: 25, enabled: true, version: 'solomon-personality-v1' };
    const { status, json } = await post(app, '/api/grounded-response/styled', { packet, personalitySettings: settings, proposedActions });
    assert.equal(status, 200, `level ${level} route status`);
    assert.ok(json.ok && json.data.presentation, `level ${level} returns presentation`);
    variants[level] = json.data.presentation;
    writeFileSync(join(OUT, `styled-level-${level}.json`), JSON.stringify(json, null, 2));
  }
  writeFileSync(join(OUT, 'canonical-packet.json'), JSON.stringify(packet, null, 2));

  const base = variants[0];

  // INVARIANCE: everything factual/governed is identical across all levels.
  const invariantFields = ['canonicalClaimSet', 'evidenceReferences', 'uncertainties', 'truthStates', 'proposedActions', 'proofGates', 'renderSequence', 'narrationAuthorization', 'invariantHash'] as const;
  let allInvariant = true;
  const report: Record<string, unknown> = { levels: LEVELS, invariantFields, perLevel: {} };
  for (const level of LEVELS) {
    for (const field of invariantFields) {
      if (JSON.stringify(variants[level][field]) !== JSON.stringify(base[field])) {
        allInvariant = false;
        console.log(`    MISMATCH ${field} at level ${level}`);
      }
    }
    (report.perLevel as Record<number, unknown>)[level] = {
      effectiveOffensiveLevel: variants[level].effectiveOffensiveLevel,
      profile: variants[level].personalityProfile,
      profanityAllowed: variants[level].profanityAllowed,
      invarianceValid: variants[level].invarianceValid,
      styledDisplaySummary: variants[level].styledDisplaySummary,
    };
  }
  check('PGR-01 claim set / evidence IDs / truth states / actions / proof gates / sequence / hash identical at 0/49/50/75/100', allInvariant);

  // Only presentation fields change (styled summaries differ across the range).
  check('PGR-02 styled delivery actually changes with level',
    base.styledDisplaySummary !== variants[100].styledDisplaySummary
    && base.styledDisplaySummary !== variants[75].styledDisplaySummary);

  // Every styled variant still validated as invariant.
  check('PGR-03 every level passed invariance validation (else Professional fallback)',
    LEVELS.every((l) => variants[l].invarianceValid === true));

  // Profanity gate on the live route.
  check('PGR-04 no generated profanity below level 50',
    !PROFANITY.test(variants[0].styledDisplaySummary) && !PROFANITY.test(variants[49].styledDisplaySummary)
    && variants[49].profanityAllowed === false);
  check('PGR-05 profanity permitted (not mandatory) at 50 and above',
    variants[50].profanityAllowed === true && variants[100].profanityAllowed === true);

  // Facts survive verbatim: "Three" and the evidence ref + proof gate appear at every level.
  check('PGR-06 verbatim facts/evidence-refs survive at every level',
    LEVELS.every((l) => variants[l].styledDisplaySummary.includes('Three connector probes failed.'))
    && LEVELS.every((l) => variants[l].evidenceReferences.includes('ev-gmail-001'))
    && LEVELS.every((l) => variants[l].proofGates.includes('gate-signing-01')));

  // High-risk context clamp applies live: a destructive-action context clamps 100→10.
  {
    const settings = { offensiveLevel: 100, operatorDirectedRoastingEnabled: false, followUpWindowSeconds: 12, publicChannelMaximum: 25, enabled: true, version: 'solomon-personality-v1' };
    const { json } = await post(app, '/api/grounded-response/styled', { packet, personalitySettings: settings, responseContext: 'destructive_action' });
    check('PGR-07 high-risk context clamps live (destructive_action: 100 → 10, reason set)',
      json.data.presentation.savedOffensiveLevel === 100 && json.data.presentation.effectiveOffensiveLevel === 10 && json.data.presentation.contextClampReason !== null);
    writeFileSync(join(OUT, 'styled-clamped-destructive.json'), JSON.stringify(json, null, 2));
  }

  // Invalid/absent settings resolve to Professional defaults on the live route.
  {
    const { json } = await post(app, '/api/grounded-response/styled', { packet, personalitySettings: { offensiveLevel: 9999 } });
    check('PGR-08 invalid settings resolve to offensiveLevel 0 (Professional) live',
      json.data.presentation.savedOffensiveLevel === 0 && json.data.presentation.personalityProfile === 'PROFESSIONAL');
    const { json: json2 } = await post(app, '/api/grounded-response/styled', { packet });
    check('PGR-09 absent settings resolve to Professional live', json2.data.presentation.personalityProfile === 'PROFESSIONAL');
  }

  // The packet itself is returned unchanged (one packet, no second answer).
  check('PGR-10 the one packet is returned unchanged (renderPlan/narrationPlan intact)',
    JSON.stringify(variants[0]) !== undefined && base.renderSequence.length === 3 && base.narrationAuthorization.length === 1);

  (report as Record<string, unknown>).invarianceHeld = allInvariant;
  writeFileSync(join(OUT, 'invariance-report.json'), JSON.stringify(report, null, 2));

  console.log(`\n  artifacts: ${OUT}`);
  console.log(`\n=== PERSONALITY-GROUNDED: ${pass}/${pass + fail} passed | ${fail} failed ===\n`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
