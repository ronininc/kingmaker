// OSASCRIPT SCRIPTS — the fixed AppleScript bodies the osascript/AX lane runs (WP3).
//
// Rules, enforced by construction and asserted by tests:
//  - Dynamic values (labels, text, app names, pids, indexes) travel as `on run argv` ARGUMENTS after
//    `--`, never spliced into the script source. The only literals ever embedded are from closed
//    whitelists (modifier names, media player names), and those are JSON-escaped via asString().
//  - No script ever uses `do shell script`. There is no generic AppleScript or shell tool anywhere.
//  - Every mutating script re-checks the target process by UNIX PID (the pid the operator was shown)
//    and fails with TARGET_DRIFT when it is no longer frontmost. The ONE exception is the background press
//    (AX_PRESS_JS): it re-checks that the pid is still running AND still the bound app, re-verifies the
//    element, and uses only the accessibility press action — never an activation, never a mouse event.
//  - Each script starts with a `-- solomon-ax:<op>` marker line (an AppleScript comment; `// solomon-ax:<op>`
//    in the JavaScript-for-Automation scripts) so audits and test doubles can tell them apart.
import type { Modifier } from './backend.js';

/** JSON-escape a closed-set literal for embedding in AppleScript source. */
export function asString(value: string): string {
  return JSON.stringify(String(value).replace(/[\u0000-\u001f\u007f]/g, ''));
}

/** osascript argv for script lines plus positional arguments. */
export function osascriptArgs(lines: string[], argv: Array<string | number> = []): string[] {
  return [...lines.flatMap((line) => ['-e', line]), '--', ...argv.map((a) => String(a))];
}

const FIELD_READS = [
  'set r to ""', 'set sr to ""', 'set t to ""', 'set d to ""',
  'try', 'set r to role of e as text', 'end try',
  'try', 'set sr to subrole of e as text', 'end try',
  'try', 'set t to title of e as text', 'end try',
  'try', 'set d to description of e as text', 'end try',
];

/** Frontmost app: name, unix pid, front window name, focused element role + subrole. */
export const FRONTMOST_SCRIPT = [
  '-- solomon-ax:frontmost',
  'tell application "System Events"',
  'set p to first application process whose frontmost is true',
  'set winName to ""',
  'try', 'set winName to name of front window of p', 'end try',
  'set fr to ""', 'set fsr to ""',
  'try',
  'set fe to value of attribute "AXFocusedUIElement" of p',
  'set fr to role of fe as text',
  'try', 'set fsr to subrole of fe as text', 'end try',
  'end try',
  'return (name of p) & tab & ((unix id of p) as text) & tab & winName & tab & fr & tab & fsr',
  'end tell',
];

/**
 * Snapshot of the front window of a process (argv: [pid or "", maxItems]). First line:
 * app, pid, window. Then one line per element: index, role, subrole, title, description, value,
 * focused. A secure field's VALUE is never read (the role is checked first).
 */
export const SNAPSHOT_SCRIPT = [
  '-- solomon-ax:snapshot',
  'on run argv',
  'set wantPid to item 1 of argv',
  'set maxItems to (item 2 of argv) as integer',
  'tell application "System Events"',
  'if wantPid is "" then',
  'set p to first application process whose frontmost is true',
  'else',
  'set p to first application process whose unix id is (wantPid as integer)',
  'end if',
  'set winName to ""',
  'try', 'set winName to name of front window of p', 'end try',
  'set output to (name of p) & tab & ((unix id of p) as text) & tab & winName',
  'if (count of windows of p) is 0 then return output',
  'set elems to entire contents of front window of p',
  'set n to count of elems',
  'if n > maxItems then set n to maxItems',
  'repeat with i from 1 to n',
  'set e to item i of elems',
  ...FIELD_READS,
  'set v to ""',
  'if r is not "AXSecureTextField" and sr is not "AXSecureTextField" then',
  'try', 'set v to value of e as text', 'end try',
  'end if',
  'set f to "0"',
  'try', 'if focused of e then set f to "1"', 'end try',
  'set output to output & linefeed & (i as text) & tab & r & tab & sr & tab & t & tab & d & tab & v & tab & f',
  'end repeat',
  'return output',
  'end tell',
  'end run',
];

/**
 * Press (or focus) ONE element by index, bound to a pid, re-verifying role + label before acting
 * (argv: [pid, index, role, label, 'press'|'focus']). Any mismatch is TARGET_DRIFT and nothing runs.
 */
