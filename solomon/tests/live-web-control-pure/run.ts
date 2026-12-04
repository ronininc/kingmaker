#!/usr/bin/env tsx
// LIVE-WEB CONTROL — the pure halves, hermetic (no Electron, no browser, no network):
//   LWP-01..03 desktop/live-web-control.mjs: accessibility tree → interactables with label-derived names,
//              sensitive fields flagged and their values never read; unique / ambiguous / missing / ref-mismatch.
//   LWP-04     the target guard: nothing open, key page, the Solomon shell window, hidden, off-allowlist.
//   LWP-05..10 the controller over a FAKE webContents + debugger: it attaches ONLY to the active live view's
//              debugger (never the shell's), detaches after, refuses password/card/OTP fills with zero Input
//              events, asks on ambiguity, hit-tests a click, reads a fill back, never touches a key page.
//   LWP-11     the shell transport: loopback-only backend, and a stream without the backend's HMAC proof is
//              never acted on.
//   LWP-12..14 server pure modules: per-action verification signals, the label-first resolver for the browser
//              provider, the proof parity between desktop and backend.
//   LWP-15     browser-device-actuator commit: landed only on a navigation or a NEW receipt; otherwise "did not
//              take effect".
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

let D: any; let POLICY: any; let V: any; let IX: any; let BRIDGE: any;

process.exitCode = 1; // only a completed run passes (the bridge's timers are unref'd: keep the loop alive below)
const keepAlive = setInterval(() => undefined, 1_000);
let passed = 0;
const TOTAL = 15;
const ok = (label: string) => { passed += 1; console.log(`PASS ${label}`); };

// ── AX fixtures ─────────────────────────────────────────────────────────────────────────────────────
type Ax = Record<string, unknown>;
const ax = (id: number, role: string, name: string, extra: { value?: string; focused?: boolean; disabled?: boolean; checked?: string; editable?: string; from?: string; ignored?: boolean } = {}): Ax => ({
  nodeId: String(id), ignored: extra.ignored === true, backendDOMNodeId: id,
  role: { type: 'role', value: role },
  name: { type: 'computedString', value: name, sources: extra.from ? [{ type: extra.from === 'label' ? 'relatedElement' : 'attribute', nativeSource: extra.from === 'label' ? 'labelfor' : undefined, attribute: extra.from === 'label' ? undefined : extra.from, value: { type: 'computedString', value: name } }] : [] },
  ...(extra.value !== undefined ? { value: { type: 'string', value: extra.value } } : {}),
  properties: [
    ...(extra.focused ? [{ name: 'focused', value: { type: 'booleanOrUndefined', value: true } }] : []),
    ...(extra.disabled ? [{ name: 'disabled', value: { type: 'boolean', value: true } }] : []),
    ...(extra.checked ? [{ name: 'checked', value: { type: 'tristate', value: extra.checked } }] : []),
    ...(extra.editable ? [{ name: 'editable', value: { type: 'token', value: extra.editable } }, { name: 'focusable', value: { type: 'booleanOrUndefined', value: true } }] : []),
  ],
});
const dom = (nodeName: string, attrs: Record<string, string> = {}) => ({ nodeName, attributes: Object.entries(attrs).flat() });

function crmPage() {
  const nodes: Ax[] = [
    { nodeId: '1', ignored: false, backendDOMNodeId: 1, role: { value: 'RootWebArea' }, name: { value: 'Ronin CRM' }, properties: [] },
    ax(2, 'heading', 'Leads'),
    ax(3, 'StaticText', 'Pipeline overview'),
    ax(10, 'textbox', 'Company name', { value: 'Acme', from: 'label' }),
    ax(11, 'textbox', '', { value: '' }),                                        // placeholder-only field, AX name empty
    ax(12, 'textbox', 'Password', { value: '••••' }),
    ax(13, 'textbox', 'Card', { value: '4111 1111 1111 1111' }),
    ax(14, 'textbox', 'Login code', { value: '123456' }),
    ax(15, 'textbox', 'Phone', { value: '555' }),
    ax(16, 'textbox', 'Phone', { value: '' }),
    ax(20, 'button', 'Save'),
    ax(21, 'button', 'Save and close'),
    ax(22, 'link', 'Next page'),
    ax(23, 'checkbox', 'Hot lead', { checked: 'false' }),
    ax(24, 'generic', 'Notes', { editable: 'richtext' }),
    ax(25, 'textbox', 'Hidden', { value: 'x' }),
  ];
  const doms = new Map<number, ReturnType<typeof dom>>([
    [10, dom('INPUT', { type: 'text', name: 'company' })],
    [11, dom('INPUT', { type: 'search', placeholder: 'Search leads' })],
    [12, dom('INPUT', { type: 'password', name: 'pw' })],
    [13, dom('INPUT', { autocomplete: 'cc-number', name: 'cc' })],
    [14, dom('INPUT', { autocomplete: 'one-time-code', name: 'otp' })],
    [15, dom('INPUT', { type: 'tel' })], [16, dom('INPUT', { type: 'tel' })],
    [20, dom('BUTTON')], [21, dom('BUTTON')], [22, dom('A', { href: '/next' })], [23, dom('INPUT', { type: 'checkbox' })], [24, dom('DIV', { contenteditable: 'true' })],
    [25, dom('INPUT', { type: 'hidden' })],
  ]);
  return { nodes, doms };
}

