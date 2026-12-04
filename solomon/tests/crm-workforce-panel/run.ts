import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the framework-neutral workforce panel core (shared by Solomon's React dashboard AND the
// vanilla client CRMs). renderWorkforcePanelHTML is pure → asserted directly; mountWorkforcePanel is
// smoke-tested with an injected fetch + a fake element (no real DOM), confirming the fetch→render loop.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const mod: any = await import(join(root, 'app/src/dashboard/components/workforce-panel.ts'));
  const { renderWorkforcePanelHTML, mountWorkforcePanel } = mod;

  const dataset = {
    generatedAt: '2026-09-19T12:00:00.000Z', windowDays: 7,
    team: { totalEmployees: 3, activeNow: 1, idle: 1, offline: 1, eventsToday: 5, weightedToday: 12, weightedWindow: 30 },
    employees: [
      { employeeId: 'ana', employeeName: 'Ana', status: 'active', lastActiveAt: '2026-09-19T11:55:00.000Z', minutesSinceActive: 5, eventsToday: 3, weightedToday: 8, weightedWindow: 18, ratePerActiveHour: 2.5, byKind: { note_filed: 3, lead_added: 1 }, trend: 'up' },
      { employeeId: 'ben', employeeName: 'Ben', status: 'idle', lastActiveAt: '2026-09-19T11:00:00.000Z', minutesSinceActive: 60, eventsToday: 1, weightedToday: 4, weightedWindow: 10, ratePerActiveHour: 1.2, byKind: { message_sent: 1 }, trend: 'flat' },
      { employeeId: 'dan', employeeName: 'Dan & <b>hax</b>', status: 'offline', lastActiveAt: null, minutesSinceActive: null, eventsToday: 0, weightedToday: 0, weightedWindow: 0, ratePerActiveHour: 0, byKind: {}, trend: 'flat' },
    ],
  };

  const html = renderWorkforcePanelHTML(dataset);
  // ── every employee + their live status ──
  assert.ok(html.includes('Ana') && html.includes('wfp-active') && html.includes('Working'), 'active employee rendered');
  assert.ok(html.includes('Ben') && html.includes('wfp-idle') && html.includes('Idle'), 'idle employee rendered');
  assert.ok(html.includes('wfp-offline') && html.includes('Offline') && html.includes('no activity'), 'offline / no-activity rendered');
  // ── team rollup + window ──
  assert.ok(html.includes('working') && html.includes('idle') && html.includes('offline'), 'team summary present');
  assert.ok(html.includes('last 7d'), 'window shown');
  assert.ok(html.includes('▲'), 'trend mark rendered');
  // ── XSS-safe: a hostile name is escaped, never injected as markup ──
  assert.ok(html.includes('Dan &amp; &lt;b&gt;hax&lt;/b&gt;'), 'employee name is HTML-escaped');
  assert.ok(!html.includes('<b>hax'), 'no raw injected tag survives');
  // ── error + loading states ──
  assert.ok(renderWorkforcePanelHTML(null, { error: 'boom' }).includes('boom'), 'error state surfaces the reason');
  assert.ok(renderWorkforcePanelHTML(null).includes('Loading'), 'loading state before data');

  // ── mount smoke: injected fetch + fake element, no real DOM ──
  const el: any = { innerHTML: '' };
  let fetches = 0;
  const fakeFetch = async () => { fetches += 1; return { ok: true, json: async () => ({ ok: true, data: dataset }) } as any; };
  const stop = mountWorkforcePanel(el, { fetchImpl: fakeFetch, pollMs: 60_000 });
  assert.ok(el.innerHTML.includes('Loading'), 'renders a loading frame immediately');
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(fetches >= 1, 'mount fetched the dataset');
  assert.ok(el.innerHTML.includes('Ana'), 'mount rendered the fetched roster');
  stop();

  // ── mount handles a failed fetch honestly ──
  const el2: any = { innerHTML: '' };
  const stop2 = mountWorkforcePanel(el2, { fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ ok: false, error: 'down' }) } as any), pollMs: 60_000 });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(el2.innerHTML.includes('Couldn') && el2.innerHTML.includes('down'), 'failed fetch shows an honest error, not a crash');
  stop2();

  console.log('PASS crm-workforce-panel — one framework-neutral core (React dashboard + vanilla client CRMs): pure HTML render (status/score/rate/trend/team), XSS-escaped, error+loading states, DOM-only mount fetch→render loop with honest failure');
  console.log('\nALL PASS — the admin sees who is working in real time, from one shared panel');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