export const PRESS_SCRIPT = [
  '-- solomon-ax:press',
  'on run argv',
  'set wantPid to (item 1 of argv) as integer',
  'set idx to (item 2 of argv) as integer',
  'set wantRole to item 3 of argv',
  'set wantLabel to item 4 of argv',
  'set act to item 5 of argv',
  'tell application "System Events"',
  'set p to first application process whose unix id is wantPid',
  'if frontmost of p is false then error "TARGET_DRIFT: target app is no longer frontmost"',
  'set elems to entire contents of front window of p',
  'if idx > (count of elems) then error "TARGET_DRIFT: element index out of range"',
  'set e to item idx of elems',
  ...FIELD_READS,
  'if r is not wantRole then error "TARGET_DRIFT: role changed"',
  'if t is not wantLabel and d is not wantLabel then error "TARGET_DRIFT: label changed"',
  'if act is "focus" then',
  'set focused of e to true',
  'else',
  'perform action "AXPress" of e',
  'end if',
  'return (name of p) & tab & r & tab & t & tab & d',
  'end tell',
  'end run',
];

/** Paste the clipboard into the frontmost app, bound to a pid (argv: [pid]). */
export const PASTE_SCRIPT = [
  '-- solomon-ax:paste',
  'on run argv',
  'set wantPid to (item 1 of argv) as integer',
  'tell application "System Events"',
  'set p to first application process whose unix id is wantPid',
  'if frontmost of p is false then error "TARGET_DRIFT: target app is no longer frontmost"',
  'keystroke "v" using command down',
  'end tell',
  'return "pasted"',
  'end run',
];

const USING: Record<Modifier, string> = { command: 'command down', shift: 'shift down', option: 'option down', control: 'control down' };

/** A key combo bound to a pid (argv: [pid, key-or-keycode]). Modifiers come from a closed set. */
export function keysScript(modifiers: Modifier[], byKeyCode: boolean): string[] {
  const using = modifiers.length ? ` using {${modifiers.map((m) => USING[m]).join(', ')}}` : '';
  return [
    '-- solomon-ax:keys',
    'on run argv',
    'set wantPid to (item 1 of argv) as integer',
    'tell application "System Events"',
    'set p to first application process whose unix id is wantPid',
    'if frontmost of p is false then error "TARGET_DRIFT: target app is no longer frontmost"',
    byKeyCode ? `key code ((item 2 of argv) as integer)${using}` : `keystroke (item 2 of argv)${using}`,
    'end tell',
    'return "keys"',
    'end run',
  ];
}

/** Page-scroll by key code, bound to a pid (argv: [pid, keyCode, count]). */
export const SCROLL_SCRIPT = [
  '-- solomon-ax:scroll',
  'on run argv',
  'set wantPid to (item 1 of argv) as integer',
  'set kc to (item 2 of argv) as integer',
  'set n to (item 3 of argv) as integer',
  'tell application "System Events"',
  'set p to first application process whose unix id is wantPid',
  'if frontmost of p is false then error "TARGET_DRIFT: target app is no longer frontmost"',
  'repeat n times',
  'key code kc',
  'end repeat',
  'end tell',
  'return "scrolled"',
  'end run',
];

/**
 * Bring a RUNNING process back to the front inside an approved step (argv: [pid or "", appName or ""]):
 * by unix pid when one is pinned (and that pid must still be the named app), else by process name. It goes
 * through System Events processes only, so a quit app is an error, never a launch (unlike `activate`).
 */
export const FOCUS_PROCESS_SCRIPT = [
  '-- solomon-ax:focus-process',
  'on run argv',
  'set wantPid to item 1 of argv',
  'set wantName to item 2 of argv',
  'tell application "System Events"',
  'if wantPid is "" then',
  'set p to first application process whose name is wantName',
  'else',
  'set p to first application process whose unix id is (wantPid as integer)',
  'if wantName is not "" and (name of p) is not wantName then error "TARGET_DRIFT: that pid now belongs to another app"',
  'end if',
  'set frontmost of p to true',
  'return (name of p) & tab & ((unix id of p) as text)',
  'end tell',
  'end run',
];

