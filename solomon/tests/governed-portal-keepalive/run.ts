// Deterministic proof of the governed-portal keep-alive + honest-LIVE fix, using an
// injected FAKE chromium (no real browser, no live login). Guards forever against the
// fake-green that shipped before: a context-bound provider (Clover) must NEVER report
// LIVE off a stale session.json, and its reads/writes must run through the SAME
// authenticated context the operator signed into — never a cold reopen.
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

const runtimeRoot = initMetaGovernanceTestRuntime('solomon-portal-keepalive-');
// Make browserRuntimeInstalled() true by planting a fake chromium install dir.
const fakeBrowsers = join(runtimeRoot, 'ms-playwright');
mkdirSync(join(fakeBrowsers, 'chromium-9999'), { recursive: true });
process.env.PLAYWRIGHT_BROWSERS_PATH = fakeBrowsers;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A fake chromium that counts launches and hands back a controllable page.
function makeFakeChromium(mode: 'authed' | 'loggedout') {
  let launches = 0;
  const dash = 'https://admin.faketest.com/dashboard';
  const login = 'https://admin.faketest.com/login';
  return {
    launches: () => launches,
    async launchPersistentContext(): Promise<any> {
      launches++;
      let closed = false;
      const page: any = {
        _url: mode === 'authed' ? dash : login,
        setDefaultTimeout() {},
        async goto() { this._url = mode === 'authed' ? dash : login; },
        url() { return this._url; },
        async newPage() { return page; },
        async waitForTimeout() {},
        async evaluate(fn: any) { try { return await fn(); } catch { return null; } },
      };
      const context = new EventEmitter() as any;
      return Object.assign(context, { pages: () => [page], async newPage() { return page; }, async close() { closed = true; context.emit('close'); }, isClosed: () => closed });
    },
  };
}

const boundAdapter: any = {
  provider: 'faketest',
  adminUrl: () => 'https://admin.faketest.com/dashboard',
  isAuthenticated: (u: string) => /faketest\.com/.test(u) && !/login/.test(u),
  writeOps: { apply: async ({ page }: any) => ({ ok: true, landedUrl: page.url() }) },
  sessionPersistsToDisk: false, // context-bound, like Clover
};
const diskAdapter: any = { ...boundAdapter, provider: 'fakedisk', sessionPersistsToDisk: true }; // like Shopify

