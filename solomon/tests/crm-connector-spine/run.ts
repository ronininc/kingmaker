import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the agnostic CRM ↔ Solomon spine (Stage 1): a lead + the operator's NOTE-REPORT becomes a
// governed work order (note = command, lead rides as STRUCTURED context), and the operator's two
// hard invariants hold no matter what a binding claims — dev links + market price surface ONLY on
// operator-owned CRMs (Ronin/Orosolu), and are fail-closed-stripped for a client's CRM. Hermetic:
// pure helpers + one in-memory fake connector; zero I/O, zero network.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const m: any = await import(join(root, 'server/src/runtime/crm-connector.ts'));
  const {
    leadNoteToWorkOrder, workOrderToTurnSeed, assertBindingConsistent, sanitizeWriteBack,
    registerCrmConnector, getCrmConnector, listCrmBindings, __resetCrmRegistry,
  } = m;

  __resetCrmRegistry();

  const ALL_STACKS = ['lead-finder', 'map-data', 'website-build', 'marketing-research'];
  const ronin: any = { crmId: 'ronin', label: 'Ronin Inc CRM', party: 'Ronin', intake: 'either', ownedByOperator: true, billing: 'free',
    entitlement: { stacks: ALL_STACKS, brain: 'solomon' },
    resultSurface: { target: 'mission-sidebar', attachDevLinks: true, attachMarketPrice: true } };
  const client: any = { crmId: 'client-hubspot', label: "Hector's HubSpot", party: 'Hector', intake: 'push', ownedByOperator: false, billing: 'custom-one-off',
    entitlement: { stacks: ['lead-finder'], brain: 'none' }, // basic lead finder until stacks + a brain are sold
    resultSurface: { target: 'lead-record', attachDevLinks: false, attachMarketPrice: false } };

  // 1) NOTE = COMMAND. The note-report text becomes the command verbatim; empty note is rejected.
  const lead: any = { id: 'L1', crmId: 'ronin', name: 'Corner Diner', business: 'Corner Diner', domain: '', accountRef: 'orosolu24', location: { lat: 33.45, lng: -112.07, label: 'Phoenix' } };
  const note: any = { id: 'N1', leadId: 'L1', text: 'Build them a taco site with online ordering, they run Clover.', createdAt: '2026-09-18T00:00:00Z' };
  const order = leadNoteToWorkOrder(lead, note);
  assert.equal(order.command, note.text, 'the note-report IS the command, verbatim');
  assert.equal(order.accountRef, 'orosolu24', 'deploy-routing account carried from the lead');
  assert.throws(() => leadNoteToWorkOrder(lead, { id: 'N0', leadId: 'L1', text: '   ', createdAt: '' }), /no text/, 'an empty note is not a command');

  // 2) The lead rides as STRUCTURED context, NOT stuffed into userText (would trip the input rail).
  const seed = workOrderToTurnSeed(order);
  assert.equal(seed.userText, note.text, 'command → userText');
  assert.equal(seed.mode, 'text');
  assert.equal(seed.leadContext.leadId, 'L1');
  assert.equal(seed.leadContext.accountRef, 'orosolu24', 'account rides structured for deploy routing');
  assert.ok(!seed.userText.includes('L1') && !seed.userText.includes('orosolu24'), 'lead ids/accounts are NOT smuggled into the command text');

  // 3) A binding may not CLAIM dev links/pricing unless it is operator-owned.
  assert.doesNotThrow(() => assertBindingConsistent(ronin), 'operator-owned Ronin may attach dev links + price');
  assert.doesNotThrow(() => assertBindingConsistent(client), 'a consistent client policy is fine');
  const sneaky: any = { ...client, resultSurface: { target: 'lead-record', attachDevLinks: true, attachMarketPrice: false } };
  assert.throws(() => assertBindingConsistent(sneaky), /business asset|operator-owned/i, 'a client CRM cannot claim dev links');

  // 3b) owned ⟺ free: it's free ONLY because it's the operator's own.
  assert.throws(() => assertBindingConsistent({ ...ronin, billing: 'residual' }), /owned⟺free|free/i, 'an operator-owned CRM must be free');
  assert.throws(() => assertBindingConsistent({ ...client, billing: 'free' }), /owned⟺free|free/i, 'a client CRM cannot be free');
  const oroTalent: any = { crmId: 'oro-talent', label: 'Oro Talent (Hector)', party: 'Oro-Talent', intake: 'either', ownedByOperator: false, billing: 'long-term-investment',
    entitlement: { stacks: ['lead-finder'], brain: 'byo' },
    resultSurface: { target: 'lead-record', attachDevLinks: false, attachMarketPrice: false } };
  assert.doesNotThrow(() => assertBindingConsistent(oroTalent), 'a long-term-investment client (Oro Talent) is a valid non-free, non-owned binding');
  // Entitlement consistency: base stack always on; the owner is never a brainless basic finder.
  assert.throws(() => assertBindingConsistent({ ...client, entitlement: { stacks: ['website-build'], brain: 'byo' } }), /lead-finder/, 'the base lead-finder stack is always installed');
  assert.throws(() => assertBindingConsistent({ ...ronin, entitlement: { stacks: ALL_STACKS, brain: 'none' } }), /basic lead finder|brain/i, 'the operator\'s own CRM always has a brain');

  // 4) FAIL-CLOSED write-back. Dev links + price survive ONLY for operator-owned CRMs.
  const rawResult: any = { leadId: 'L1', crmId: 'ronin', summary: 'Taco site built.', status: 'ready-for-review',
    devLinks: [{ label: 'Preview', url: 'https://corner-diner.orosolu24.workers.dev', account: 'orosolu24' }], estimatedMarketPriceUsd: 1850 };
  const roninClean = sanitizeWriteBack(ronin, rawResult);
  assert.equal(roninClean.devLinks.length, 1, 'Ronin (operator-owned) keeps the dev link');
  assert.equal(roninClean.estimatedMarketPriceUsd, 1850, 'Ronin keeps the estimated market price');
  assert.equal(ronin.resultSurface.target, 'mission-sidebar', 'Ronin surfaces to the mission-breakdown sidebar');

  // Same result routed to a CLIENT CRM → dev link + price stripped even though the caller passed them.
  const clientClean = sanitizeWriteBack(client, { ...rawResult, crmId: 'client-hubspot' });
  assert.equal(clientClean.devLinks, undefined, "a client's CRM never receives the operator's dev link");
  assert.equal(clientClean.estimatedMarketPriceUsd, undefined, "a client's CRM never receives internal pricing");
  assert.equal(clientClean.summary, 'Taco site built.', 'the deliverable summary still reaches the client');

  // 5) Registry: an inconsistent binding is rejected at registration; consistent ones resolve by id.
  const fakeConn = (binding: any): any => ({ binding, pullLeadsWithNewNotes: async () => [], upsertLead: async () => ({ id: 'x' }), writeBack: async () => {} });
  assert.throws(() => registerCrmConnector(fakeConn(sneaky)), /operator-owned/i, 'registry rejects an inconsistent binding');
  registerCrmConnector(fakeConn(ronin));
  registerCrmConnector(fakeConn(client));
  assert.ok(getCrmConnector('ronin') && getCrmConnector('client-hubspot'), 'both attached CRMs resolve');
  assert.equal(getCrmConnector('nope'), null, 'unknown CRM resolves to null (no fake binding)');
  assert.equal(listCrmBindings().length, 2, 'two CRMs attached');

  // 6) End-to-end contract via a fake connector: accept a target → lead → note → order → seed → sanitized write-back.
  const captured: any[] = [];
  const conn: any = {
    binding: ronin,
    pullLeadsWithNewNotes: async () => [{ lead, note }],
    upsertLead: async (l: any) => { captured.push(l); return { id: 'L1' }; },
    writeBack: async (r: any) => { captured.push(sanitizeWriteBack(ronin, r)); },
  };
  const up = await conn.upsertLead({ id: 'L1', name: 'Corner Diner', accountRef: 'orosolu24' });
  assert.equal(up.id, 'L1', 'map "Accept target" → real lead id from the CRM');
  const pulled = await conn.pullLeadsWithNewNotes();
  const o2 = leadNoteToWorkOrder(pulled[0].lead, pulled[0].note);
  assert.equal(workOrderToTurnSeed(o2).userText, note.text, 'pulled note dispatches as the command');
  await conn.writeBack(rawResult);
  assert.equal(captured.at(-1).devLinks.length, 1, 'write-back through the connector is sanitized by policy (owned → kept)');

  // 7) Engine-assist routing: each CRM function routes to the existing engines that power it.
  const assist: any = await import(join(root, 'server/src/runtime/crm-engine-assist.ts'));
  const { enginesForFunction, summarizeCrmUsage, resolveAssist } = assist;
  assert.deepEqual([...enginesForFunction('map-data')], ['osiris', 'gods-eye'], 'map data → OSIRIS + God\'s Eye');
  assert.deepEqual([...enginesForFunction('website-build')], ['codegen', 'titan'], 'websites → codegen + Titan');
  assert.deepEqual([...enginesForFunction('marketing-research')], ['evidence-dashboard', 'task-queue'], 'marketing research → evidence + task-queue');

  // 7b) DEFAULT-DENY entitlement gate — capabilities are shut off until paid for + a brain exists.
  // Ronin (owner, all stacks, Solomon brain) → everything on.
  assert.equal(resolveAssist(ronin, 'website-build').enabled, true, 'owner: website-build on');
  assert.deepEqual([...resolveAssist(ronin, 'website-build').engines], ['codegen', 'titan']);
  // Basic client (only lead-finder, no brain) → every AI function shut off = basic lead finder.
  const basic = resolveAssist(client, 'website-build');
  assert.equal(basic.enabled, false, 'basic client: website-build shut off');
  assert.deepEqual([...basic.engines], [], 'no engines fire when shut off');
  assert.match(resolveAssist(client, 'map-data').reason, /basic lead finder|brain|stack/i, 'honest shut-off reason');
  // Paid one stack but STILL no brain → still off (a stack without a brain does nothing).
  const stackNoBrain: any = { ...client, entitlement: { stacks: ['lead-finder', 'website-build'], brain: 'none' } };
  assert.equal(resolveAssist(stackNoBrain, 'website-build').enabled, false, 'stack purchased but no brain → still a lead finder');
  assert.match(resolveAssist(stackNoBrain, 'website-build').reason, /brain/i);
  // Bought website-build + brought own brain → website-build ON via their own brain; unbought stack still OFF.
  const byoBuild: any = { ...client, entitlement: { stacks: ['lead-finder', 'website-build'], brain: 'byo' } };
  assert.equal(resolveAssist(byoBuild, 'website-build').enabled, true, 'BYO brain unlocks the purchased stack');
  assert.match(resolveAssist(byoBuild, 'website-build').reason, /own brain/i, 'uses the client\'s own brain');
  assert.equal(resolveAssist(byoBuild, 'marketing-research').enabled, false, 'a stack they did NOT buy stays shut off');

  // 8) Activity attribution (OPERATOR DECISION 2026-09-28: assist is LOCAL + FREE — an informational
  //    per-CRM activity log only; no billing/pricing/charge fields).
  const events: any[] = [
    { crmId: 'ronin', fn: 'website-build', engineId: 'codegen', units: 30, at: '' },
    { crmId: 'ronin', fn: 'website-build', engineId: 'titan', units: 12, at: '' },
    { crmId: 'client-hubspot', fn: 'map-data', engineId: 'osiris', units: 5, at: '' },
    { crmId: 'client-hubspot', fn: 'marketing-research', engineId: 'evidence-dashboard', units: 7, at: '' },
  ];
  const roninUsage = summarizeCrmUsage(ronin, events);
  assert.equal(roninUsage.informational, true, 'activity log only');
  assert.equal(roninUsage.totalUnits, 42, 'only Ronin events counted (no cross-attribution from the client)');
  assert.equal(roninUsage.byEngine.codegen, 30);
  const clientUsage = summarizeCrmUsage(client, events);
  for (const k of ['billing', 'billable', 'price', 'charge', 'amount', 'cost']) assert.ok(!(k in clientUsage), `no "${k}" field on the activity summary`);
  assert.equal(clientUsage.totalUnits, 12, 'client activity counts only its own 12 units, never Ronin\'s 42');
  assert.equal(clientUsage.byFunction['map-data'], 5);
  assert.equal(resolveAssist(ronin, 'map-data').brain, 'solomon-local', 'Solomon attached → local engines are the brain');

  console.log('PASS crm-connector spine — note=command, structured lead context, dev-links/price gated to operator-owned CRMs (Ronin→mission-sidebar), owned⟺free billing, default-deny discipline-stack + brain entitlement (basic-lead-finder / Solomon-brain / BYO-brain), engine-assist routing, per-CRM informational activity (no billing), agnostic registry + contract');
  console.log('\nALL PASS — any attached CRM inherits the same governed spine; dev links + pricing never leak to a client CRM');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
