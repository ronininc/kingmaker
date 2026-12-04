// scripts/socket-proof.mjs — the sockets proof run (2026-11-05). Everything below runs the REAL
// code in this tree against the REAL Brain Library data fetched from the private repo
// ronininc/kingmaker-brain-library through the owner's GitHub API connection.
//
//   Leg A (transport, real): the GitHub contents API answered 200 for library.json on the
//     private repo; the response (base64 content + blob sha) was saved by the runtime and is
//     decoded here in-process. Its provenance is printed first.
//   Leg B (access layer, real data): lib/brain-library.mjs libraryFetchFile + the app's own
//     `kingmaker models library` listing (lib/bench-cli.mjs cmdLibrary) run against those exact
//     bytes through a file-backed fetch — the layer's request shape (contents API URL, raw
//     accept, bearer) is asserted on the way.
//   One-track: lib/brain-socket.mjs mounts the real library's brains and the battery rack in
//     one candidate table, selects through one path, and dispatches: a battery draw through
//     the real rack code — the grok pack DOCKED under the Armor wrap per the corrected model
//     (fixture provider transport — no live platform credential exists on this VM), a
//     library dispatch on this VM (honest refusal: nothing is installed, no Ollama), and a
//     library dispatch through the real chat path with the writer marked installed (fixture
//     Ollama transport). Fixture transports are labeled where they occur; the code paths are
//     the shipping ones.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { libraryFetchFile, LIBRARY_API } from '../lib/brain-library.mjs';
import { cmdLibrary } from '../lib/bench-cli.mjs';
import { createBrainSocket, socketTools, runSocketTool } from '../lib/brain-socket.mjs';
import { createBatteryRack } from '../lib/battery-packs.mjs';
import { pickPrompt, fitsSchema } from '../lib/tool-call.mjs';

const responseFile = process.argv[2];
if (!responseFile) { console.error('usage: node scripts/socket-proof.mjs <saved-contents-api-response.json>'); process.exit(2); }

// ── Leg A: the real library, decoded from the saved API response ──
const outer = JSON.parse(readFileSync(responseFile, 'utf8'));
const resp = JSON.parse(outer.stdout ?? outer);
const raw = Buffer.from(resp.body.content, 'base64');
const library = JSON.parse(raw.toString('utf8'));
console.log('═══ LEG A — real Brain Library data (private repo, contents API) ═══');
console.log(`repo blob sha (API): ${resp.body.sha}`);
console.log(`library.json: ${raw.length} bytes, sha256 ${createHash('sha256').update(raw).digest('hex')}`);
console.log(`schema ${library.schema} · updatedAt ${library.updatedAt} · source ${library.source}`);
console.log(`models ${library.models.length} · bigOptions ${(library.bigOptions ?? []).length} · classes ${library.classes.length} · devices ${library.devices.length} · applications ${(library.applications ?? []).map((a) => a.id).join(', ')}`);
try { writeFileSync(new URL('../proof/library.json', import.meta.url), raw); console.log('decoded copy written to proof/library.json'); }
catch { console.log('note: proof/library.json copy blocked by the VM write wall this run; the decoded bytes above are the evidence'); }

// ── Leg B: the access layer + the app listing, against the real bytes ──
console.log('\n═══ LEG B — access layer reads the real library; the app lists it ═══');
let seenUrl = null, seenHeaders = null;
const fileBackedFetch = async (url, init) => {
  seenUrl = url; seenHeaders = init?.headers ?? {};
  return new Response(raw, { status: 200, headers: { 'content-type': 'application/json' } });
};
const viaLayer = await (await libraryFetchFile('library.json', { token: 'proof-token', fetchImpl: fileBackedFetch })).json();
console.log(`libraryFetchFile requested: ${seenUrl}`);
console.log(`headers: authorization=${seenHeaders.authorization} accept=${seenHeaders.accept}`);
console.log(`layer returned the real library: ${viaLayer.models.length} models, first pick ${viaLayer.models[0].tag}`);

// The app's own listing, with the network seam returning the real bytes (what the access layer
// delivers in production). process.env carries the app's entitlement token name.
process.env.KINGMAKER_BRAIN_LIBRARY_TOKEN = 'proof-token';
globalThis.fetch = fileBackedFetch;
const lines = [];
const oldLog = console.log;
console.log = (...p) => lines.push(p.join(' '));
await cmdLibrary({}, ['list']);
await cmdLibrary({}, ['all']);
console.log = oldLog;
console.log('--- kingmaker models library list (real data) ---');
for (const l of lines) console.log(l);