async function main(): Promise<void> {
await bootstrapMetaGovernanceStorage();

const {
  openLoginPortalSession, driveGovernedWrite, readThroughGovernedSession,
  loginPortalSessionState, listLoginPortalSessions, __setPortalChromiumForTests, __resetPortalRuntimeForTests,
} = await import('../../server/src/runtime/governed-browser-write-runtime.js');

const h = createResultsHarness('GOVERNED PORTAL KEEP-ALIVE');
h.start();

// ── 1) Context-bound login is held ALIVE and reports LIVE via the living context ──
__resetPortalRuntimeForTests();
const fake = makeFakeChromium('authed');
__setPortalChromiumForTests(fake);
const opened = await openLoginPortalSession({ provider: 'faketest', adapter: boundAdapter, domain: '', tenantId: 'primary', userId: 'operator', operatorConfirmed: true });
h.check('KA-01 open returns AWAITING_LOGIN', opened.status === 'AWAITING_LOGIN', `status=${opened.status}`);
await sleep(2600); // the initial page-event auth check finishes login and holds the context
const live1 = loginPortalSessionState('faketest', 'primary', 'default');
h.check('KA-02 context-bound goes LIVE via the held-open context', live1.status === 'LIVE', `status=${live1.status}`);
h.check('KA-03 exactly one browser launch (no per-op relaunch)', fake.launches() === 1, `launches=${fake.launches()}`);

// ── 2) Writes reuse the SAME living context — no cold reopen ──
const w1 = await driveGovernedWrite({ provider: 'faketest', adapter: boundAdapter, action: 'apply', params: {}, domain: '', tenantId: 'primary', userId: 'operator', operatorConfirmed: true });
h.check('KA-04 write applies through the living context', w1.status === 'WRITE_APPLIED' && w1.applied === true, `status=${w1.status}`);
h.check('KA-05 write did NOT relaunch a browser', fake.launches() === 1, `launches=${fake.launches()}`);

// ── 3) Reads reuse the SAME living context too ──
const r1 = await readThroughGovernedSession({ provider: 'faketest', adapter: boundAdapter, tenantId: 'primary', userId: 'operator', read: async (p: any) => ({ url: p.url() }) });
h.check('KA-06 read succeeds through the living context', r1.status === 'READ_OK' && r1.ok === true, `status=${r1.status}`);
h.check('KA-07 read did NOT relaunch a browser', fake.launches() === 1, `launches=${fake.launches()}`);

// ── 4) THE ANTI-FAKE-GREEN: context-bound with a disk session but no living context is NOT LIVE ──
__resetPortalRuntimeForTests(); // drops the living context (simulates a restart); session.json persists on disk
const live2 = loginPortalSessionState('faketest', 'primary', 'default');
h.check('KA-08 context-bound off a stale marker reports NOT LIVE (honest)', live2.status !== 'LIVE', `status=${live2.status}`);

// ── 5) Context-bound write/read with no living context refuses, launching nothing ──
const fake2 = makeFakeChromium('authed');
__setPortalChromiumForTests(fake2);
const w2 = await driveGovernedWrite({ provider: 'faketest', adapter: boundAdapter, action: 'apply', params: {}, domain: '', tenantId: 'primary', userId: 'operator', operatorConfirmed: true });
h.check('KA-09 context-bound write without a live window refuses', w2.status === 'WRITE_SESSION_REQUIRED', `status=${w2.status}`);
h.check('KA-10 refused write launched no browser', fake2.launches() === 0, `launches=${fake2.launches()}`);

// ── 6) Disk-persistent provider (Shopify-like) stays LIVE from disk and cold-reopens ──
__resetPortalRuntimeForTests();
const fake3 = makeFakeChromium('authed');
__setPortalChromiumForTests(fake3);
await openLoginPortalSession({ provider: 'fakedisk', adapter: diskAdapter, domain: '', tenantId: 'primary', userId: 'operator', operatorConfirmed: true });
await sleep(2600);
h.check('KA-11 disk-persistent provider goes LIVE after login', loginPortalSessionState('fakedisk', 'primary', 'default').status === 'LIVE', '');
const launchesBefore = fake3.launches();
__resetPortalRuntimeForTests();            // simulate restart: living context gone, disk session remains
__setPortalChromiumForTests(fake3);         // reset clears the override too — restore it
h.check('KA-12 disk-persistent provider is still LIVE from disk after restart', loginPortalSessionState('fakedisk', 'primary', 'default').status === 'LIVE', '');
const rDisk = await readThroughGovernedSession({ provider: 'fakedisk', adapter: diskAdapter, tenantId: 'primary', userId: 'operator', read: async (p: any) => ({ url: p.url() }) });
h.check('KA-13 disk-persistent read cold-reopens and succeeds', rDisk.status === 'READ_OK', `status=${rDisk.status}`);
h.check('KA-14 cold reopen launched a fresh context', fake3.launches() > launchesBefore, `before=${launchesBefore} after=${fake3.launches()}`);

// ── 7) Off-site navigation is fenced ──
__resetPortalRuntimeForTests();
const fake4 = makeFakeChromium('authed');
__setPortalChromiumForTests(fake4);
await openLoginPortalSession({ provider: 'faketest', adapter: boundAdapter, domain: '', tenantId: 'primary', userId: 'operator', operatorConfirmed: true });
await sleep(2600);
const rOff = await readThroughGovernedSession({ provider: 'faketest', adapter: boundAdapter, url: 'https://evil.example.com/steal', tenantId: 'primary', userId: 'operator', read: async () => ({}) });
h.check('KA-15 read is refused when pointed off the provider site', rOff.status === 'READ_FAILED', `status=${rOff.status}`);

// ── 8) MULTI-ACCOUNT: distinct store labels register as separate, equally-live stores ──
__resetPortalRuntimeForTests();
const fleet = makeFakeChromium('authed');
__setPortalChromiumForTests(fleet);
await openLoginPortalSession({ provider: 'faketest', adapter: boundAdapter, domain: '', account: 'storeA', tenantId: 'primary', userId: 'operator', operatorConfirmed: true });
await openLoginPortalSession({ provider: 'faketest', adapter: boundAdapter, domain: '', account: 'storeB', tenantId: 'primary', userId: 'operator', operatorConfirmed: true });
await sleep(2600);
const sA = loginPortalSessionState('faketest', 'primary', 'storeA');
const sB = loginPortalSessionState('faketest', 'primary', 'storeB');
h.check('KA-16 two accounts of one provider both go LIVE independently', sA.status === 'LIVE' && sB.status === 'LIVE', `A=${sA.status} B=${sB.status}`);
h.check('KA-17 each account registers under its own store label', sA.account === 'storeA' && sB.account === 'storeB', `A=${sA.account} B=${sB.account}`);
const liveStores = listLoginPortalSessions('primary', [boundAdapter]).filter((s: any) => s.status === 'LIVE').map((s: any) => s.account).sort();
h.check('KA-18 the fleet lists both live stores side by side', liveStores.includes('storeA') && liveStores.includes('storeB'), `live=[${liveStores.join(',')}]`);
const wA = await driveGovernedWrite({ provider: 'faketest', adapter: boundAdapter, action: 'apply', params: {}, domain: '', account: 'storeA', tenantId: 'primary', userId: 'operator', operatorConfirmed: true });
h.check('KA-19 a write targets exactly its own store, equally manipulable', wA.status === 'WRITE_APPLIED' && wA.account === 'storeA', `status=${wA.status} acct=${wA.account}`);

__resetPortalRuntimeForTests();
h.finish();
process.exit(0);
}

const watchdog = setTimeout(() => { console.error('FAIL portal proof never reached its final result'); process.exit(1); }, 60_000);
main().then(() => clearTimeout(watchdog)).catch((error) => { clearTimeout(watchdog); console.error(error); process.exit(1); });
