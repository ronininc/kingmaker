// The Ronin CRM token lives ONLY in Solomon's credentials vault and arrives through the governed
// API-key handoff ("connect my CRM"). The owner never edits .env.
//
//   CAT    the handoff catalog has ronin-crm (hosts, page, live-web service, vault row, capability)
//   POL    desktop/live-web-workspace-policy.mjs mirrors it; the shell's clipboard shape matches the server's
//   SHAPE  only a CRM "Issue Solomon token" value (ronin_solomon_ + 64 hex) is accepted
//   VOICE  "connect my CRM" starts it; CRM questions/captures/"connect the CRM to X" do not
//   SEAL   the seal writes the exact JSON the MCP client reads, under ronin-crm-mcp, fingerprint = token last 4
//   READ   with the vault reader wired and env EMPTY, resolveRoninCrm('primary') is non-null with the secret and
//          null without it; every release is audited; readiness never decrypts
//   PROBE  the live probe classifies ok / 401 / 403 / CRM denial, with the sealed bearer
//   FLOW   start → capture → seal → confirm runs end to end (registry + real readiness probe path, no egress)
//   TEXT   no user-facing string tells the operator to set RONIN_CRM_MCP_TOKEN
//
// The canary token is never printed: details carry lengths, states and last-4 only.
// Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/ronin-crm-vault-handoff/run.ts

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

process.env.NODE_ENV = 'test';
initMetaGovernanceTestRuntime('ronin-crm-vault-handoff-');
// No env token, no approved CRM channel: the vault is the only source and nothing may leave the machine.
delete process.env.RONIN_CRM_MCP_TOKEN;
delete process.env.RONIN_CRM_MCP_URL;
delete process.env.RONIN_CRM_TENANT;
process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = '';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TENANT = 'primary';
const hex = (n: number) => randomBytes(n).toString('hex');
const TOKEN = `ronin_solomon_${hex(32)}`;
const TOKEN_LAST4 = TOKEN.slice(-4);

const egress: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  egress.push(new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).host);
  return new Response('{"error":"network disabled in test"}', { status: 503 });
}) as typeof fetch;

const h = createResultsHarness('RONIN CRM — token in the vault via the key handoff (no .env)');
h.start();

