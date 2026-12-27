import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INTIGRITI_API_BASE, classifyPayouts, cmdIntigriti, intigritiActivities, intigritiBest, intigritiConfigured, intigritiProgram,
  intigritiPrograms, intigritiPayoutSummary, intigritiStatus, intigritiToken, mapPayout, rankIntigritiPrograms,
} from '../lib/intigriti.mjs';
import { callTool, handleMessage } from '../lib/mcp.mjs';

const TOKEN = 'intigriti_fixture_token_do_not_use';
const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const NOW = Date.parse('2026-12-27T00:00:00Z');

const money = (value, currency = 'USD') => ({ value, currency });
const program = (id, handle, name, max, extra = {}) => ({
  id, handle, name, following: false, minBounty: money(100), maxBounty: money(max),
  confidentialityLevel: { id: 1, value: 'Public' }, status: { id: 1, value: 'Open' },
  type: { id: 1, value: 'Bug bounty' }, webLinks: { detail: `https://app.intigriti.com/programs/${handle}` }, industry: 'Software', ...extra,
});
const detail = (id, handle, endpoints, rules = null) => ({
  ...program(id, handle, 'Detail ' + handle, 5000),
  domains: { id: '33333333-3333-4333-8333-333333333333', createdAt: NOW, content: endpoints.map((endpoint, i) => ({ id: `${i}`, endpoint, type: { id: 1, value: 'Web' }, tier: { id: 1, value: 'Tier 1' }, description: '', requiredSkills: [] })) },
  rulesOfEngagement: rules ? { id: '44444444-4444-4444-8444-444444444444', createdAt: NOW, attachments: [], content: rules } : null,
});
const jsonResponse = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

function fakeApi() {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, init });
    const u = String(url);
    if (u.includes('/v1/payouts')) return jsonResponse({ maxCount: 4, records: [
      { id: 'pay-1', amount: money(250, 'USD'), status: { id: 1, value: 'Paid' }, createdAt: NOW - 20 * 86_400_000, paidAt: NOW - 15 * 86_400_000 },
      { id: 'pay-2', amount: money(100, 'USD'), status: { id: 2, value: 'Pending' }, createdAt: NOW - 5 * 86_400_000, paidAt: null },
      { id: 'pay-3', amount: money(500, 'EUR'), status: { id: 3, value: 'Approved' }, createdAt: NOW - 45 * 86_400_000, paidAt: null },
      { id: 'pay-4', amount: money(50, 'USD'), status: { id: 4, value: 'Cancelled' }, createdAt: NOW - 10 * 86_400_000, paidAt: null },
    ] });
    if (u.includes('/v1/programs/activities')) return jsonResponse({ maxCount: 2, records: [
      { programId: ID_A, activity: { message: 'New scope added' }, type: { id: 2, value: 'Scope' }, createdAt: NOW - 2 * 86_400_000, following: false },
      { programId: ID_B, activity: {}, type: { id: 3, value: 'Other' }, createdAt: NOW - 60 * 86_400_000, following: false },
    ] });
    if (u.includes('/v1/programs?')) return jsonResponse({ maxCount: 2, records: [
      program(ID_A, 'alpha', 'Alpha Corp', 10_000),
      program(ID_B, 'beta', 'Beta Inc', 1_500),
    ] });
    if (u.endsWith(`/v1/programs/${ID_A}`)) return jsonResponse(detail(ID_A, 'alpha', ['api.alpha.example', 'app.alpha.example'], { description: 'Stay in scope.', testingRequirements: { intigritiMe: true, automatedTooling: 2, userAgent: 'researcher', requestHeader: 'X-Test: yes' }, safeHarbour: true }));
    if (u.endsWith(`/v1/programs/${ID_B}`)) return jsonResponse(detail(ID_B, 'beta', ['beta.example']));
    throw new Error('unexpected url ' + u);
  };
  return { fetchImpl, calls };
}

test('token: missing is refused; only INTIGRITI_TOKEN is read; status has no network', () => {
  assert.equal(intigritiConfigured({}), false);
  assert.throws(() => intigritiToken({}), /Personal Access Token/);
  assert.throws(() => intigritiToken({ INTIGRITI_TOKEN: 'short' }), /not a valid token/);
  assert.equal(intigritiToken({ INTIGRITI_TOKEN: ` ${TOKEN} ` }), TOKEN);
  const s = intigritiStatus({});
  assert.equal(s.configured, false);
  assert.equal(s.tokenEnv, 'INTIGRITI_TOKEN');
  assert.equal(s.readOnly, true);
  assert.equal(s.endpoint, INTIGRITI_API_BASE);
  assert.ok(!JSON.stringify(s).includes(TOKEN));
});

