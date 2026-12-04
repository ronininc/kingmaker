import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the CRM fulfilment spine (Stage 2): the FIRST concrete local binding + the note→command
// dispatch. A map "Accept target" upserts a real lead; the operator's NOTE-REPORT is filed against it
// and becomes a durable pending command; the fulfilment loop pulls it, dispatches it as a GOVERNED
// turn (note verbatim = command, lead rides as ONE bounded ambient-context fragment — no schema
// change, so every turn gate still applies), and marks it done so it never re-runs. Write-backs stay
// fail-closed: dev links survive to the operator-owned CRM and are stripped for a client CRM even if
// the caller forgets. Hermetic: InMemoryLeadStore + an injected turn runner. Zero DB, zero network.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const S = (p: string) => join(root, 'server/src', p);
  const local: any = await import(S('runtime/crm-connector-local.ts'));
  const dispatch: any = await import(S('runtime/crm-lead-dispatch.ts'));
  const spine: any = await import(S('runtime/crm-connector.ts'));
  const loop: any = await import(S('runtime/crm-fulfillment-loop.ts'));
  const { InMemoryLeadStore, LocalCrmConnector, createLocalCrmConnector, roninOwnerBinding, resolveLocalCrmConnector, __resetLocalConnectorCache } = local;
  const { dispatchLeadWorkOrder, leadGroundingLine } = dispatch;
  const { leadNoteToWorkOrder, __resetCrmRegistry } = spine;
  const { runFulfillmentLoop } = loop;

  __resetCrmRegistry();

  // ── 1) Register the operator's own local binding (validates owned⟺free + full brain) ──
  const store = new InMemoryLeadStore('primary');
  const ronin = createLocalCrmConnector(roninOwnerBinding(), 'primary', store);
  assert.ok(ronin instanceof LocalCrmConnector, 'a LocalCrmConnector is built');
  assert.equal(ronin.binding.crmId, 'ronin-local');

  // An inconsistent binding is rejected at registration (a client CRM cannot claim dev links).
  assert.throws(
    () => createLocalCrmConnector(
      { crmId: 'bad-client', label: 'x', party: 'Client', intake: 'pull', ownedByOperator: false,
        billing: 'custom-one-off', entitlement: { stacks: ['lead-finder'], brain: 'byo' },
        resultSurface: { target: 'lead-record', attachDevLinks: true, attachMarketPrice: false } },
      'primary', new InMemoryLeadStore('primary'),
    ),
    /dev links/i,
    'a non-operator CRM claiming dev links is refused at registration',
  );

  // ── 2) Map "Accept target" → a real, phone-less lead; upsert is idempotent by id ──
  const { id: leadId } = await ronin.upsertLead({
    id: 'osm-node-42', name: 'Taquería La Testigo', domain: undefined, source: 'map',
    location: { lat: 33.45, lng: -112.07, label: 'Phoenix, AZ' }, accountRef: 'ronin-cf',
  });
  assert.equal(leadId, 'osm-node-42', 'the accepted opportunity id is preserved as the lead id');
  await ronin.upsertLead({ id: 'osm-node-42', name: 'Taquería La Testigo', business: 'Taquería La Testigo LLC', source: 'map', accountRef: 'ronin-cf' });
  assert.equal((await ronin.pullLeadsWithNewNotes()).length, 0, 'no notes yet → nothing pending');

  // ── 3) File two note-reports; the pull side returns them oldest-first, each with its lead ──
  await ronin.fileNote({ leadId, text: 'Build them a one-page site with the menu and a call button.', authorLabel: 'Robbie', createdAt: '2026-09-18T10:00:00.000Z' });
  await ronin.fileNote({ leadId, text: 'Then research three competitors nearby.', authorLabel: 'Robbie', createdAt: '2026-09-18T10:05:00.000Z' });
  const pending = await ronin.pullLeadsWithNewNotes();
  assert.equal(pending.length, 2, 'both note-reports are pending commands');
  assert.equal(pending[0].note.text, 'Build them a one-page site with the menu and a call button.', 'oldest note first');
  assert.equal(pending[0].lead.id, leadId, 'each pending note carries its lead');
  assert.equal(pending[0].lead.business, 'Taquería La Testigo LLC', 'the pulled lead reflects the latest upsert');

  // ── 4) The grounding line names the lead + crm, never stuffs the note into it ──
  const order0 = leadNoteToWorkOrder(pending[0].lead, pending[0].note);
  const grounding = leadGroundingLine(order0);
  assert.match(grounding, /Taquería La Testigo/, 'grounding names the business');
  assert.match(grounding, /\[crm:ronin-local\]/, 'grounding tags the source CRM');
  assert.ok(!grounding.includes(order0.command), 'the command is NOT embedded in the grounding fragment');
  assert.ok(grounding.length <= 500, 'grounding stays within the bounded fragment budget');

  // ── 5) Dispatch: the note becomes the governed transcript verbatim; lead rides as one ambient fragment ──
  let captured: any = null;
  const fakeRunTurn = async (turn: any) => { captured = turn; return { spoken: 'ok', route: 'build' }; };
  const res = await dispatchLeadWorkOrder({ lead: pending[0].lead, note: pending[0].note, tenantId: 'primary', userId: 'operator' }, { runTurn: fakeRunTurn });
  assert.equal(captured.transcript, pending[0].note.text, 'the NOTE-REPORT is the command, verbatim');
  assert.equal(captured.mode, 'text');
  assert.equal(captured.tenantId, 'primary');
  assert.deepEqual(captured.interactionContext.ambientContextFragments, [grounding], 'the lead rides as exactly one bounded ambient fragment');
  assert.equal(res.order.command, pending[0].note.text, 'the work order echoes the command');
  assert.equal(res.turn.route, 'build', 'the governed turn result is returned to the caller');

  // ── 6) Mark processed → it never re-dispatches; the other note stays pending ──
  await ronin.markNoteProcessed(pending[0].note.id);
  const stillPending = await ronin.pullLeadsWithNewNotes();
  assert.equal(stillPending.length, 1, 'the dispatched note is retired from the queue');
  assert.equal(stillPending[0].note.text, 'Then research three competitors nearby.', 'the remaining command is next');

  // ── 7) Write-back is fail-closed. Operator-owned Ronin keeps dev links + price ──
  await ronin.writeBack({
    leadId, crmId: 'ronin-local', status: 'ready-for-review', summary: 'Site built.',
    devLinks: [{ label: 'preview', url: 'https://ronin-cf.example/preview', account: 'ronin-cf' }],
    estimatedMarketPriceUsd: 1850,
  });
  const roninWb = store._writebacks();
  assert.equal(roninWb.length, 1);
  assert.equal(roninWb[0].devLinks?.length, 1, 'operator-owned CRM keeps the dev link');
  assert.equal(roninWb[0].estimatedMarketPriceUsd, 1850, 'operator-owned CRM keeps the market price');

  // ── 8) …and a CLIENT connector strips dev links + price even if the caller passes them ──
  const clientStore = new InMemoryLeadStore('primary');
  const client = createLocalCrmConnector(
    { crmId: 'client-hubspot', label: 'Client CRM', party: 'Hector', intake: 'pull', ownedByOperator: false,
      billing: 'custom-one-off', entitlement: { stacks: ['lead-finder', 'website-build'], brain: 'solomon' },
      resultSurface: { target: 'lead-record', attachDevLinks: false, attachMarketPrice: false } },
    'primary', clientStore,
  );
  await client.writeBack({
    leadId: 'c1', crmId: 'client-hubspot', status: 'ready-for-review', summary: 'Delivered.',
    devLinks: [{ label: 'internal', url: 'https://ronin-cf.example/secret' }], estimatedMarketPriceUsd: 4200,
  });
  const clientWb = clientStore._writebacks();
  assert.equal(clientWb.length, 1);
  assert.equal(clientWb[0].devLinks, undefined, 'a client CRM NEVER receives the operator dev link');
  assert.equal(clientWb[0].estimatedMarketPriceUsd, undefined, 'a client CRM NEVER receives internal pricing');
  assert.equal(clientWb[0].summary, 'Delivered.', 'the client still sees their deliverable summary');

  // ── 9) The fulfilment LOOP drains pending notes; a failed dispatch stays pending for retry ──
  const loopStore = new InMemoryLeadStore('primary');
  const loopConn = new LocalCrmConnector(roninOwnerBinding(), loopStore);
  const { id: lid } = await loopConn.upsertLead({ id: 'L1', name: 'Loop Co', source: 'map' });
  await loopConn.fileNote({ leadId: lid, text: 'first command', createdAt: '2026-09-18T09:00:00.000Z' });
  await loopConn.fileNote({ leadId: lid, text: 'BOOM', createdAt: '2026-09-18T09:01:00.000Z' });      // will fail
  await loopConn.fileNote({ leadId: lid, text: 'third command', createdAt: '2026-09-18T09:02:00.000Z' });
  const calls: string[] = [];
  const flakyDispatch = async ({ lead, note }: any) => {
    calls.push(note.text);
    if (note.text === 'BOOM') throw new Error('simulated engine failure');
    // Real GovernedConversationTurnResult field names: workflowRoute / responsePlain / confirmationRequired.
    return { order: leadNoteToWorkOrder(lead, note), turn: { workflowRoute: 'build', responsePlain: 'proposed a build', confirmationRequired: true } };
  };
  const run1 = await runFulfillmentLoop({ connector: loopConn, tenantId: 'primary', userId: 'operator' }, { dispatch: flakyDispatch });
  assert.equal(run1.pending, 3, 'all three notes were pending at the start');
  assert.equal(run1.processed.length, 3, 'the loop attempted all three');
  assert.equal(run1.processed.filter((p: any) => p.ok).length, 2, 'two succeeded');
  const boom = run1.processed.find((p: any) => p.command === 'BOOM');
  assert.equal(boom.ok, false, 'the failing note is reported ok=false');
  assert.match(boom.error, /simulated engine failure/, 'the failure reason is surfaced');
  const first = run1.processed.find((p: any) => p.command === 'first command');
  assert.equal(first.route, 'build', 'the governed route (turn.workflowRoute) is captured per note');
  assert.equal(first.spoken, 'proposed a build', 'the response text (turn.responsePlain) is captured');
  assert.equal(first.confirmationRequired, true, 'a proposal-awaiting-confirmation is flagged');
  assert.equal(first.executed, false, 'nothing executed for a proposal');
  // The two that succeeded are retired; only the failed one remains pending.
  const afterRun1 = await loopConn.pullLeadsWithNewNotes();
  assert.equal(afterRun1.length, 1, 'only the failed note is still pending');
  assert.equal(afterRun1[0].note.text, 'BOOM');
  // A retry pass with a now-healthy dispatch drains it.
  const okDispatch = async ({ lead, note }: any) => ({ order: leadNoteToWorkOrder(lead, note), turn: { workflowRoute: 'build', dispatchExecuted: true } });
  const run2 = await runFulfillmentLoop({ connector: loopConn, tenantId: 'primary' }, { dispatch: okDispatch });
  assert.equal(run2.pending, 1, 'one note remained to retry');
  assert.equal(run2.processed[0].ok, true, 'the retry succeeds');
  assert.equal(run2.processed[0].executed, true, 'an executed turn (turn.dispatchExecuted) is flagged');
  assert.equal((await loopConn.pullLeadsWithNewNotes()).length, 0, 'the queue is fully drained');

  // ── 9b) each dispatch wrote its OUTCOME back → the mission-breakdown review sidebar reflects it ──
  const wbs = loopStore._writebacks();
  assert.ok(wbs.length >= 3, 'every dispatched note wrote an outcome to the review surface (2 in run1 + 1 in run2)');
  assert.ok(wbs.some((w: any) => w.status === 'ready-for-review'), 'the executed retry wrote a ready-for-review outcome');
  const review = await loopConn.listLeadsForReview();
  assert.equal(review.length, 1, 'the accepted lead shows in the review sidebar');
  assert.equal(review[0].lead.id, lid);
  assert.equal(review[0].pendingNotes, 0, 'no commands pending after the full drain');
  assert.ok(review[0].lastWriteBack, 'the lead carries its latest outcome for review');

  // ── 10) resolveLocalCrmConnector caches per tenant and validates the binding (no DB touch) ──
  __resetLocalConnectorCache();
  const a1 = resolveLocalCrmConnector('primary');
  const a2 = resolveLocalCrmConnector('primary');
  assert.equal(a1, a2, 'same tenant → same cached connector instance');
  const b1 = resolveLocalCrmConnector('tenant-b');
  assert.notEqual(a1, b1, 'a different tenant gets its own connector');
  assert.throws(
    () => resolveLocalCrmConnector('primary', { crmId: 'x', label: 'x', party: 'P', intake: 'pull', ownedByOperator: true, billing: 'residual', entitlement: { stacks: ['lead-finder'], brain: 'solomon' }, resultSurface: { target: 'none', attachDevLinks: false, attachMarketPrice: false } }),
    /owned/i,
    'an owned-but-not-free binding is rejected at resolve',
  );
  __resetLocalConnectorCache();

  __resetCrmRegistry();
  console.log('PASS crm-fulfillment-spine — local binding (map accept → real phone-less lead, idempotent upsert), note-reports as a durable pending-command queue (oldest-first pull), note→governed-turn dispatch (verbatim command + one bounded lead-grounding fragment, no schema change), processed notes retired, write-back fail-closed (dev links/price kept for Ronin, stripped for a client), fulfilment loop drains pending + honest retry-on-failure, per-tenant connector resolver caches + validates');
  console.log('\nALL PASS — the fulfilment spine runs end-to-end on a real local CRM, governed and fail-closed');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
