// lib/meeting-cli.mjs — `kingmaker meeting join`: put an agent in the CRM's meetings and keep it there. It runs until
// Ctrl-C (or the service that started it stops it), needs no other part of Kingmaker running, and works the same on a
// Mac, on a server and in a cloud container.
//
// --json hands the meeting to any agent, one JSON object a line:
//   out  {"event":"heard","room":"owner","speaker":"Dana","text":"…","to_you":true}      also: joined, left, floor_lost, floor_back…
//   in   {"say":"On it.","room":"owner"}   ·   {"leave":true}
import { createInterface } from 'node:readline';

const wait = (ms, signal) => new Promise((ok) => { if (signal.aborted) return ok(); const t = setTimeout(ok, ms); signal.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true }); });

export async function cmdMeeting(args, { command, env = process.env, input = process.stdin, output = process.stdout, errors = process.stderr, retryMs = 15_000 } = {}) {
  const note = (s) => errors.write(`${s}\n`), usage = 'usage: kingmaker meeting join [--name NAME] [--crm https://your-crm/mcp] [--json]\nThe key your CRM made for this agent goes in RONIN_CRM_MCP_TOKEN.';
  let json = false; const [verb, ...rest] = args;
  if (verb !== 'join') { note(usage); return 2; }
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--json') json = true;
    else if (['--name', '--crm'].includes(rest[i]) && rest[i + 1] && !rest[i + 1].startsWith('--')) env[rest[i] === '--name' ? 'KINGMAKER_FLOOR_NAME' : 'RONIN_CRM_MCP_URL'] = rest[i += 1];
    else { note(usage); return 2; }
  }
  if (!command) { note('✗ The meeting add-on is not installed here.'); return 1; }
  let crm; try { crm = new URL(env.RONIN_CRM_MCP_URL); } catch { note(`✗ Which CRM? Set RONIN_CRM_MCP_URL or use --crm.\n${usage}`); return 2; }
  if (crm.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(crm.hostname)) { note('✗ The CRM address must be https, because the key is sent to it.'); return 2; }
  const say = (o) => output.write(`${JSON.stringify(o)}\n`), quit = new AbortController(), leave = () => quit.abort();
  process.once('SIGINT', leave); process.once('SIGTERM', leave);
  let seat = null, lines = null;
  try {
    for (let first = true; !quit.signal.aborted; first = false) {
      seat = await command(['join'], json ? { hear: (h) => say({ event: 'heard', ...h }) } : {});
      if (typeof seat === 'string') seat = { ok: false, message: seat };
      if (seat.ok) break;
      if (first) note(`✗ ${seat.message}. Trying again every ${Math.round(retryMs / 1000)} s; Ctrl-C stops.`);
      if (/No CRM configured|refused the token/.test(seat.message)) return 1; // waiting does not fix these
      await wait(retryMs, quit.signal);
    }
    if (quit.signal.aborted) return 0;
    if (json) say({ event: 'joined', ...seat.status() }); else note(`${seat.message}. It joins a room when a meeting starts there. Ctrl-C leaves.`);
    if (json) {
      lines = createInterface({ input, crlfDelay: Infinity });
      lines.on('line', async (raw) => {
        let m; try { m = JSON.parse(raw); } catch { if (raw.trim()) say({ event: 'error', error: 'not JSON' }); return; }
        if (m?.leave) return leave();
        if (typeof m?.say !== 'string') return say({ event: 'error', error: 'send {"say":"…","room":"…"} or {"leave":true}' });
        const rooms = seat.status().rooms, room = m.room ?? (rooms.length === 1 ? rooms[0] : null), said = room ? await seat.say(room, m.say) : false;
        say(said ? { event: 'said', room } : { event: 'not_said', room, why: room && rooms.includes(room) ? 'the CRM has this agent set to listen only' : 'not in that room' });
      });
      lines.on('close', leave);
    }
    await new Promise((done) => { if (quit.signal.aborted) done(); else { const alive = setInterval(() => {}, 60_000); quit.signal.addEventListener('abort', () => { clearInterval(alive); done(); }, { once: true }); } });
    return 0;
  } finally { process.off('SIGINT', leave); process.off('SIGTERM', leave); lines?.close(); if (seat?.ok) { await seat.stop(); if (json) say({ event: 'left' }); else note('Left the meetings. Notes from any open one were filed.'); } }
}