test('read-only GET: fixed base, bearer token, no retry, no secret in errors', async () => {
  const { fetchImpl, calls } = fakeApi();
  const r = await intigritiPrograms({ env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl });
  assert.equal(r.maxCount, 2);
  assert.equal(r.programs[0].handle, 'alpha');
  assert.equal(r.programs[0].maxBounty.value, 10_000);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.ok(calls[0].url.startsWith(INTIGRITI_API_BASE + '/v1/programs'));
  assert.equal(calls[0].init.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.credentials, 'omit');

  let failures = 0;
  await assert.rejects(intigritiPrograms({ env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl: async (_url, init) => { failures++; assert.equal(init.method, 'GET'); return new Response('secret provider body ' + TOKEN, { status: 401 }); } }),
    (error) => error.status === 401 && /INTIGRITI_TOKEN/.test(error.message) && !error.message.includes(TOKEN) && !error.message.includes('secret provider body'));
  assert.equal(failures, 1, 'no retry');
});

test('show: GUID and handle return scope domains and rules', async () => {
  const { fetchImpl } = fakeApi();
  const a = await intigritiProgram(ID_A, { env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl });
  assert.deepEqual(a.domains.map((d) => d.endpoint), ['api.alpha.example', 'app.alpha.example']);
  assert.equal(a.rules.safeHarbour, true);
  assert.equal(a.rules.description, 'Stay in scope.');
  assert.equal(a.rules.automatedTooling, 2);
  const b = await intigritiProgram('beta', { env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl });
  assert.equal(b.handle, 'beta');
  assert.equal(b.domains.length, 1);
  await assert.rejects(intigritiProgram('nope', { env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl }), /No program with handle/);
  await assert.rejects(intigritiProgram('', { env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl }), /Give a program id/);
});

test('activity: mapped rows and GET only', async () => {
  const { fetchImpl, calls } = fakeApi();
  const r = await intigritiActivities({ env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl });
  assert.equal(r.activities.length, 2);
  assert.equal(r.activities[0].programId, ID_A);
  assert.equal(r.activities[0].type, 'Scope');
  assert.equal(r.activities[0].summary, 'New scope added');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
});

test('rank: highest score first with concrete reasons; best pulls scope for the top programs', async () => {
  const { fetchImpl, calls } = fakeApi();
  const out = await intigritiBest({ env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl, now: NOW, detailLimit: 2 });
  assert.equal(out.source, 'intigriti');
  assert.equal(out.readOnly, true);
  assert.equal(out.advisory, true);
  assert.equal(out.best[0].handle, 'alpha');
  assert.equal(out.best[0].scopeDomains, 2);
  assert.deepEqual(out.best[0].domains.map((d) => d.endpoint), ['api.alpha.example', 'app.alpha.example']);
  assert.ok(out.best[0].reasons.some((x) => /max bounty/.test(x)));
  assert.ok(out.best[0].reasons.some((x) => /2 scope domains/.test(x)));
  assert.ok(out.best[0].reasons.some((x) => /last 7 days/.test(x)));
  assert.ok(out.best[0].score > out.best[1].score);
  assert.ok(calls.every((c) => c.method === 'GET'), 'read-only: GET only');
  assert.ok(!calls.some((c) => /submit|report|write|POST/i.test(c.method ?? '')));

  const ranked = rankIntigritiPrograms([
    program(ID_B, 'beta', 'Beta Inc', 1_500),
    program(ID_A, 'alpha', 'Alpha Corp', 10_000),
  ], { now: NOW });
  assert.equal(ranked[0].handle, 'alpha');
});

