#!/usr/bin/env tsx
// LIVE-WEB CONTROL against a REAL Chromium (gated: exits 2 — honest SKIP — without one).
//
// The desktop controller (desktop/live-web-control.mjs) is driven exactly as Electron main drives it, except that
// `view.webContents.debugger` is an adapter over a real Chrome DevTools Protocol session (Playwright's CDPSession)
// to a loopback fixture page — so every CDP command it sends (Accessibility.getFullAXTree, DOM.describeNode,
// DOM.getContentQuads, Input.*) is checked by a real browser, not a fake:
//   LWC-01 label-derived names (label for, wrapping label, placeholder, aria-label), refs = backendNodeId,
//          password/card/OTP flagged and never read; the page DOM is not mutated (no data-* stamping).
//   LWC-02 fill → the field really holds the text and it verifies; a password fill is refused and the field
//          stays empty; two "Phone" fields → AMBIGUOUS.
//   LWC-03 click "Save" → verified (the page changed); a no-op button → "did not take effect".
//   LWC-04 scroll down and press Tab verify by their own signals.
//   LWC-05 the browser provider's label-first fallback: "Company name" (accessible name "Company name *") fills
//          via the interactables pass, two "Phone" fields ask with refs, the snapshot offers element refs.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const scratch = mkdtempSync(join(tmpdir(), 'lw-cdp-'));
process.env.SOLOMON_RUNTIME_ROOT = scratch;
process.env.SOLOMON_DATA_DIR = join(scratch, 'data');
delete process.env.SOLOMON_OFFLINE; delete process.env.SOLOMON_SAFE_LOCAL; delete process.env.SOLOMON_MODE;
process.exitCode = 1;

const PAGE = `<!doctype html><meta charset="utf-8"><title>Fixture CRM</title>
<h1>Leads</h1>
<label for="company">Company name *</label> <input id="company" value="Acme">
<label>Contact email <input id="email" type="email"></label>
<input id="search" placeholder="Search leads">
<input id="notes" aria-label="Notes field">
<label>Password <input type="password" id="pw"></label>
<label>Card <input autocomplete="cc-number" id="cc" value="4111111111111111"></label>
<label>Login code <input autocomplete="one-time-code" id="otp"></label>
<label>Phone <input id="p1"></label> <label>Phone <input id="p2"></label>
<button onclick="document.getElementById('out').textContent='Saved Acme'">Save</button>
<button type="button">Do nothing</button>
<div id="out" role="status">draft</div>
<div style="height:3000px"></div>
<a href="#top">Back to top</a>`;

let passed = 0;
const TOTAL = 5;
const ok = (label: string) => { passed += 1; console.log(`PASS ${label}`); };

