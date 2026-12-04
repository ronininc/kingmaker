// scripts/pack-dock-proof.mjs — the corrected battery-pack model, demonstrated end to end
// (2026-11-05). Everything below runs the REAL code in this tree against the REAL Brain
// Library data (proof/library.json, the private repo's catalog read through the access
// layer in the sockets proof):
//
//   1. UNPLUGGED: a fresh rack — six packs, none docked; the socket's candidate table
//      shows every pack unavailable, and a role dispatch serves from the library side only
//      (here: an honest refusal, nothing installed on this VM).
//   2. KEY DOCK: grok's API key is docked into a throwaway installation vault (a fixture
//      credential standing in for the owner's configure-time act) — the pack appears on
//      the table and a role dispatch draws through it (fixture provider transport).
//   3. OAUTH DOCK: Gemini docks by the REAL OAuth 2.0 dance — PKCE, state, code exchange,
//      refresh token — against a local mock of Google's published endpoints over real
//      loopback HTTP (test/fixtures/mock-google.mjs). The mock enforces PKCE; the tokens
//      land sealed in the vault; a dispatch by id carries the sealed token as Bearer.
//   4. PERMISSIONS: the pack set vs the Brain Library set, diffed in the open.
//   5. UNPLUG: both packs undocked — gone from the table, dispatch refused, vault slots
//      revoked. Nothing resident.
//
// Live-provider legs (the owner's real Google sign-in, real platform keys) are
// configure-time acts on the owner's machine and are graded as a WALL in the report.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrainSocket } from '../lib/brain-socket.mjs';
import { createBatteryRack } from '../lib/battery-packs.mjs';
import { createMockGoogle } from '../test/fixtures/mock-google.mjs';

const out = [];
const log = (...p) => { const line = p.join(' '); out.push(line); console.log(line); };
const library = JSON.parse(readFileSync(new URL('../proof/library.json', import.meta.url), 'utf8'));
const vaultDir = mkdtempSync(join(tmpdir(), 'km-vault-'));
const MSGS = [{ role: 'user', content: 'Confirm the battery in one line.' }];

log('═══ PACK DOCK PROOF — the corrected model on the real library ═══');
log(`library: ${library.models.length} models · vault: ${vaultDir} (throwaway)`);

// ── 1. Unplugged ──
const packFetch = async () => ({ ok: true, status: 200, json: async () => ({ model: 'grok-4', choices: [{ message: { content: 'One track: the pack answered through the socket.' } }], usage: { prompt_tokens: 11, completion_tokens: 9 } }) });
const rack = createBatteryRack({ vaultDir, fetchImpl: packFetch, meter: () => {} });
const socket = createBrainSocket({ library, profileClass: 24, rack });
log('\n── 1 · UNPLUGGED ──');
for (const s of rack.status()) log(`  ${s.id.padEnd(14)} login=${s.login.padEnd(11)} state=${s.state} permissions=[${s.permissions.join(', ')}]`);
const packsOnTable = socket.candidates().filter((c) => c.kind === 'battery');
log(`  socket table: ${packsOnTable.length} pack candidates, ${packsOnTable.filter((c) => c.available).length} available`);
const dry = await rack.complete('grok-api', { messages: MSGS });
log(`  draw from an undocked pack → ok=${dry.ok} reason="${dry.reason}"`);

// ── 2. Key dock ──
log('\n── 2 · KEY DOCK (grok: the provider publishes no OAuth — its key, sealed) ──');
const docked = await rack.dockWithKey('grok-api', 'fixture-key-never-real');
log(`  dockWithKey → ${JSON.stringify(docked)}`);
const grok = socket.candidates().find((c) => c.id === 'pack:grok-api');
log(`  pack:grok-api on the table: available=${grok.available} login=${grok.login}`);
const drawn = await socket.dispatch({ role: 'writer', messages: MSGS });
log(`  dispatch by role → ok=${drawn.ok} via=${drawn.via} text="${drawn.text}"`);
log(`  governance: ${drawn.governance.checked}`);

// ── 3. OAuth dock ──
log('\n── 3 · OAUTH DOCK (gemini: real OAuth 2.0 + PKCE against the mock Google) ──');
const mock = await createMockGoogle({ clientId: 'mock-desktop-client' });
const rack2 = createBatteryRack({
  vaultDir, meter: () => {},
  oauthClients: { 'gemini-api': { clientId: 'mock-desktop-client' } },
  providers: { 'gemini-api': mock.endpoints },
});
const socket2 = createBrainSocket({ library, profileClass: 24, rack: rack2 });
log(`  before sign-in: pack:gemini-api available=${socket2.candidates().find((c) => c.id === 'pack:gemini-api').available}`);
const dance = await rack2.startLoopbackLogin('gemini-api');
log(`  authorization URL (loopback redirect): ${dance.url.slice(0, 110)}…`);
const page = await fetch(dance.url);
log(`  owner-browser step → HTTP ${page.status}: "${(await page.text()).slice(0, 60)}"`);
log(`  exchange settled → ${JSON.stringify(await dance.result)}`);
log(`  after sign-in: pack:gemini-api available=${socket2.candidates().find((c) => c.id === 'pack:gemini-api').available}`);
const gem = await socket2.dispatch({ id: 'pack:gemini-api', messages: MSGS });
log(`  dispatch by id → ok=${gem.ok} via=${gem.via} text="${gem.text}" usage=${JSON.stringify(gem.usage)}`);
const genReq = mock.requests.find((q) => q.path.includes(':generateContent'));
const presented = genReq.headers.authorization.replace(/^Bearer /, '');
const fp = createHash('sha256').update(presented).digest('hex').slice(0, 12);
log(`  the API saw: POST ${genReq.path} carrying the sealed token (sha256 ${fp}…) — issued by this mock: ${mock.accessTokens.has(presented)} (drawn from the vault at dispatch)`);
await mock.close();

// ── 4. Permissions ──
log('\n── 4 · PERMISSIONS — the subset, diffed ──');
const diff = rack.permissionDiff();
log(`  shared:        [${diff.shared.join(', ')}]`);
log(`  library-only:  [${diff.libraryOnly.join(', ')}]  ← what the library streams; a pack never does`);
log(`  pack-only:     [${diff.packOnly.join(', ')}]`);
log(`  strict subset: ${diff.strictSubset}`);

// ── 5. Unplug ──
log('\n── 5 · UNPLUG ──');
await rack.undock('grok-api');
await rack2.undock('gemini-api');
log(`  grok state=${rack.status().find((s) => s.id === 'grok-api').state} · gemini state=${rack2.status().find((s) => s.id === 'gemini-api').state}`);
log(`  vault slots left: grok=${rack.vault.has('pack:grok-api:api-key')} gemini=${rack2.vault.has('pack:gemini-api:oauth')}`);
const gone = await socket.dispatch({ id: 'pack:grok-api', messages: MSGS });
log(`  dispatch to the unplugged pack → ok=${gone.ok} stage=${gone.stage} reason="${gone.reason}"`);

log('\nPROOF RUN COMPLETE');
writeFileSync(new URL('../proof/pack-dock-proof-output.txt', import.meta.url), `${out.join('\n')}\n`);
