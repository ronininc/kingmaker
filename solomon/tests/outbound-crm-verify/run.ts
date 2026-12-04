#!/usr/bin/env tsx
/**
 * OUTBOUND VERIFIER THROUGH THE CRM (slice 3, slice3-plan.md §5; owner decision: verification goes through the CRM).
 *
 *   V01  no SOLOMON_OUTBOUND_VERIFY=crm (or a per-run cap of 0): the seam is absent and the daily job marks every
 *        address unknown — 0 verify_emails calls, nothing eligible
 *   V02  every row of the §5 mapping table: only a real provider's `valid` ≤ 30 days old is deliverable; a tool
 *        throw is unknown; each request carries one address and max_age_days:30
 *   V03  maxChecksPerRun 3 with 5 candidates: 3 calls and 2 VERIFIER_CAP_REACHED; cost is counted only when billed
 *        (through the production wiring: the daily tick, env and config); each run gets a fresh counter
 *   V04  addresses a cheaper rule already excludes (suppressed, suppressed domain, recently contacted, already
 *        queued): 0 calls
 *   V05  the import closure holds: outbound-crm-verify.ts is outside runtime/outbound/, nothing in there imports it,
 *        and it reaches no transport, send gate or socket of its own
 *
 * Hermetic: SQLite under a temp dir, a pinned outbound clock, the in-memory fake CRM, fetch replaced by a spy (0).
 * Run: npm run test:outbound-crm-verify
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import { callsOf, makeFakeCrm } from '../outbound-dispatch/fake-crm.js';

initMetaGovernanceTestRuntime('solomon-outbound-crm-verify-');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_OUTBOUND_DAILY;
delete process.env.SOLOMON_OUTBOUND_VERIFY;
delete process.env.RONIN_CRM_MCP_TOKEN;

let networkCalls = 0;
globalThis.fetch = (async () => { networkCalls += 1; throw new Error('NETWORK_FORBIDDEN_IN_THIS_SUITE'); }) as typeof fetch;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TZ = 'America/Phoenix'; // configuration in the fixture; server code never names a place
const DAY = 86_400_000;
const SENDER = 'robbie@ronin.example';
const IDENTITY = { fromName: 'Robbie at Ronin', postalAddress: '100 N Central Ave, Phoenix, AZ 85004', unsubscribeLine: 'Reply "unsubscribe" and I will not email you again.' };
const RULES = [{ metric: 'bounceRate' as const, op: '>' as const, threshold: 0.03, minSample: 20 }];

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON OUTBOUND CRM VERIFY');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { getDb } = await import('../../server/src/storage/db.js');
  const store = await import('../../server/src/runtime/outbound/store.js');
  const control = await import('../../server/src/runtime/outbound/control.js');
  const config = await import('../../server/src/runtime/outbound/config.js');
  const kill = await import('../../server/src/runtime/outbound/kill-rules.js');
  const ledger = await import('../../server/src/runtime/outbound/attribution-ledger.js');
  const suppression = await import('../../server/src/runtime/outbound/suppression.js');
  const batches = await import('../../server/src/runtime/outbound/outreach-batch.js');
  const job = await import('../../server/src/runtime/outbound/daily-job.js');
  const registry = await import('../../server/src/runtime/control-plane/scheduled-job-handlers.js');
  const tickMod = await import('../../server/src/runtime/outbound-daily-tick.js');
  const verify = await import('../../server/src/runtime/outbound-crm-verify.js');
  const { RoninCrm, __setRoninCrmForTests } = await import('../../server/src/runtime/ronin-crm-mcp.js');
  const { LeadRecord } = await import('../../server/src/apps/leadengine/lead-record.js');
  config.__setDeviceTimezoneForTests(() => null);

  let nowMs = Date.parse('2026-10-06T12:00:00.000Z'); // 05:00 in the fixture zone
  store.__setOutboundClock(() => new Date(nowMs));
  const step = async (name: string, fn: () => Promise<string> | string): Promise<void> => {
    try { harness.check(name, true, await fn()); } catch (error) { harness.check(name, false, error instanceof Error ? error.message : String(error)); }
  };
  const ledgerDecisions = (tenant: string): Array<Record<string, any>> => (getDb().prepare('SELECT requestPayload FROM ledger WHERE tenantId = ? ORDER BY rowid ASC').all(tenant) as Array<{ requestPayload: string }>)
    .map((r) => JSON.parse(r.requestPayload) as Record<string, any>).filter((p) => p.kind === 'outbound.daily-stage');
  const fake = makeFakeCrm({ now: () => nowMs, sender: SENDER });
  const crm = new RoninCrm(fake.caller as never);
  const verifyCalls = (): Array<{ emails: string[]; max_age_days: number }> => fake.st.calls.filter((c) => c.tool === 'verify_emails').map((c) => c.args as { emails: string[]; max_age_days: number });

  let leadNo = 0;
  const leads = (n: number, prefix: string) => Array.from({ length: n }, () => {
    leadNo += 1;
    const rec = new LeadRecord({ businessName: `${prefix} Lead ${leadNo} Heating`, osmId: `node/${7000 + leadNo}`, domain: `${prefix}${leadNo}.example`, website: `https://${prefix}${leadNo}.example`, city: 'Anytown', emails: [`owner@${prefix}${leadNo}.example`], patternEmails: [] });
    rec.stamp('businessName', 'OpenStreetMap (Overpass)', `https://www.openstreetmap.org/node/${7000 + leadNo}`);
    return rec;
  });
  const configure = (tenant: string, verifier: { maxChecksPerRun: number; costMicrosPerCheck: number }) => {
    config.setOutboundConfig(tenant, 'owner', {
      senderIdentity: IDENTITY, yourBusiness: 'Ronin, local marketing for home-service businesses', timezone: TZ, bookingLink: null, unsubscribeBaseUrl: 'https://crm.ronin.example/api/unsubscribe?token=',
      mailboxes: [{ mailboxId: 'm1', address: SENDER, dailyCap: 25, minSpacingSec: 60, window: { startMinute: 9 * 60, endMinute: 17 * 60 } }],
      segments: [{ segmentId: 'seg-hvac', campaignId: 'camp-1', target: 'HVAC contractors', area: 'Phoenix AZ' }], verifier,
    });
    kill.declareSegmentTest({ tenantId: tenant, segmentId: 'seg-hvac', campaignId: 'camp-1', hypothesis: 'HVAC owners reply above 2%', testVolume: 100, rules: RULES, declaredBy: 'owner' });
    control.armOutbound(tenant, 'owner', '');
  };
  /** Run the production daily tick for one tenant at its 05:45 (schedule at 05:00, run at 05:45). */
  const runTickFor = async (tenant: string, env: NodeJS.ProcessEnv, found: InstanceType<typeof LeadRecord>[]) => {
    registry.__clearScheduledJobHandlersForTests();
    tickMod.__resetOutboundTickForTests();
    __setRoninCrmForTests(crm);
    const t = tickMod.startOutboundDailyTick({ env: { SOLOMON_OUTBOUND_DAILY: '1', ...env }, autoStart: false, deps: {
      findLeads: async () => ({ leads: found, blocked: false, blockReason: '', acquisitionFailed: false, acquisitionFailureReason: '', coverageNotes: [] }),
    } });
    nowMs = Date.parse('2026-10-06T12:00:00.000Z');
    await t.tick('2026-10-06T12:00:00.000Z');
    nowMs = Date.parse('2026-10-06T12:45:00.000Z');
    const r = await t.tick('2026-10-06T12:45:00.000Z');
    t.stop();
    __setRoninCrmForTests(undefined);
    return r;
  };

  try {
    await step('V01 no SOLOMON_OUTBOUND_VERIFY=crm, or a cap of 0: no seam, every address unknown, 0 verify_emails calls', async () => {
      configure('v01', { maxChecksPerRun: 3, costMicrosPerCheck: 1500 });
      assert.equal(verify.crmVerifierFor('v01', {}), null, 'no env → no seam');
      assert.equal(verify.crmVerifierFor('v01', { SOLOMON_OUTBOUND_VERIFY: '1' }), null, 'only the exact value crm');
      configure('v01z', { maxChecksPerRun: 0, costMicrosPerCheck: 1500 });
      assert.equal(verify.crmVerifierFor('v01z', { SOLOMON_OUTBOUND_VERIFY: 'crm' }), null, 'cap 0 → no seam');
      assert.equal(config.getOutboundConfig('v01b').config, null);
      assert.equal(verify.crmVerifierFor('v01b', { SOLOMON_OUTBOUND_VERIFY: 'crm' }), null, 'no config → no seam (default cap 0)');
      assert.deepEqual(config.validateOutboundConfig({}).verifier, { maxChecksPerRun: 0, costMicrosPerCheck: 0 }, 'the default cap is 0');
      fake.st.verify = () => ({ email: 'x', verdict: 'valid', stage: 'provider', provider: 'zerobounce', checked_at: Math.floor(nowMs / 1000), billed: true });
      const r = await runTickFor('v01', {}, leads(3, 'v01'));
      assert.ok(r.handled.length >= 1, 'the daily job ran');
      const decision = ledgerDecisions('v01').at(-1)!;
      assert.equal(decision.preparedFor, '2026-10-06');
      assert.equal(verifyCalls().length, 0, 'no verify_emails call');
      assert.equal(decision.perSegment[0].excluded.VERIFIER_NOT_DELIVERABLE, 3, 'every address read unknown');
      assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM ob_batches WHERE tenant_id = 'v01'").get() && (getDb().prepare("SELECT COUNT(*) AS n FROM ob_batches WHERE tenant_id = 'v01'").get() as { n: number }).n, 0, 'nothing eligible, nothing staged');
      return `env none / '1' / cap 0 / no config → no seam · tick: 3 leads, VERIFIER_NOT_DELIVERABLE 3, verify_emails 0`;
    });

    await step('V02 the §5 mapping table: only a real provider valid ≤ 30 d is deliverable; a throw is unknown; one address, max_age_days 30 per call', async () => {
      const sec = (daysAgo: number) => Math.floor((nowMs - daysAgo * DAY) / 1000);
      const rows: Array<[string, Record<string, unknown> | Error | 'other', string]> = [
        ['p-valid@t.example', { verdict: 'valid', stage: 'provider', provider: 'zerobounce', checked_at: sec(0), billed: true }, 'deliverable'],
        ['c-valid29@t.example', { verdict: 'valid', stage: 'cache', provider: 'millionverifier', checked_at: new Date(nowMs - 29 * DAY).toISOString(), billed: false }, 'deliverable'],
        ['c-valid31@t.example', { verdict: 'valid', stage: 'cache', provider: 'reoon', checked_at: sec(31), billed: false }, 'unknown'],
        ['p-risky@t.example', { verdict: 'risky', stage: 'provider', provider: 'neverbounce', checked_at: sec(0), billed: true }, 'risky'],
        ['local-junk@t.example', { verdict: 'invalid', stage: 'local', provider: null, checked_at: null, billed: false }, 'undeliverable'],
        ['mx-no@t.example', { verdict: 'invalid', stage: 'mx', provider: null, checked_at: null, billed: false }, 'undeliverable'],
        ['p-invalid@t.example', { verdict: 'invalid', stage: 'provider', provider: 'zerobounce', checked_at: sec(0), billed: true }, 'undeliverable'],
        ['mx-doh-error@t.example', { verdict: 'unverified', stage: 'mx', provider: null, checked_at: null, billed: false }, 'unknown'],
        ['p-http-error@t.example', { verdict: 'unverified', stage: 'provider', provider: 'zerobounce', checked_at: null, billed: false }, 'unknown'],
        ['no-key@t.example', { verdict: 'unverified', stage: 'none', provider: null, checked_at: null, billed: false }, 'unknown'],
        ['crm-cap@t.example', { verdict: 'unverified', stage: 'cap', provider: null, checked_at: null, billed: false }, 'unknown'],
        ['smtp-callback@t.example', { verdict: 'valid', stage: 'cache', provider: 'smtp-callback', checked_at: sec(1), billed: false }, 'unknown'],
        ['unnamed-provider@t.example', { verdict: 'valid', stage: 'provider', provider: 'acme-verify', checked_at: sec(0), billed: true }, 'unknown'],
        ['undated@t.example', { verdict: 'valid', stage: 'provider', provider: 'zerobounce', checked_at: null, billed: true }, 'unknown'],
        ['other-address@t.example', 'other', 'unknown'],
        ['tool-throws@t.example', new Error('verify_emails: CRM unreachable'), 'unknown'],
      ];
      const byEmail = new Map(rows.map(([email, row]) => [email, row]));
      fake.st.verify = (email) => {
        const row = byEmail.get(email);
        if (row instanceof Error) return row;
        if (row === 'other') return { email: 'somebody-else@t.example', verdict: 'valid', stage: 'provider', provider: 'zerobounce', checked_at: sec(0), billed: true };
        return { email, reason: null, ...(row as Record<string, unknown>) };
      };
      const before = verifyCalls().length;
      const seam = verify.crmVerifyEmail('v02', { maxChecksPerRun: 100, costMicrosPerCheck: 1500 }, { resolveCrm: () => crm, now: () => nowMs });
      const got: string[] = [];
      const wrong: string[] = [];
      for (const [email, , want] of rows) {
        const v = await seam(email);
        got.push(`${email.split('@')[0]}=${v.verdict}`);
        if (v.verdict !== want) wrong.push(`${email}: ${v.verdict} ≠ ${want} (${v.source})`);
        if (email === 'p-valid@t.example') assert.equal(v.costMicros, 1500, 'billed → priced');
        if (email === 'c-valid29@t.example') assert.equal(v.costMicros, 0, 'cache → not billed');
      }
      assert.deepEqual(wrong, []);
      const calls = verifyCalls().slice(before);
      assert.equal(calls.length, rows.length, 'one call per address');
      assert.ok(calls.every((c) => c.emails.length === 1 && c.max_age_days === 30), 'one address and max_age_days 30 each');
      assert.equal(verify.mapCrmVerdict(null, nowMs).verdict, 'unknown');
      assert.equal(verify.mapCrmVerdict({ verdict: 'VALID', stage: 'provider', provider: 'zerobounce', checked_at: sec(0) }, nowMs).verdict, 'deliverable', 'case-insensitive');
      assert.equal(verify.mapCrmVerdict({ verdict: 'valid', stage: 'provider', provider: 'zerobounce', checked_at: Math.floor((nowMs + 2 * DAY) / 1000) }, nowMs).verdict, 'unknown', 'a future date is not fresh');
      return `${rows.length} rows as the table says: ${got.join(' ')}`;
    });

    await step('V03 maxChecksPerRun 3 with 5 candidates: 3 calls, 2 VERIFIER_CAP_REACHED, cost only when billed (the daily tick, env crm, config cap 3); a fresh counter per run', async () => {
      configure('v03', { maxChecksPerRun: 3, costMicrosPerCheck: 1500 });
      const billedFor = new Set<string>();
      let n = 0;
      fake.st.verify = (email) => {
        n += 1;
        const billed = n !== 2; // the 2nd answer comes from the CRM cache: not billed
        if (billed) billedFor.add(email);
        return { email, verdict: 'valid', stage: billed ? 'provider' : 'cache', provider: 'zerobounce', checked_at: Math.floor(nowMs / 1000), billed };
      };
      const before = verifyCalls().length;
      const r = await runTickFor('v03', { SOLOMON_OUTBOUND_VERIFY: 'crm' }, leads(5, 'v03'));
      assert.ok(r.handled.length >= 1, 'the daily job ran');
      assert.equal(verifyCalls().length - before, 3, '3 paid-path calls, not 5');
      const decision = ledgerDecisions('v03').at(-1)!;
      assert.equal(decision.perSegment[0].excluded.VERIFIER_CAP_REACHED, 2);
      assert.equal(decision.perSegment[0].staged, 3);
      assert.equal(decision.totals.verifierChecks, 3);
      assert.equal(decision.totals.verifierCostMicros, 2 * 1500, 'cost counted only for the 2 billed checks');
      const row = getDb().prepare("SELECT batch_json FROM ob_batches WHERE tenant_id = 'v03'").get() as { batch_json: string };
      const b = JSON.parse(row.batch_json) as { screenedOut: Array<{ reason: string }>; items: Array<{ receipt: { verifierCostMicros: number }; fromAddress: string; unsubscribeToken: string }> };
      assert.equal(b.screenedOut.filter((h) => h.reason === 'VERIFIER_CAP_REACHED').length, 2);
      assert.deepEqual(b.items.map((i) => i.receipt.verifierCostMicros).sort(), [0, 1500, 1500]);
      // Each run builds a fresh seam: its own counter.
      const a = verify.crmVerifierFor('v03', { SOLOMON_OUTBOUND_VERIFY: 'crm' }, { resolveCrm: () => crm });
      const c = verify.crmVerifierFor('v03', { SOLOMON_OUTBOUND_VERIFY: 'crm' }, { resolveCrm: () => crm });
      assert.ok(a && c && a.cap === 3 && a.verifyEmail !== c.verifyEmail);
      for (let k = 0; k < 3; k += 1) await a.verifyEmail(`fresh${k}@v03.example`);
      const capped = await a.verifyEmail('fourth@v03.example');
      assert.deepEqual([capped.verdict, capped.source], ['unknown', 'VERIFIER_CAP_REACHED'], 'the seam itself refuses a 4th call');
      assert.notEqual((await c.verifyEmail('first-of-next-run@v03.example')).source, 'VERIFIER_CAP_REACHED', 'the next run starts at 0');
      return `5 candidates → 3 calls · 2 VERIFIER_CAP_REACHED · cost ${decision.totals.verifierCostMicros} µ$ (2 billed × 1500) · per-run counters`;
    });

    await step('V04 addresses a cheaper rule already excludes (suppressed, domain, recently contacted, queued) cost 0 calls', async () => {
      configure('v04', { maxChecksPerRun: 10, costMicrosPerCheck: 1500 });
      const ls = leads(4, 'v04');
      suppression.recordSuppression({ tenantId: 'v04', key: ls[0]!.emails[0]!, reason: 'UNSUBSCRIBE', source: 'test', evidenceRef: 'x' });
      suppression.recordSuppression({ tenantId: 'v04', scope: 'domain', key: String(ls[1]!.domain), reason: 'MANUAL', source: 'test', evidenceRef: 'x' });
      ledger.appendOutboundEvent({ tenantId: 'v04', kind: 'STAGED', touchId: 'old-1', source: 'local', occurredAt: new Date(nowMs - 10 * DAY).toISOString(), segmentId: 'seg-old', campaignId: 'c0', address: ls[2]!.emails[0]!, contactKey: 'old-1' });
      ledger.appendOutboundEvent({ tenantId: 'v04', kind: 'SENT', touchId: 'old-1', source: 'crm', occurredAt: new Date(nowMs - 10 * DAY).toISOString(), providerEventId: 'sent-old-1', providerMessageId: 'gm-old-1' });
      // Already queued in another live batch (yesterday's zone day ended? no: a batch for tomorrow is live).
      batches.stageOutreachBatch(batches.freezeOutreachBatch({ tenantId: 'v04', preparedFor: '2026-10-07', timezone: TZ, senderIdentity: IDENTITY, screenedOut: [],
        totals: { leadEngineRunId: null, verifierChecks: 0, verifierCostMicros: 0, modelCalls: 0, expected: null, leadEngineRuns: 0 },
        items: [{ itemId: 'obt_q', kind: 'FIRST_TOUCH', segmentId: 'seg-hvac', campaignId: 'camp-1', contactKey: 'q', to: ls[3]!.emails[0]!, mailboxId: 'm1', plannedAt: '2026-10-07T16:00:00.000Z',
          subject: 'A question', body: 'Hi', inReplyToTouchId: null, evidence: [], receipt: { leadEngineRunId: null, verifierChecks: 0, verifierCostMicros: 0, modelCalls: 0, expected: null } }] }));
      fake.st.verify = (email) => ({ email, verdict: 'valid', stage: 'provider', provider: 'zerobounce', checked_at: Math.floor(nowMs / 1000), billed: true });
      const before = verifyCalls().length;
      const seam = verify.crmVerifyEmail('v04', { maxChecksPerRun: 10, costMicrosPerCheck: 1500 }, { resolveCrm: () => crm, now: () => nowMs });
      nowMs = Date.parse('2026-10-06T12:45:00.000Z');
      const r = await job.runDailyOutboundJob({ tenantId: 'v04', preparedFor: '2026-10-06', timezone: TZ, yourBusiness: 'Ronin, local marketing for home-service businesses', segments: [{ segmentId: 'seg-hvac', campaignId: 'camp-1', target: 'HVAC contractors', area: 'Phoenix AZ' }] },
        { findLeads: async () => ({ leads: ls, blocked: false, blockReason: '', acquisitionFailed: false, acquisitionFailureReason: '', coverageNotes: [] }), verifyEmail: seam, verifierCap: 10,
          mailboxes: [{ mailboxId: 'm1', address: SENDER, dailyCap: 25, minSpacingSec: 60, window: { startMinute: 9 * 60, endMinute: 17 * 60 } }], senderIdentity: IDENTITY,
          crmDeliverability: { verifierConfigured: true, heldUnverified: 0, bounceRate: 0, breakerTripped: false, sendPausedUntil: null } });
      assert.equal(verifyCalls().length - before, 0, 'not one paid check');
      assert.deepEqual(r.perSegment[0]!.excluded, { SUPPRESSED_UNSUBSCRIBE: 1, SUPPRESSED_DOMAIN: 1, RECENTLY_CONTACTED: 1, ALREADY_QUEUED: 1 });
      return `excluded ${JSON.stringify(r.perSegment[0]!.excluded)} · verify_emails 0`;
    });

    await step('V05 import closure: outbound-crm-verify.ts is outside runtime/outbound/, nothing in there imports it, and it reaches no transport, send gate or socket of its own', () => {
      const path = join(root, 'server', 'src', 'runtime', 'outbound-crm-verify.ts');
      assert.equal(dirname(path), join(root, 'server', 'src', 'runtime'));
      const outboundDir = join(root, 'server', 'src', 'runtime', 'outbound');
      const importLine = /^\s*(import|export)\b|import\(|require\(/;
      const importers = readdirSync(outboundDir).filter((f) => f.endsWith('.ts') && readFileSync(join(outboundDir, f), 'utf8').split('\n').some((l) => importLine.test(l) && /outbound-crm-verify|outbound-dispatch|ronin-crm-mcp/.test(l)));
      assert.deepEqual(importers, []);
      const STATIC = /(?:^|\n)[ \t]*(import|export)[ \t]+(type[ \t]+)?(?:[^'";]*?[ \t\n]from[ \t]+)?['"]([^'"\n]+)['"]/g;
      const parent = new Set<string>([path]);
      const queue = [path];
      const external = new Set<string>();
      while (queue.length) {
        const file = queue.shift()!;
        if (/ronin-crm-mcp\.ts$/.test(file)) continue; // the CRM client is the one door; past it lies the policed MCP transport
        for (const m of readFileSync(file, 'utf8').matchAll(STATIC)) {
          if (m[2]) continue;
          const spec = m[3]!;
          if (!spec.startsWith('.')) { external.add(spec); continue; }
          const base = resolve(dirname(file), spec);
          const target = [base.replace(/\.js$/, '.ts'), `${base}.ts`, join(base, 'index.ts')].find((c) => existsSync(c));
          if (target && !parent.has(target)) { parent.add(target); queue.push(target); }
        }
      }
      assert.ok([...parent].some((f) => f.endsWith('ronin-crm-mcp.ts')), 'it reads the CRM through ronin-crm-mcp');
      assert.deepEqual([...parent].filter((f) => /gmail-send-transport|comms-send-gate/.test(f)), []);
      assert.deepEqual([...external].filter((s) => /^(?:node:)?(?:http|https|http2|net|tls|dns|dgram)$/.test(s)), []);
      assert.ok(!/\bfetch\s*\(/.test(readFileSync(path, 'utf8')));
      const tick = readFileSync(join(root, 'server', 'src', 'runtime', 'outbound-daily-tick.ts'), 'utf8');
      assert.match(tick, /import \{ crmVerifierFor \} from '\.\/outbound-crm-verify\.js';/, 'the daily tick injects it');
      assert.equal(networkCalls, 0);
      assert.equal(callsOf(fake.st, 'outbound_dispatch'), 0, 'verifying never dispatches');
      return `closure ${parent.size} modules (to the CRM client) clean · 0 importers under runtime/outbound/ · fetch ${networkCalls}`;
    });
  } finally {
    __setRoninCrmForTests(undefined);
    tickMod.__resetOutboundTickForTests();
  }

  harness.finish();
}

main().then(() => process.exit(0), (error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
