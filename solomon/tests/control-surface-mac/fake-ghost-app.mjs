// STATEFUL FAKE ghost-os APP — a line-delimited JSON-RPC MCP server over REAL stdio that models one
// frontmost macOS app window (elements with ids, roles, labels, values, focus, a secure field) and
// CHANGES when it is acted on. It performs ZERO real Mac control. State lives in a JSON file
// (FAKE_GHOST_STATE) that the server re-reads on every call, so a test can mutate the "screen"
// between a proposal and its confirmation (drift) and read back exactly what was clicked or typed.
// Every tools/call is appended to SOLOMON_GHOST_FAKE_LOG.
//
// ghost_click resolves its `query` the way a fuzzy real server might: an exact element id first,
// otherwise the FIRST element whose label CONTAINS the query. That is deliberate: it proves Solomon
// addresses a unique element (by id) instead of trusting a server-side contains-match.
//
// OUTPUT FORMAT. By default ghost_read / ghost_context answer in the legacy shapes Solomon first assumed
// (`AXButton "Label" [id=..]` lines; a bare {app,pid,window} JSON). A state with `format: 'ghost-2.2.1'`
// answers the way the REAL ghost-os 2.2.1 does (captured live: fixtures/ghost-os-2.2.1-calculator.json):
// ghost_read is {"data":{"content":"<tree>","item_count":N},"success":true} where the tree is one line
// per element, `[button] Seven` for a control and the bare text for static text, with no ids, no
// values, no focus and no subroles; ghost_context is {"context":{app,window},"data":{app,bundle_id,
// focused_element:{name,role},interactive_elements,pid,window},"success":true}. A secure field whose
// role is AXTextField (subrole AXSecureTextField, as AppKit and browsers report it) therefore renders
// as a plain `[textfield]`: the real format cannot tell it apart, and the fake does not either.
import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';

const LOG = process.env.SOLOMON_GHOST_FAKE_LOG || '';
const STATE = process.env.FAKE_GHOST_STATE || '';
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const record = (tool, args) => { if (LOG) { try { appendFileSync(LOG, `${JSON.stringify({ tool, args })}\n`); } catch { /* ignore */ } } };

const DEFAULT_STATE = {
  front: { name: 'Notes', pid: 777, window: 'Notes' },
  elements: [
    { id: 'btn-new', role: 'AXButton', title: 'New Note' },
    { id: 'status', role: 'AXStaticText', title: 'idle' },
  ],
};
const load = () => (STATE && existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : structuredClone(DEFAULT_STATE));
const save = (s) => { if (STATE) writeFileSync(STATE, JSON.stringify(s, null, 2)); };

const TOOLS = [
  { name: 'ghost_context', description: 'Report the frontmost application, its pid and the focused window.' },
  { name: 'ghost_read', description: 'Read the accessibility tree of the front window as text.' },
  { name: 'ghost_find', description: 'Find elements matching a query.' },
  { name: 'ghost_screenshot', description: 'Take a screenshot of the screen.' },
  { name: 'ghost_focus', description: 'Bring an app or window to the front.' },
  { name: 'ghost_scroll', description: 'Scroll content in a direction.' },
  { name: 'ghost_click', description: 'Click an element.' },
  { name: 'ghost_type', description: 'Type text into the focused field.' },
  { name: 'ghost_hotkey', description: 'Press a key combination.' },
  { name: 'ghost_window', description: 'Window management: minimize, close, restore.' },
  { name: 'ghost_menu', description: 'Choose a menu bar item by path.' },
  { name: 'ghost_drag', description: 'Drag from one point to another.' },
  { name: 'ghost_run', description: 'Execute a recipe.' },
  { name: 'ghost_enter_password', description: 'Enter a password into a secure text field.' },
];

const text = (t) => ({ content: [{ type: 'text', text: t }], isError: false });
const err = (t) => ({ content: [{ type: 'text', text: t }], isError: true });
const labelOf = (e) => e.title || e.description || '';
const secure = (e) => e.role === 'AXSecureTextField' || e.subrole === 'AXSecureTextField';

// The tag: the AX role without its prefix, lower-cased. Seen live only for AXButton -> [button]; the
// parser also accepts the role-description spelling (`[text field]`), so either guess is covered.
const tag221 = (role) => String(role ?? '').replace(/^AX/, '').toLowerCase();