test('payouts: paid, pending and overdue groups carry dates and amounts; totals by currency', async () => {
  const p = mapPayout({ id: 'x', amount: money(12.5, 'USD'), status: { id: 1, value: 'Paid' }, createdAt: NOW - 86_400_000, paidAt: NOW });
  assert.deepEqual(p, { id: 'x', amount: { value: 12.5, currency: 'USD' }, status: { id: 1, value: 'Paid' }, createdAt: NOW - 86_400_000, paidAt: NOW });

  const { fetchImpl, calls } = fakeApi();
  const r = await intigritiPayoutSummary({ env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl, now: NOW });
  assert.equal(r.readOnly, true);
  assert.equal(r.maxCount, 4);
  assert.equal(r.paid.length, 1);
  assert.equal(r.pending.length, 1);
  assert.equal(r.overdue.length, 1);
  assert.equal(r.other.length, 1);
  assert.equal(r.paid[0].amount.value, 250);
  assert.equal(r.paid[0].paidIso, new Date(NOW - 15 * 86_400_000).toISOString());
  assert.equal(r.pending[0].amount.value, 100);
  assert.equal(r.pending[0].daysUnpaid, 5);
  assert.equal(r.overdue[0].amount.value, 500);
  assert.equal(r.overdue[0].amount.currency, 'EUR');
  assert.equal(r.overdue[0].daysUnpaid, 45);
  assert.deepEqual(r.totals, { USD: { paid: 250, pending: 100, overdue: 0 }, EUR: { paid: 0, pending: 0, overdue: 500 } });
  assert.match(r.note, /not an Intigriti payment promise/);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(INTIGRITI_API_BASE + '/v1/payouts'));
  assert.equal(calls[0].method, 'GET');

  const grouped = classifyPayouts([
    { id: 'a', amount: money(10), status: { id: 1, value: 'Paid' }, createdAt: NOW, paidAt: NOW },
    { id: 'b', amount: money(20), status: { id: 2, value: 'Pending' }, createdAt: NOW - 2 * 86_400_000, paidAt: null },
  ], { now: NOW, overdueDays: 1 });
  assert.equal(grouped.paid.length, 1);
  assert.equal(grouped.overdue.length, 1, 'an unpaid row older than the local threshold is overdue');
});

test('payouts CLI and MCP show groups with dates and amounts, read-only', async () => {
  const { fetchImpl, calls } = fakeApi();
  const out = [];
  const rc = await cmdIntigriti(['payouts'], { env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl, output: { write: (s) => out.push(s) }, error: { write: () => {} } });
  assert.equal(rc, 0);
  const text = out.join('');
  assert.match(text, /1 paid, 1 pending, 1 overdue/);
  assert.match(text, /250 USD/);
  assert.match(text, /100 USD/);
  assert.match(text, /500 EUR/);
  assert.match(text, /created 2026-12-07/);
  assert.match(text, /paid 2026-12-12/);
  assert.match(text, /OVERDUE:/);
  assert.ok(calls.every((c) => c.method === 'GET'));

  const mcp = await callTool('kingmaker_intigriti', { action: 'payouts' }, { env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl });
  const pay = JSON.parse(mcp.content[0].text);
  assert.equal(pay.readOnly, true);
  assert.equal(pay.paid.length, 1);
  assert.equal(pay.overdue.length, 1);
});

test('CLI and MCP: status works offline; best uses the API read-only; bad action refused', async () => {
  const out = [], err = [];
  const io = { env: {}, output: { write: (s) => out.push(s) }, error: { write: (s) => err.push(s) }, fetchImpl: async () => assert.fail('status must not touch the network') };
  assert.equal(await cmdIntigriti(['status'], io), 0);
  assert.equal(JSON.parse(out.join('')).configured, false);
  assert.equal(await cmdIntigriti(['bogus'], io), 2);
  assert.match(err.join(''), /Usage: kingmaker intigriti/);

  const { fetchImpl, calls } = fakeApi();
  const out2 = [];
  const rc = await cmdIntigriti(['best', '--limit', '1', '--json'], { env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl, output: { write: (s) => out2.push(s) }, error: { write: () => {} } });
  assert.equal(rc, 0);
  const best = JSON.parse(out2.join(''));
  assert.equal(best.best.length, 1);
  assert.equal(best.best[0].handle, 'alpha');
  assert.ok(calls.every((c) => c.method === 'GET'));

  const list = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { port: 1 });
  const tool = list.result.tools.find((t) => t.name === 'kingmaker_intigriti');
  assert.ok(tool);
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.deepEqual(tool.inputSchema.properties.action.enum, ['status', 'programs', 'show', 'activity', 'payouts', 'best']);

  const status = await callTool('kingmaker_intigriti', { action: 'status' }, { env: {}, fetchImpl: async () => assert.fail('status must not use the network') });
  assert.equal(JSON.parse(status.content[0].text).configured, false);

  const api = fakeApi();
  const mcp = await callTool('kingmaker_intigriti', { action: 'show', program: 'alpha' }, { env: { INTIGRITI_TOKEN: TOKEN }, fetchImpl: api.fetchImpl });
  const shown = JSON.parse(mcp.content[0].text);
  assert.equal(shown.handle, 'alpha');
  assert.equal(shown.readOnly, true);
  assert.ok(api.calls.every((c) => c.method === 'GET'));
  assert.ok(!JSON.stringify(api.calls.map((c) => c.url)).includes('submit'));

  const bad = await callTool('kingmaker_intigriti', { action: 'submit' }, { env: { INTIGRITI_TOKEN: TOKEN } });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /does not submit|supports status/i);
});
