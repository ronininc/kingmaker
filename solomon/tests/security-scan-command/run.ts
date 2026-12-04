// THE OPERATOR DRIVES THE SCAN LANE — THROUGH THE GATE, NEVER AROUND IT.
//
// The command surface turns "scan ronininc.org" or "I have written permission to test X" into a
// governed action. These checks pin two things: the classifier is CONSERVATIVE (a pre-router
// interceptor that steals a turn is the hijack this session already fixed once), and the planner
// routes every scan through the authorization module — owned runs, attested runs, everything else
// is refused with instructions, and nothing mints authorization on its own.

import {
  classifySecurityScanCommand, extractScanHost, isSecurityScanCommand,
} from '../../server/src/runtime/security-scan-command.js';
import { planSecurityScanTurn, summarizeScan } from '../../server/src/runtime/security-scan-turn.js';
import type { ScanResult } from '../../server/src/runtime/security-scan-runner.js';

let pass = 0; let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++; console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`); if (ok) pass++;
}

const OWNED_ENV = { SOLOMON_OWNED_INFRA: 'ronininc.org' } as any;

// Stub deps so the planner is provable without the ledger, nuclei, or the network.
const ownedAuth = { host: 'ronininc.org', basis: 'OWNED_INFRASTRUCTURE', authorizationId: 'owned:ronininc.org', authorizedAt: 'now', expiresAt: null, __verified: Symbol.for('x') } as any;
const attestedAuth = { host: 'client-shop.com', basis: 'WRITTEN_ATTESTATION', authorizationId: 'a1', authorizedAt: 'now', expiresAt: 'later', __verified: Symbol.for('x') } as any;

const baseDeps = (over: any = {}) => ({
  tenantId: 'primary', userId: 'operator', env: OWNED_ENV,
  resolve: ((i: any) => i.target === 'ronininc.org' ? { authorization: ownedAuth, reason: 'owned' }
    : i.target === 'client-shop.com' ? { authorization: attestedAuth, reason: 'attested' }
    : { authorization: null, reason: `${i.target} has no authorization.` }) as any,
  attest: (() => ({ ok: true, reason: 'recorded' })) as any,
  revoke: (() => true) as any,
  isOwned: ((h: string) => h === 'ronininc.org') as any,
  scan: (async () => ({ status: 'COMPLETED', host: 'x', basis: 'OWNED_INFRASTRUCTURE', findings: [], topSeverity: null, counts: { info: 0, low: 0, medium: 0, high: 0, critical: 0 }, durationMs: 1, reason: '' })) as any,
  ...over,
});

async function main(): Promise<void> {
  console.log('\n=== SECURITY SCAN COMMAND ===\n');

  // ── The classifier recognises real commands ─────────────────────────────────
  check('SSC-01', classifySecurityScanCommand('scan ronininc.org for security flaws').intent === 'SCAN',
    'an explicit scan of a host is a SCAN');
  check('SSC-02', classifySecurityScanCommand('run a security scan on client-shop.com').intent === 'SCAN'
    && classifySecurityScanCommand('run a security scan on client-shop.com').host === 'client-shop.com',
    'the host is extracted from the scan command');
  check('SSC-03', classifySecurityScanCommand('what security flaws does example.com have').intent === 'SCAN',
    'the operator\'s natural phrasing ("what flaws does X have") is a scan');
  const attest = classifySecurityScanCommand('I have written permission to test client-shop.com');
  check('SSC-04', attest.intent === 'ATTEST' && attest.host === 'client-shop.com' && !!attest.attestationText,
    'an assertion of permission naming a host is an ATTEST, carrying the words');
  check('SSC-05', classifySecurityScanCommand('revoke authorization for client-shop.com').intent === 'REVOKE',
    'a revocation naming a host is a REVOKE');

  // ── CONSERVATIVE: ordinary talk is NOT a scan command ───────────────────────
  for (const t of [
    'what is the capital of France',
    'scan the shelf for the blue folder',
    'security is important to our clients',
    'I have permission to leave early',        // asserts permission, but no host
    'tell me about our security posture',
    'design a poster for the security team',
  ]) {
    check('SSC-06', isSecurityScanCommand(t) === false, `not a scan command: "${t}"`);
  }

  // ── Host extraction ─────────────────────────────────────────────────────────
  check('SSC-07', extractScanHost('please scan https://app.ronininc.org/admin now') === 'app.ronininc.org',
    'a schemed URL with a path yields the bare host');
  check('SSC-08', extractScanHost('scan my website') === null,
    'no domain means no host — the planner will ask which one');

  // ── PLANNER: owned infra runs immediately ───────────────────────────────────
  const ownedPlan = planSecurityScanTurn('scan ronininc.org for vulnerabilities', baseDeps());
  check('SSC-09', ownedPlan.handled && !!ownedPlan.execute && /your own infrastructure/i.test(ownedPlan.spoken ?? ''),
    'scanning owned infra is authorized immediately and runs in the background');
  const ownedResult = await ownedPlan.execute!();
  check('SSC-10', /Scanned/i.test(ownedResult.spoken),
    'the background run produces a spoken result');

  // ── PLANNER: an attested external target runs (attestation IS the gate) ──────
  const attestedPlan = planSecurityScanTurn('run a security scan on client-shop.com', baseDeps());
  check('SSC-11', attestedPlan.handled && !!attestedPlan.execute && /authorized target/i.test(attestedPlan.spoken ?? ''),
    'an attested external target scans without re-confirming — the attestation was the gate');

  // ── PLANNER: THE CFAA LINE — unauthorized external is refused with instructions
  let scanCalled = false;
  const refusedPlan = planSecurityScanTurn('scan random-victim.com for security holes',
    baseDeps({ scan: (async () => { scanCalled = true; return {}; }) as any }));
  check('SSC-12', refusedPlan.handled && !refusedPlan.execute && scanCalled === false
    && /can't scan random-victim\.com/i.test(refusedPlan.spoken ?? ''),
    'an unauthorized external target is refused and NO scan thunk is produced');
  check('SSC-13', /written permission|record that first/i.test(refusedPlan.spoken ?? ''),
    'the refusal instructs the operator how to authorize it');

  // ── PLANNER: a scan with no host asks which one ─────────────────────────────
  const noHost = planSecurityScanTurn('run a security scan for me', baseDeps());
  check('SSC-14', noHost.handled && !noHost.execute && /which site/i.test(noHost.spoken ?? ''),
    'a scan with no host asks which one rather than guessing');

  // ── PLANNER: ATTEST records, REVOKE withdraws ───────────────────────────────
  const attestPlan = planSecurityScanTurn('I am contracted to test client-shop.com and have written permission', baseDeps());
  check('SSC-15', attestPlan.handled && attestPlan.intent === 'ATTEST' && /recorded/i.test(attestPlan.spoken ?? ''),
    'an attestation is recorded through the module');
  const revokePlan = planSecurityScanTurn('revoke authorization for client-shop.com', baseDeps());
  check('SSC-16', revokePlan.handled && revokePlan.intent === 'REVOKE' && /no longer authorized/i.test(revokePlan.spoken ?? ''),
    'a revocation is applied and confirmed');

  // ── Non-command turns are not claimed ───────────────────────────────────────
  check('SSC-17', planSecurityScanTurn('what happened in AI this week', baseDeps()).handled === false,
    'a non-scan turn is not claimed — the router keeps it');

  // ── summarizeScan surfaces findings honestly ────────────────────────────────
  const withFindings: ScanResult = {
    status: 'COMPLETED', host: 'client-shop.com', basis: 'WRITTEN_ATTESTATION',
    findings: [{ templateId: 'p', name: 'Exposed Admin Panel', severity: 'high', matchedAt: 'client-shop.com/admin', host: 'client-shop.com' }],
    topSeverity: 'high', counts: { info: 0, low: 0, medium: 0, high: 1, critical: 0 }, durationMs: 1, reason: '',
  };
  check('SSC-18', /1 high/.test(summarizeScan(withFindings)) && /Exposed Admin Panel/.test(summarizeScan(withFindings)),
    'the summary names the count and the top finding');
  check('SSC-19', /Clean/i.test(summarizeScan({ ...withFindings, findings: [], counts: { info: 0, low: 0, medium: 0, high: 0, critical: 0 }, topSeverity: null })),
    'a clean scan says so plainly');

  console.log(`\n=== SECURITY SCAN COMMAND: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