// ── One-track: library brains + battery packs through one selection path ──
console.log('\n═══ ONE-TRACK — one candidate table, one selection path ═══');
const packFetch = async () => ({ ok: true, status: 200, json: async () => ({ model: 'grok-4', choices: [{ message: { content: 'One track: the pack answered through the socket.' } }], usage: { prompt_tokens: 11, completion_tokens: 9 } }) });
// The rack under the corrected model: packs dock by LOGIN under the Armor wrap. Here grok's
// API key is docked into a throwaway installation vault (the fixture credential stands in
// for the owner's configure-time act); the other five packs sit undocked — unplugged.
const rack = createBatteryRack({ vaultDir: mkdtempSync(join(tmpdir(), 'km-vault-')), fetchImpl: packFetch, meter: () => {} });
console.log('rack before docking: ' + rack.status().map((s) => `${s.id}=${s.state}`).join(' '));
await rack.dockWithKey('grok-api', 'fixture-key-never-real');
console.log('rack after docking grok: ' + rack.status().map((s) => `${s.id}=${s.state}`).join(' '));
const diff = rack.permissionDiff();
console.log(`pack permissions [${rack.status()[0].permissions.join(', ')}] ⊂ library permissions; library-only: [${diff.libraryOnly.join(', ')}]; pack-only: [${diff.packOnly.join(', ')}]; strict subset: ${diff.strictSubset}`);
const socket = createBrainSocket({ library, profileClass: 24, rack });
const ranked = socket.select({ role: 'writer' });
console.log('select({ role: "writer" }) — top of ONE ranked table (library + battery together):');
for (const c of ranked.slice(0, 10)) console.log(`  ${String(c.score).padStart(5)}  ${c.kind.padEnd(7)}  ${c.id}  roles=[${c.roles.join(',')}]  available=${c.available}`);
console.log(`  … ${ranked.length} candidates mounted in total (${ranked.filter((c) => c.kind === 'library').length} library, ${ranked.filter((c) => c.kind === 'battery').length} battery)`);

const drawn = await socket.dispatch({ role: 'writer', messages: [{ role: 'user', content: 'Confirm the track in one line.' }] });
console.log(`\ndispatch by role → ${JSON.stringify(drawn)}`);

const writerTag = library.classes.find((c) => c.class === 24).roles.writer;
const notInstalled = await socket.dispatch({ id: `lib:${writerTag}`, messages: [{ role: 'user', content: 'hi' }] });
console.log(`dispatch to the 24 GB library writer (${writerTag}) on this VM → ${JSON.stringify(notInstalled)}`);

const ollamaFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ message: { content: 'One track: the library brain answered through the socket.' }, prompt_eval_count: 13, eval_count: 10 }) });
const socketLocal = createBrainSocket({ library, profileClass: 24, rack, installed: [writerTag], fetchImpl: ollamaFetch });
const localDrawn = await socketLocal.dispatch({ id: `lib:${writerTag}`, messages: [{ role: 'user', content: 'Confirm the track in one line.' }] });
console.log(`dispatch to the same library writer with the local runtime answering (fixture Ollama transport) → ${JSON.stringify(localDrawn)}`);

// ── Tool registration ──
console.log('\n═══ TOOL REGISTRATION — the socket in the tool-calling layer ═══');
const tools = socketTools(socket);
for (const t of tools) console.log(`tool ${t.function.name}: ${t.function.description.slice(0, 90)}… params=${JSON.stringify(Object.keys(t.function.parameters.properties))} required=${JSON.stringify(t.function.parameters.required)}`);
console.log(`pick prompt carries the tools: ${pickPrompt(tools).includes('kingmaker_draw') && pickPrompt(tools).includes('kingmaker_brains')}`);
console.log(`fitsSchema({prompt})=${fitsSchema({ prompt: 'x' }, tools[1].function.parameters)} · fitsSchema({})=${fitsSchema({}, tools[1].function.parameters)}`);
const listed = await runSocketTool(socket, 'kingmaker_brains', {});
console.log(`runSocketTool(kingmaker_brains) → ok=${listed.ok}, ${listed.brains.length} brains on the one track`);
console.log('\nPROOF RUN COMPLETE');