// ── fake webContents + debugger ───────────────────────────────────────────────────────────────────
interface FakeState { nodes: Ax[]; doms: Map<number, ReturnType<typeof dom>>; scrollY: number; url: string; title: string; occluded?: boolean; onClick?: (s: FakeState) => void; onInsert?: (s: FakeState, text: string, focused: number | null) => void }
function fakeContents(id: number, state: FakeState) {
  const calls: Array<[string, unknown]> = [];
  let focused: number | null = null;
  const dbg = {
    attached: false,
    isAttached() { return this.attached; },
    attach(v: string) { calls.push(['attach', v]); this.attached = true; },
    detach() { calls.push(['detach', null]); this.attached = false; },
    async sendCommand(method: string, params: any = {}) {
      if (!this.attached) throw new Error('not attached');
      calls.push([method, params]);
      switch (method) {
        case 'Accessibility.getFullAXTree': return { nodes: JSON.parse(JSON.stringify(state.nodes)) };
        case 'DOM.describeNode': return { node: state.doms.get(params.backendNodeId) ?? {} };
        case 'Page.getLayoutMetrics': return { cssVisualViewport: { pageY: state.scrollY, clientWidth: 800, clientHeight: 600 } };
        case 'DOM.resolveNode': return { object: { objectId: `obj-${params.backendNodeId}` } };
        case 'DOM.getContentQuads': return { quads: [[10, 10, 50, 10, 50, 30, 10, 30]] };
        case 'Runtime.callFunctionOn': return { result: { value: String(params.functionDeclaration).includes('elementFromPoint') ? !state.occluded : 'select' } };
        case 'DOM.focus': focused = params.backendNodeId; return {};
        case 'Input.insertText': state.onInsert?.(state, params.text, focused); return {};
        case 'Input.dispatchMouseEvent': if (params.type === 'mouseReleased') state.onClick?.(state); if (params.type === 'mouseWheel') state.scrollY += params.deltaY; return {};
        default: return {};
      }
    },
  };
  return { id, debugger: dbg, getURL: () => state.url, getTitle: () => state.title, isDestroyed: () => false, calls };
}
const inputCalls = (c: { calls: Array<[string, unknown]> }) => c.calls.filter(([m]) => m.startsWith('Input.'));

