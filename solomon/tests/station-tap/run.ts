#!/usr/bin/env tsx
/**
 * STATION TAP — a CRM gate whose next step sends, publishes, lists or posts passes only on the Station's own Approve,
 * pressed with the exact bytes on screen. Solomon's own browser lane does the pressing, on the owner's word (fake CRM over
 * MCP; a fake 'browser' provider registered in the real tool registry, so every open and click goes through the real
 * broker, ToolGate and approvals; no network, no Chromium).
 *
 *   ST-01  parse: a station_tap is taken only in its exact shape (a /admin/?review=<id>#station path, an "APPROVE … · <12
 *          hex>" button); the link is built only on the CRM's own web origin (https, or http on this machine)
 *   ST-02  plan: a station_tap item is its own ask, never in the consolidated word-ask; a malformed one is information;
 *          an old report (no pass) plans exactly as before
 *   ST-03  a pass holds the tap ask, logs it 'asked' once (as approve_gate in the CRM's log), opens nothing, presses nothing
 *   ST-04  "approve them" releases only the word items; with only taps left it says to name one; never a bulk tap
 *   ST-05  an unverified voice never opens or proposes anything
 *   ST-06  the owner's "approve client pipeline": browser.open_url runs once, through the gate, on exactly the CRM's review
 *          link (his command is its approval); ONE browser.click {button, that exact name} is proposed (origin
 *          station-tap, YELLOW); nothing is pressed before the yes
 *   ST-07  "yes, go ahead": the gate spends the approval and the browser presses that one button, verified by the
 *          Station's "Approved —"; the same approval never presses twice
 *   ST-08  another version of the work on the page (a different hash in the name): the press finds no such button and
 *          nothing is pressed
 *   ST-09  browser control off: nothing opened; the owner is told where to tap. A CRM with no web origin: the tap is
 *          information, never an ask
 *   ST-10  the press continuation clicks only a Station Approve: any other button, or extra arguments, is refused even
 *          with a live approval
 *   ST-11  ghost-os still never drives an outside browser: the fence is untouched and this lane never reaches the Mac lane
 *
 * Run: npm run test:station-tap
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-station-tap-');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_BOT_ORDERS;
delete process.env.SOLOMON_FLOOR_LOOP;
delete process.env.RONIN_CRM_MCP_TOKEN;
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');

const harness = createResultsHarness('STATION TAP — Solomon\'s browser presses the Station\'s own Approve, on the owner\'s word');
const check = harness.check;

const HASH = '0123456789ab';
const NAME = `APPROVE THESE EXACT BYTES → SENDER · ${HASH}`;
const REVIEW_URL = 'https://crm.example.test/admin/?review=cp-1#station';

// ── The fake browser (Solomon's own Chromium, as the provider sees it) ──────────────────────────────────────────────
const page = { url: 'about:blank', signedIn: true, button: NAME as string, clicks: [] as string[], toast: '' };
const opens: string[] = [];
const obs = (status: string, text: string, verified = false) => ({ status, text, untrusted: true, provenance: `web:${page.url}`, verified });

// ── The fake CRM (the CRM's real report shape: ronininc-crm worker/station/solomon-orders.ts) ──────────────────────────
const role = (name: string, r: string | null, gate: 'read' | 'auto' | 'confirm', properties: Record<string, unknown>, required: string[] = []) => ({
  name, description: `${name} (fake)`, inputSchema: { type: 'object', properties, required },
  annotations: { readOnlyHint: gate === 'read' }, _meta: { 'solomon/gate': gate, ...(r ? { 'solomon/role': r } : {}) },
});
const TOOLS = [
  role('station_bot_report', 'floor.bot_report', 'read', {}),
  role('station_gate_approve', 'floor.order', 'confirm', { item_id: { type: 'string' }, approval: { type: 'object' } }, ['item_id']),
  role('station_order_log', 'floor.settle', 'auto', { order: { type: 'string' }, belt_id: { type: 'string' }, item_id: { type: 'string' }, outcome: { type: 'string' }, note: { type: 'string' }, receipt_id: { type: 'string' } }, ['order', 'belt_id', 'outcome', 'note']),
];
const sec = (ms: number) => Math.floor(ms / 1000);
const now = Date.now();
const tapOf = (id: string, name = NAME) => ({ path: `/admin/?review=${id}#station`, role: 'button', name });
function freshBelts() {
  return [
    { id: 'client-pipeline', label: 'Client pipeline', on: true, started_by: 'owner', last_run_at: sec(now - 3_600_000), runs_24h: { done: 1, failed: 0, blocked: 0 }, items_by_state: { at_gate: 1 },
      waiting_on_owner: [{ item_id: 'cp-1', title: 'Acme Plumbing', stage: 'review', since: sec(now - 600_000), pass: 'station_tap', station_tap: tapOf('cp-1') }],
      starved: null, inventory: null, money: { revenue_cents: 0, cost_cents: 0 }, orders: [{ order: 'approve_gate', tool: 'station_tap', gate: 'station_tap' }] },
    { id: 'newsletter', label: 'Newsletter', on: true, started_by: 'owner', last_run_at: sec(now - 3_600_000), runs_24h: { done: 1, failed: 0, blocked: 0 }, items_by_state: { at_gate: 1 },
      waiting_on_owner: [{ item_id: 'n1', title: 'October issue', stage: 'review', since: sec(now - 900_000), pass: 'word' }],
      starved: null, inventory: null, money: { revenue_cents: 0, cost_cents: 0 }, orders: [{ order: 'approve_gate', tool: 'station_gate_approve', gate: 'word' }] },
    // A tap pointing anywhere but the Station review: never opened, never asked.
    { id: 'auto-blog', label: 'Auto Blog', on: true, started_by: 'owner', last_run_at: sec(now - 3_600_000), runs_24h: { done: 0, failed: 0, blocked: 0 }, items_by_state: { at_gate: 1 },
      waiting_on_owner: [{ item_id: 'ab-1', title: 'Post', stage: 'review', since: sec(now - 300_000), pass: 'station_tap', station_tap: { path: 'https://evil.example/approve', role: 'button', name: NAME } }],
      starved: null, inventory: null, money: { revenue_cents: 0, cost_cents: 0 }, orders: [{ order: 'approve_gate', tool: 'station_tap', gate: 'station_tap' }] },
  ];
}
let belts = freshBelts();
const calls: Array<{ tool: string; args: Record<string, any> }> = [];
const ok = (v: unknown) => ({ ok: true, isError: false, error: null, result: { content: [{ type: 'text', text: JSON.stringify(v) }] } });
const crmConnection = {
  async listTools() { return { ok: true, tools: TOOLS, toolCount: TOOLS.length, error: null, errorCode: null } as never; },
  async callTool(tool: string, args: Record<string, any> = {}) {
    calls.push({ tool, args });
    if (tool === 'station_bot_report') return ok({ generated_at: sec(Date.now()), belts, checkin: null }) as never;
    if (tool === 'station_gate_approve') { for (const b of belts) b.waiting_on_owner = b.waiting_on_owner.filter((w) => w.item_id !== args.item_id); return ok({ ok: true, item_id: args.item_id }) as never; }
    return ok({ ok: true }) as never;
  },
};

async function main() {
  harness.start();
  await bootstrapMetaGovernanceStorage();
  const bo = await import('../../server/src/runtime/solomon-bot-orders.js');
  const tap = await import('../../server/src/runtime/station-tap.js');
  const attachments = await import('../../server/src/runtime/crm-attachments.js');
  const contracts = await import('../../server/src/runtime/control-surface/contracts.js');
  const { registerAuthoritySpine } = await import('../../server/src/runtime/control-surface/authority/register.js');
  const { createTurnInterceptor } = await import('../../server/src/runtime/control-surface/integration/interceptor.js');
  const { registerMcpCrmBinding } = await import('../../server/src/runtime/crm-connector-mcp.js');
  const { __setRoninCrmForTests } = await import('../../server/src/runtime/ronin-crm-mcp.js');
  const { setMacSettings } = await import('../../server/src/runtime/control-surface/providers/mac/settings-store.js');
  const { browserToolDescriptor } = await import('../../server/src/runtime/control-surface/providers/browser/browser-provider.js');

  __setRoninCrmForTests(null);
  attachments.__resetAttachedCrmsForTests();
  bo.__resetBotOrdersForTests();
  contracts.resetControlSurfaceForTests();
  contracts.registerToolProvider({
    providerId: 'browser', source: 'browser',
    async listTools() { return ['browser.open_url', 'browser.click'].map((id) => browserToolDescriptor(id)!); },
    async execute(call: any) {
      if (call.toolId === 'browser.open_url') { opens.push(call.args.url); page.url = call.args.url; return obs('OK', `Opened ${call.args.url}`, true); }
      if (call.toolId === 'browser.click') {
        // getByRole(role, { name, exact: true }) on the page as it is: only the review, signed in, at this version.
        const there = page.url === REVIEW_URL && page.signedIn && call.args.role === 'button' && call.args.name === page.button;
        if (!there) return obs('NEEDS_DISAMBIGUATION', `There is no ${call.args.role} named exactly "${call.args.name}".`);
        page.clicks.push(call.args.name); page.toast = 'Approved — handed to the governed sender.';
        return obs('OK', page.toast, !call.expect || page.toast.includes(call.expect));
      }
      return obs('FAILED', `unexpected ${call.toolId}`);
    },
  } as never);
  const spine = registerAuthoritySpine({ startTimers: false });

  const binding = (over: Record<string, unknown>) => ({
    crmId: 'ronin-crm', label: 'Ronin CRM', party: 'Ronin', intake: 'pull', ownedByOperator: true, billing: 'free',
    entitlement: { stacks: ['lead-finder'], brain: 'solomon' }, resultSurface: { target: 'none', attachDevLinks: false, attachMarketPrice: false }, ...over,
  }) as never;
  registerMcpCrmBinding({ tenantId: 'primary', binding: binding({}), mcp: crmConnection as never, serverUrl: 'https://crm.example.test/mcp/solomon' } as never);
  setMacSettings('primary', { browserEnabled: true }, 'owner-1');
  const env = {} as NodeJS.ProcessEnv;
  const intercept = createTurnInterceptor();
  const P = (kind: string, extra: Record<string, unknown> = {}) => ({ ...contracts.nonePrincipal('primary', 'acct-owner', 'desktop_nonce', true), kind, verifiedAt: new Date().toISOString(), ...extra }) as never;
  const operator = () => P('operator_typed', { decisionId: `dec_${Math.random().toString(36).slice(2)}` });
  const turn = (utterance: string, principal: never, conversationId = 'conv-st', mode: 'voice' | 'text' = 'text') =>
    intercept.intercept({ tenantId: 'primary', userId: 'acct-owner', conversationId, utterance, mode, principal, regexRoute: null });
  const logEntries = () => calls.filter((c) => c.tool === 'station_order_log').map((c) => c.args);

  // ── ST-01 parse ──
  const good = tap.parseStationTap(tapOf('cp-1'));
  check('ST-01 a station_tap is taken only in its exact shape, and its link only on the CRM\'s own web origin',
    good?.name === NAME && good.path === '/admin/?review=cp-1#station'
      && tap.parseStationTap({ path: 'https://evil.example/admin/?review=x#station', name: NAME }) === null
      && tap.parseStationTap({ path: '/admin/?review=cp-1#station', name: 'APPROVE THESE EXACT BYTES → SENDER' }) === null
      && tap.parseStationTap({ path: '/admin/?review=cp-1#station', name: NAME, role: 'link' }) === null
      && tap.parseStationTap({ path: '/admin/?review=cp-1&next=//evil#station', name: NAME }) === null
      && tap.stationReviewUrl('https://crm.example.test', good.path) === REVIEW_URL
      && tap.stationReviewUrl('http://crm.example.test', good.path) === null && tap.stationReviewUrl('http://localhost:8787', good.path) === 'http://localhost:8787/admin/?review=cp-1#station'
      && tap.stationReviewUrl(null, good.path) === null && attachments.crmWebOrigin('https://crm.example.test/mcp/solomon') === 'https://crm.example.test',
    JSON.stringify(good));

  // ── ST-02 plan ──
  const plan = bo.planBotOrders(bo.parseBotReport({ belts })!, { nowMs: Date.now(), idleMs: 6 * 3_600_000 });
  const wordAsk = plan.asks.find((a) => a.kind === 'approve_gate');
  const tapAsk = plan.asks.find((a) => a.kind === 'station_tap');
  const oldShape = bo.planBotOrders(bo.parseBotReport({ belts: [{ ...freshBelts()[1], waiting_on_owner: [{ item_id: 'n1', title: 'October issue', stage: 'review', since: 1 }] }] })!, { nowMs: Date.now(), idleMs: 1 });
  check('ST-02 a tap item is its own ask (never in the word-ask); a malformed tap is information; an old report plans as before',
    wordAsk?.targets.map((t) => t.item_id).join() === 'n1' && tapAsk?.targets.map((t) => t.item_id).join() === 'cp-1' && tapAsk.targets[0]!.station_tap?.name === NAME
      && /^Client pipeline has "Acme Plumbing" for your own Approve in the Station\. Say 'approve client pipeline' and I'll open it on your screen\.$/.test(tapAsk.line)
      && !plan.asks.some((a) => a.targets.some((t) => t.item_id === 'ab-1')) && plan.info.some((l) => /Auto Blog has 1 waiting for your own Approve in the Station/.test(l))
      && oldShape.asks.length === 1 && oldShape.asks[0]!.kind === 'approve_gate',
    JSON.stringify({ asks: plan.asks.map((a) => [a.kind, a.line]), info: plan.info }));

  // ── ST-03 a pass ──
  await bo.runBotOrdersPass({ env });
  await bo.runBotOrdersPass({ env });
  const tapLogs = logEntries().filter((e) => e.item_id === 'cp-1');
  check('ST-03 a pass holds the tap ask, logs it asked once (approve_gate in the CRM log), opens nothing, presses nothing',
    bo.botOrdersBoard().asks.some((a) => a.kind === 'station_tap') && tapLogs.length === 1 && tapLogs[0]!.order === 'approve_gate' && tapLogs[0]!.outcome === 'asked'
      && /own Approve in the Station/.test(tapLogs[0]!.note) && opens.length === 0 && page.clicks.length === 0
      && !calls.some((c) => c.tool === 'station_gate_approve'),
    JSON.stringify({ board: bo.botOrdersBoard().asks, tapLogs, opens }));

  // ── ST-05 an unverified voice ──
  const unv = await turn('approve client pipeline', P('unverified_voice', { reason: 'owner_mismatch' }), 'conv-u', 'voice');
  check('ST-05 an unverified voice never opens or proposes anything',
    unv?.kind === 'owner_required' && opens.length === 0 && spine.broker.pending('primary').length === 0, `${unv?.kind}`);

  // ── ST-04 "approve them" releases the word items only ──
  const them = await turn('approve them', operator(), 'conv-them');
  const themTargets = (them?.proposal?.toolCall.args as any)?.targets ?? [];
  await turn('cancel', operator(), 'conv-them');
  belts = belts.filter((b) => b.id !== 'newsletter');
  await bo.runBotOrdersPass({ env });
  const onlyTaps = await turn('approve them', operator(), 'conv-them2');
  check('ST-04 "approve them" releases only the word items; with only taps left it says to name one; never a bulk tap',
    them?.proposal?.origin === 'bot-orders' && themTargets.length === 1 && themTargets[0].item_id === 'n1'
      && onlyTaps?.status === 'NEEDS_INFO' && /one at a time\. Say 'approve client pipeline'/.test(onlyTaps.spoken) && opens.length === 0,
    JSON.stringify({ them: them?.status, themTargets, onlyTaps: onlyTaps?.spoken }));

  // ── ST-06 the owner's word: open, then ask ──
  const who = operator();
  const shown = await turn('approve client pipeline', who, 'conv-tap');
  const clickCall = shown?.proposal?.toolCall;
  check('ST-06 the owner\'s word opens exactly the CRM\'s review link in Solomon\'s browser (through the gate) and proposes ONE click on that exact button; nothing pressed yet',
    JSON.stringify(opens) === JSON.stringify([REVIEW_URL]) && page.url === REVIEW_URL
      && shown?.status === 'AWAITING_CONFIRMATION' && shown.proposal?.origin === 'station-tap' && clickCall?.toolId === 'browser.click'
      && JSON.stringify(clickCall.args) === JSON.stringify({ role: 'button', name: NAME }) && shown.proposal.riskTier === 'YELLOW'
      && /Acme Plumbing/.test(shown.spoken) && /open on your screen now/.test(shown.spoken) && page.clicks.length === 0,
    JSON.stringify({ opens, status: shown?.status, proposal: shown?.proposal && { origin: shown.proposal.origin, toolCall: shown.proposal.toolCall, tier: shown.proposal.riskTier }, spoken: shown?.spoken }));

  // ── ST-07 the yes presses it, once ──
  const pressed = await turn('yes, go ahead', operator(), 'conv-tap');
  const replay = await tap.stationTapContinuation(shown!.proposal!, 'apv_replayed', operator());
  check('ST-07 "yes, go ahead": the browser presses that one button once, verified by the Station; a replayed approval presses nothing',
    JSON.stringify(page.clicks) === JSON.stringify([NAME]) && pressed?.executed === true && pressed.verified === true
      && /Pressed "APPROVE THESE EXACT BYTES → SENDER · 0123456789ab"\. The Station shows it approved\./.test(pressed.spoken)
      && replay.status !== 'EXECUTED' && page.clicks.length === 1 && spine.broker.pending('primary').length === 0,
    JSON.stringify({ clicks: page.clicks, status: pressed?.status, executed: pressed?.executed, verified: pressed?.verified, spoken: pressed?.spoken, replay }));

  // ── ST-08 another version on the page ──
  page.button = `APPROVE THESE EXACT BYTES → SENDER · ${'f'.repeat(12)}`;
  page.url = 'about:blank';
  const other = await turn('approve client pipeline', operator(), 'conv-v2');
  const otherYes = await turn('yes, go ahead', operator(), 'conv-v2');
  check('ST-08 another version of the work on the page (a different hash in the name): the press finds no such button and nothing is pressed',
    other?.status === 'AWAITING_CONFIRMATION' && page.clicks.length === 1 && otherYes?.executed !== true
      && /isn't on the page in my browser/.test(otherYes?.spoken ?? ''),
    JSON.stringify({ other: other?.status, otherYes: otherYes && { status: otherYes.status, spoken: otherYes.spoken } }));
  page.button = NAME;

  // ── ST-09 browser control off; a CRM with no web origin ──
  setMacSettings('primary', { browserEnabled: false }, 'owner-1');
  const opensBefore = opens.length;
  const off = await turn('approve client pipeline', operator(), 'conv-off');
  setMacSettings('primary', { browserEnabled: true }, 'owner-1');
  attachments.__resetAttachedCrmsForTests();
  bo.__resetBotOrdersForTests();
  registerMcpCrmBinding({ tenantId: 'primary', binding: binding({}), mcp: crmConnection as never } as never); // injected: no server URL
  await bo.runBotOrdersPass({ env });
  const noOrigin = bo.botOrdersBoard();
  check('ST-09 browser control off opens nothing and says where to tap; a CRM with no web origin makes the tap information, never an ask',
    off?.status === 'REFUSED' && /Browser control is off/.test(off.spoken) && off.spoken.includes(REVIEW_URL) && opens.length === opensBefore
      && !noOrigin.asks.some((a) => a.kind === 'station_tap') && noOrigin.info.some((l) => /Client pipeline has 1 waiting for your own Approve in the Station/.test(l)),
    JSON.stringify({ off: off?.spoken, asks: noOrigin.asks, info: noOrigin.info }));

  // ── ST-10 the continuation presses only a Station Approve ──
  const forged = (args: Record<string, unknown>) => ({ ...shown!.proposal!, toolCall: { toolId: 'browser.click', args } }) as never;
  const clicks10 = page.clicks.length;
  const notApprove = await tap.stationTapContinuation(forged({ role: 'button', name: 'Delete account' }), 'apv_any', operator());
  const extraArg = await tap.stationTapContinuation(forged({ role: 'button', name: NAME, ref: 'e12' }), 'apv_any', operator());
  const notClick = await tap.stationTapContinuation({ ...shown!.proposal!, toolCall: { toolId: 'browser.open_url', args: { url: 'https://evil.example' } } } as never, 'apv_any', operator());
  check('ST-10 the press continuation clicks only a Station Approve: another button, extra arguments or another tool are refused',
    notApprove.status === 'REFUSED' && extraArg.status === 'REFUSED' && notClick.status === 'REFUSED' && page.clicks.length === clicks10,
    JSON.stringify({ notApprove, extraArg, notClick }));

  // ── ST-11 the outside-browser fence is untouched ──
  const actuator = readFileSync(join(ROOT, 'server/src/runtime/ghost-control-actuator.ts'), 'utf8');
  const lane = readFileSync(join(ROOT, 'server/src/runtime/station-tap.ts'), 'utf8');
  check('ST-11 ghost-os still never drives an outside browser: the fence is unconditional and this lane never reaches the Mac lane',
    /if \(actionTargetsExternalBrowser\(action\)\) \{/.test(actuator) && !/stationTap/i.test(actuator)
      && lane.split('\n').filter((l) => /^import /.test(l)).every((l) => !/providers\/mac\/(?!settings-store)|ghost-|mac-control/.test(l))
      && !/GhostControl|MacExec|'mac\.click'/.test(lane),
    'fence and lane imports');

  spine.stop();
  attachments.__resetAttachedCrmsForTests();
  __setRoninCrmForTests(undefined);
  harness.finish();
  console.log('STATION_TAP_PASS');
}
main().catch((e) => { console.error(e); process.exit(1); });