/** Bring an app to the front (argv: [appName]). */
export const ACTIVATE_SCRIPT = ['-- solomon-ax:activate', 'on run argv', 'tell application (item 1 of argv) to activate', 'return "activated"', 'end run'];
/** Quit an app (argv: [appName]). */
export const QUIT_SCRIPT = ['-- solomon-ax:quit', 'on run argv', 'tell application (item 1 of argv) to quit', 'return "quit"', 'end run'];
/** Hide an app (argv: [appName]). */
export const HIDE_SCRIPT = [
  '-- solomon-ax:hide', 'on run argv',
  'tell application "System Events" to set visible of (first application process whose name is (item 1 of argv)) to false',
  'return "hidden"', 'end run',
];
/** Close the front window of a pid via its close button (argv: [pid]). */
export const WINDOW_CLOSE_SCRIPT = [
  '-- solomon-ax:window-close',
  'on run argv',
  'set wantPid to (item 1 of argv) as integer',
  'tell application "System Events"',
  'set p to first application process whose unix id is wantPid',
  'if frontmost of p is false then error "TARGET_DRIFT: target app is no longer frontmost"',
  'click (first button of front window of p whose subrole is "AXCloseButton")',
  'end tell',
  'return "closed"',
  'end run',
];
/** Choose a menu item by path (argv: [pid, top, item] or [pid, top, submenu, item]). */
export function menuScript(depth: 2 | 3): string[] {
  const clickLine = depth === 2
    ? 'click menu item (item 3 of argv) of menu (item 2 of argv) of menu bar item (item 2 of argv) of menu bar 1 of p'
    : 'click menu item (item 4 of argv) of menu (item 3 of argv) of menu item (item 3 of argv) of menu (item 2 of argv) of menu bar item (item 2 of argv) of menu bar 1 of p';
  return [
    '-- solomon-ax:menu',
    'on run argv',
    'set wantPid to (item 1 of argv) as integer',
    'tell application "System Events"',
    'set p to first application process whose unix id is wantPid',
    'if frontmost of p is false then error "TARGET_DRIFT: target app is no longer frontmost"',
    clickLine,
    'end tell',
    'return "menu"',
    'end run',
  ];
}
/** Output volume (argv: ['get'] | ['set', 0-100] | ['mute', 'true'|'false']). Standard Additions only. */
export const VOLUME_SCRIPT = [
  '-- solomon-ax:volume',
  'on run argv',
  'set mode to item 1 of argv',
  'if mode is "get" then return (output volume of (get volume settings)) as text',
  'if mode is "set" then set volume output volume ((item 2 of argv) as integer)',
  'if mode is "mute" then set volume output muted ((item 2 of argv) is "true")',
  'return "ok"',
  'end run',
];
/** Transport control for a whitelisted player (the name is a JSON-escaped closed-set literal). */
export function mediaScript(player: 'Music' | 'Spotify'): string[] {
  return [
    '-- solomon-ax:media',
    'on run argv',
    'set act to item 1 of argv',
    `tell application ${asString(player)}`,
    'if act is "play" then play',
    'if act is "pause" then pause',
    'if act is "next" then next track',
    'if act is "previous" then previous track',
    'end tell',
    'return "media"',
    'end run',
  ];
}
/** Visible running apps. */
export const RUNNING_APPS_SCRIPT = [
  '-- solomon-ax:apps',
  'tell application "System Events" to get name of every application process whose background only is false',
];

// ── The AX C API by pid (JavaScript for Automation) ─────────────────────────────────────────────────
// System Events cannot see inside SwiftUI windows on current macOS (live 2026-10-07: Calculator's window
// lists 7 elements — the title-bar buttons — and none of its keypad; its group's AXChildren come back as
// `missing value`). The accessibility C API addressed by pid can (AXUIElementCreateApplication), and it
// works on a BACKGROUND app: no activation. These run as `osascript -l JavaScript`, through the same exec
// seam and argv rules as the AppleScript ones; the AX functions are re-bound with id types so element refs
// round-trip. One batched attribute read per element (AXUIElementCopyMultipleAttributeValues) keeps a walk
// near a second. Both walks visit the main window depth-first in the SAME order, so an index from the
// snapshot names the same element in the press, which still re-verifies it before acting.

/** `osascript -l JavaScript` argv for JXA script lines plus positional arguments. */
export function jxaArgs(lines: string[], argv: Array<string | number> = []): string[] {
  return ['-l', 'JavaScript', ...osascriptArgs(lines, argv)];
}