async function main(): Promise<void> {
  const [
    storage, tenants, vault, probes, catalog, handoff, crmMcp, readinessRoute, readiness, registryBridge, policy, shell, routeDispatch, importLane,
  ] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/credentials-vault.js'),
    import('../../server/src/connectors/live-capability-probes.js'),
    import('../../server/src/connectors/api-key-handoff-catalog.js'),
    import('../../server/src/runtime/api-key-handoff.js'),
    import('../../server/src/runtime/ronin-crm-mcp.js'),
    import('../../server/src/routes/connector-capability-readiness.js'),
    import('../../server/src/connectors/capability-readiness.js'),
    import('../../server/src/runtime/vault-service-registry-bridge.js'),
    import('../../desktop/live-web-workspace-policy.mjs'),
    import('../../desktop/key-handoff.mjs'),
    import('../../server/src/runtime/route-dispatch.js'),
    import('../../server/src/runtime/crm-import-lane.js'),
  ]);
  storage.initDb();
  try { tenants.createTenant(TENANT, 'Ronin CRM vault tenant'); } catch { /* exists */ }

  // ── CAT ────────────────────────────────────────────────────────────────────
  const crm = catalog.apiKeyHandoffProvider('ronin-crm');
  h.check('CAT-01 catalog has the ronin-crm provider', !!crm && crm.label === 'Ronin CRM' && crm.keyNoun === 'Solomon CRM token', crm ? `${crm.label} / ${crm.keyNoun}` : 'missing');
  h.check('CAT-02 only www.ronininc.org, shown by key-ronin-crm', JSON.stringify(crm?.allowedHosts) === JSON.stringify(['www.ronininc.org']) && crm?.liveWebService === 'key-ronin-crm', `${crm?.allowedHosts} ${crm?.liveWebService}`);
  h.check('CAT-03 the page is the CRM admin Connections tab (hash-routed)', crm?.keyPageUrl === 'https://www.ronininc.org/admin/#connections', String(crm?.keyPageUrl));
  h.check('CAT-04 sealed under ronin-crm-mcp — the row the CRM client reads', crm?.vaultService === 'ronin-crm-mcp' && crmMcp.RONIN_CRM_VAULT_SERVICE === 'ronin-crm-mcp', String(crm?.vaultService));
  const contract = (readinessRoute as any).probeAndRecordCapability;
  h.check('CAT-05 its capability is registered for a live probe (ronin.crm.read)', crm?.capabilityId === 'ronin.crm.read' && typeof contract === 'function', String(crm?.capabilityId));
  h.check('CAT-06 guidance names the real admin path', /Solomon & Kingmaker/.test(crm?.guidance ?? '') && /Issue Solomon token/.test(crm?.guidance ?? '') && crm?.startPhrase === 'connect my CRM', crm?.guidance ?? '');
  h.check('CAT-07 the public description lists it for Settings → Connectors', catalog.listApiKeyHandoffProviders().map((p: any) => catalog.describeApiKeyHandoffProvider(p)).some((d: any) => d.id === 'ronin-crm' && d.liveWebService === 'key-ronin-crm' && !('seal' in d) && !('validate' in d)), 'describe');

  // ── POL ────────────────────────────────────────────────────────────────────
  const view = policy.keyHandoffLiveWebService('key-ronin-crm');
  h.check('POL-01 desktop policy mirrors the catalog (url + hosts + keyHandoff)', !!view && view.startUrl === crm?.keyPageUrl && JSON.stringify([...view.allowedHosts]) === JSON.stringify([...crm!.allowedHosts]) && view.keyHandoff === true, view ? `${view.startUrl} ${[...view.allowedHosts]}` : 'missing');
  h.check('POL-02 its own persistent partition, not the live CRM session', view?.partition === 'persist:solomon-key-ronin-crm', String(view?.partition));
  h.check('POL-03 the renderer cannot resolve the key page', policy.liveWebService('key-ronin-crm') === null, 'shell-only');
  h.check('POL-04 every catalog provider has a mirrored page and a shell clipboard shape', catalog.listApiKeyHandoffProviders().every((p: any) => {
    const v = policy.keyHandoffLiveWebService(p.liveWebService);
    return v && v.startUrl === p.keyPageUrl && JSON.stringify([...v.allowedHosts]) === JSON.stringify([...p.allowedHosts]) && p.id in shell.KEY_HANDOFF_SHAPES;
  }), catalog.listApiKeyHandoffProviders().map((p: any) => p.id).join(','));

  // ── SHAPE ──────────────────────────────────────────────────────────────────
  const samples: Array<[string, string, boolean]> = [
    ['a minted Solomon token', TOKEN, true],
    ['the token with stray whitespace', `  ${TOKEN}\n`, true],
    ['a Kingmaker token', `ronin_king_${hex(32)}`, false],
    ['a Muse token', `ronin_muse_${hex(32)}`, false],
    ['a truncated token', TOKEN.slice(0, 60), false],
    ['a GitHub token', `ghp_${'A'.repeat(36)}`, false],
    ['prose', 'shopping list: eggs, milk', false],
  ];
  const shapeRows = samples.map(([label, value, want]) => ({ label, want, server: probes.validateRoninCrmToken(value).ok, shell: shell.clipboardLooksLikeKey('ronin-crm', value) }));
  h.check('SHAPE-01 server accepts only ronin_solomon_ + 64 hex', shapeRows.every((r) => r.server === r.want), shapeRows.filter((r) => r.server !== r.want).map((r) => r.label).join(', ') || 'all as expected');
  h.check('SHAPE-02 the desktop shell agrees (it never sends a non-token)', shapeRows.every((r) => r.shell === r.want), shapeRows.filter((r) => r.shell !== r.want).map((r) => r.label).join(', ') || 'all as expected');
  h.check('SHAPE-03 a rejection reason never echoes the value', !JSON.stringify(probes.validateRoninCrmToken(`ronin_king_${'f'.repeat(64)}`)).includes('f'.repeat(16)), 'reason only');

  // ── VOICE ──────────────────────────────────────────────────────────────────
  const opened: any[] = [];
  const unsubscribe = handoff.subscribeKeyHandoffDirectives((d: any) => { if (d.op === 'open') opened.push(d); });
  const startsCrm = (transcript: string) => {
    const before = opened.length;
    const plan = handoff.planApiKeyHandoffTurn({ tenantId: TENANT, conversationId: 'voice-probe', transcript });
    const active = handoff.activeKeyHandoff(TENANT);
    const started = plan.handled && opened.length === before + 1 && opened[opened.length - 1].provider === 'ronin-crm' && active?.provider === 'ronin-crm';
    if (active) handoff.cancelKeyHandoff({ tenantId: TENANT, handoffId: active.id });
    return { started, handled: plan.handled, spoken: plan.spoken ?? '' };
  };
  const yes = ['connect my CRM', 'Solomon, connect Ronin CRM', 'can you connect to the CRM?', 'reconnect my crm', 'get me a new CRM token', 'connect ronin inc crm'];
  const yesRows = yes.map((t) => ({ t, ...startsCrm(t) }));
  h.check('VOICE-01 "connect my CRM" and friends start the ronin-crm handoff', yesRows.every((r) => r.started), yesRows.filter((r) => !r.started).map((r) => r.t).join(' | ') || yes.length + ' phrasings');
  const first = yesRows[0];
  h.check('VOICE-02 the opened page is the CRM admin via key-ronin-crm', opened.every((d) => d.liveWebService === 'key-ronin-crm' && d.keyPageUrl === 'https://www.ronininc.org/admin/#connections') && /Ronin CRM key page/.test(first.spoken) && /Issue Solomon token/.test(first.spoken), first.spoken.slice(0, 120));
  const no = ['add Maria Lopez to the CRM', 'is my CRM connected?', 'connect the CRM to Gmail', 'show my crm', "how's my pipeline?", 'add Maria to the CRM as a key account', 'disconnect my crm', 'what is a CRM token'];
  const noRows = no.map((t) => ({ t, handled: handoff.planApiKeyHandoffTurn({ tenantId: TENANT, conversationId: 'voice-probe', transcript: t }).handled }));
  h.check('VOICE-03 CRM questions, captures and "connect the CRM to X" are not claimed', noRows.every((r) => !r.handled), noRows.filter((r) => r.handled).map((r) => r.t).join(' | ') || `${no.length} left alone`);
  h.check('VOICE-04 GitHub/Stripe phrasing still routes to its own provider', (() => {
    const before = opened.length;
    handoff.planApiKeyHandoffTurn({ tenantId: TENANT, conversationId: 'voice-probe', transcript: 'get me a GitHub API key' });
    const a = handoff.activeKeyHandoff(TENANT);
    const okGithub = opened.length === before + 1 && a?.provider === 'github';
    if (a) handoff.cancelKeyHandoff({ tenantId: TENANT, handoffId: a.id });
    return okGithub;
  })(), 'github');

  // ── READ (before any seal): reader wired, env empty, vault empty → inert ────
  probes.wireRoninCrmVaultReader();
  const EMPTY_ENV = {} as NodeJS.ProcessEnv;
  h.check('READ-01 env empty + vault empty → not configured, resolveRoninCrm null', !crmMcp.isRoninCrmConfigured(EMPTY_ENV) && crmMcp.resolveRoninCrm(TENANT, EMPTY_ENV) === null && !probes.isRoninCrmConfiguredFor(TENANT, EMPTY_ENV), 'inert');

  // ── SEAL (through the real handoff: start → "got it" → seal) ────────────────
  let connectionEvents = 0;
  const offEvents = crmMcp.onRoninCrmConnectionChanged(() => { connectionEvents += 1; });
  crmMcp.rememberRoninContactNames(['Stale Old Contact']);
  const started = handoff.startKeyHandoff({ tenantId: TENANT, provider: 'ronin-crm', conversationId: 'conv-crm' });
  if (!started.ok) throw new Error(`start failed: ${(started as any).reason}`);
  handoff.requestKeyCapture({ tenantId: TENANT, handoffId: started.handoff.id });
  const sealed = handoff.sealCapturedKey({ tenantId: TENANT, handoffId: started.handoff.id, secret: TOKEN });
  h.check('SEAL-01 sealed, fingerprint is the TOKEN\'s last 4, Solomon asks before connecting', sealed.handoff.state === 'SEALED_AWAITING_CONFIRM' && sealed.fingerprint.last4 === TOKEN_LAST4 && /Want me to connect Ronin CRM/.test(sealed.handoff.spoken), `${sealed.handoff.state} ending ${sealed.fingerprint.last4}`);
  const rows = vault.listCredentialMetadata('ronin-crm-mcp');
  const row = rows.find((m: any) => m.account === TENANT);
  h.check('SEAL-02 one live vault row under ronin-crm-mcp for the owner tenant', rows.length === 1 && !!row && row.service === 'ronin-crm-mcp' && !row.revokedAt, `${rows.length} row(s) ${row?.service}/${row?.account}`);
  h.check('SEAL-03 metadata holds no key material; its fingerprint is the token last 4', !!row && !JSON.stringify(row).includes(TOKEN) && !JSON.stringify(row).includes(TOKEN.slice(14, 40)) && (row.metadata as any)?.fingerprint?.last4 === TOKEN_LAST4, `last4 ${(row?.metadata as any)?.fingerprint?.last4}`);
  const released = vault.getCredentialForInjection({ service: 'ronin-crm-mcp', account: TENANT, actorId: 'ronin-crm-vault-test', purpose: 'test-verify-shape' }).secret;
  const expected = JSON.stringify({ serverUrl: 'https://www.ronininc.org/mcp/solomon', headers: { Authorization: `Bearer ${TOKEN}` } });
  h.check('SEAL-04 the sealed secret is EXACTLY the JSON parseMcpServerConfig expects', released === expected, `${released.length} chars, equal=${released === expected}`);
  const { parseMcpServerConfig } = await import('../../server/src/runtime/generic-mcp-connector.js');
  const parsed = parseMcpServerConfig(released);
  h.check('SEAL-05 it parses to the ronininc.org MCP with the bearer', parsed?.serverUrl === 'https://www.ronininc.org/mcp/solomon' && parsed?.headers?.Authorization === `Bearer ${TOKEN}`, String(parsed?.serverUrl));
  h.check('SEAL-06 the seal reset the warm state (event fired, stale known names dropped)', connectionEvents === 1 && crmMcp.knownRoninContactIn('tell me about Stale Old Contact') === null, `events=${connectionEvents}`);

  // ── READ (after the seal): env empty, vault holds it ─────────────────────────
  const accessBefore = vault.listVaultAccessLog(500).filter((a: any) => a.actorId === 'ronin-crm-connector').length;
  const configured = crmMcp.isRoninCrmConfigured(EMPTY_ENV);
  const accessAfterPresence = vault.listVaultAccessLog(500).filter((a: any) => a.actorId === 'ronin-crm-connector').length;
  h.check('READ-02 "configured?" answers from vault metadata — no decrypt, no release', configured === true && accessAfterPresence === accessBefore, `configured=${configured} releases ${accessBefore}→${accessAfterPresence}`);
  const client = crmMcp.resolveRoninCrm(TENANT, EMPTY_ENV);
  const accessAfterResolve = vault.listVaultAccessLog(500).filter((a: any) => a.actorId === 'ronin-crm-connector');
  h.check('READ-03 env EMPTY + vault secret → resolveRoninCrm(primary) is a live client', client !== null && client.label === crmMcp.RONIN_CRM_LABEL, client ? client.label : 'null');
  h.check('READ-04 the release was lazy and audited (connector actor, transport purpose)', accessAfterResolve.length === accessBefore + 1 && accessAfterResolve[0].purpose === 'connector-transport' && accessAfterResolve[0].service === 'ronin-crm-mcp', `${accessAfterResolve.length - accessBefore} release(s)`);
  const cfg = crmMcp.resolveRoninCrmConfig(EMPTY_ENV, () => probes.readRoninCrmVaultSecret(TENANT));
  h.check('READ-05 the config the client uses carries the sealed bearer', cfg?.headers?.Authorization === `Bearer ${TOKEN}` && cfg?.serverUrl === 'https://www.ronininc.org/mcp/solomon', String(cfg?.serverUrl));
  h.check('READ-06 a non-owner tenant never reaches the CRM', crmMcp.resolveRoninCrm('someone-else', EMPTY_ENV) === null && !probes.isRoninCrmConfiguredFor('someone-else', EMPTY_ENV), 'owner only');
  h.check('READ-07 env stays an optional override (dev/headless) ahead of the vault', crmMcp.resolveRoninCrmConfig({ RONIN_CRM_MCP_TOKEN: 'dev-tok' } as NodeJS.ProcessEnv, () => released)?.headers?.Authorization === 'Bearer dev-tok', 'env first');
  let sealOther = '';
  try { probes.storeRoninCrmCredential({ tenantId: 'someone-else', token: `ronin_solomon_${hex(32)}`, actorId: 't' }); } catch (error) { sealOther = (error as Error).message; }
  h.check('READ-08 only the owner tenant may key the CRM', sealOther === 'RONIN_CRM_OWNER_TENANT_ONLY' && vault.listCredentialMetadata('ronin-crm-mcp').length === 1, sealOther || 'sealed!');

  // ── PROBE (fake MCP caller; the sealed bearer is what it presents) ───────────
  const seen: string[] = [];
  const caller = (reply: any) => (config: any) => { seen.push(String(config.headers?.Authorization ?? '')); return { callTool: async () => reply }; };
  const okReply = { ok: true, isError: false, error: null, result: { content: [{ type: 'text', text: JSON.stringify({ contacts_by_status: [{ status: 'lead', n: 2 }], pipeline: [] }) }] } };
  const pOk = await probes.probeRoninCrmRead(TENANT, { env: EMPTY_ENV, caller: caller(okReply) });
  h.check('PROBE-01 situation_report answers → ok, with the sealed bearer', pOk.verdict === 'ok' && seen[0] === `Bearer ${TOKEN}`, `${pOk.verdict} bearerMatches=${seen[0] === `Bearer ${TOKEN}`}`);
  const p401 = await probes.probeRoninCrmRead(TENANT, { env: EMPTY_ENV, caller: caller({ ok: false, isError: true, result: null, error: 'MCP_HTTP_401' }) });
  const p403 = await probes.probeRoninCrmRead(TENANT, { env: EMPTY_ENV, caller: caller({ ok: false, isError: true, result: null, error: 'MCP_HTTP_403' }) });
  const pDenied = await probes.probeRoninCrmRead(TENANT, { env: EMPTY_ENV, caller: caller({ ok: true, isError: true, result: { content: [{ type: 'text', text: 'forbidden' }] }, error: null }) });
  const pJunk = await probes.probeRoninCrmRead(TENANT, { env: EMPTY_ENV, caller: caller({ ok: true, isError: false, result: { content: [{ type: 'text', text: '"hello"' }] }, error: null }) });
  h.check('PROBE-02 401 → blocked(auth); 403 / CRM denial → blocked(scope); junk → error', p401.verdict === 'blocked' && p401.dimension === 'auth' && p403.verdict === 'blocked' && p403.dimension === 'scope' && pDenied.verdict === 'blocked' && pDenied.dimension === 'scope' && pJunk.verdict === 'error', [p401, p403, pDenied, pJunk].map((p) => `${p.verdict}/${p.dimension}`).join(' '));
  const echoed = await probes.probeRoninCrmRead(TENANT, { env: EMPTY_ENV, caller: () => ({ callTool: async () => { throw new Error(`boom Bearer ${TOKEN}`); } }) });
  h.check('PROBE-03 a transport error that echoes the token is redacted', echoed.verdict === 'error' && !String(echoed.error).includes(TOKEN) && String(echoed.error).includes('[redacted]'), 'redacted');

  // ── FLOW: "yes" → registry + the REAL readiness probe path (network refused by policy) ─
  const egressBefore = egress.length;
  const done = await handoff.confirmKeyHandoffConnect({ tenantId: TENANT, handoffId: started.handoff.id, operatorConfirmed: true });
  const reg = registryBridge.getRegisteredVaultService('ronin-crm-mcp', TENANT);
  const snap = readiness.getCapabilityReadiness(TENANT, 'ronin-crm', 'ronin.crm.read');
  h.check('FLOW-01 confirm registers the vault row (no VAULT_REGISTRATION_MISSING)', !!reg && done.result?.reason !== 'the key did not register', `${reg?.serviceId ?? 'none'} reason=${done.result?.reason}`);
  h.check('FLOW-02 the real ronin.crm.read probe ran and was recorded', !!snap && snap.capabilityId === 'ronin.crm.read' && snap.configured === true, `${snap?.state} configured=${snap?.configured}`);
  h.check('FLOW-03 with the crm channel unapproved it fails closed — no egress, honest retry phrase', done.state === 'CONNECT_FAILED' && egress.length === egressBefore && /say "connect my CRM" to replace it/.test(done.spoken), `${done.state} egress=${egress.length - egressBefore}: ${done.spoken.slice(0, 110)}`);
  const pre = readiness.deriveCapabilityReadiness({ descriptor: { connectorId: 'ronin-crm', capabilityId: 'ronin.crm.read', kind: 'read', lane: 'live', adapterVersion: 'x', tenantId: TENANT, ttlMs: 1 }, configured: probes.isRoninCrmConfiguredFor(TENANT, EMPTY_ENV) });
  h.check('FLOW-04 the Connectors card reads CONFIGURED_UNVERIFIED before a probe (never READY from config)', pre.state === 'CONFIGURED_UNVERIFIED', pre.state);

  // ── TEXT: nothing tells the operator to set RONIN_CRM_MCP_TOKEN ──────────────
  (crmMcp as any).__setRoninCrmForTests(null);
  importLane.__setCrmImportResolverForTests(() => null);
  const spoken = [
    (await routeDispatch.planRoute('crm', { tenantId: TENANT, userId: 'op', conversationId: 'c1', transcript: "how's my pipeline?" } as never) as any).spoken,
    (await routeDispatch.planRoute('crm', { tenantId: TENANT, userId: 'op', conversationId: 'c2', transcript: 'import my leads csv into the crm' } as never) as any).spoken,
    ((await importLane.proposeCrmImport({ tenantId: TENANT, requestedBy: 'op', rows: [{ email: 'e@x.invalid' }], sourceLabel: 's' })) as any).reason,
  ];
  const fr = await import('../../server/src/runtime/feature-readiness.js');
  const crmReadiness = fr.deriveServerFeatureReadiness({ env: {}, godsEyeInstalled: false, ollamaReady: false, codegenModel: '', blenderBin: null, godotBin: null, crmConfigured: false, ghostConfigured: false, macControlEnabled: false }).crm;
  spoken.push(crmReadiness.state === 'FAILED' ? `${crmReadiness.cause} ${crmReadiness.fix}` : '');
  (crmMcp as any).__setRoninCrmForTests(undefined);
  importLane.__setCrmImportResolverForTests(null);
  h.check('TEXT-01 every not-connected answer says "connect my CRM" and the vault — never RONIN_CRM_MCP_TOKEN or .env', spoken.every((s) => /connect my CRM/.test(s) && /vault/.test(s) && !/RONIN_CRM_MCP_TOKEN|\.env\b/.test(s)), spoken.map((s) => String(s).slice(0, 60)).join(' | '));

  // Static: no string literal anywhere in shipped source (git-tracked; build output excluded) names the env
  // var as something to set.
  const files = execFileSync('git', ['ls-files', '-z', '--', 'server/src', 'app/src', 'desktop', 'scripts'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter((f) => /\.(?:ts|tsx|mjs|cjs|js)$/.test(f)).map((f) => join(ROOT, f));
  const offenders: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (!text.includes('RONIN_CRM_MCP_TOKEN')) continue;
    for (const literal of text.match(/'[^'\n]*RONIN_CRM_MCP_TOKEN[^'\n]*'|"[^"\n]*RONIN_CRM_MCP_TOKEN[^"\n]*"|`[^`\n]*RONIN_CRM_MCP_TOKEN[^`\n]*`/g) ?? []) {
      const body = literal.slice(1, -1).trim();
      // Reading the variable by name, or labelling it as the dev override, is not an instruction to the owner.
      if (body === 'RONIN_CRM_MCP_TOKEN' || /override/i.test(body)) continue;
      offenders.push(`${relative(ROOT, file)}: ${body.slice(0, 80)}`);
    }
  }
  h.check('TEXT-02 no shipped string tells the operator to set RONIN_CRM_MCP_TOKEN', offenders.length === 0 && files.length > 100, offenders.slice(0, 4).join(' | ') || `${files.length} files scanned`);

  offEvents();
  unsubscribe();
  vault.__closeVaultForTests();
  globalThis.fetch = realFetch;
  h.finish();
  process.exit(0);
}

main().catch((error) => {
  console.error('RONIN CRM VAULT HANDOFF TEST CRASHED:', error instanceof Error ? String(error.stack).split(TOKEN).join('[token]') : error);
  process.exit(1);
});