function tree221(s, list) {
  const lines = [s.front.window];
  for (const e of list) lines.push(e.role === 'AXStaticText' ? (labelOf(e) || e.value || '') : `[${tag221(e.role)}] ${labelOf(e)}`);
  return JSON.stringify({ data: { content: lines.join('\n'), item_count: lines.length }, success: true });
}

function context221(s) {
  const focused = s.elements.find((e) => e.focused);
  return JSON.stringify({
    context: { app: s.front.name, window: s.front.window },
    data: {
      app: s.front.name, bundle_id: `com.fake.${String(s.front.name).toLowerCase().replace(/\W+/g, '')}`,
      focused_element: focused ? { name: labelOf(focused), role: focused.role } : { name: 'Unknown', role: 'AXUnknown' },
      interactive_elements: s.elements.filter((e) => e.role !== 'AXStaticText').map((e) => ({ name: labelOf(e), role: e.role })),
      pid: s.front.pid, window: s.front.window,
    },
    success: true,
  });
}

function tree(s, list = s.elements) {
  if (s.format === 'ghost-2.2.1') return tree221(s, list);
  const lines = [`window "${s.front.window}"`];
  for (const e of list) {
    // An element without an id is rendered WITHOUT an [id=...] tag (a real tree often has none), so
    // Solomon can only address it by label — the case where a shared label is dangerous.
    let line = `  ${e.role} "${labelOf(e)}"${e.id ? ` [id=${e.id}]` : ''}`;
    if (!secure(e) && e.value) line += ` value="${e.value}"`;
    if (e.focused) line += ' focused';
    if (secure(e)) line += ' secure';
    lines.push(line);
  }
  return lines.join('\n');
}

// OPTIONAL multi-app model: `s.apps` maps a NON-frontmost app name to its own element list. ghost_read /
// ghost_click honour `args.app` the way the real server scopes to an app, so a test can prove a click is
// never sent to an app other than the one the owner was shown. Without `s.apps` (or for the frontmost
// app) everything resolves against `s.elements`, exactly as before. ghost_focus on an app in `s.apps`
// swaps it in front (its elements become `s.elements`, the old front's move into `s.apps`), with its pid
// from `s.pids`; ghost_context {app} answers for a running non-frontmost app (or "not found" for one that
// quit: absent from `s.running`); `s.focusIgnored` makes ghost_focus answer OK without changing the front.
function elementsFor(s, app) {
  const a = String(app ?? '');
  if (a && s.apps && a.toLowerCase() !== String(s.front.name).toLowerCase()) {
    const key = Object.keys(s.apps).find((k) => k.toLowerCase() === a.toLowerCase());
    if (key) return s.apps[key];
  }
  return s.elements;
}

// A RUNNING app that is not frontmost: known through `s.apps`, `s.pids` or `s.running`, and not excluded
// by a `s.running` list (an app that quit). Returns its canonical name, or null.
function runningApp(s, app) {
  const a = String(app ?? '').toLowerCase();
  if (!a) return null;
  const names = [...Object.keys(s.apps ?? {}), ...Object.keys(s.pids ?? {}), ...(Array.isArray(s.running) ? s.running : [])];
  const name = names.find((n) => n.toLowerCase() === a);
  if (!name) return null;
  if (Array.isArray(s.running) && !s.running.some((r) => r.toLowerCase() === a)) return null;
  return name;
}

// ghost_context {app} for an app that is NOT frontmost: its own pid, window and elements (the real tool
// takes an optional `app`: "App name to get context for. If omitted, returns focused app.").
function contextOf(s, name) {
  const view = { ...s, front: { name, pid: (s.pids ?? {})[name] ?? null, window: (s.windows ?? {})[name] ?? name }, elements: (s.apps ?? {})[name] ?? [] };
  return s.format === 'ghost-2.2.1' ? context221(view) : JSON.stringify({ app: name, pid: view.front.pid, window: view.front.window });
}

function resolve(list, query) {
  const q = String(query ?? '').toLowerCase();
  return list.find((e) => e.id && String(e.id).toLowerCase() === q)
    ?? list.find((e) => labelOf(e).toLowerCase().includes(q));
}

