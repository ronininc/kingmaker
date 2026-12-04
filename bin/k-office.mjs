#!/usr/bin/env node
// bin/k-office.mjs — K Office as its own program: the standalone CLI.
//
// K Office is a standalone product (see INSTALL.md): this entry runs the office — seat registry,
// seat tokens, the office ledger, the daemon runner, the kingmaker_office tool surface — on its
// own, with no Kingmaker process involved. The wires are the same ones the companion has always
// used: the office folder (seat-token store + ledger + access artifacts), the gated door in
// lib/access.mjs, and the tool registry in lib/tools.mjs. When a Kingmaker host IS present, the
// companion entry (lib/register.mjs) still adopts the office into it — interop is unchanged; this
// CLI is the office standing on its own feet, not a replacement for the host lane.
//
//   k-office status [--office <dir>]     access resolution (owner → entitled → locked) + office counts
//   k-office seats  [--office <dir>]     the seat registry, with live token counts
//   k-office tokens [--office <dir>]     minted seat tokens by state (metadata only)
//   k-office tool <name> [json-args]     answer one companion tool call (e.g. kingmaker_office)
//   k-office run [--once] [--office <dir>]
//                                        the daemon runner as a process. It NEVER mints: Kingmaker
//                                        mints the seat token and hands it over once, through the
//                                        K_OFFICE_SEAT_TOKEN environment variable.
//
// Office folder: --office, else $K_OFFICE_DIR, else the office's default home (Files/Office in
// Kingmaker's home — lib/host-home.mjs rules; K Office state stays where it has always lived so a
// standalone install and a host-adopted install are the same office).
import { resolveOfficeAccess } from '../lib/access.mjs';
import { defaultOfficeDir, officeManifest, openOfficeStore } from '../lib/k-office.mjs';
import { createRunner } from '../lib/runner.mjs';
import { dispatchTool, toolInventory } from '../lib/tools.mjs';

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const officeDir = () => flag('--office') ?? process.env.K_OFFICE_DIR ?? defaultOfficeDir();
const out = (v) => console.log(JSON.stringify(v, null, 2));

async function status() {
  const dir = officeDir();
  const access = await resolveOfficeAccess({ dir });
  const store = openOfficeStore(dir);
  const tokens = store.listTokens();
  out({
    program: 'k-office',
    office: dir,
    access: access.mode ?? 'locked',
    ...(access.mode ? {} : { refusals: access.refusals }),
    seats: officeManifest(store).seats.length,
    tokens: {
      active: tokens.filter((t) => t.state === 'active').length,
      expired: tokens.filter((t) => t.state === 'expired').length,
      revoked: tokens.filter((t) => t.state === 'revoked').length,
    },
    tools: toolInventory().map((t) => t.name),
  });
}

function seats() {
  const store = openOfficeStore(officeDir());
  out({ seats: officeManifest(store).seats });
}

function tokens() {
  const store = openOfficeStore(officeDir());
  out({ tokens: store.listTokens(), note: 'Token metadata only — token strings and the office secret never leave the office.' });
}

async function tool() {
  const name = args[1];
  if (!name) { console.error('usage: k-office tool <name> [json-args]'); process.exitCode = 2; return; }
  let toolArgs = {};
  if (args[2]) {
    try { toolArgs = JSON.parse(args[2]); } catch { console.error('tool args must be a JSON object'); process.exitCode = 2; return; }
  }
  const res = await dispatchTool(name, toolArgs, { officeDir: officeDir() });
  console.log(res.content.map((c) => c.text).join('\n'));
}

async function run() {
  // The runner's discipline is scripts/runner.mjs's, unchanged: the token arrives from the
  // environment, minted by Kingmaker; a refused token means every job is refused and ledgered.
  const token = process.env.K_OFFICE_SEAT_TOKEN;
  if (!token) {
    console.error('K_OFFICE_SEAT_TOKEN is not set. Kingmaker mints the seat token; the runner never does.');
    process.exitCode = 2;
    return;
  }
  const dir = officeDir();
  const store = openOfficeStore(dir);
  const runner = createRunner({ store, token });
  const held = store.verify(token);
  if (!held.ok) {
    console.error(`seat token refused: ${held.reason} — every job this runner is offered will be refused and ledgered.`);
  } else {
    console.log(`k-office runner: seat ${held.claims.seat}, caps [${held.claims.caps.join(', ')}], office ${dir}`);
  }
  if (args.includes('--once')) {
    out(await runner.tick());
  } else {
    runner.start({ intervalMs: Math.max(50, Number(process.env.K_OFFICE_POLL_MS ?? 1000) || 1000) });
    const off = () => { runner.stop(); process.exit(0); };
    process.on('SIGINT', off);
    process.on('SIGTERM', off);
  }
}

const USAGE = 'usage: k-office status|seats|tokens [--office <dir>] | k-office tool <name> [json-args] | k-office run [--once] [--office <dir>]';
if (cmd === 'status') await status();
else if (cmd === 'seats') seats();
else if (cmd === 'tokens') tokens();
else if (cmd === 'tool') await tool();
else if (cmd === 'run') await run();
else { console.log(USAGE); process.exitCode = cmd ? 2 : 0; }