async function main(): Promise<void> {
  const { resolveBrowserExecutable, BrowserToolProvider } = await import('../../server/src/runtime/control-surface/providers/browser/browser-provider.ts');
  const exe = resolveBrowserExecutable();
  if (!exe) { console.log('SKIP live-web-control-cdp: no Chromium at SOLOMON_BROWSER_EXECUTABLE or under /opt/pw-browsers.'); process.exitCode = 2; return; }
  const D = await import('../../desktop/live-web-control.mjs');
  const V = await import('../../server/src/runtime/control-surface/providers/action-verification.ts');
  const pw = await import('../../server/node_modules/playwright/index.js') as any;
  const chromium = pw.chromium ?? pw.default?.chromium;

  const server = createServer((_req, res) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(PAGE); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const browser = await chromium.launch({ executablePath: exe, headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
    const page = await context.newPage();
    await page.goto(`${origin}/`);
    const session = await context.newCDPSession(page);
    let title = '';
    const contents = {
      id: 7,
      getURL: () => page.url(),
      getTitle: () => title,
      isDestroyed: () => false,
      debugger: {
        attached: false,
        isAttached() { return this.attached; },
        attach() { this.attached = true; },
        detach() { this.attached = false; },
        async sendCommand(method: string, params: Record<string, unknown> = {}) {
          if (!this.attached) throw new Error('not attached');
          const r = await session.send(method, params);
          if (method === 'Accessibility.getFullAXTree') title = String(r.nodes?.find((n: any) => n.role?.value === 'RootWebArea')?.name?.value ?? title);
          return r;
        },
      },
    };
    const shell = { id: 1, getURL: () => 'file:///solomon/index.html', isDestroyed: () => false };
    const service = { id: 'fixture', label: 'Fixture CRM', allowedHosts: ['127.0.0.1'] };
    const controller = D.createLiveWebController({
      getActive: () => ({ service, view: { webContents: contents } }), getShellContents: () => shell, isVisible: () => true,
      urlAllowed: (_s: unknown, url: string) => url.startsWith(origin), settleMs: 250,
    });
    const domBefore = await page.evaluate(() => document.documentElement.outerHTML);

    // LWC-01
    const snap = await controller.handle('snapshot', {});
    assert.equal(snap.ok, true, JSON.stringify(snap));
    const by = (name: string) => snap.items.filter((it: any) => it.name === name);
    assert.equal(by('Company name *').length, 1, JSON.stringify(snap.items.map((i: any) => i.name)));
    assert.equal(by('Company name *')[0].value, 'Acme');
    assert.equal(by('Contact email').length, 1, 'wrapping label');
    assert.equal(by('Search leads').length, 1, 'placeholder');
    assert.equal(by('Notes field').length, 1, 'aria-label');
    for (const n of ['Password', 'Card', 'Login code']) { assert.equal(by(n)[0]?.sensitive, true, n); assert.equal(by(n)[0]?.value, null, n); }
    assert.equal(JSON.stringify(snap).includes('4111111111111111'), false, 'the card number is never read');
    assert.ok(snap.items.every((it: any) => /^n\d+$/.test(it.ref)));
    assert.ok(snap.headings.includes('Leads'));
    ok('LWC-01 real CDP snapshot: label-for / wrapping label / placeholder / aria-label names, backendNodeId refs, password/card/OTP never read');

    // LWC-02
    const fill = await controller.handle('fill', { name: 'Company name', text: 'Ronin Inc' });
    assert.equal(fill.ok, true, JSON.stringify(fill));
    assert.equal(await page.inputValue('#company'), 'Ronin Inc');
    assert.equal(V.actionVerification('fill', fill.before, fill.after, { expectedValue: 'Ronin Inc' }).verified, true);
    const pw = await controller.handle('fill', { ref: by('Password')[0].ref, name: 'Password', text: 'hunter2' });
    assert.equal(pw.reason, 'SENSITIVE_FIELD');
    assert.equal(await page.inputValue('#pw'), '', 'the password field was never typed into');
    const amb = await controller.handle('fill', { name: 'Phone', text: '555' });
    assert.equal(amb.reason, 'AMBIGUOUS'); assert.equal(amb.candidates.length, 2);
    assert.equal(await page.inputValue('#p1'), ''); assert.equal(await page.inputValue('#p2'), '');
    ok('LWC-02 real fill: the field holds the text and it verifies; a password fill is refused (field untouched); two "Phone" fields → AMBIGUOUS, neither typed');

    // LWC-03
    const save = await controller.handle('click', { name: 'Save', role: 'button' });
    assert.equal(save.ok, true, JSON.stringify(save));
    assert.equal(await page.textContent('#out'), 'Saved Acme');
    assert.equal(V.actionVerification('click', save.before, save.after).verified, true, JSON.stringify(V.changedSignals(save.before, save.after)));
    const noop = await controller.handle('click', { name: 'Do nothing' });
    assert.equal(noop.ok, true, JSON.stringify(noop));
    const nv = V.actionVerification('click', noop.before, noop.after);
    // Clicking a button focuses it; that is a real (if small) change in focus. A truly inert click on an already-focused
    // control changes nothing at all:
    const again = await controller.handle('click', { name: 'Do nothing' });
    const av = V.actionVerification('click', again.before, again.after);
    assert.equal(av.verified, false, `a second click on an inert, already-focused button did not take effect (${av.signals.join(',')}); first click: ${nv.signals.join(',')}`);
    ok('LWC-03 real click: "Save" verified by the page change; clicking an inert button again → "did not take effect"');

    // LWC-04
    const sc = await controller.handle('scroll', { direction: 'down' });
    assert.equal(sc.ok, true, JSON.stringify(sc));
    assert.equal(V.actionVerification('scroll', sc.before, sc.after).verified, true, JSON.stringify(V.changedSignals(sc.before, sc.after)));
    const tab = await controller.handle('press', { key: 'Tab' });
    assert.equal(tab.ok, true);
    assert.equal(V.actionVerification('press', tab.before, tab.after).verified, true, JSON.stringify(V.changedSignals(tab.before, tab.after)));
    const domAfter = await page.evaluate(() => document.documentElement.outerHTML);
    assert.equal(/data-[a-z-]+=/.test(domAfter), false, 'no data-* stamping');
    const normalized = domAfter.replace('role="status">Saved Acme<', 'role="status">draft<');
    const at = [...normalized].findIndex((ch, i) => ch !== domBefore[i]);
    assert.equal(normalized, domBefore, `the page DOM is untouched apart from the page's own click handler (first difference at ${at}: ${JSON.stringify(normalized.slice(Math.max(0, at - 40), at + 40))} vs ${JSON.stringify(domBefore.slice(Math.max(0, at - 40), at + 40))})`);
    ok('LWC-04 real scroll and Tab verify by their own signals; the page DOM was never mutated by Solomon');

    // LWC-05 browser provider label-first fallback
    const { initDb } = await import('../../server/src/storage/db.ts');
    const { createTenant } = await import('../../server/src/storage/tenants.ts');
    initDb();
    try { createTenant('primary', 'Primary'); } catch { /* exists */ }
    const { setMacSettings } = await import('../../server/src/runtime/control-surface/providers/mac/settings-store.ts');
    setMacSettings('primary', { browserEnabled: true }, 'owner-1');
    const provider = new BrowserToolProvider({ executablePath: exe, headless: true, profileDir: join(scratch, 'profile') });
    const ctx = { tenantId: 'primary', userId: 'owner-1', runId: 'r', approvalId: 'apr_test', principal: {} as never, audit: () => undefined };
    try {
      const open = await provider.execute({ toolId: 'browser.open_url', args: { url: `${origin}/` } }, ctx);
      assert.equal(open.status, 'OK', open.text);
      const f = await provider.execute({ toolId: 'browser.fill', args: { name: 'Company name', value: 'Ronin Inc' } }, ctx);
      assert.equal(f.status, 'OK', f.text); assert.equal(f.verified, true, f.text);
      assert.equal(f.evidence?.targetLabel, 'Company name *');
      const ph = await provider.execute({ toolId: 'browser.fill', args: { name: 'Phone', value: '555' } }, ctx);
      assert.equal(ph.status, 'NEEDS_DISAMBIGUATION', ph.text);
      assert.ok((ph.candidates ?? []).length === 2 && (ph.candidates ?? []).every((c: any) => /^e\d+$/.test(c.ref)), JSON.stringify(ph.candidates));
      const s = await provider.execute({ toolId: 'browser.snapshot', args: {} }, ctx);
      assert.match(s.text, /--- element refs ---/); assert.match(s.text, /\[e\d+\] textbox "Company name \*" = "Ronin Inc"/);
      assert.doesNotMatch(s.text, /4111111111111111/, 'a card value is never listed');
      const ref = /\[(e\d+)\] textbox "Phone"/.exec(s.text)![1]!;
      const byRef = await provider.execute({ toolId: 'browser.fill', args: { name: 'Phone', value: '555-0100', ref } }, ctx);
      assert.equal(byRef.status, 'OK', byRef.text); assert.equal(byRef.verified, true);
      const stale = await provider.execute({ toolId: 'browser.fill', args: { name: 'Contact email', value: 'x', ref } }, ctx);
      assert.equal(stale.status, 'REFUSED', 'a ref whose element carries another name is refused');
      // A card field reached by ref + its real name (no credential word in it): refused by its autocomplete=cc-number.
      const cardRef = /\[(e\d+)\] textbox "Card" \(protected\)/.exec(s.text)?.[1];
      assert.ok(cardRef, 'the card field is listed as protected, without its value');
      const card = await provider.execute({ toolId: 'browser.fill', args: { name: 'Card', value: '4000056655665556', ref: cardRef } }, ctx);
      assert.equal(card.status, 'REFUSED', card.text); assert.match(card.text, /PROHIBITED/);
      const inert = await provider.execute({ toolId: 'browser.click', args: { role: 'button', name: 'Do nothing' } }, ctx);
      const inert2 = await provider.execute({ toolId: 'browser.click', args: { role: 'button', name: 'Do nothing' } }, ctx);
      assert.equal(inert2.verified, false, inert2.text); assert.match(inert2.text, /did not take effect/);
      void inert;
    } finally { await provider.shutdown(); }
    ok('LWC-05 browser provider: "Company name" fills the "Company name *" field via the label-first pass, two "Phone" fields ask with refs, a ref fills, a stale ref is refused, an inert click "did not take effect"');
  } finally {
    await browser.close();
    await new Promise<void>((r) => server.close(() => r()));
  }
  console.log(`\nLIVE-WEB-CONTROL-CDP: ${passed}/${TOTAL} PASS`);
  process.exitCode = passed === TOTAL ? 0 : 1;
}

main().catch((error) => { console.error(error); process.exit(1); });
