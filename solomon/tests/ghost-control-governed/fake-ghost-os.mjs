// FAKE ghost-os MCP server — a line-delimited JSON-RPC stdio server that mimics real ghostwright/
// ghost-os v2.2.1 tool NAMES (ghost_read, ghost_click, ghost_drag, ghost_window, ...) with ZERO real
// Mac control. It exists so the governed wiring in ghost-control-*.ts is provable by observation on
// any host — no Swift binary, no TCC. It records every tools/call to SOLOMON_GHOST_FAKE_LOG so a test
// can assert exactly which tools fired and when: a committing tool must NOT fire before an operator yes.
// The tool set includes ghost_drag + ghost_window (which a naive classifier mis-read as safe) so the
// fix that makes them COMMITTING stays proven here for good.
import { appendFileSync } from 'node:fs';

const LOG = process.env.SOLOMON_GHOST_FAKE_LOG || '';
const record = (tool, args) => { if (LOG) { try { appendFileSync(LOG, JSON.stringify({ tool, args }) + '\n'); } catch { /* ignore */ } } };

const TOOLS = [
  { name: 'ghost_read', description: 'Read text content from the screen. Returns concatenated text.' },
  { name: 'ghost_inspect', description: 'Full metadata about one accessibility element.' },
  { name: 'ghost_screenshot', description: 'Take a screenshot for visual debugging.' },
  { name: 'ghost_focus', description: 'Bring an app or window to the front.' },
  { name: 'ghost_scroll', description: 'Scroll content in a direction.' },
  { name: 'ghost_click', description: 'Click an element. Tries AX-native first.' },
  { name: 'ghost_type', description: 'Type text into a field. Finds the field first if specified.' },
  { name: 'ghost_drag', description: 'Drag from one point to another (left-button only). Find source element first.' },
  { name: 'ghost_window', description: 'Window management: minimize, maximize, close, restore, move, resize, open.' },
  { name: 'ghost_run', description: 'Execute a recipe with parameter substitution.' },
  { name: 'ghost_enter_password', description: 'Enter a password into a secure text field.' },
];

let pressed = false; // a real click would change the UI; ghost_read reflects that afterwards.
const text = (t) => ({ content: [{ type: 'text', text: t }], isError: false });

function handleCall(name, args) {
  record(name, args);
  switch (name) {
    case 'ghost_read':
    case 'ghost_inspect':
      return text(`window "Notes"\n  button "New Note" [id=btn-new]\n  ${pressed ? 'status "SENT_OK"' : 'status "idle"'}`);
    case 'ghost_screenshot': return text('/tmp/fake-ghost-screen.png');
    case 'ghost_focus': return text(`focused ${args?.app ?? args?.application ?? args?.query ?? ''}`);
    case 'ghost_scroll': return text('scrolled');
    case 'ghost_click': pressed = true; return text(`clicked ${args?.query ?? args?.id ?? ''} in ${args?.app ?? ''}`);
    case 'ghost_type': return text('typed');
    case 'ghost_drag': return text('dragged');
    case 'ghost_window': return text('window changed');
    case 'ghost_run': return text('recipe ran');
    case 'ghost_enter_password': return text('refused'); // governance should never let Solomon reach this
    default: return { content: [{ type: 'text', text: `unknown tool ${name}` }], isError: true };
  }
}

let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += String(chunk);
  let nl = buffer.indexOf('\n');
  while (nl >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    nl = buffer.indexOf('\n');
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    const send = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
    if (msg.method === 'initialize') send({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake-ghost-os', version: '2.2.1' } });
    else if (msg.method === 'notifications/initialized') { /* notification, no reply */ }
    else if (msg.method === 'tools/list') send({ tools: TOOLS });
    else if (msg.method === 'tools/call') send(handleCall(String(msg.params?.name ?? ''), msg.params?.arguments ?? {}));
    else if (msg.method === 'shutdown' || msg.method === 'exit') process.exit(0);
    else if (msg.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } }) + '\n');
  }
});
process.stdin.on('end', () => process.exit(0));
