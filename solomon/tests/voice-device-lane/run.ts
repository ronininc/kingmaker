// Proof of the VOICE DEVICE LANE — ghost-os Mac control and WhatsApp send/read reachable from a voice
// turn under propose -> spoken narration -> operator yes -> execute. Hermetic: a fake stdio-free ghost
// session (counts every tools/call) and a fake WhatsApp portal/adapter; no Mac, ghost-os or browser.
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('voice-device-lane-');
const h = createResultsHarness('VOICE DEVICE LANE (ghost-os + WhatsApp, propose -> yes -> execute)');
h.start();

type Call = { name: string; args: Record<string, unknown> };

async function main(): Promise<void> {
  await bootstrapMetaGovernanceStorage();
  const lane = await import('../../server/src/runtime/voice-device-lane.js');
  const { runGhostControlAction } = await import('../../server/src/runtime/ghost-control-actuator.js');
  const { __resetPendingDeviceActionsForTests } = await import('../../server/src/runtime/pending-device-action.js');
  const { classifyGhostTool } = await import('../../server/src/runtime/ghost-control-mcp-client.js');
  type Session = import('../../server/src/runtime/ghost-control-mcp-client.js').GhostControlSession;

  // ── Fake ghost-os session: records every tool call and every session opened ──────────────────────
  const calls: Call[] = [];
  let sessionsOpened = 0;
  const toolNames = ['ghost_focus', 'ghost_read', 'ghost_screenshot', 'ghost_click'];
  const fakeSessionFactory = (): Session => {
    sessionsOpened += 1;
    return {
      available: true,
      start: async () => true,
      listTools: async () => toolNames.map((name) => ({ name, ...classifyGhostTool(name) })),
      call: async (name: string, args: Record<string, unknown> = {}) => {
        calls.push({ name, args });
        if (name === 'ghost_read') return { ok: true, result: { content: [{ type: 'text', text: 'Finder window: New Folder button' }] } };
        if (name === 'ghost_screenshot') return { ok: true, result: { content: [{ type: 'text', text: '/tmp/shot.png' }] } };
        return { ok: true, result: { content: [{ type: 'text', text: 'ok' }] } };
      },
      close: async () => undefined,
    } as unknown as Session;
  };
  const clicks = () => calls.filter((c) => c.name === 'ghost_click');
  const macDeps = (enabled = true) => ({
    macControlEnabled: () => enabled,
    ghostConfigured: () => true,
    ghostSessionFactory: fakeSessionFactory,
    runGhost: runGhostControlAction,
    recordProven: () => undefined,
  });
  const T = 'primary';
  const U = 'operator';

  // ── Parsing: strict, never swallows ordinary questions ──────────────────────────────────────────
  const p1 = lane.parseVoiceMacControl('Solomon, open Finder and click New Folder');
  h.check('MC-01 "open Finder and click New Folder" parses to Finder + New Folder', p1?.kind === 'mac_app' && p1.app === 'Finder' && p1.element === 'New Folder', JSON.stringify(p1));
  const p2 = lane.parseVoiceMacControl('open notes');
  h.check('MC-02 "open notes" parses to Notes, perception only', p2?.kind === 'mac_app' && p2.app === 'Notes' && p2.element === null, JSON.stringify(p2));
  const p3 = lane.parseVoiceMacControl('in Finder, click New Folder');
  h.check('MC-03 "in Finder, click New Folder" parses', p3?.kind === 'mac_app' && p3.app === 'Finder' && p3.element === 'New Folder', JSON.stringify(p3));
  const notDevice = ['show me cameras in Phoenix', "what's the weather in Phoenix", 'open the poster', 'open settings', 'build me a website for the taco shop', 'read the article on Reuters'];
  h.check('MC-04 ordinary questions / Solomon surfaces are NOT device intents', notDevice.every((t) => !lane.isVoiceDeviceIntent(t)), notDevice.filter((t) => lane.isVoiceDeviceIntent(t)).join(' | ') || 'none hijacked');

  // ── Proposal: confirmationRequired, NO actuator call ────────────────────────────────────────────
  __resetPendingDeviceActionsForTests(); calls.length = 0; sessionsOpened = 0;
  const propose = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-mac', userText: 'open Finder and click New Folder' }, macDeps());
  h.check('MC-05 voice intent -> proposal with confirmationRequired', propose?.confirmationRequired === true && propose.disposition === 'DEVICE_ACTION_PROPOSED' && propose.route === 'mac-control', JSON.stringify({ c: propose?.confirmationRequired, d: propose?.disposition }));
  h.check('MC-06 proposal narration names the app and the action', /Finder/.test(propose?.spoken ?? '') && /New Folder/.test(propose?.spoken ?? '') && /yes/i.test(propose?.spoken ?? ''), propose?.spoken ?? '');
  h.check('MC-07 proposal made NO actuator call (no ghost session opened, no tool called)', sessionsOpened === 0 && calls.length === 0, `sessions=${sessionsOpened} calls=${calls.length}`);

  // ── Confirm: actuator called exactly once for the committing step ───────────────────────────────
  const confirm = await lane.resolvePendingDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-mac', userText: 'yes' }, macDeps());
  h.check('MC-08 "yes" executes the stored action', confirm?.executed === true && confirm.disposition === 'DEVICE_ACTION_EXECUTED', JSON.stringify({ e: confirm?.executed, d: confirm?.disposition, s: confirm?.spoken }));
  h.check('MC-09 the committing ghost tool fired exactly once, on the right app + element', clicks().length === 1 && clicks()[0].args.app === 'Finder' && clicks()[0].args.query === 'New Folder', JSON.stringify(clicks()));
  h.check('MC-10 the execution opened exactly one ghost session', sessionsOpened === 1, `sessions=${sessionsOpened}`);
  const again = await lane.resolvePendingDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-mac', userText: 'yes' }, macDeps());
  h.check('MC-11 a second "yes" cannot re-fire (atomic claim)', again === null && clicks().length === 1, `again=${JSON.stringify(again)} clicks=${clicks().length}`);

  // ── Decline + stale drop ────────────────────────────────────────────────────────────────────────
  calls.length = 0; sessionsOpened = 0;
  await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-no', userText: 'open Notes and click New Note' }, macDeps());
  const no = await lane.resolvePendingDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-no', userText: 'no, cancel that' }, macDeps());
  h.check('MC-12 "no" cancels with no actuator call', no?.disposition === 'DEVICE_ACTION_CANCELLED' && sessionsOpened === 0 && calls.length === 0, no?.spoken ?? '');
  await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-stale', userText: 'open Notes and click New Note' }, macDeps());
  const other = await lane.resolvePendingDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-stale', userText: "what's the weather tomorrow" }, macDeps());
  const lateYes = await lane.resolvePendingDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-stale', userText: 'yes' }, macDeps());
  h.check('MC-13 an unrelated turn drops the proposal; a later "yes" fires nothing', other === null && lateYes === null && sessionsOpened === 0, `other=${JSON.stringify(other)} late=${JSON.stringify(lateYes)}`);

  // ── Env gate off: honest narration, no fall-through, nothing armed ──────────────────────────────
  const off = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-off', userText: 'open Finder and click New Folder' }, macDeps(false));
  h.check('MC-14 gate off -> narrated as switched off with how to enable (not null / not research)', off !== null && off.disposition === 'DEVICE_LANE_DISABLED' && /SOLOMON_DEVICE_MAC_CONTROL_ENABLED/.test(off.spoken) && off.confirmationRequired === false, off?.spoken ?? '');
  const offYes = await lane.resolvePendingDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-off', userText: 'yes' }, macDeps(false));
  h.check('MC-15 gate off arms nothing (a "yes" after it fires nothing)', offYes === null && sessionsOpened === 0, JSON.stringify(offYes));
  const noGhost = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-noghost', userText: 'open Notes' }, { ...macDeps(), ghostConfigured: () => false });
  h.check('MC-16 ghost-os not configured -> honest narration naming SOLOMON_GHOST_MCP_CMD', noGhost?.disposition === 'DEVICE_LANE_DISABLED' && /SOLOMON_GHOST_MCP_CMD/.test(noGhost.spoken), noGhost?.spoken ?? '');

  // ── Browser fence: never ghost-os, always the in-app browser ────────────────────────────────────
  calls.length = 0; sessionsOpened = 0;
  const b1 = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-b1', userText: 'open safari and go to espn dot com' }, macDeps());
  h.check('BR-01 "open safari and go to espn dot com" -> in-app browser directive with the URL', b1?.route === 'in-app-browser' && b1.liveWebBrowse?.url === 'https://espn.com' && b1.confirmationRequired === false, JSON.stringify(b1?.liveWebBrowse));
  const b2 = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-b2', userText: 'open Google Chrome' }, macDeps());
  h.check('BR-02 "open Google Chrome" -> in-app browser (no URL), never Chrome', b2?.route === 'in-app-browser' && b2.liveWebBrowse !== undefined && b2.liveWebBrowse.url === null, JSON.stringify(b2));
  const b3 = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-b3', userText: 'go to espn.com' }, macDeps());
  h.check('BR-03 "go to espn.com" -> in-app browser', b3?.route === 'in-app-browser' && b3.liveWebBrowse?.url === 'https://espn.com', JSON.stringify(b3?.liveWebBrowse));
  const bYes = await lane.resolvePendingDeviceTurn({ tenantId: T, userId: U, conversationId: 'conv-b1', userText: 'yes' }, macDeps());
  h.check('BR-04 browser intents never arm or call the actuator', bYes === null && sessionsOpened === 0 && calls.length === 0, `sessions=${sessionsOpened} calls=${calls.length}`);
  for (const [label, action] of [
    ['Google Chrome app', { surface: 'mac_app' as const, appTarget: 'Google Chrome', intent: 'open chrome', steps: [{ kind: 'navigate' as const, describe: 'bring Chrome to the front', target: 'Google Chrome' }, { kind: 'click' as const, describe: 'click Go', target: 'Go' }] }],
    ['Safari navigate target', { surface: 'mac_app' as const, appTarget: 'Finder', intent: 'x', steps: [{ kind: 'navigate' as const, describe: 'open safari', target: 'Safari' }] }],
    ['URL navigate target', { surface: 'mac_app' as const, appTarget: 'Finder', intent: 'x', steps: [{ kind: 'navigate' as const, describe: 'open url', target: 'https://example.com' }] }],
  ] as const) {
    const before = sessionsOpened;
    const run = await runGhostControlAction(action, { confirmed: true, confirmStepIndex: 1 }, fakeSessionFactory);
    h.check(`BR-05 actuator refuses a browser-targeted action (${label}) before opening a session`, run.phase === 'REFUSED' && run.reason === 'EXTERNAL_BROWSER_REFUSED' && sessionsOpened === before && calls.length === 0, `${run.phase}/${run.reason}`);
  }

  // ── WhatsApp ────────────────────────────────────────────────────────────────────────────────────
  const w1 = lane.parseVoiceWhatsapp('send Sarah a whatsapp saying running ten minutes late');
  const w2 = lane.parseVoiceWhatsapp('whatsapp Mike: the truck is here');
  const w3 = lane.parseVoiceWhatsapp('message Dana on whatsapp that the order shipped');
  const w4 = lane.parseVoiceWhatsapp('send a whatsapp to Jorge saying call me back');
  h.check('WA-01 send phrasings parse recipient + exact text', w1?.kind === 'send' && w1.recipient === 'Sarah' && w1.message === 'running ten minutes late'
    && w2?.kind === 'send' && w2.recipient === 'Mike' && w2.message === 'the truck is here'
    && w3?.kind === 'send' && w3.recipient === 'Dana' && w3.message === 'the order shipped'
    && w4?.kind === 'send' && w4.recipient === 'Jorge' && w4.message === 'call me back', JSON.stringify([w1, w2, w3, w4]));
  const reads = ['read my whatsapp', 'any new whatsapp messages', 'check my WhatsApp', 'do I have any whatsapp messages'];
  h.check('WA-02 read phrasings parse as read', reads.every((t) => lane.parseVoiceWhatsapp(t)?.kind === 'read'), reads.map((t) => lane.parseVoiceWhatsapp(t)?.kind).join(','));

  const sends: Array<{ chatTitle: string; message: string }> = [];
  const recorded: string[] = [];
  const waDeps = (o: { status?: string; sendEnabled?: boolean; ensureOk?: boolean } = {}) => ({
    sendEnabled: () => o.sendEnabled ?? true,
    whatsappPortal: () => ({ status: o.status ?? 'LIVE', account: 'default', reason: `portal ${o.status ?? 'LIVE'}` }),
    whatsappEnsureLive: async () => ({ ok: o.ensureOk ?? true, reason: o.ensureOk === false ? 'did not reopen authenticated' : 'live' }),
    whatsappSend: async (i: { chatTitle: string; message: string }) => { sends.push({ chatTitle: i.chatTitle, message: i.message }); return { applied: true, reason: 'verified bubble' }; },
    whatsappReadUnread: async () => ({ ok: true, reason: '', chats: [
      { title: 'Sarah Chen', preview: 'are we still on?', unreadCount: 2, isGroup: false, sender: null },
      { title: 'Crew', preview: 'Luis: truck at 3', unreadCount: 1, isGroup: true, sender: 'Luis' },
    ] }),
    whatsappKnownChats: () => ['Sarah Chen', 'Mike Torres', 'Crew'],
    whatsappRecordSent: (_t: string, chat: string) => { recorded.push(chat); },
  });

  __resetPendingDeviceActionsForTests();
  const unauth = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-unauth', userText: 'whatsapp Sarah: running late' }, waDeps({ status: 'NONE' }));
  h.check('WA-03 unauthenticated portal -> honest narration to scan the QR, nothing sent', unauth?.disposition === 'DEVICE_SESSION_REQUIRED' && /QR/.test(unauth.spoken) && /haven't sent/i.test(unauth.spoken) && sends.length === 0, unauth?.spoken ?? '');
  const unauthYes = await lane.resolvePendingDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-unauth', userText: 'yes' }, waDeps({ status: 'NONE' }));
  h.check('WA-04 unauthenticated proposal arms nothing', unauthYes === null && sends.length === 0, JSON.stringify(unauthYes));
  const awaiting = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-await', userText: 'whatsapp Sarah: running late' }, waDeps({ status: 'AWAITING_LOGIN' }));
  h.check('WA-05 sign-in window open but unlinked -> "scan the QR" narration', awaiting?.disposition === 'DEVICE_SESSION_REQUIRED' && /Scan the QR/i.test(awaiting.spoken), awaiting?.spoken ?? '');

  const waProp = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-send', userText: 'send Sarah a whatsapp saying running ten minutes late' }, waDeps());
  h.check('WA-06 LIVE -> proposal narrates resolved recipient + exact text, confirmationRequired', waProp?.confirmationRequired === true && /Sarah Chen/.test(waProp.spoken) && /running ten minutes late/.test(waProp.spoken), waProp?.spoken ?? '');
  h.check('WA-07 proposal made NO send', sends.length === 0, `sends=${sends.length}`);
  const waYes = await lane.resolvePendingDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-send', userText: 'yes, send it' }, waDeps());
  h.check('WA-08 "yes, send it" -> adapter send called exactly once with the exact recipient + text', waYes?.executed === true && sends.length === 1 && sends[0].chatTitle === 'Sarah Chen' && sends[0].message === 'running ten minutes late' && recorded.length === 1, JSON.stringify({ sends, spoken: waYes?.spoken }));
  const waAgain = await lane.resolvePendingDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-send', userText: 'yes' }, waDeps());
  h.check('WA-09 a second yes sends nothing more', waAgain === null && sends.length === 1, `sends=${sends.length}`);

  await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-reopen', userText: 'whatsapp Mike: the truck is here' }, waDeps());
  const reopenFail = await lane.resolvePendingDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-reopen', userText: 'yes' }, waDeps({ ensureOk: false }));
  h.check('WA-10 session lost before the yes -> honest QR narration, nothing sent', reopenFail?.disposition === 'DEVICE_SESSION_REQUIRED' && /QR/.test(reopenFail.spoken) && sends.length === 1, reopenFail?.spoken ?? '');

  const gated = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-gated', userText: 'whatsapp Mike: the truck is here' }, waDeps({ sendEnabled: false }));
  h.check('WA-11 live-send switch off -> narrated with how to enable, nothing armed', gated?.disposition === 'DEVICE_LANE_DISABLED' && /SOLOMON_DEVICE_SEND_ENABLED/.test(gated.spoken) && (await lane.resolvePendingDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-gated', userText: 'yes' }, waDeps())) === null && sends.length === 1, gated?.spoken ?? '');

  const loose = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-loose', userText: 'whatsapp Mike Torres the truck is here' }, waDeps());
  h.check('WA-12 no-delimiter multi-word name resolves to the known chat and keeps it out of the text', (loose?.output as { chatTitle?: string; message?: string }).chatTitle === 'Mike Torres' && (loose?.output as { message?: string }).message === 'the truck is here', JSON.stringify(loose?.output));

  const read = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-read', userText: 'any new whatsapp messages' }, waDeps());
  h.check('WA-13 read -> spoken unread summary from the live chat list', read?.disposition === 'DEVICE_READ' && /3 unread WhatsApp messages in 2 chats/.test(read.spoken) && /Luis in Crew/.test(read.spoken), read?.spoken ?? '');
  const readOff = await lane.planVoiceDeviceTurn({ tenantId: T, userId: U, conversationId: 'wa-read2', userText: 'read my whatsapp' }, waDeps({ status: 'NONE' }));
  h.check('WA-14 read while unauthenticated -> honest QR narration', readOff?.disposition === 'DEVICE_SESSION_REQUIRED' && /QR/.test(readOff.spoken), readOff?.spoken ?? '');

  h.check('CF-01 device confirmation grammar', ['yes', 'yes, send it', 'send it', 'go ahead', 'yes click it'].every(lane.isDeviceConfirmation) && !lane.isDeviceConfirmation('yes, tell me the price'), '');

  h.finish();
}

main().catch((error) => { console.error(error); process.exit(1); });
