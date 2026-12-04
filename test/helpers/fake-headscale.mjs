#!/usr/bin/env node
// test/helpers/fake-headscale.mjs — a FAKE headscale binary for tests. It is not headscale, contains no
// headscale code, and mints only clearly-fake keys (hskey-auth-FAKE…). It speaks exactly the CLI surface
// lib/headscale.mjs calls, in the PINNED release's shapes (mirrored from the vendored 0.29.6 binary):
//   [--config C] users create <name>                      → records the user (ids are 1-based, in
//                                                           creation order); a second create fails on
//                                                           the name's UNIQUE constraint, like the real one
//   [--config C] users list -o json                       → [{ "id": 1, "name": "<name>" }, …]
//   [--config C] preauthkeys create --user <numeric ID>   → prints one hskey-auth-FAKE… line; a NAME
//                                                           where the ID goes is refused (ParseUint),
//                                                           and an unknown ID is refused, like the real one
//   [--config C] serve                                    → prints the listening line, then stays up until killed
//   [--config C] version                                  → prints a fake version
// State persists in FAKE_HEADSCALE_STATE (a JSON file); every invocation appends its argv to
// FAKE_HEADSCALE_CALLS (one JSON array per line) so tests can count what activation actually ran.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const stateFile = process.env.FAKE_HEADSCALE_STATE;
const callsFile = process.env.FAKE_HEADSCALE_CALLS;
const argv = process.argv.slice(2);
if (callsFile) { try { appendFileSync(callsFile, `${JSON.stringify(argv)}\n`); } catch { /* a test fixture */ } }
const load = () => { try { return JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return { users: [], keys: 0, serves: 0 }; } };
const save = (s) => { if (stateFile) writeFileSync(stateFile, JSON.stringify(s)); };
const args = [...argv];
const ci = args.indexOf('--config');
if (ci >= 0) args.splice(ci, 2);

if (args[0] === 'serve') {
  const s = load(); s.serves += 1; save(s);
  console.log('INF listening and serving HTTP on 127.0.0.1:8080');
  setInterval(() => {}, 60_000);
} else if (args[0] === 'users' && args[1] === 'create') {
  const s = load();
  if (s.users.includes(args[2])) { console.error('Error: creating user: rpc error: code = Internal desc = creating user: creating user: constraint failed: UNIQUE constraint failed: users.name (2067)'); process.exit(1); }
  s.users.push(args[2]); save(s);
  console.log('User created');
} else if (args[0] === 'users' && args[1] === 'list') {
  const s = load();
  const users = s.users.map((name, i) => ({ id: i + 1, name }));
  if (args.includes('json')) console.log(JSON.stringify(users));
  else for (const u of users) console.log(`${u.id}\t${u.name}`);
} else if (args[0] === 'preauthkeys' && args[1] === 'create') {
  const ui = args.indexOf('--user');
  const raw = ui >= 0 ? args[ui + 1] : '';
  if (!/^\d+$/.test(String(raw ?? ''))) { console.error(`Error: invalid argument "${raw}" for "-u, --user" flag: strconv.ParseUint: parsing "${raw}": invalid syntax`); process.exit(1); }
  const s = load();
  if (!s.users[Number(raw) - 1]) { console.error(`Error: user with id ${raw} not found`); process.exit(1); }
  s.keys += 1; save(s);
  console.log(`hskey-auth-FAKE${String(s.keys).padStart(4, '0')}-not-a-real-key`);
} else if (args[0] === 'version') {
  console.log('headscale version v0.0.0-fake');
} else {
  console.error(`fake headscale: unknown command: ${args.join(' ')}`);
  process.exit(2);
}