async function main(): Promise<void> {
  D = await import('../../desktop/live-web-control.mjs');
  POLICY = await import('../../desktop/live-web-workspace-policy.mjs');
  V = await import('../../server/src/runtime/control-surface/providers/action-verification.ts');
  IX = await import('../../server/src/runtime/control-surface/providers/interactables.ts');
  BRIDGE = await import('../../server/src/runtime/live-web-control-bridge.ts');
  const CRM = POLICY.liveWebService('ronin-crm');
  const KEY = POLICY.keyHandoffLiveWebService('key-ronin-crm');

  // LWP-01 naming + sensitivity
  {
    const { nodes, doms } = crmPage();
    const s = D.summarizeAxTree(nodes, doms);
    const by = (ref: string) => s.items.find((it: any) => it.ref === ref);
    assert.equal(by('n10').name, 'Company name'); assert.equal(by('n10').nameFrom, 'label'); assert.equal(by('n10').value, 'Acme');
    assert.equal(by('n11').name, 'Search leads'); assert.equal(by('n11').nameFrom, 'placeholder', 'an empty AX name falls back to the placeholder, never the value');
    for (const ref of ['n12', 'n13', 'n14']) { assert.equal(by(ref).sensitive, true, ref); assert.equal(by(ref).value, null, `${ref}: a sensitive value is never read`); }
    assert.equal(JSON.stringify(s).includes('4111'), false, 'the card number never leaves the summary');
    assert.equal(JSON.stringify(s).includes('123456'), false, 'the one-time code never leaves the summary');
    assert.equal(by('n24').role, 'textbox', 'a contenteditable is a textbox');
    assert.equal(by('n25'), undefined, 'type=hidden inputs are not interactables');
    assert.equal(by('n23').state, 'checked:false');
    assert.ok(s.headings.includes('Leads'));
    assert.equal(s.items.every((it: any) => /^n\d+$/.test(it.ref)), true, 'refs are CDP backendNodeIds');
    ok('LWP-01 accessibility tree → interactables: label-derived names (placeholder fallback), refs = backendNodeId, password/card/OTP values never read');
  }

  // LWP-02 sensitive-field rule
  {
    assert.equal(D.isSensitiveField({ inputType: 'password' }), true);
    assert.equal(D.isSensitiveField({ autocomplete: 'cc-exp' }), true);
    assert.equal(D.isSensitiveField({ autocomplete: 'one-time-code' }), true);
    assert.equal(D.isSensitiveField({ autocomplete: 'new-password' }), true);
    assert.equal(D.isSensitiveField({ name: 'Verification code' }), true);
    assert.equal(D.isSensitiveField({ name: 'Company name', inputType: 'text', autocomplete: 'organization' }), false);
    for (const f of [{ inputType: 'password' }, { autocomplete: 'cc-number' }, { autocomplete: 'one-time-code' }, { name: 'CVV' }, { name: 'Company' }]) {
      assert.equal(IX.isSensitiveField(f), D.isSensitiveField(f), `desktop and server agree on ${JSON.stringify(f)}`);
    }
    ok('LWP-02 password / cc-* / one-time-code / credential-named fields are sensitive (desktop and server rules agree)');
  }

  // LWP-03 resolution
  {
    const { nodes, doms } = crmPage();
    const items = D.summarizeAxTree(nodes, doms).items;
    const u = D.resolveTarget(items, { name: 'save' }, 'click');
    assert.equal(u.kind, 'unique'); assert.equal(u.item.ref, 'n20');
    const amb = D.resolveTarget(items, { name: 'Phone' }, 'fill');
    assert.equal(amb.kind, 'ambiguous'); assert.deepEqual(amb.candidates.map((c: any) => c.ref).sort(), ['n15', 'n16']);
    const miss = D.resolveTarget(items, { name: 'Sav' }, 'click');
    assert.equal(miss.kind, 'missing'); assert.ok(miss.nearest.some((c: any) => c.name === 'Save'));
    const mismatch = D.resolveTarget(items, { ref: 'n21', name: 'Save' }, 'click');
    assert.equal(mismatch.kind, 'mismatch', 'a ref whose element carries another name is never acted on');
    assert.equal(D.resolveTarget(items, { name: 'Save' }, 'fill').kind, 'missing', 'fill never resolves to a button');
    assert.equal(D.resolveTarget(items, { name: 'Company name:' }, 'fill').kind, 'unique', 'decorations ("Email:", "Email *") normalise away');
    ok('LWP-03 resolution: UNIQUE only — ambiguous asks, missing offers nearest, a ref with another name is a mismatch, fill only hits fields');
  }

  // LWP-04 the guard
  {
    const shell = { id: 1, getURL: () => 'file:///app/index.html', isDestroyed: () => false };
    const view = (url: string, id = 7) => ({ webContents: { id, getURL: () => url, isDestroyed: () => false } });
    const t = (active: any, visible = true) => D.liveWebControlTarget({ active, shellContents: shell, visible, urlAllowed: POLICY.liveWebUrlAllowed });
    assert.equal(t(null).reason, 'NOTHING_OPEN');
    assert.equal(t({ service: KEY, view: view('https://www.ronininc.org/admin/#connections') }).reason, 'KEY_PAGE_OFF_LIMITS');
    assert.equal(t({ service: CRM, view: { webContents: shell } }).reason, 'SHELL_WINDOW_REFUSED');
    assert.equal(t({ service: CRM, view: view('https://www.ronininc.org/admin/', 1) }).reason, 'SHELL_WINDOW_REFUSED', 'same webContents id as the shell');
    assert.equal(t({ service: CRM, view: view('https://www.ronininc.org/admin/') }, false).reason, 'NOT_VISIBLE');
    assert.equal(t({ service: CRM, view: view('https://evil.example.com/admin/') }).reason, 'OFF_ALLOWLIST');
    assert.equal(t({ service: CRM, view: view('http://www.ronininc.org/admin/') }).reason, 'OFF_ALLOWLIST', 'plain http is outside the service boundary');
    assert.equal(t({ service: CRM, view: view('https://www.ronininc.org/admin/') }).ok, true);
    ok('LWP-04 guard: nothing open / key page / the Solomon shell / hidden / off-allowlist are refused; only the visible allowlisted live view passes');
  }

  const shellContents = fakeContents(1, { nodes: [], doms: new Map(), scrollY: 0, url: 'file:///shell', title: 'Solomon' });
  const makeController = (active: () => any, visible = () => true, extra: Record<string, unknown> = {}) => D.createLiveWebController({
    getActive: active, getShellContents: () => shellContents, isVisible: visible, urlAllowed: POLICY.liveWebUrlAllowed, sleep: async () => undefined, settleMs: 0, ...extra,
  });

  // LWP-05 snapshot targets only the active view
  {
    const { nodes, doms } = crmPage();
    const view = fakeContents(7, { nodes, doms, scrollY: 0, url: 'https://www.ronininc.org/admin/', title: 'Ronin CRM' });
    const other = fakeContents(8, { nodes, doms, scrollY: 0, url: 'https://mail.google.com/mail/u/0/', title: 'Gmail' });
    const c = makeController(() => ({ service: CRM, view: { webContents: view } }));
    const r = await c.handle('snapshot', {});
    assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.service, 'ronin-crm'); assert.equal(r.host, 'www.ronininc.org');
    assert.ok(view.calls.some(([m]) => m === 'attach') && view.calls.some(([m]) => m === 'detach'), 'attached on demand and detached after');
    assert.equal(view.debugger.attached, false);
    assert.equal(shellContents.calls.length, 0, 'the shell window\'s debugger is never touched');
    assert.equal(other.calls.length, 0, 'a non-active (retained) view is never touched');
    assert.equal(JSON.stringify(r).includes('4111'), false);
    assert.equal(inputCalls(view).length, 0, 'a snapshot sends no input');
    ok('LWP-05 snapshot: CDP attaches to the ACTIVE live view only (never the shell, never a retained view), detaches after, sends no input');
  }

  // LWP-06 sensitive fill refused with zero input
  {
    const { nodes, doms } = crmPage();
    const view = fakeContents(7, { nodes, doms, scrollY: 0, url: 'https://www.ronininc.org/admin/', title: 'Ronin CRM' });
    const c = makeController(() => ({ service: CRM, view: { webContents: view } }));
    const byName = await c.handle('fill', { name: 'Password', text: 'hunter2' });
    assert.equal(byName.reason, 'SENSITIVE_FIELD'); assert.equal(view.calls.length, 0, 'refused by name before CDP is even attached');
    const byRef = await c.handle('fill', { ref: 'n13', text: '4111111111111111' });
    assert.equal(byRef.reason, 'SENSITIVE_FIELD', JSON.stringify(byRef));
    const byOtp = await c.handle('fill', { name: 'Login code', text: '999999' });
    assert.equal(byOtp.reason, 'SENSITIVE_FIELD');
    const click = await c.handle('click', { ref: 'n12' });
    assert.equal(click.reason, 'SENSITIVE_FIELD', 'clicking into a password field is refused too');
    assert.equal(inputCalls(view).length, 0, 'zero Input.* events reached the page');
    ok('LWP-06 password / card / one-time-code fields are refused (by name, by ref, by attributes) with ZERO input events');
  }

  // LWP-07 ambiguity asks, nothing clicked
  {
    const { nodes, doms } = crmPage();
    const view = fakeContents(7, { nodes, doms, scrollY: 0, url: 'https://www.ronininc.org/admin/', title: 'Ronin CRM' });
    const c = makeController(() => ({ service: CRM, view: { webContents: view } }));
    const r = await c.handle('fill', { name: 'Phone', text: '555-0100' });
    assert.equal(r.reason, 'AMBIGUOUS'); assert.equal(r.candidates.length, 2);
    const m = await c.handle('click', { ref: 'n21', name: 'Save' });
    assert.equal(m.reason, 'NAME_MISMATCH');
    assert.equal(inputCalls(view).length, 0);
    ok('LWP-07 two "Phone" fields → AMBIGUOUS with both refs, a stale ref → NAME_MISMATCH, nothing typed or clicked');
  }

  // LWP-08 click: hit-tested, mouse at the centre, before/after signals
  {
    const { nodes, doms } = crmPage();
    const state: FakeState = { nodes, doms, scrollY: 0, url: 'https://www.ronininc.org/admin/', title: 'Ronin CRM', onClick: (s) => { s.nodes.push(ax(30, 'StaticText', 'Saved!')); } };
    const view = fakeContents(7, state);
    const c = makeController(() => ({ service: CRM, view: { webContents: view } }));
    const r = await c.handle('click', { name: 'Save', role: 'button' });
    assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.target.ref, 'n20');
    const presses = view.calls.filter(([m, p]: any) => m === 'Input.dispatchMouseEvent' && p.type === 'mousePressed');
    assert.equal(presses.length, 1); assert.deepEqual([(presses[0]![1] as any).x, (presses[0]![1] as any).y], [30, 20]);
    assert.notEqual(r.before.textHash, r.after.textHash, 'the page text changed');
    assert.equal(V.actionVerification('click', r.before, r.after).verified, true);
    state.occluded = true;
    const blocked = await c.handle('click', { name: 'Save', role: 'button' });
    assert.equal(blocked.reason, 'OCCLUDED');
    assert.equal(view.calls.filter(([m, p]: any) => m === 'Input.dispatchMouseEvent' && p.type === 'mousePressed').length, 1, 'a covered control is not clicked');
    ok('LWP-08 click: unique target, hit-tested (a covered control is refused), one mouse click at its centre, before/after signals verify it');
  }

  // LWP-09 fill: focus + select + insertText, read back
  {
    const { nodes, doms } = crmPage();
    const state: FakeState = { nodes, doms, scrollY: 0, url: 'https://www.ronininc.org/admin/', title: 'Ronin CRM',
      onInsert: (s, text, focused) => { const n: any = s.nodes.find((x: any) => x.backendDOMNodeId === focused); if (n) n.value = { type: 'string', value: text }; } };
    const view = fakeContents(7, state);
    const c = makeController(() => ({ service: CRM, view: { webContents: view } }));
    const r = await c.handle('fill', { name: 'Company name', text: 'Ronin Inc' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(view.calls.some(([m, p]: any) => m === 'DOM.focus' && p.backendNodeId === 10));
    assert.ok(view.calls.some(([m, p]: any) => m === 'Input.insertText' && p.text === 'Ronin Inc'));
    assert.equal(r.after.target.value, 'Ronin Inc');
    assert.equal(V.actionVerification('fill', r.before, r.after, { expectedValue: 'Ronin Inc' }).verified, true);
    assert.equal(V.actionVerification('fill', r.before, r.after, { expectedValue: 'Something else' }).verified, false);
    const noop = fakeContents(9, { ...crmPage(), scrollY: 0, url: 'https://www.ronininc.org/admin/', title: 'Ronin CRM' });
    const c2 = makeController(() => ({ service: CRM, view: { webContents: noop } }));
    const r2 = await c2.handle('fill', { name: 'Company name', text: 'Ronin Inc' });
    assert.equal(V.actionVerification('fill', r2.before, r2.after, { expectedValue: 'Ronin Inc' }).verified, false, 'a page that swallowed the input is "did not take effect"');
    const scroll = await c.handle('scroll', { direction: 'down' });
    assert.equal(V.actionVerification('scroll', scroll.before, scroll.after).verified, true);
    ok('LWP-09 fill: focus + select + Input.insertText, verified only when the field reads back the text; scroll verified by the offset');
  }

  // LWP-10 key page / shell / hidden / service mismatch never attach
  {
    const { nodes, doms } = crmPage();
    const keyView = fakeContents(7, { nodes, doms, scrollY: 0, url: 'https://www.ronininc.org/admin/#connections', title: 'Key' });
    const ck = makeController(() => ({ service: KEY, view: { webContents: keyView } }));
    assert.equal((await ck.handle('snapshot', {})).reason, 'KEY_PAGE_OFF_LIMITS');
    assert.equal((await ck.handle('click', { name: 'Issue Solomon token' })).reason, 'KEY_PAGE_OFF_LIMITS');
    assert.equal(keyView.calls.length, 0, 'a key page is never attached to');
    const st = ck.status();
    assert.equal(st.keyPage, true); assert.equal(st.host, null, 'status does not even reveal the key page host');
    const cs = makeController(() => ({ service: CRM, view: { webContents: shellContents } }));
    assert.equal((await cs.handle('snapshot', {})).reason, 'SHELL_WINDOW_REFUSED');
    assert.equal(shellContents.calls.length, 0, 'the shell window is never attached to');
    const view = fakeContents(7, { nodes, doms, scrollY: 0, url: 'https://www.ronininc.org/admin/', title: 'Ronin CRM' });
    const hidden = makeController(() => ({ service: CRM, view: { webContents: view } }), () => false);
    assert.equal((await hidden.handle('snapshot', {})).reason, 'NOT_VISIBLE');
    const shown = makeController(() => ({ service: CRM, view: { webContents: view } }));
    const mismatch = await shown.handle('click', { name: 'Save', service: 'gmail' });
    assert.equal(mismatch.reason, 'SERVICE_NOT_ACTIVE');
    assert.equal(view.calls.length, 0);
    const none = makeController(() => null);
    assert.equal((await none.handle('snapshot', {})).reason, 'NOTHING_OPEN');
    assert.equal((await none.handle('bogus', {})).reason, 'UNSUPPORTED_OP');
    ok('LWP-10 a key page, the shell window, a hidden view, the wrong service and nothing-open are refused before any CDP attach');
  }

  // LWP-11 the shell transport authenticates its backend
  {
    const token = 'ab'.repeat(32);
    const handled: unknown[] = [];
    const controller = { handle: async (op: string, args: unknown) => { handled.push([op, args]); return { ok: true, op }; } };
    const remote = D.createLiveWebControlShell({ backendUrl: 'http://192.168.1.10:3001', token, controller, fetchImpl: async () => { throw new Error('must not fetch'); } });
    assert.equal(remote.start(), false, 'a non-loopback backend is refused');
    assert.equal(D.isLoopbackBackendUrl('http://127.0.0.1:41111'), true);
    assert.equal(D.isLoopbackBackendUrl('https://127.0.0.1.evil.com'), false);
    const stream = (proof: string, body: string) => async () => ({
      ok: true, status: 200, headers: { get: (h: string) => (h === D.SHELL_PROOF_HEADER ? proof : null) },
      body: (async function* () { yield new TextEncoder().encode(body); })(),
    });
    const req = `event: request\ndata: ${JSON.stringify({ requestId: 'lwc_' + 'a'.repeat(24), op: 'click', args: { name: 'Save' } })}\n\n`;
    const bad = D.createLiveWebControlShell({ backendUrl: 'http://127.0.0.1:41111', token, controller, makeChallenge: () => 'c'.repeat(32), fetchImpl: stream('deadbeef', req) });
    await assert.rejects(() => bad.listenOnce(), /LIVE_WEB_PROOF_INVALID/);
    assert.equal(handled.length, 0, 'a stream that cannot prove it is our backend is never acted on');
    const posts: any[] = [];
    const goodProof = createHmac('sha256', token).update(`live-web-control:${'c'.repeat(32)}`).digest('hex');
    const fetchGood = async (url: string, init: any = {}) => {
      if (String(url).endsWith(D.RESULT_PATH)) { posts.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; }
      return stream(goodProof, req)();
    };
    const good = D.createLiveWebControlShell({ backendUrl: 'http://127.0.0.1:41111', token, controller, makeChallenge: () => 'c'.repeat(32), fetchImpl: fetchGood });
    await good.listenOnce();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(handled.length, 1); assert.equal(posts.length, 1);
    assert.equal(posts[0].headers[D.SHELL_TOKEN_HEADER], token); assert.equal(posts[0].body.requestId, 'lwc_' + 'a'.repeat(24));
    assert.equal(BRIDGE.liveWebShellProof(token, 'c'.repeat(32)), D.liveWebShellProof(token, 'c'.repeat(32)), 'backend and desktop compute the same proof');
    ok('LWP-11 transport: loopback-only backend; a stream without HMAC(token, challenge) is never acted on; results post back with the token');
  }

  // LWP-12 verification signal table
  {
    const base = { url: 'https://x/a', title: 'A', focused: null, textHash: 't1', interactableCount: 5, scrollY: 0, target: { present: true, value: '', state: null } };
    const chk = (action: any, after: any, opts: any = {}) => V.actionVerification(action, base, { ...base, ...after }, opts).verified;
    assert.equal(chk('click', {}), false, 'a click that changed nothing did not take effect');
    assert.equal(chk('click', { target: { present: true, value: '', state: null } }), false, 'target still visible alone is not a change');
    assert.equal(chk('click', { textHash: 't2' }), true);
    assert.equal(chk('click', { url: 'https://x/b' }), true);
    assert.equal(chk('click', { target: { present: false } }), true, 'the control went away (a dialog closed)');
    assert.equal(chk('click', { target: { present: true, value: '', state: 'checked:true' } }), true);
    assert.equal(chk('click', { textHash: 't2' }, { requireExpect: true }), false, 'an expect that never appeared is not done');
    assert.equal(V.actionVerification('click', { ...base, expectSeen: false }, { ...base, textHash: 't2', expectSeen: true }, { requireExpect: true }).verified, true);
    assert.equal(chk('press', { focused: 'n3:textbox:Next' }), true);
    assert.equal(chk('press', {}), false);
    assert.equal(chk('scroll', { scrollY: 480 }), true);
    assert.equal(chk('scroll', { title: 'B' }), false, 'a title flicker is not a scroll');
    assert.equal(chk('navigate', { title: 'B' }), true);
    assert.equal(chk('navigate', { textHash: 't2' }), false);
    assert.equal(chk('fill', { textHash: 't2', target: { present: true, value: 'hi' } }, { expectedValue: 'hi' }), true);
    assert.equal(chk('fill', { textHash: 't2', target: { present: true, value: 'h' } }, { expectedValue: 'hi' }), false, 'a changed page is not a filled field');
    assert.equal(V.actionVerification('commit', { url: 'u', expectCount: 1 }, { url: 'u', expectCount: 1, title: 'other' }).verified, false);
    assert.equal(V.actionVerification('commit', { url: 'u', expectCount: 1 }, { url: 'u', expectCount: 2 }).verified, true);
    const d1 = V.verificationDigest('fill', { ...base, textHash: 't1', target: { present: true, value: 'h' } }, { expectedValue: 'hi' });
    const d2 = V.verificationDigest('fill', { ...base, textHash: 't9', target: { present: true, value: 'hx' } }, { expectedValue: 'hi' });
    assert.equal(d1, d2, 'an unrelated change cannot be upgraded into "it landed" by a hash difference');
    ok('LWP-12 verification: done only when a type-appropriate signal changed (click/press/scroll/navigate/fill/commit), never on "still visible" alone');
  }

  // LWP-13 server label-first resolver (browser provider)
  {
    const it = (ref: string, role: string, name: string, extra: Record<string, unknown> = {}) => ({ ref, role, name, tag: 'input', inputType: null, autocomplete: null, sensitive: false, value: null, disabled: false, state: null, ...extra });
    const items = [it('e1', 'textbox', 'Email *'), it('e2', 'textbox', 'Phone'), it('e3', 'textbox', 'Phone'), it('e4', 'button', 'Send'), it('e5', 'button', 'Send later'), it('e6', 'textbox', 'Secret', { inputType: 'password', sensitive: true })];
    assert.equal(IX.normalizeName('  Email *'), 'email'); assert.equal(IX.normalizeName('Email:'), 'email');
    const u = IX.resolveInteractable(items, { role: 'textbox', name: 'email' }, 'fill');
    assert.equal(u.kind, 'unique'); assert.equal((u as any).item.ref, 'e1');
    assert.equal(IX.resolveInteractable(items, { name: 'Phone' }, 'fill').kind, 'ambiguous');
    const m = IX.resolveInteractable(items, { role: 'button', name: 'Sen' }, 'click');
    assert.equal(m.kind, 'missing'); assert.deepEqual((m as any).nearest.map((x: any) => x.name).sort(), ['Send', 'Send later']);
    assert.equal(IX.resolveInteractable(items, { ref: 'e5', name: 'Send' }, 'click').kind, 'mismatch');
    assert.equal(IX.resolveInteractable(items, { ref: 'e4', name: 'Send' }, 'click').kind, 'unique');
    const pass = IX.coercePass({ items: [{ ref: 'e1', role: 'textbox', name: 'Card number', value: '4111111111111111', autocomplete: 'cc-number' }, { ref: 'bad', role: 'x', name: 'y' }], focusedRef: 'e1' });
    assert.equal(pass.items.length, 1); assert.equal(pass.items[0]!.sensitive, true); assert.equal(pass.items[0]!.value, null, 'a sensitive value from the page is dropped');
    assert.ok(IX.interactablesExpression().includes('abName') && !/dataset\.|setAttribute|\.innerHTML\s*=/.test(IX.interactablesExpression()), 'the in-page pass never stamps the DOM');
    ok('LWP-13 browser-provider label-first resolver: "Email *" = "email", ambiguity asks, partial offers nearest, refs re-checked by name, page values of sensitive fields dropped');
  }

  // LWP-14 bridge correlator
  {
    const b = new BRIDGE.LiveWebControlBridge();
    assert.equal((await b.request('status', {})).reason, 'DESKTOP_NOT_CONNECTED');
    const sent: any[] = [];
    const unsub = b.subscribe((r: any) => sent.push(r));
    const p = b.request('snapshot', {}, { timeoutMs: 1_000 });
    assert.equal(sent.length, 1); assert.match(sent[0].requestId, /^lwc_[0-9a-f]{24}$/);
    assert.equal(b.resolve('lwc_' + '0'.repeat(24), { ok: true }), false, 'an unknown id is not accepted');
    assert.equal(b.resolve(sent[0].requestId, { ok: true, items: [] }), true);
    assert.equal((await p).ok, true);
    assert.equal(b.resolve(sent[0].requestId, { ok: true }), false, 'a result is accepted once');
    const slow = b.request('click', { name: 'x' }, { timeoutMs: 200 });
    assert.equal((await slow).reason, 'DESKTOP_TIMEOUT');
    const dangling = b.request('click', { name: 'x' }, { timeoutMs: 5_000 });
    unsub();
    assert.equal((await dangling).reason, 'DESKTOP_DISCONNECTED');
    assert.equal(BRIDGE.isLoopbackPeer('::ffff:127.0.0.1'), true); assert.equal(BRIDGE.isLoopbackPeer('10.0.0.2'), false);
    ok('LWP-14 bridge: not connected / once-only result / timeout / disconnect are all honest failures');
  }

  // LWP-15 BDA commit verification
  {
    process.env.SOLOMON_DATA_DIR ||= (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'lwp-bda-'));
    const { BrowserDeviceActuator } = await import('../../server/src/runtime/browser-device-actuator.ts');
    const page = (script: { urlAfter?: string; countAfter?: number; titleAfter?: string }) => {
      let clicked = false; let url = 'https://app.example/thread';
      return {
        url: () => url, title: async () => (clicked && script.titleAfter ? script.titleAfter : 'Thread'),
        getByText: () => ({ count: async () => (clicked ? script.countAfter ?? 1 : 1) }),
        locator: () => ({ count: async () => 1 }),
        click: async () => { clicked = true; if (script.urlAfter) url = script.urlAfter; },
        waitForTimeout: async () => undefined,
      };
    };
    const run = async (script: Parameters<typeof page>[0]) => {
      const a: any = new BrowserDeviceActuator({ timeoutMs: 2_000 });
      a.page = page(script);
      return a.commit({ kind: 'send', describe: 'send', target: '#send', verifyText: 'sent:hello' });
    };
    const none = await run({});
    assert.equal(none.landed, false); assert.match(none.detail, /did not take effect/);
    const titleOnly = await run({ titleAfter: 'Sent!' });
    assert.equal(titleOnly.landed, false, 'a title change alone is not a landed send');
    const receipt = await run({ countAfter: 2 });
    assert.equal(receipt.landed, true); assert.match(receipt.detail, /NEW "sent:hello"/);
    const nav = await run({ urlAfter: 'https://app.example/sent' });
    assert.equal(nav.landed, true); assert.match(nav.detail, /navigated/);
    ok('LWP-15 device-actuator commit: landed only on a navigation or a NEW receipt over the baseline; otherwise "did not take effect"');
  }

  console.log(`\nLIVE-WEB-CONTROL-PURE: ${passed}/${TOTAL} PASS`);
  clearInterval(keepAlive);
  if (passed !== TOTAL) process.exit(1);
  process.exitCode = 0;
}

main().catch((error) => { console.error(error); process.exit(1); });