const AX_PRELUDE = [
  "ObjC.import('AppKit');",
  "ObjC.import('ApplicationServices');",
  "ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);",
  "ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id *']]);",
  "ObjC.bindFunction('AXUIElementCopyMultipleAttributeValues', ['int', ['id', 'id', 'int', 'id *']]);",
  "ObjC.bindFunction('AXUIElementCopyActionNames', ['int', ['id', 'id *']]);",
  "ObjC.bindFunction('AXUIElementPerformAction', ['int', ['id', 'id']]);",
  "const NAMES = ['AXRole', 'AXSubrole', 'AXTitle', 'AXDescription', 'AXValue', 'AXFocused', 'AXIdentifier', 'AXChildren'];",
  'const LIST = $(NAMES);',
  // Plain text of an attribute value, whitespace-collapsed exactly as the TypeScript side cleans it.
  String.raw`function txt(v) { try { const j = v.js; return typeof j === 'string' ? j.replace(/[\t\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() : (typeof j === 'number' || typeof j === 'boolean') ? String(j) : ''; } catch (x) { return ''; } }`,
  'function one(e, n) { const r = Ref(); return $.AXUIElementCopyAttributeValue(e, n, r) === 0 ? r[0] : null; }',
  'function attrs(e) { const r = Ref(); if ($.AXUIElementCopyMultipleAttributeValues(e, LIST, 0, r) !== 0 || !r[0]) return null; const o = {}; for (let i = 0; i < NAMES.length; i++) o[NAMES[i]] = r[0].objectAtIndex(i); return o; }',
  'function kidsOf(a) { const out = []; try { const c = a.AXChildren; const n = Number(c.count) || 0; for (let k = 0; k < n; k++) out.push(c.objectAtIndex(k)); } catch (x) { return []; } return out; }',
  'function nm(a) { try { return txt(a.localizedName); } catch (x) { return \'\'; } }',
  'function proc(pid) { const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid); if (!a || a.isNil() || a.terminated) return null; return a; }',
  "function win(app) { let w = one(app, 'AXMainWindow') || one(app, 'AXFocusedWindow'); if (!w) { const ws = one(app, 'AXWindows'); if (ws && Number(ws.count)) w = ws.objectAtIndex(0); } return w; }",
  // Depth-first from the window (the window itself is not an element), index from 1, at most `max` elements.
  'function walk(root, max, visit) { let i = 0; let stop = false; const go = (a, d) => { if (stop || !a || d > 40) return; for (const k of kidsOf(a)) { if (stop) return; i += 1; if (i > max) { stop = true; return; } const ka = attrs(k); if (visit(k, ka, i) === false) { stop = true; return; } go(ka, d + 1); } }; go(attrs(root), 0); }',
];

/**
 * Find a RUNNING app without touching it (argv: [pid or "", appName]): by pid when one is pinned (it must still
 * be that app), else by name (exactly one). Output: name, pid, 1 when it is the active app. NOT_RUNNING /
 * TARGET_DRIFT otherwise. Reads only; never focuses, never launches.
 */
export const AX_LOCATE_JS = [
  '// solomon-ax:ax-locate',
  ...AX_PRELUDE,
  'function run(argv) {',
  "  const wantPid = String(argv[0] || ''); const wantName = String(argv[1] || '');",
  '  if (wantPid) {',
  '    const a = proc(Number(wantPid));',
  "    if (!a) throw new Error('TARGET_DRIFT: the bound process is not running');",
  "    if (wantName && nm(a).toLowerCase() !== wantName.toLowerCase()) throw new Error('TARGET_DRIFT: that pid now belongs to another app');",
  "    return [nm(a), wantPid, a.active ? '1' : '0'].join('\\t');",
  '  }',
  '  const all = $.NSWorkspace.sharedWorkspace.runningApplications; const hits = [];',
  '  for (let k = 0; k < Number(all.count); k++) { const a = all.objectAtIndex(k); if (!a.terminated && nm(a) && nm(a).toLowerCase() === wantName.toLowerCase()) hits.push(a); }',
  "  if (!hits.length) throw new Error('NOT_RUNNING: no running app is called that');",
  "  if (hits.length > 1) throw new Error('TARGET_DRIFT: more than one running app is called that');",
  "  return [nm(hits[0]), String(hits[0].processIdentifier), hits[0].active ? '1' : '0'].join('\\t');",
  '}',
];

/**
 * Snapshot of ONE process's main window by pid, whether or not it is in front (argv: [pid, maxItems]). First
 * line: app, pid, window, 1 when active. Then one line per element: index, role, subrole, title, description,
 * value, focused, identifier. A secure field's VALUE is never read (the role is checked first).
 */
