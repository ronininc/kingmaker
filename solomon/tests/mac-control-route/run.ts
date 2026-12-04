import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the cockpit-facing Mac-control ROUTE (POST /api/device/mac-control) is TWO-PHASE and bound to
// the one confirmation authority (the broker):
//   A (FAILING-FIRST) a first-call `confirmed:true` is refused 400 confirm_via_proposal and clicks nothing
//     (on the base code it clicked "Pay Now" straight away);
//   B a natural-language intent runs only the benign steps and PROPOSES mac.click with pinned evidence;
//   C a broker confirmation (operator_typed) commits EXACTLY once and verifies;
//   D a UI mutation (or the app relaunched under a new pid) between proposal and confirmation is refused
//     as drift, nothing clicked;
//   M the owner moving to another app between proposal and confirmation is NOT drift: the same process is
//     brought back and clicked exactly once; a quit app is never brought forward or clicked;
//   G a structured {app,target,verifyText} click verifies and records exactly one recipe;
//   H a click whose verify text never appears is reported not-landed and records no recipe;
//   I id-less "Send" beside "Send Later": never proposed/committed by the shared label (it would press
//     "Send Later"); with a unique id it presses "Send" exactly once (SENT_NOW);
//   J a DUPLICATE AXIdentifier shared by "Send" and "Send Later" never addresses the click: 409 / REFUSED
//     target_not_addressable with 0 clicks; a duplicate id beside a unique label presses by that label;
//   K a label another control carries as its AXIdentifier (a role-filtered-out "Delete All" with id "send")
//     never addresses a confirmed "Send": REFUSED target_not_addressable with 0 clicks;
//   L the click is bound to the frontmost app it was shown in: a requested app that is not frontmost is
//     409 target_not_frontmost, a proposal whose app disagrees with its pin is refused; 0 cross-app clicks;
//   E ledger rows exist for every step and the tenant hash chain verifies;
//   F no broker -> 503; lane disabled -> 409; unrecognised -> 400; both mac routes fail closed in
//     defensive containment when the deny store is down.
// Runs against the stateful fake ghost-os app over real stdio and a FAKE authority spine registered
// through the real cs-v2 registry (WP1 is built in parallel). The ROOT gate is applied at index.ts
// mount time; here a stub session is mounted in front of the router.
async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(here, '../..');
  const fake = join(root, 'tests/control-surface-mac/fake-ghost-app.mjs');
  assert.ok(existsSync(fake), 'stateful fake ghost-os app fixture present');
  const runtime = mkdtempSync(join(tmpdir(), 'mac-control-'));
  const logPath = join(runtime, 'calls.log'); writeFileSync(logPath, '');
  const statePath = join(runtime, 'ghost-state.json');
  const baseState = {
    front: { name: 'Notes', pid: 777, window: 'Notes' },
    pids: { Notes: 777, Safari: 888 },
    elements: [
      { id: 'btn-new', role: 'AXButton', title: 'New Note', onPress: { status: 'SENT_OK' } },
      { id: 'btn-pay', role: 'AXButton', title: 'Pay Now' },
      { id: 'status', role: 'AXStaticText', title: 'idle' },
    ],
  };
  writeFileSync(statePath, JSON.stringify(baseState));
  process.env.FAKE_GHOST_STATE = statePath;
  process.env.SOLOMON_GHOST_FAKE_LOG = logPath;
  process.env.SOLOMON_GHOST_MCP_CMD = JSON.stringify([process.execPath, fake]);
  process.env.SOLOMON_DEVICE_MAC_CONTROL_ENABLED = 'true';
  process.env.SOLOMON_RUNTIME_ROOT = runtime;
  process.env.SOLOMON_DATA_DIR = join(runtime, 'data');
  process.env.SOLOMON_SECURE_ROOT = join(runtime, 'secure');

  // ── F0 defensive containment: both mac routes are FAIL-CLOSED while the deny store is unavailable ──
  const containment = await import(join(root, 'server/src/runtime/defensive-containment.ts'));
  for (const path of ['/api/device/mac-control', '/api/control-mac/settings']) {
    let status = 0; let nextCalled = false;
    containment.defensiveContainmentMiddleware(
      { path, header: () => undefined, socket: { remoteAddress: '127.0.0.1' } } as any,
      { setHeader: () => undefined, status: (s: number) => { status = s; return { json: () => undefined }; } } as any,
      () => { nextCalled = true; },
    );
    assert.equal(status, 503, `${path} must fail closed while the containment store is down (got status ${status}, next=${nextCalled})`);
    assert.equal(nextCalled, false);
  }
  console.log('PASS /api/device/mac-control and /api/control-mac are fail-closed containment prefixes');

  const { initDb } = await import(join(root, 'server/src/storage/db.ts'));
  const { createTenant } = await import(join(root, 'server/src/storage/tenants.ts'));
  initDb();
  try { createTenant('primary', 'Primary'); } catch { /* exists */ }
  const contracts = await import(join(root, 'server/src/runtime/control-surface/contracts.ts'));
  const fakes = await import(join(root, 'tests/control-surface-mac/fake-authority.ts'));
  contracts.resetControlSurfaceForTests();
  const { broker } = fakes.registerFakeAuthority();

  const { default: express } = await import(join(root, 'server/node_modules/express/index.js')) as any;
  const { macControlRouter } = await import(join(root, 'server/src/routes/mac-control.ts'));
  const app = express(); app.use(express.json());
  app.use('/api/device/mac-control', (_req: any, res: any, next: any) => {
    res.locals.authSession = { sessionId: 's', sessionToken: 't', expiresAt: '', account: { id: 'owner-1', role: 'ROOT', defaultTenantId: 'primary', accountStatus: 'ACTIVE' } };
    next();
  }, macControlRouter);
  const server = await new Promise<any>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/device/mac-control';
  const post = async (body: any, principalKind = 'operator') => {
    const r = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-principal': principalKind }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() as any };
  };
  const calls = () => (existsSync(logPath) ? readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []) as Array<{ tool: string; args: any }>;
  const clicks = () => calls().filter((c) => c.tool === 'ghost_click').length;
  const setState = (mut: (s: any) => void) => { const s = JSON.parse(readFileSync(statePath, 'utf8')); mut(s); writeFileSync(statePath, JSON.stringify(s)); };

  try {
    // ── A. FAILING-FIRST: a first-call confirmed:true never commits ──
    const a = await post({ text: 'open Safari and click "Pay Now"', confirmed: true, confirmStepIndex: 2 });
    assert.equal(a.status, 400, `a first-call confirmed:true must be refused (got ${a.status} ${JSON.stringify(a.body).slice(0, 200)})`);
    assert.equal(a.body.error, 'confirm_via_proposal');
    assert.equal(clicks(), 0, 'nothing was clicked by a client-asserted confirmation');
    console.log('PASS a first-call confirmed:true is refused 400 confirm_via_proposal and clicks nothing');

    // ── B. propose: benign steps run, the click is PROPOSED to the broker with evidence ──
    const b = await post({ text: 'open Notes and click "New Note"' });
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.equal(b.body.phase, 'AWAITING_CONFIRM');
    assert.ok(typeof b.body.proposalId === 'string' && b.body.proposalId, 'a server-side proposal id is returned');
    assert.match(String(b.body.spoken), /New Note/);
    assert.equal(clicks(), 0, 'nothing clicked while proposing');
    const proposal = broker!.proposals.get(b.body.proposalId)!;
    assert.equal(proposal.origin, 'mac-control');
    assert.equal(proposal.plannerSource, 'legacy_lane');
    assert.equal(proposal.toolCall.toolId, 'mac.click');
    assert.deepEqual(
      { app: proposal.toolCall.args.app, label: proposal.toolCall.args.label, stepIndex: proposal.toolCall.args.stepIndex, expectApp: proposal.toolCall.args.expectApp, expectPid: proposal.toolCall.args.expectPid },
      { app: 'Notes', label: 'New Note', stepIndex: 2, expectApp: 'Notes', expectPid: 777 },
    );
    assert.equal(proposal.riskTier, 'YELLOW', 'mac.click floor is YELLOW');
    assert.equal(proposal.requester.kind, 'operator_typed');
    assert.ok(proposal.evidence?.screenshotUrl?.startsWith('/evidence-screenshots/'), `evidence url ${proposal.evidence?.screenshotUrl}`);
    const shotFile = join(runtime, 'data', 'evidence-screenshots', proposal.evidence!.screenshotUrl!.split('/').pop()!);
    assert.ok(existsSync(shotFile), 'the pinned screenshot is a real file under the evidence dir');
    assert.ok(proposal.evidence?.beforeHash && proposal.evidence.targetApp === 'Notes' && proposal.evidence.targetPid === 777 && proposal.evidence.targetLabel === 'New Note');
    console.log('PASS a natural-language intent runs benign steps and proposes mac.click with pinned evidence (0 clicks)');

    // ── C. broker confirm -> exactly one click, verified ──
    const confirmed = await broker!.confirmById({ tenantId: 'primary', proposalId: b.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.equal(confirmed.outcome, 'CONFIRMED');
    assert.equal(confirmed.continuation?.status, 'EXECUTED', confirmed.spoken);
    assert.equal(clicks(), 1, 'exactly one click after the confirmation');
    const click = calls().find((c) => c.tool === 'ghost_click')!;
    assert.equal(click.args.query, 'btn-new', 'the click addresses the re-found element by its unique id');
    const again = await broker!.confirmById({ tenantId: 'primary', proposalId: b.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.notEqual(again.outcome, 'CONFIRMED', 'a proposal commits at most once');
    assert.equal(clicks(), 1, 'still exactly one click');
    console.log('PASS a broker confirmation commits exactly once');

    // ── D. drift between proposal and confirmation -> refusal, nothing clicked: Notes relaunched under a new
    //      pid (a different process than the one the owner was shown), or a relabelled target. (The owner
    //      merely moving to another app is NOT drift: section M.) ──
    setState((s) => { s.elements.find((e: any) => e.id === 'status').title = 'idle'; });
    const d1 = await post({ app: 'Notes', target: 'New Note' });
    assert.equal(d1.body.phase, 'AWAITING_CONFIRM', JSON.stringify(d1.body));
    setState((s) => { s.front = { name: 'Notes', pid: 999, window: 'Notes' }; s.pids.Notes = 999; });
    const d2 = await broker!.confirmById({ tenantId: 'primary', proposalId: d1.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.equal(d2.continuation?.status, 'FAILED');
    assert.match(d2.continuation?.spoken ?? '', /The screen changed since I showed you; nothing was clicked\./);
    assert.equal(clicks(), 1, 'drift: no additional click');
    setState((s) => { s.front = { name: 'Notes', pid: 777, window: 'Notes' }; s.pids.Notes = 777; });
    const d3 = await post({ app: 'Notes', target: 'New Note' });
    setState((s) => { s.elements.find((e: any) => e.id === 'btn-new').title = 'New Folder'; });
    const d4 = await broker!.confirmById({ tenantId: 'primary', proposalId: d3.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.equal(d4.continuation?.status, 'FAILED', 'a relabelled target is drift');
    assert.equal(clicks(), 1, 'drift: still no additional click');
    console.log('PASS a relaunched app (new pid) and a UI mutation of the target are refused as drift; nothing clicked');

    // ── G. structured {app, target, verifyText}: a confirmed click that VERIFIES records exactly one recipe ──
    const recipes = await import(join(root, 'server/src/runtime/mac-control-recipe.ts'));
    const recipeCount = () => (recipes.listMacControlRecipes() as unknown[]).length;
    setState((s) => { s.front = { name: 'Notes', pid: 777, window: 'Notes' }; s.elements = structuredClone(baseState.elements); });
    const recipesBefore = recipeCount();
    const g1 = await post({ app: 'Notes', target: 'New Note', verifyText: 'SENT_OK' });
    assert.equal(g1.body.phase, 'AWAITING_CONFIRM', JSON.stringify(g1.body));
    assert.equal(broker!.proposals.get(g1.body.proposalId)!.toolCall.expect, 'SENT_OK', 'the verify text rides on the proposal');
    const g2 = await broker!.confirmById({ tenantId: 'primary', proposalId: g1.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.equal(g2.continuation?.status, 'EXECUTED', g2.continuation?.spoken);
    assert.equal(g2.continuation?.verified, true, `the click must verify: ${JSON.stringify(g2.continuation?.data?.run?.appliedDetail)}`);
    assert.match(String(g2.continuation?.data?.run?.appliedDetail), /verified: "SENT_OK"/);
    assert.match(g2.continuation?.spoken ?? '', /I can see it worked/);
    assert.equal(clicks(), 2, 'exactly one more click');
    assert.equal(recipeCount(), recipesBefore + 1, 'a verified click records exactly one proven recipe');
    console.log('PASS a structured {app,target,verifyText} click verifies ("SENT_OK" newly present) and records a recipe');

    // ── H. the same click with verify text that never appears: the commit is reported as NOT landed, and no recipe ──
    setState((s) => { s.elements = structuredClone(baseState.elements); });
    const h1 = await post({ app: 'Notes', target: 'New Note', verifyText: 'NEVER_APPEARS' });
    assert.equal(h1.body.phase, 'AWAITING_CONFIRM', JSON.stringify(h1.body));
    const h2 = await broker!.confirmById({ tenantId: 'primary', proposalId: h1.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.equal(h2.continuation?.status, 'FAILED', `verify text that never appeared is not a landing: ${h2.continuation?.spoken}`);
    assert.equal(h2.continuation?.verified, false, 'verify text that never appeared is not a verified landing');
    assert.match(h2.continuation?.spoken ?? '', /did not land/);
    assert.match(String(h2.continuation?.data?.run?.reason ?? h2.continuation?.spoken), /UNVERIFIED: "NEVER_APPEARS"/);
    assert.equal(clicks(), 3);
    assert.equal(recipeCount(), recipesBefore + 1, 'an unverified click records NO recipe');
    console.log('PASS a click whose verify text never appears is reported as not landed and records no recipe');

    // ── I. id-less controls sharing a label ("Send" inside "Send Later"): the confirmed control is the one
    //      pressed, or nothing is. ghost_click's query is a contains-match, so addressing "Send" by label
    //      would press "Send Later". The route must not propose a click it cannot address uniquely, and the
    //      continuation must refuse a label-only address that another control's label contains. ──
    const sharedElements = [
      { role: 'AXButton', title: 'Send Later', onPress: { status: 'SENT_LATER' } },
      { role: 'AXButton', title: 'Send', onPress: { status: 'SENT_NOW' } },
      { id: 'status', role: 'AXStaticText', title: 'idle' },
    ];
    setState((s) => { s.elements = structuredClone(sharedElements); });
    const i1 = await post({ text: 'open Notes and click "Send"' });
    assert.equal(i1.status, 409, `an unaddressable shared-label target must not be proposed (got ${i1.status} ${JSON.stringify(i1.body).slice(0, 300)})`);
    assert.equal(i1.body.error, 'target_not_addressable');
    assert.equal(clicks(), 3, 'nothing clicked when the target cannot be addressed uniquely');
    // The continuation guards the same case on its own (a proposal made while "Send" still had an id,
    // then the id vanished): it must refuse, never press by the shared label.
    setState((s) => { s.elements = structuredClone(sharedElements); s.elements[1].id = 'btn-send'; });
    const i2 = await post({ app: 'Notes', target: 'Send' });
    assert.equal(i2.body.phase, 'AWAITING_CONFIRM', JSON.stringify(i2.body));
    const i2p = broker!.proposals.get(i2.body.proposalId)!;
    // Remove the id WITHOUT changing the pinned before-hash inputs other than the id, then drop the
    // evidence pins that the id changes (ref, hash) so the continuation's own address guard is what decides.
    setState((s) => { delete s.elements[1].id; });
    delete (i2p.evidence as any).beforeHash; delete (i2p.evidence as any).targetRef;
    const i3 = await broker!.confirmById({ tenantId: 'primary', proposalId: i2.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.notEqual(i3.continuation?.status, 'EXECUTED', `a label-only address shared with another control must not commit: ${i3.continuation?.spoken}`);
    assert.equal(i3.continuation?.status, 'REFUSED', `the address guard (not drift) must be what refuses: ${i3.continuation?.status} ${i3.continuation?.spoken}`);
    assert.equal(i3.continuation?.data?.reason, 'target_not_addressable');
    assert.equal(i3.continuation?.verified, false);
    assert.match(i3.continuation?.spoken ?? '', /nothing was clicked/);
    assert.equal(clicks(), 3, 'the continuation pressed nothing');
    const finalStatus = JSON.parse(readFileSync(statePath, 'utf8')).elements.find((e: any) => e.id === 'status').title;
    assert.equal(finalStatus, 'idle', `neither "Send" nor "Send Later" was pressed (status ${finalStatus})`);
    // With a unique id the same confirmed "Send" presses Send — exactly once, SENT_NOW, never SENT_LATER.
    setState((s) => { s.elements = structuredClone(sharedElements); s.elements[1].id = 'btn-send'; });
    const i4 = await post({ app: 'Notes', target: 'Send', verifyText: 'SENT_NOW' });
    assert.equal(i4.body.phase, 'AWAITING_CONFIRM', JSON.stringify(i4.body));
    const i5 = await broker!.confirmById({ tenantId: 'primary', proposalId: i4.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.equal(i5.continuation?.status, 'EXECUTED', i5.continuation?.spoken);
    assert.equal(i5.continuation?.verified, true);
    assert.equal(clicks(), 4, 'exactly one click');
    const lastClick = calls().filter((c) => c.tool === 'ghost_click').pop()!;
    assert.equal(lastClick.args.query, 'btn-send');
    assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).elements.find((e: any) => e.id === 'status').title, 'SENT_NOW');
    console.log('PASS a shared-label "Send" is never committed as "Send Later": unaddressable -> refused, addressable -> SENT_NOW once');

    // ── J. DUPLICATE identifiers: an AXIdentifier two controls share does not address either of them
    //      (ghost_click would press whichever it resolves first). With a label another control contains
    //      too, nothing can address "Send" uniquely: never proposed, and a continuation refuses it. ──
    const clicksBeforeJ = clicks();
    const dupElements = [
      { id: 'dup', role: 'AXButton', title: 'Send Later', onPress: { status: 'SENT_LATER' } },
      { id: 'dup', role: 'AXButton', title: 'Send', onPress: { status: 'SENT_NOW' } },
      { id: 'status', role: 'AXStaticText', title: 'idle' },
    ];
    setState((s) => { s.elements = structuredClone(dupElements); });
    const j1 = await post({ text: 'open Notes and click "Send"' });
    assert.equal(j1.status, 409, `a target whose id another control shares must not be proposed (got ${j1.status} ${JSON.stringify(j1.body).slice(0, 300)})`);
    assert.equal(j1.body.error, 'target_not_addressable');
    assert.equal(clicks(), clicksBeforeJ, 'nothing clicked when the id is shared');
    // Continuation leg: proposed while "Send" had a unique id, then the id became a duplicate.
    setState((s) => { s.elements = structuredClone(dupElements); s.elements[1].id = 'btn-send-j'; });
    const j2 = await post({ app: 'Notes', target: 'Send' });
    assert.equal(j2.body.phase, 'AWAITING_CONFIRM', JSON.stringify(j2.body));
    setState((s) => { s.elements[1].id = 'dup'; });
    const j2p = broker!.proposals.get(j2.body.proposalId)!;
    delete (j2p.evidence as any).beforeHash; delete (j2p.evidence as any).targetRef;
    const j3 = await broker!.confirmById({ tenantId: 'primary', proposalId: j2.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.equal(j3.continuation?.status, 'REFUSED', `a duplicate id must not commit: ${j3.continuation?.status} ${j3.continuation?.spoken}`);
    assert.equal(j3.continuation?.data?.reason, 'target_not_addressable');
    assert.equal(j3.continuation?.verified, false);
    assert.equal(clicks(), clicksBeforeJ, 'the continuation pressed nothing');
    assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).elements.find((e: any) => e.id === 'status').title, 'idle', 'neither Send nor Send Later was pressed');
    // A duplicate id with a label nothing else contains falls back to that unique label: "Send" beside "Archive".
    setState((s) => { s.elements = structuredClone(dupElements); s.elements[0].title = 'Archive'; });
    const j4 = await post({ app: 'Notes', target: 'Send', verifyText: 'SENT_NOW' });
    assert.equal(j4.body.phase, 'AWAITING_CONFIRM', JSON.stringify(j4.body));
    const j5 = await broker!.confirmById({ tenantId: 'primary', proposalId: j4.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.equal(j5.continuation?.status, 'EXECUTED', j5.continuation?.spoken);
    assert.equal(j5.continuation?.verified, true);
    assert.equal(clicks(), clicksBeforeJ + 1, 'exactly one click');
    assert.equal(calls().filter((c) => c.tool === 'ghost_click').pop()!.args.query, 'Send', 'addressed by its unique label, never the shared id');
    assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).elements.find((e: any) => e.id === 'status').title, 'SENT_NOW');
    // The address helper itself: an id is used only when exactly one control carries it; otherwise only a
    // label no other control's label contains.
    const { ghostAddressFor } = await import(join(root, 'server/src/runtime/control-surface/providers/mac/ghost-backend.ts'));
    const n = (label: string, identifier?: string) => ({ ref: `ghost:${identifier ?? label}`, role: 'AXButton', label, value: null, focused: false, secure: false, identifier });
    const addr = (i: number, list: any[]) => ghostAddressFor(list[i], list);
    assert.equal(addr(1, [n('Send Later', 'b2'), n('Send', 'b1')]), 'b1', 'a unique id addresses its control');
    assert.equal(addr(1, [n('Send Later', 'dup'), n('Send', 'dup')]), null, 'a shared id with a shared label is unaddressable');
    assert.equal(addr(1, [n('Archive', 'DUP'), n('Send', 'dup')]), 'Send', 'ids compare case-insensitively; falls back to the unique label');
    assert.equal(addr(1, [n('Send Later', 'x1'), n('Send', 'send')]), 'send', 'a unique id is exact-first, even when another label contains it');
    assert.equal(addr(2, [n('Send Later', 'x2'), n('Other', 'SAVE'), n('Send', 'save')]), null, 'no unique id and no unique label -> null');
    const { parseGhostTree } = await import(join(root, 'server/src/runtime/control-surface/providers/mac/ghost-backend.ts'));
    const dupRefs = parseGhostTree(JSON.stringify({ elements: [{ id: 'dup', role: 'AXButton', title: 'Send Later' }, { id: 'dup', role: 'AXButton', title: 'Send' }, { id: 'u1', role: 'AXButton', title: 'OK' }] })).nodes.map((x: any) => x.ref);
    assert.equal(new Set(dupRefs).size, 3, `a shared id never yields a shared ref (refs ${JSON.stringify(dupRefs)})`);
    assert.equal(dupRefs[2], 'ghost:u1', 'a unique id keeps its id ref');
    assert.equal(ghostAddressFor(n('Send', 'b1'), [n('Send', 'b1')]), null, 'a node that is not from the observed tree is never addressable');
    console.log('PASS a shared AXIdentifier never addresses a confirmed click: unaddressable -> 409/REFUSED with 0 clicks; unique label -> SENT_NOW once');

    // ── K. a label ANOTHER control carries as its identifier never addresses the click. ghost_click resolves
    //      an exact id first, so the label query "Send" presses the control whose id is "send". The
    //      continuation re-finds WITH the proposal's role (AXButton), which filters that AXMenuItem out of
    //      matchElements' pool — the address guard must still see it. Proposed while the id-less "Send" was
    //      alone; then a "Delete All" menu item with id "send" appeared (the before-hash pin dropped so the
    //      address guard, not drift, is what decides). ──
    const clicksBeforeK = clicks();
    setState((s) => { s.elements = [{ role: 'AXButton', title: 'Send', onPress: { status: 'SENT_NOW' } }, { id: 'status', role: 'AXStaticText', title: 'idle' }]; });
    const k1 = await post({ app: 'Notes', target: 'Send', verifyText: 'SENT_NOW' });
    assert.equal(k1.body.phase, 'AWAITING_CONFIRM', JSON.stringify(k1.body));
    const k1p = broker!.proposals.get(k1.body.proposalId)!;
    assert.equal(k1p.toolCall.args.role, 'AXButton', 'the proposal pins the role the continuation re-finds with');
    setState((s) => { s.elements.push({ id: 'send', role: 'AXMenuItem', title: 'Delete All', onPress: { status: 'DELETED_ALL' } }); });
    delete (k1p.evidence as any).beforeHash;
    const k2 = await broker!.confirmById({ tenantId: 'primary', proposalId: k1.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.equal(k2.continuation?.status, 'REFUSED', `a label another control carries as its id must not commit: ${k2.continuation?.status} ${k2.continuation?.spoken}`);
    assert.equal(k2.continuation?.data?.reason, 'target_not_addressable');
    assert.equal(k2.continuation?.verified, false);
    assert.equal(clicks(), clicksBeforeK, 'the continuation pressed nothing');
    assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).elements.find((e: any) => e.id === 'status').title, 'idle', '"Delete All" was not pressed');
    // The helper directly: an id-equal-label collision (case/whitespace/NFKC-folded) and a description collision.
    assert.equal(addr(1, [n('Delete All', 'send'), n('Send')]), null, "another control's id equal to the label -> null");
    assert.equal(addr(1, [n('Delete All', ' SEND '), n('Send')]), null, "id collision compares with matchElements' folding");
    assert.equal(addr(1, [{ ...n('Trash', 't1'), description: 'Send to trash' }, n('Send')]), null, "another control's description containing the label -> null");
    assert.equal(addr(1, [n('Delete All', 'del'), n('Send')]), 'Send', 'no collision -> the unique label');
    console.log('PASS a label another control carries as its AXIdentifier never addresses a confirmed click (role-filtered continuation refuses, 0 clicks)');

    // ── L. the click is bound to the app the owner was SHOWN. The proposal pins front.app (summary,
    //      expectApp, before-hash, uniqueness), so a requested app that is NOT frontmost (its focus failed,
    //      or its directory name differs from ghost_context's process name) must never be proposed, and a
    //      continuation must never send ghost_click to any app but the pinned one. Here Notes is frontmost
    //      with a lone "Archive"; Messages (focus fails) has "Archive All Conversations", which a
    //      contains-match click {app:'Messages', query:'Archive'} would press. ──
    const clicksBeforeL = clicks();
    const otherAppClicks = () => (JSON.parse(readFileSync(statePath, 'utf8')).otherAppClicks ?? []) as string[];
    setState((s) => {
      s.front = { name: 'Notes', pid: 777, window: 'Notes' };
      s.focusFails = true;
      s.elements = [{ role: 'AXButton', title: 'Archive', onPress: { status: 'ARCHIVED_NOTE' } }, { id: 'status', role: 'AXStaticText', title: 'idle' }];
      s.apps = { Messages: [{ role: 'AXButton', title: 'Archive All Conversations', onPress: { status: 'ARCHIVED_ALL' } }] };
    });
    const l1 = await post({ app: 'Messages', target: 'Archive' });
    assert.equal(l1.status, 409, `a click in an app that is not frontmost must not be proposed (got ${l1.status} ${JSON.stringify(l1.body).slice(0, 300)})`);
    assert.equal(l1.body.error, 'target_not_frontmost');
    assert.match(String(l1.body.spoken), /nothing was clicked/);
    assert.equal(clicks(), clicksBeforeL, 'nothing clicked when the requested app is not in front');
    // Case-insensitive: "notes" names the frontmost Notes (focus still failing, so the fake keeps its own
    // process name "Notes"), and the committed click goes to Notes, the pinned app.
    const l2 = await post({ app: 'notes', target: 'Archive', verifyText: 'ARCHIVED_NOTE' });
    assert.equal(l2.body.phase, 'AWAITING_CONFIRM', JSON.stringify(l2.body));
    const l2p = broker!.proposals.get(l2.body.proposalId)!;
    assert.equal(l2p.toolCall.args.app, 'Notes', 'the proposal binds the click to the observed frontmost app');
    assert.equal(l2p.toolCall.args.expectApp, 'Notes');
    const l3 = await broker!.confirmById({ tenantId: 'primary', proposalId: l2.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.equal(l3.continuation?.status, 'EXECUTED', l3.continuation?.spoken);
    assert.equal(l3.continuation?.verified, true);
    assert.equal(clicks(), clicksBeforeL + 1, 'exactly one click');
    const lClick = calls().filter((c) => c.tool === 'ghost_click').pop()!;
    assert.equal(lClick.args.app, 'Notes', `the click is sent to the pinned app (got ${JSON.stringify(lClick.args)})`);
    assert.deepEqual(otherAppClicks(), [], 'no control in another app was pressed');
    // Continuation leg: a proposal whose app disagrees with its pinned expectApp never commits (and never
    // sends a click to the other app), even when the frontmost app still matches the pin.
    setState((s) => { s.elements.find((e: any) => e.id === 'status').title = 'idle'; });
    const l4 = await post({ app: 'Notes', target: 'Archive' });
    assert.equal(l4.body.phase, 'AWAITING_CONFIRM', JSON.stringify(l4.body));
    const l4p = broker!.proposals.get(l4.body.proposalId)!;
    l4p.toolCall.args.app = 'Messages';
    const l5 = await broker!.confirmById({ tenantId: 'primary', proposalId: l4.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.notEqual(l5.continuation?.status, 'EXECUTED', `a click bound to another app must not commit: ${l5.continuation?.spoken}`);
    assert.equal(l5.continuation?.verified, false);
    assert.match(l5.continuation?.spoken ?? '', /nothing was clicked/);
    assert.equal(clicks(), clicksBeforeL + 1, 'the continuation pressed nothing');
    assert.deepEqual(otherAppClicks(), [], '"Archive All Conversations" in Messages was never pressed');
    setState((s) => { delete s.focusFails; delete s.apps; });
    console.log('PASS a confirmed click is bound to the frontmost app it was shown in: a non-frontmost requested app -> 409, a mismatched proposal -> refused, 0 cross-app clicks');

    // ── M. (FAILING-FIRST) the owner moved to another app between proposal and confirmation (live 2026-10-07:
    //      Claude in front at commit time). Losing focus is not drift: the continuation brings the SAME Notes
    //      process back, re-reads it (same tree as the owner was shown), and clicks exactly once, in Notes.
    //      If Notes quit in the meantime, nothing is brought forward or clicked. ──
    setState((s) => { s.front = { name: 'Notes', pid: 777, window: 'Notes' }; s.elements = structuredClone(baseState.elements); });
    const m1 = await post({ app: 'Notes', target: 'New Note' });
    assert.equal(m1.body.phase, 'AWAITING_CONFIRM', JSON.stringify(m1.body));
    const clicksBeforeM = clicks();
    const focusesBeforeM = calls().filter((c) => c.tool === 'ghost_focus').length;
    setState((s) => {
      s.apps = { Notes: s.elements };
      s.elements = [{ role: 'AXButton', title: 'New Note', onPress: { status: 'WRONG_APP' } }];
      s.front = { name: 'Claude', pid: 4100, window: 'Claude' };
      s.pids.Claude = 4100;
    });
    const m2 = await broker!.confirmById({ tenantId: 'primary', proposalId: m1.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.equal(m2.continuation?.status, 'EXECUTED', `focus lost is not drift: ${m2.continuation?.spoken}`);
    assert.equal(clicks(), clicksBeforeM + 1, 'exactly one click');
    const mClick = calls().filter((c) => c.tool === 'ghost_click').pop()!;
    assert.equal(mClick.args.app, 'Notes', `the click went to Notes (got ${JSON.stringify(mClick.args)})`);
    assert.equal(calls().filter((c) => c.tool === 'ghost_focus').length, focusesBeforeM + 1, 'Notes was brought back once');
    const mState = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.equal(mState.clicks[mState.clicks.length - 1], 'btn-new', 'Notes\' own New Note was pressed');
    assert.deepEqual(mState.otherAppClicks ?? [], [], 'the look-alike "New Note" in Claude was never pressed');
    assert.equal(mState.front.name, 'Notes');
    // Notes quit before the confirmation: refused, nothing focused, nothing clicked.
    setState((s) => { s.front = { name: 'Notes', pid: 777, window: 'Notes' }; s.elements = structuredClone(baseState.elements); delete s.apps; });
    const m3 = await post({ app: 'Notes', target: 'New Note' });
    assert.equal(m3.body.phase, 'AWAITING_CONFIRM', JSON.stringify(m3.body));
    setState((s) => { s.front = { name: 'Claude', pid: 4100, window: 'Claude' }; s.elements = [{ role: 'AXButton', title: 'New Note' }]; s.running = ['Claude']; });
    const focusesBeforeM4 = calls().filter((c) => c.tool === 'ghost_focus').length;
    const m4 = await broker!.confirmById({ tenantId: 'primary', proposalId: m3.body.proposalId, principal: fakes.principal('operator_typed', 'primary', 'owner-1') });
    assert.equal(m4.continuation?.status, 'FAILED', m4.continuation?.spoken);
    assert.match(m4.continuation?.spoken ?? '', /nothing was clicked/);
    assert.equal(clicks(), clicksBeforeM + 1, 'nothing clicked after Notes quit');
    assert.equal(calls().filter((c) => c.tool === 'ghost_focus').length, focusesBeforeM4, 'a quit app is not brought forward (or launched)');
    setState((s) => { s.front = { name: 'Notes', pid: 777, window: 'Notes' }; s.elements = structuredClone(baseState.elements); delete s.running; delete s.apps; });
    console.log('PASS focus lost between proposal and confirmation is not drift: the same Notes is brought back and clicked once; a quit Notes clicks nothing');

    // ── E. ledger rows exist and the tenant chain verifies ──
    const { getLedgerForTenant, verifyTenantChain } = await import(join(root, 'server/src/storage/ledger.ts'));
    const rows = (getLedgerForTenant('primary') as any[]).map((r) => (typeof r.requestPayload === 'string' ? JSON.parse(r.requestPayload) : r.requestPayload));
    const steps = rows.filter((p) => p?.kind === 'device_action_step');
    assert.ok(steps.some((p) => p.phase === 'AWAITING_CONFIRM'), 'the proposal checkpoint is on the ledger');
    assert.ok(steps.some((p) => p.phase === 'COMMITTED'), 'the committed click is on the ledger');
    assert.ok(steps.some((p) => p.phase === 'REFUSED'), 'the drift refusal is on the ledger');
    assert.equal(verifyTenantChain('primary').valid, true, 'the tenant hash chain verifies');
    console.log(`PASS ${steps.length} device-action ledger rows written and verifyTenantChain is valid`);

    // ── F. no broker -> 503; lane disabled -> 409; unrecognised -> 400 ──
    const clicksBeforeF = clicks();
    contracts.resetControlSurfaceForTests();
    fakes.registerFakeAuthority({ broker: false });
    const noBroker = await post({ app: 'Notes', target: 'New Note' });
    assert.equal(noBroker.status, 503, JSON.stringify(noBroker.body));
    contracts.resetControlSurfaceForTests();
    fakes.registerFakeAuthority();
    process.env.SOLOMON_DEVICE_MAC_CONTROL_ENABLED = 'false';
    const disabled = await post({ app: 'Notes', target: 'New Note' });
    assert.equal(disabled.status, 409);
    assert.equal(disabled.body.error, 'mac_control_disabled');
    process.env.SOLOMON_DEVICE_MAC_CONTROL_ENABLED = 'true';
    const bad = await post({ text: 'what is the weather in Phoenix' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'unrecognized_intent');
    assert.equal(clicks(), clicksBeforeF, 'none of the refusals clicked anything');
    console.log('PASS no broker -> 503, disabled -> 409, unrecognised -> 400');

    console.log('\nALL PASS — the cockpit Mac-control route is two-phase and commits only through the broker');
  } finally { await new Promise<void>((r) => server.close(() => r())); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
