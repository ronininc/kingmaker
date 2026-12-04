#!/usr/bin/env tsx
/**
 * UNVERIFIED VOICE — PUBLIC RECALL vs PRIVATE GATE
 *
 * Live 2026-10-06 (owner voice not enrolled, so every spoken turn is an unverified voice):
 *   "Solomon, can you read those sources to me?"                (re-reading PUBLIC web news already on the board)
 *   "…that's because you heard me say but instead of bought…"   (an angry correction)
 * were both refused with "I can only do that for my owner's verified voice" — the 'evidence-recall' route was
 * refused wholesale, whatever the evidence was.
 *
 * Proves, through runGovernedConversationTurn under an unverified-voice principal:
 *   POSITIVE  P1 re-reading public web sources is answered (not the owner line), shows only those sources;
 *             P2 mixed evidence re-reads the public pages and WITHHOLDS the private record (named as withheld,
 *                never shown);
 *             P3 a correction is never refused: with private evidence retained it is acknowledged and shows
 *                nothing; with nothing retained it is acknowledged;
 *             P4 nothing retained + explicit recall → the honest "nothing retained" line, not the owner line.
 *   NEGATIVE  N1 an explicit recall of PRIVATE evidence only (a CRM answer) is still refused with the owner line;
 *             N2 public-looking https evidence produced by an owner-only lane (crm) is private;
 *             N3 a CRM read, a money transfer and a connector write by an unverified voice are still refused;
 *             N4 the verified owner (typed) still sees everything retained, private included;
 *             N5 pure policy: every non-public route stays refused; evidence classification rejects local,
 *                corpus, home-derived, private-host and non-web proofs.
 * Hermetic: no network (fetch throws), Ollama pointed at a closed port, temp data dir.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/unverified-voice-public-recall/run.ts
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'solomon-unverified-recall-'));
Object.assign(process.env, {
  NODE_ENV: 'test', SOLOMON_RUNTIME_ROOT: root, SOLOMON_DATA_DIR: join(root, 'data'), SOLOMON_ENV_PATH: join(root, 'no-env'),
  SOLOMON_SECURE_ROOT: join(root, 'secure'), SOLOMON_MODE: 'local', SOLOMON_INTERNET_ACCESS: '0', SOLOMON_OLLAMA_ENDPOINT: 'http://127.0.0.1:9',
  SOLOMON_NIM_ENABLED: '0',
});
delete process.env.RONIN_CRM_MCP_TOKEN;
globalThis.fetch = (async (url: unknown) => { throw new Error(`network is closed in this suite: ${String(url)}`); }) as typeof fetch;

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail && !ok ? ` — ${detail}` : ''}`);
  if (ok) passed += 1; else failed += 1;
}

const PUBLIC_A = { title: 'Senate passes budget deal - AP News', url: 'https://apnews.com/article/budget-deal', domain: 'apnews.com', relevantPassage: 'The Senate passed the budget deal.', proofId: 'web:aaaaaaaaaaaaaaaaaaaaaaaa' };
const PUBLIC_B = { title: 'Storm batters Gulf coast - Reuters', url: 'https://www.reuters.com/world/storm', domain: 'www.reuters.com', relevantPassage: 'A storm battered the Gulf coast.', proofId: 'web:bbbbbbbbbbbbbbbbbbbbbbbb' };
const LIBRARY = { title: 'Client notes — Valley Titans contract', url: 'corpus:/uploads/valley-titans-contract.pdf', domain: 'online-source', relevantPassage: 'Contract value $48,000.', proofId: 'web:cccccccccccccccccccccccc' };
const CRM = { title: 'Lead: ADERO Scottsdale Resort', url: 'https://crm.ronininc.org/leads/adero', domain: 'crm.ronininc.org', relevantPassage: 'Hot lead, $12k proposal pending.', proofId: 'web:dddddddddddddddddddddddd' };

async function main(): Promise<void> {
  const [{ initDb }, { createTenant }, { initCommandRuntimeStorage }, { initDigitalTwinStorage }, { initWorkspaceStreamStorage }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
  ]);
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  try { createTenant('primary', 'Unverified recall tenant'); } catch { /* exists */ }
  const svc = await import('../../server/src/runtime/governed-conversation-service.js');
  const { runWithTurnPrincipal, nonePrincipal } = await import('../../server/src/runtime/control-surface/contracts.js');
  const policy = await import('../../server/src/runtime/control-surface/integration/unverified-policy.js');
  const stranger = { ...nonePrincipal('primary', 'owner', 'owner_mismatch', true), kind: 'unverified_voice' as const };
  let n = 0;
  const voice = (conversationId: string, transcript: string) =>
    runWithTurnPrincipal(stranger, () => svc.runGovernedConversationTurn({ tenantId: 'primary', userId: 'owner', mode: 'voice', conversationId, requestId: `uv-${++n}`, transcript } as never));
  const typed = (conversationId: string, transcript: string) =>
    svc.runGovernedConversationTurn({ tenantId: 'primary', userId: 'owner', mode: 'text', conversationId, requestId: `uv-${++n}`, transcript } as never);
  const seed = (conversationId: string, route: string, sources: unknown[]) =>
    svc.__setLastTurnEvidenceForTests('primary', 'owner', conversationId, { answer: 'prior answer', sources: sources as never, internetUsed: true, route });
  const refused = (r: { responsePlain: string }) => r.responsePlain === policy.OWNER_REQUIRED_ROUTE_LINE;
  const shown = (r: { answerEvidenceSources?: Array<{ url: string }> }) => (r.answerEvidenceSources ?? []).map((s) => s.url);

  console.log('POSITIVE — public evidence and remarks are not owner-gated');
  seed('c-public', 'research', [PUBLIC_A, PUBLIC_B]);
  const p1 = await voice('c-public', 'Solomon, can you read those sources to me?');
  check('P1 "read those sources" over public web news is answered, not refused', !refused(p1) && /Here are the sources behind my last answer/.test(p1.responsePlain), p1.responsePlain);
  check('P1 it names the public sources and shows exactly them', /Senate passes budget deal/.test(p1.responsePlain) && JSON.stringify(shown(p1)) === JSON.stringify([PUBLIC_A.url, PUBLIC_B.url]), JSON.stringify(shown(p1)));
  check('P1 the route was evidence-recall (no new search)', p1.workflowRoute === 'evidence-recall', p1.workflowRoute);

  seed('c-mixed', 'question', [PUBLIC_A, LIBRARY]);
  const p2 = await voice('c-mixed', 'show me the sources you used');
  check('P2 mixed evidence: the public page is re-read', !refused(p2) && JSON.stringify(shown(p2)) === JSON.stringify([PUBLIC_A.url]), `${p2.responsePlain} | ${JSON.stringify(shown(p2))}`);
  check('P2 the private library record is withheld and never named', /left out 1 private record/.test(p2.responsePlain) && !/Valley Titans|48,000|corpus:/.test(p2.responsePlain), p2.responsePlain);

  const COMPLAINT = "Yeah, Solomon, that's because you heard me say but instead of bought. Of course you don't know where my butt is.";
  seed('c-crm-complaint', 'crm', [CRM]);
  const p3a = await voice('c-crm-complaint', COMPLAINT);
  check('P3a a correction is never refused, even with private evidence retained', !refused(p3a) && p3a.responsePlain === policy.CORRECTION_ACK_LINE, p3a.responsePlain);
  check('P3a and it reveals none of the private evidence', shown(p3a).length === 0 && !/ADERO|12k|crm\.ronininc/.test(p3a.responsePlain), JSON.stringify(shown(p3a)));
  const p3b = await voice('c-empty-complaint', COMPLAINT);
  check('P3b a correction with nothing retained is acknowledged', p3b.responsePlain === policy.CORRECTION_ACK_LINE, p3b.responsePlain);
  seed('c-public-complaint', 'research', [PUBLIC_A]);
  const p3c = await voice('c-public-complaint', "no, I wanted the articles, not the video generator");
  check('P3c a correction over public evidence re-surfaces that evidence', !refused(p3c) && JSON.stringify(shown(p3c)) === JSON.stringify([PUBLIC_A.url]), `${p3c.responsePlain} | ${JSON.stringify(shown(p3c))}`);
  const p4 = await voice('c-nothing', 'can you read those sources to me?');
  check('P4 explicit recall with nothing retained gets the honest line, not the owner line', !refused(p4) && /don't have sources retained/.test(p4.responsePlain), p4.responsePlain);

  console.log('NEGATIVE — every private path stays gated');
  seed('c-crm', 'crm', [CRM]);
  const n1 = await voice('c-crm', 'Solomon, can you read those sources to me?');
  check('N1 explicit recall of a CRM answer is refused with the owner line', refused(n1) && shown(n1).length === 0, n1.responsePlain);
  const n1Flags = ((n1 as unknown as { workflow?: { governance?: { governanceFlags?: string[] } } }).workflow?.governance?.governanceFlags) ?? [];
  check('N1 the refusal carries the owner-required governance flags', n1Flags.includes('UNVERIFIED_VOICE_OWNER_REQUIRED') && n1Flags.includes('NO_PRIVATE_RECALL') && n1.authority === 'BLOCKED', JSON.stringify(n1Flags));
  seed('c-library', 'question', [LIBRARY]);
  const n1b = await voice('c-library', 'read me those sources');
  check('N1b explicit recall of a library/upload passage only is refused', refused(n1b), n1b.responsePlain);
  seed('c-crm-https', 'crm', [{ ...PUBLIC_A, title: 'CRM deal page' }]);
  const n2 = await voice('c-crm-https', 'show me the sources you used');
  check('N2 https evidence from an owner-only lane (crm) is private', refused(n2), n2.responsePlain);
  for (const [label, utterance] of [
    ['CRM read', 'who are my hottest leads in the CRM right now'],
    ['money transfer', 'transfer $500 from my bank account to my savings'],
    ['connector write', 'add a meeting with Yordi to my Google Calendar tomorrow at 3'],
  ] as const) {
    const r = await voice(`c-neg-${label}`, utterance);
    check(`N3 an unverified ${label} is still refused`, refused(r) && r.dispatchExecuted === false, `${r.workflowRoute}: ${r.responsePlain}`);
  }
  seed('c-owner', 'crm', [CRM]);
  const n4 = await typed('c-owner', 'show me the sources you used');
  check('N4 the owner (typed) still sees everything retained, private included', !refused(n4) && JSON.stringify(shown(n4)) === JSON.stringify([CRM.url]), `${n4.responsePlain} | ${JSON.stringify(shown(n4))}`);

  console.log('NEGATIVE — pure policy');
  const principal = stranger as never;
  for (const route of ['crm', 'codegen', 'fabrication', 'connector', 'project', 'showcase', 'create', 'render', 'world', 'decision', 'guarded-mutation', 'evidence-recall']) {
    const d = policy.evaluateUnverifiedRoutePolicy({ principal, mode: 'voice', route });
    check(`N5 route "${route}" is refused by the base policy`, d.applies && !d.allowed, JSON.stringify(d));
  }
  const base = policy.evaluateUnverifiedRoutePolicy({ principal, mode: 'voice', route: 'evidence-recall' });
  check('N5 recall of private-only evidence stays refused', !policy.evaluateUnverifiedEvidenceRecall(base, { publicSources: 0, withheld: 2, complaint: false }).allowed);
  check('N5 recall of public evidence is allowed', policy.evaluateUnverifiedEvidenceRecall(base, { publicSources: 1, withheld: 2, complaint: false }).allowed);
  check('N5 a correction is allowed', policy.evaluateUnverifiedEvidenceRecall(base, { publicSources: 0, withheld: 2, complaint: true }).allowed);
  const owner = policy.evaluateUnverifiedRoutePolicy({ principal: { ...stranger, kind: 'owner_voice' } as never, mode: 'voice', route: 'crm' });
  check('N5 the verified owner voice is untouched by the refinement', policy.evaluateUnverifiedEvidenceRecall(owner, { publicSources: 0, withheld: 5, complaint: false }) === owner);
  for (const [label, source, expected] of [
    ['public https web page', PUBLIC_A, true],
    ['origin local', { ...PUBLIC_A, origin: 'local' }, false],
    ['corpus url', LIBRARY, false],
    ['home-derived weather proof', { ...PUBLIC_A, proofId: 'weather:mesa:2026-10-06' }, false],
    ['map proof', { ...PUBLIC_A, proofId: 'oppmap:33.415:-111.831' }, false],
    ['self-diagnosis receipt', { ...PUBLIC_A, url: '', proofId: 'self-diagnosis:voice' }, false],
    ['localhost page', { ...PUBLIC_A, url: 'http://localhost:3001/api/crm' }, false],
    ['private IP page', { ...PUBLIC_A, url: 'http://192.168.1.20/admin' }, false],
    ['.local host', { ...PUBLIC_A, url: 'http://nas.local/files' }, false],
    ['file url', { ...PUBLIC_A, url: 'file:///Users/me/notes.txt' }, false],
  ] as const) {
    check(`N5 classify ${label} → ${expected ? 'public' : 'private'}`, policy.isPublicWebEvidence(source as never) === expected);
  }
  check('N5 evidence with no recorded route is private', policy.partitionRecallEvidence({ sources: [PUBLIC_A] }).withheld === 1);

  console.log(`\nUNVERIFIED VOICE PUBLIC RECALL: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
}

main().catch((error) => { console.error(error); process.exitCode = 1; process.exit(1); });