function handleCall(name, args) {
  record(name, args);
  const s = load();
  switch (name) {
    case 'ghost_context': {
      const app = String(args?.app ?? '');
      if (app && app.toLowerCase() !== String(s.front.name).toLowerCase()) {
        const name = runningApp(s, app);
        return name ? text(contextOf(s, name)) : err(`Application '${app}' not found`);
      }
      return text(s.format === 'ghost-2.2.1' ? context221(s) : JSON.stringify({ app: s.front.name, pid: s.front.pid, window: s.front.window }));
    }
    case 'ghost_read': return text(tree(s, elementsFor(s, args?.app)));
    case 'ghost_find': {
      const q = String(args?.query ?? '').toLowerCase();
      return text(s.elements.filter((e) => labelOf(e).toLowerCase().includes(q)).map((e) => `${e.role} "${labelOf(e)}"${e.id ? ` [id=${e.id}]` : ''}`).join('\n'));
    }
    case 'ghost_screenshot': return { content: [{ type: 'image', data: PNG_1PX, mimeType: 'image/png' }], isError: false };
    case 'ghost_focus': {
      const app = String(args?.app ?? '');
      if (!app) return err('app required');
      if (s.focusFails) return err(`could not focus ${app}`);
      // Real ghost-os focuses only RUNNING apps; a state that lists `running` models that.
      if (Array.isArray(s.running) && !s.running.includes(app)) return err(`Application '${app}' not found`);
      // `focusIgnored` models macOS declining the activation (the owner is busy in another app): the tool
      // answers OK but the front app does not change, so only a re-read of the front can tell.
      if (s.focusIgnored) { s.focusesIgnored = (s.focusesIgnored ?? 0) + 1; save(s); return text(`focused ${app}`); }
      // Multi-app model: the app coming forward brings its own elements; the one going back keeps its own.
      const key = Object.keys(s.apps ?? {}).find((k) => k.toLowerCase() === app.toLowerCase() && k.toLowerCase() !== String(s.front.name).toLowerCase());
      if (key) { s.apps[s.front.name] = s.elements; s.elements = s.apps[key]; delete s.apps[key]; }
      s.front = { name: key ?? app, pid: (s.pids ?? {})[key ?? app] ?? s.front.pid, window: (s.windows ?? {})[key ?? app] ?? (key ?? app) };
      save(s);
      return text(`focused ${app}`);
    }
    case 'ghost_scroll': s.scrolls = [...(s.scrolls ?? []), args]; save(s); return text('scrolled');
    case 'ghost_click': {
      const list = elementsFor(s, args?.app);
      const e = resolve(list, args?.query);
      if (!e) return err(`no element matches ${args?.query}`);
      s.clicks = [...(s.clicks ?? []), e.id ?? labelOf(e)];
      if (list !== s.elements) s.otherAppClicks = [...(s.otherAppClicks ?? []), `${args?.app}:${labelOf(e)}`];
      if (e.onPress?.status) { const st = s.elements.find((x) => x.id === 'status'); if (st) st.title = e.onPress.status; }
      if (e.onPress?.focus) list.forEach((x) => { x.focused = x === e; });
      save(s);
      return text(`clicked ${labelOf(e)} in ${list === s.elements ? s.front.name : args?.app}`);
    }
    case 'ghost_type': {
      const focused = s.elements.find((e) => e.focused);
      if (focused && secure(focused)) { s.typedIntoSecure = true; }
      s.typed = [...(s.typed ?? []), { text: args?.text, into: focused?.id ?? null }];
      if (focused && !secure(focused)) focused.value = `${focused.value ?? ''}${args?.text ?? ''}`;
      save(s);
      return text('typed');
    }
    case 'ghost_hotkey': s.hotkeys = [...(s.hotkeys ?? []), args?.keys ?? args?.combo ?? null]; save(s); return text('pressed');
    case 'ghost_window': s.windowOps = [...(s.windowOps ?? []), args]; save(s); return text('window changed');
    case 'ghost_menu': s.menus = [...(s.menus ?? []), args?.path ?? null]; save(s); return text('menu chosen');
    case 'ghost_drag': return text('dragged');
    case 'ghost_run': return text('recipe ran');
    case 'ghost_enter_password': return text('refused');
    default: return err(`unknown tool ${name}`);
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
    const send = (result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n`);
    if (msg.method === 'initialize') {
      send({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fake-ghost-app', version: '2.2.1' } });
      // A server-initiated notification: the client must log it, not silently drop it.
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: 'fake ghost ready' } })}\n`);
    } else if (msg.method === 'notifications/initialized') { /* notification, no reply */ }
    else if (msg.method === 'tools/list') send({ tools: TOOLS });
    else if (msg.method === 'tools/call') send(handleCall(String(msg.params?.name ?? ''), msg.params?.arguments ?? {}));
    else if (msg.id !== undefined) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } })}\n`);
  }
});
process.stdin.on('end', () => process.exit(0));