export const AX_SNAPSHOT_JS = [
  '// solomon-ax:ax-snapshot',
  ...AX_PRELUDE,
  'function run(argv) {',
  '  const pid = Number(argv[0]); const max = Number(argv[1]) || 250;',
  "  const a = proc(pid); if (!a) throw new Error('TARGET_DRIFT: that process is not running');",
  '  const w = win($.AXUIElementCreateApplication(pid));',
  "  const out = [[nm(a), String(pid), w ? txt(one(w, 'AXTitle')) : '', a.active ? '1' : '0'].join('\\t')];",
  "  if (!w) return out.join('\\n');",
  '  walk(w, max, (e, k, i) => {',
  '    if (!k) return true;',
  '    const role = txt(k.AXRole); const sub = txt(k.AXSubrole);',
  "    const secure = role === 'AXSecureTextField' || sub === 'AXSecureTextField';",
  "    const f = txt(k.AXFocused);",
  "    out.push([i, role, sub, txt(k.AXTitle), txt(k.AXDescription), secure ? '' : txt(k.AXValue).slice(0, 200), f === 'true' || f === '1' ? '1' : '0', txt(k.AXIdentifier)].join('\\t'));",
  '    return true;',
  '  });',
  "  return out.join('\\n');",
  '}',
];

/**
 * Press ONE element of a pid IN PLACE — the app is not brought forward (argv: [pid, appName, index, role,
 * label, identifier or ""]). The pid must still be running and still be appName; the element at that index
 * must still have that role, label (title, else description) and identifier; a secure field is refused; the
 * element must offer AXPress (else NO_AXPRESS and nothing is done). The only action is AXUIElementPerformAction
 * 'AXPress': no mouse event is ever synthesized and nothing is activated. Output: app, role, label, 1 when
 * active, and the AXError of the press (0 = acknowledged; non-zero = sent but unacknowledged, may have landed).
 */
export const AX_PRESS_JS = [
  '// solomon-ax:ax-press',
  ...AX_PRELUDE,
  'function run(argv) {',
  "  const pid = Number(argv[0]); const wantName = String(argv[1] || ''); const idx = Number(argv[2]);",
  "  const wantRole = String(argv[3] || ''); const wantLabel = String(argv[4] || ''); const wantId = String(argv[5] || '');",
  '  const a = proc(pid);',
  "  if (!a) throw new Error('TARGET_DRIFT: that process is not running');",
  "  if (nm(a).toLowerCase() !== wantName.toLowerCase()) throw new Error('TARGET_DRIFT: that pid now belongs to another app');",
  '  const w = win($.AXUIElementCreateApplication(pid));',
  "  if (!w) throw new Error('TARGET_DRIFT: the app has no window');",
  '  let hit = null; let hk = null;',
  '  walk(w, idx, (e, k, i) => { if (i === idx) { hit = e; hk = k; return false; } return true; });',
  "  if (!hit || !hk) throw new Error('TARGET_DRIFT: element index out of range');",
  '  const role = txt(hk.AXRole); const sub = txt(hk.AXSubrole); const label = (txt(hk.AXTitle) || txt(hk.AXDescription)).slice(0, 240); const id = txt(hk.AXIdentifier);',
  "  if (role !== wantRole) throw new Error('TARGET_DRIFT: role changed');",
  "  if (label !== wantLabel) throw new Error('TARGET_DRIFT: label changed');",
  "  if (wantId && id !== wantId) throw new Error('TARGET_DRIFT: identifier changed');",
  "  if (role === 'AXSecureTextField' || sub === 'AXSecureTextField') throw new Error('PROHIBITED: secure field');",
  '  const r = Ref(); const acts = [];',
  '  if ($.AXUIElementCopyActionNames(hit, r) === 0 && r[0]) for (let k = 0; k < Number(r[0].count); k++) acts.push(txt(r[0].objectAtIndex(k)));',
  "  if (acts.indexOf('AXPress') < 0) throw new Error('NO_AXPRESS: the control has no accessibility press action');",
  "  const err = $.AXUIElementPerformAction(hit, 'AXPress');",
  // Only errors that PROVE nothing happened are errors here: the element was gone (-25202), the action is not
  // supported (-25206) or accessibility is off (-25211). Anything else (live 2026-10-07: Calculator's SwiftUI
  // keypad answers kAXErrorCannotComplete -25204 to a press it DID perform) went to the app and may have
  // landed: it is reported with its code, and only a re-read can say whether it landed. Never retried.
  "  if (err === -25202) throw new Error('TARGET_DRIFT: the control went away before the press');",
  "  if (err === -25206 || err === -25211) throw new Error('NO_AXPRESS: the press action was refused (' + err + ')');",
  "  try { return [nm(a), role, label, a.active ? '1' : '0', String(err)].join('\\t'); } catch (x) { return [wantName, role, label, '0', String(err)].join('\\t'); }",
  '}',
];
