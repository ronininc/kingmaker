// A permission asked with BUTTONS, for a command that runs outside the Kingmaker app. On a desktop it is a real dialog; in
// a terminal with no desktop (SSH, a server) it is two buttons picked with the arrow keys or a click. Nothing is typed.
// "No" is always the one Return would press, and no answer, no screen or a closed window all mean no.
import { spawn } from 'node:child_process';
import { oneLine } from './permission-cards.mjs';

const DIALOG = `on run argv
  activate
  set r to display dialog (item 2 of argv) with title (item 1 of argv) buttons {item 4 of argv, item 3 of argv} default button (item 4 of argv) with icon caution giving up after (item 5 of argv as integer)
  if gave up of r then return "TIMEOUT"
  if button returned of r is (item 3 of argv) then return "YES"
  return "NO"
end run`;
/** Too long to be read in one box: refuse rather than ask for a yes to something the owner cannot see. */
export const MAX_DIALOG_TEXT = 2400;

function run(file, args, timeoutMs, spawnImpl) {
  return new Promise((done) => {
    let out = '', child; try { child = spawnImpl(file, args, { stdio: ['ignore', 'pipe', 'ignore'] }); } catch { done({ code: null, out }); return; }
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs + 5000);
    child.stdout.on('data', (d) => { if (out.length < 1000) out += d; }); child.on('error', () => { clearTimeout(timer); done({ code: null, out }); });
    child.on('close', (code) => { clearTimeout(timer); done({ code, out }); });
  });
}
export function terminalButtons({ title, body, yes, no, timeoutMs }, { input, output }) {
  return new Promise((done) => {
    let pick = 1, row = 0; const labels = [`  ${yes}  `, `  ${no}  `];
    const draw = () => output.write(`\r\x1b[2K${labels.map((l, i) => (i === pick ? `\x1b[7m[${l}]\x1b[0m` : `[${l}]`)).join('   ')}`);
    const end = (answer) => { clearTimeout(timer); input.off('data', key); input.off('end', stop); output.write('\x1b[?1000l\x1b[?1006l\x1b[?25h\n'); input.setRawMode(false); input.pause(); done(answer); };
    const stop = () => end('no');
    const key = (data) => {
      const s = String(data); const at = /^\x1b\[(\d+);(\d+)R$/.exec(s); if (at) { row = Number(at[1]); return; }
      const click = /^\x1b\[<0;(\d+);(\d+)M/.exec(s);
      if (click) { const x = Number(click[1]), first = labels[0].length + 2; if (Number(click[2]) !== row) return; if (x <= first) end('yes'); else if (x > first + 3 && x <= first + 3 + labels[1].length + 2) end('no'); return; }
      if (s === '\x03' || s === '\x04' || s === '\x1b') end('no');
      else if (s === '\r' || s === '\n' || s === ' ') end(pick === 0 ? 'yes' : 'no');
      else if (s === '\t' || s === '\x1b[Z') { pick = 1 - pick; draw(); } else if (s === '\x1b[D' || s === '\x1bOD') { pick = 0; draw(); } else if (s === '\x1b[C' || s === '\x1bOC') { pick = 1; draw(); }
    };
    output.write(`\n${title}\n${body}\n(arrow keys and Return, or click)\n`); input.setRawMode(true); input.resume(); input.on('data', key); input.on('end', stop);
    output.write('\x1b[?25l\x1b[?1000h\x1b[?1006h'); draw(); output.write('\x1b[6n'); const timer = setTimeout(() => end('timeout'), timeoutMs);
  });
}
/** → { ok, answer: 'yes'|'no'|'timeout'|'unanswerable', by } — ok only for a pressed Yes. */
export async function askOwner({ title = 'Kingmaker', body, yes = 'Yes, go ahead', no = 'No', timeoutMs = 120_000 },
  { platform = process.platform, env = process.env, input = process.stdin, output = process.stdout, spawnImpl = spawn } = {}) {
  const q = { title: oneLine(title, 120), body: oneLine(body, MAX_DIALOG_TEXT + 1), yes, no, timeoutMs }, result = (answer, by) => ({ ok: answer === 'yes', answer, by });
  if (!q.body || q.body.length > MAX_DIALOG_TEXT) return result('unanswerable', 'too-long');
  const remote = Boolean(env.SSH_CONNECTION || env.SSH_TTY), seconds = String(Math.ceil(timeoutMs / 1000));
  if (!remote && platform === 'darwin') {
    const r = await run('/usr/bin/osascript', ['-e', DIALOG, q.title, q.body, yes, no, seconds], timeoutMs, spawnImpl), said = r.out.trim();
    if (r.code === 0) return result(said === 'YES' ? 'yes' : said === 'TIMEOUT' ? 'timeout' : 'no', 'button');
  } else if (!remote && platform === 'linux' && (env.DISPLAY || env.WAYLAND_DISPLAY)) {
    const r = await run('zenity', ['--question', '--no-markup', `--title=${q.title}`, `--text=${q.body}`, `--ok-label=${yes}`, `--cancel-label=${no}`, '--default-cancel', `--timeout=${seconds}`], timeoutMs, spawnImpl);
    if (r.code === 0) return result('yes', 'button'); if (r.code === 1) return result('no', 'button'); if (r.code === 5) return result('timeout', 'button');
  }
  if (input.isTTY === true && output.isTTY === true && typeof input.setRawMode === 'function') return result(await terminalButtons(q, { input, output }), 'button');
  return result('unanswerable', 'no-screen');
}
