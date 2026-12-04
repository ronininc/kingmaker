// FAKE macOS ACCESSIBILITY WORLD — the OS boundary for the mac control-surface proofs.
//
// It stands in for `osascript` (System Events), `pbcopy`/`pbpaste`, `screencapture`, `tesseract`
// and `shortcuts` with ZERO real Mac control. It holds a fixture UI (frontmost app + pid + window +
// an ordered list of accessibility elements) and interprets the AppleScript it is handed:
//
//  - the LEGACY press/focus script from macos-control-foundation.ts at base 6ff40366 (recognised by its
//    `set labelMatches to (...)` line). The predicate is PARSED from the script text and evaluated in
//    element order, exactly as AppleScript would — so a "first contains-match" script really presses
//    the first contains-match. That is what lets the failing-first proof run against the base code.
//  - the new marker scripts (`-- solomon-ax:<op>`) used by the refactored backends, and the JavaScript-for-
//    Automation ones (`// solomon-ax:ax-locate|ax-snapshot|ax-press`, run as `osascript -l JavaScript`) that
//    read and press a BACKGROUND app by pid through the AX C API. Those never change the front app: a
//    background press models AXUIElementPerformAction(AXPress). An element's `actions` (default: AXPress for
//    buttons and other pressable roles) models a control that has no press action.
//
// Every invocation is appended to a log so a test can assert which element was pressed, how often,
// and that nothing ran through a shell. Used two ways: as PATH binaries (fake-bin/*) for code that
// spawns real tool names, and in-process by the MacExec recorder in run.ts.
import { readFileSync, writeFileSync, appendFileSync, existsSync, copyFileSync } from 'node:fs';

// A 1x1 transparent PNG so "screenshots" are real image files.
export const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

export function loadWorld(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}
export function saveWorld(path, world) {
  writeFileSync(path, JSON.stringify(world, null, 2));
}
export function logEvent(logPath, event) {
  if (logPath) appendFileSync(logPath, `${JSON.stringify(event)}\n`);
}

function splitArgs(args) {
  const lines = [];
  const argv = [];
  let i = 0;
  for (; i < args.length; i += 1) {
    if (args[i] === '--') { i += 1; break; }
    if (args[i] === '-e') { lines.push(String(args[i + 1] ?? '')); i += 1; continue; }
  }
  for (; i < args.length; i += 1) argv.push(String(args[i]));
  return { lines, argv, script: lines.join('\n') };
}

const lc = (s) => String(s ?? '').toLowerCase();
const labelOf = (e) => e.title || e.description || '';
const isSecure = (e) => e.role === 'AXSecureTextField' || e.subrole === 'AXSecureTextField';

/** Evaluate the legacy `labelMatches` predicate, parsed from the script text itself. */
function legacyPredicate(script) {
  const m = script.match(/set labelMatches to \((.+)\)/);
  if (!m) return null;
  const clauses = m[1].split(/\s+or\s+/).map((c) => c.trim());
  return (e, label) => clauses.some((clause) => {
    const cm = clause.match(/^(eTitle|eDescription)\s+(is|contains)\s+targetLabel$/);
    if (!cm) throw new Error(`fake osascript cannot evaluate clause: ${clause}`);
    const field = cm[1] === 'eTitle' ? lc(e.title) : lc(e.description);
    return cm[2] === 'is' ? field === lc(label) : field.includes(lc(label));
  });
}

function ok(stdout) { return { code: 0, stdout: String(stdout), stderr: '' }; }

// The multi-app model: `world.front` (+ `world.elements`) is the app in front; `world.apps[name]` holds a
// running background app's own elements, `world.pids[name]` its pid, `world.running` the apps still running.
const PRESSABLE = new Set(['AXButton', 'AXCheckBox', 'AXRadioButton', 'AXPopUpButton', 'AXMenuButton', 'AXMenuItem', 'AXLink']);
function pidOfApp(world, name) { return name === world.front.name ? world.front.pid : world.pids?.[name]; }
function runningByPid(world, pid) { return (world.running ?? [world.front.name]).find((n) => String(pidOfApp(world, n)) === String(pid)) ?? null; }
function elementsOfApp(world, name) { return name === world.front.name ? (world.elements ?? []) : (world.apps?.[name] ?? []); }
function fail(stderr, code = 1) { return { code, stdout: '', stderr: String(stderr) }; }

/**
 * Interpret one osascript invocation against the world. Mutates the world for actions and returns
 * { code, stdout, stderr } plus `world` so callers persist it.
 */
export function runFakeOsascript(args, world, logPath) {
  const { argv, script } = splitArgs(args);
  if (/do shell script/i.test(script)) {
    logEvent(logPath, { tool: 'osascript', op: 'SHELL_ATTEMPT' });
    return fail('fake osascript: do shell script is forbidden');
  }
  const front = world.front;
  const elems = world.elements ?? [];

  // ── LEGACY base script (macos-control-foundation.ts @ 6ff40366) ──
  const pred = legacyPredicate(script);
  if (pred) {
    const [action, label, role] = argv;
    for (const e of elems) {
      if (pred(e, label) && (role === '' || e.role === role)) {
        if (action === 'press') { world.pressed = [...(world.pressed ?? []), labelOf(e)]; logEvent(logPath, { tool: 'osascript', op: 'legacy-press', label: labelOf(e) }); }
        else logEvent(logPath, { tool: 'osascript', op: 'legacy-focus', label: labelOf(e) });
        return ok([front.name, e.role, e.title ?? '', e.description ?? ''].join('\t'));
      }
    }
    return fail('ELEMENT_NOT_FOUND');
  }

  const marker = (script.match(/(?:--|\/\/)\s*solomon-ax:([\w-]+)/) ?? [])[1];
  logEvent(logPath, { tool: 'osascript', op: marker ?? 'unknown', argv });
  const pidOk = (pid) => String(front.pid) === String(pid);
  switch (marker) {
    case 'frontmost': {
      const focused = elems.find((e) => e.focused);
      return ok([front.name, front.pid, front.window ?? '', focused?.role ?? '', focused?.subrole ?? ''].join('\t'));
    }
    case 'snapshot': {
      const [wantPid, maxItems] = argv;
      if (wantPid && !pidOk(wantPid)) return fail('TARGET_DRIFT: no such process is frontmost');
      const lines = [[front.name, front.pid, front.window ?? ''].join('\t')];
      elems.slice(0, Number(maxItems) || 250).forEach((e, i) => {
        lines.push([i + 1, e.role ?? '', e.subrole ?? '', e.title ?? '', e.description ?? '', isSecure(e) ? '' : (e.value ?? ''), e.focused ? '1' : '0'].join('\t'));
      });
      return ok(lines.join('\n'));
    }
    case 'press': {
      const [pid, idx, wantRole, wantLabel, act] = argv;
      if (!pidOk(pid)) return fail('TARGET_DRIFT: target app is no longer frontmost');
      const e = elems[Number(idx) - 1];
      if (!e) return fail('TARGET_DRIFT: element index out of range');
      if (e.role !== wantRole) return fail('TARGET_DRIFT: role changed');
      if (lc(e.title) !== lc(wantLabel) && lc(e.description) !== lc(wantLabel)) return fail('TARGET_DRIFT: label changed');
      if (act === 'focus') { elems.forEach((x) => { x.focused = x === e; }); }
      else {
        world.pressed = [...(world.pressed ?? []), labelOf(e)];
        if (e.onPress?.status) world.status = e.onPress.status;
        if (e.onPress?.addElement) world.elements.push(e.onPress.addElement);
      }
      return ok([front.name, e.role, e.title ?? '', e.description ?? ''].join('\t'));
    }
    case 'paste': {
      const [pid] = argv;
      if (!pidOk(pid)) return fail('TARGET_DRIFT: target app is no longer frontmost');
      world.typed = [...(world.typed ?? []), world.clipboard ?? ''];
      return ok('pasted');
    }
    case 'keys': {
      const [pid, key] = argv;
      if (!pidOk(pid)) return fail('TARGET_DRIFT: target app is no longer frontmost');
      const mods = (script.match(/using \{([^}]*)\}/) ?? [])[1] ?? '';
      world.keys = [...(world.keys ?? []), { key, mods: mods.trim(), code: /key code/.test(script) }];
      return ok('keys');
    }
    case 'scroll': {
      const [pid, code, count] = argv;
      if (!pidOk(pid)) return fail('TARGET_DRIFT: target app is no longer frontmost');
      world.scrolls = [...(world.scrolls ?? []), { code: Number(code), count: Number(count) }];
      return ok('scrolled');
    }
    case 'activate': {
      const [name] = argv;
      if (!(world.installed ?? []).includes(name) && !(world.running ?? []).includes(name)) return fail(`Can't get application "${name}"`);
      world.front = { name, pid: world.pids?.[name] ?? 4242, window: name };
      return ok('activated');
    }
    case 'focus-process': {
      // System Events `set frontmost of <process> to true`: a RUNNING process only (by pid, or by name when
      // no pid is pinned), never a launch. `world.pids` names each app's pid; `world.running` lists the
      // apps still running; `world.apps` holds a non-frontmost app's own elements.
      const [wantPid, wantName] = argv;
      const running = world.running ?? [front.name];
      const pidOf = (n) => (n === front.name ? front.pid : world.pids?.[n]);
      const name = wantPid
        ? running.find((n) => String(pidOf(n)) === String(wantPid))
        : running.find((n) => lc(n) === lc(wantName));
      if (!name) return fail(`System Events got an error: Can't get application process ${wantPid ? `whose unix id is ${wantPid}` : `"${wantName}"`}.`);
      if (wantPid && wantName && lc(name) !== lc(wantName)) return fail('TARGET_DRIFT: that pid now belongs to another app');
      world.focusOps = [...(world.focusOps ?? []), { pid: wantPid, name }];
      // `focusIgnored` models macOS declining the activation: the script runs, the front does not change.
      if (!world.focusIgnored && name !== front.name) {
        if (world.apps?.[name]) { world.apps[front.name] = world.elements; world.elements = world.apps[name]; delete world.apps[name]; }
        world.front = { name, pid: pidOf(name) ?? 4242, window: world.windows?.[name] ?? name };
      }
      return ok(`${name}\t${pidOf(name) ?? ''}`);
    }
    case 'hide': case 'quit': {
      world.appOps = [...(world.appOps ?? []), { op: marker, app: argv[0] }];
      return ok(marker);
    }
    case 'window-close': {
      if (!pidOk(argv[0])) return fail('TARGET_DRIFT: target app is no longer frontmost');
      world.appOps = [...(world.appOps ?? []), { op: 'window-close', app: front.name }];
      return ok('closed');
    }
    case 'menu': {
      if (!pidOk(argv[0])) return fail('TARGET_DRIFT: target app is no longer frontmost');
      world.menus = [...(world.menus ?? []), argv.slice(1)];
      return ok('menu');
    }
    case 'volume': {
      world.volume = { mode: argv[0], value: argv[1] };
      return ok(argv[0] === 'get' ? '40' : 'ok');
    }
    case 'media': {
      const player = (script.match(/tell application "([^"]+)"/) ?? [])[1];
      world.media = [...(world.media ?? []), { player, action: argv[0] }];
      return ok('media');
    }
    case 'apps': return ok((world.running ?? [front.name]).join(', '));
    // ── the AX C API by pid (JXA): background reads and presses; the front app never changes ──
    case 'ax-locate': {
      const [wantPid, wantName] = argv;
      if (wantPid) {
        const name = runningByPid(world, wantPid);
        if (!name) return fail('execution error: Error: Error: TARGET_DRIFT: the bound process is not running (-2700)');
        if (wantName && lc(name) !== lc(wantName)) return fail('execution error: Error: Error: TARGET_DRIFT: that pid now belongs to another app (-2700)');
        return ok([name, wantPid, name === front.name ? '1' : '0'].join('\t'));
      }
      const hits = (world.running ?? [front.name]).filter((n) => lc(n) === lc(wantName));
      if (!hits.length) return fail('execution error: Error: Error: NOT_RUNNING: no running app is called that (-2700)');
      return ok([hits[0], pidOfApp(world, hits[0]), hits[0] === front.name ? '1' : '0'].join('\t'));
    }
    case 'ax-snapshot': {
      const [wantPid, maxItems] = argv;
      const name = runningByPid(world, wantPid);
      if (!name) return fail('execution error: Error: Error: TARGET_DRIFT: that process is not running (-2700)');
      const list = elementsOfApp(world, name);
      const lines = [[name, wantPid, name === front.name ? (front.window ?? name) : (world.windows?.[name] ?? name), name === front.name ? '1' : '0'].join('\t')];
      list.slice(0, Number(maxItems) || 250).forEach((e, i) => {
        lines.push([i + 1, e.role ?? '', e.subrole ?? '', e.title ?? '', e.description ?? '', isSecure(e) ? '' : (e.value ?? ''), e.focused ? '1' : '0', e.identifier ?? ''].join('\t'));
      });
      return ok(lines.join('\n'));
    }
    case 'ax-press': {
      const [pid, wantName, idx, wantRole, wantLabel, wantId] = argv;
      const name = runningByPid(world, pid);
      if (!name) return fail('execution error: Error: Error: TARGET_DRIFT: that process is not running (-2700)');
      if (lc(name) !== lc(wantName)) return fail('execution error: Error: Error: TARGET_DRIFT: that pid now belongs to another app (-2700)');
      const list = elementsOfApp(world, name);
      const e = list[Number(idx) - 1];
      if (!e) return fail('execution error: Error: Error: TARGET_DRIFT: element index out of range (-2700)');
      if (e.role !== wantRole) return fail('execution error: Error: Error: TARGET_DRIFT: role changed (-2700)');
      if ((e.title || e.description || '') !== wantLabel) return fail('execution error: Error: Error: TARGET_DRIFT: label changed (-2700)');
      if (wantId && (e.identifier ?? '') !== wantId) return fail('execution error: Error: Error: TARGET_DRIFT: identifier changed (-2700)');
      if (isSecure(e)) return fail('execution error: Error: Error: PROHIBITED: secure field (-2700)');
      const actions = e.actions ?? (PRESSABLE.has(e.role) ? ['AXPress'] : []);
      if (!actions.includes('AXPress')) return fail('execution error: Error: Error: NO_AXPRESS: the control has no accessibility press action (-2700)');
      // `axError` models AXUIElementPerformAction's answer. -25202/-25206/-25211 mean nothing happened; any other
      // code (live: Calculator's SwiftUI keypad answers -25204 kAXErrorCannotComplete) is returned AFTER the press
      // landed — unless `axErrorNoop` says the app really did nothing.
      const axError = Number(e.axError ?? 0);
      if (axError === -25202) return fail('execution error: Error: Error: TARGET_DRIFT: the control went away before the press (-2700)');
      if (axError === -25206 || axError === -25211) return fail(`execution error: Error: Error: NO_AXPRESS: the press action was refused (${axError}) (-2700)`);
      world.axPressCalls = (world.axPressCalls ?? 0) + 1;
      if (!e.axErrorNoop) {
        world.pressed = [...(world.pressed ?? []), labelOf(e)];
        world.backgroundPresses = [...(world.backgroundPresses ?? []), { app: name, label: labelOf(e), front: front.name }];
        if (e.onPress?.status) {
          world.status = e.onPress.status;
          const display = list.find((x) => x.role === 'AXStaticText');
          if (display) { if ('value' in display) display.value = e.onPress.status; else display.title = e.onPress.status; }
        }
      }
      return ok([name, e.role, labelOf(e), name === front.name ? '1' : '0', String(axError)].join('\t'));
    }
    default:
      return fail(`fake osascript: unrecognised script (${script.slice(0, 80)})`);
  }
}

/** Run any fake tool by name. Returns { code, stdout, stderr }. */
export function runFakeTool(cmd, args, input, worldPath, logPath) {
  const world = loadWorld(worldPath);
  const base = String(cmd).split('/').pop();
  let res;
  if (base === 'osascript') res = runFakeOsascript(args, world, logPath);
  else if (base === 'pbpaste') { logEvent(logPath, { tool: 'pbpaste' }); res = ok(world.clipboard ?? ''); }
  else if (base === 'pbcopy') { world.clipboard = String(input ?? ''); logEvent(logPath, { tool: 'pbcopy', length: world.clipboard.length }); res = ok(''); }
  else if (base === 'screencapture') {
    const out = args[args.length - 1];
    writeFileSync(out, PNG_1PX);
    logEvent(logPath, { tool: 'screencapture', args });
    res = ok('');
  } else if (base === 'tesseract') {
    logEvent(logPath, { tool: 'tesseract', args });
    res = existsSync(args[0]) ? ok(world.ocrText ?? 'SOLOMON OCR') : fail('cannot read image');
  } else if (base === 'shortcuts') {
    logEvent(logPath, { tool: 'shortcuts', args });
    if (args[0] === 'list') res = ok((world.shortcuts ?? []).join('\n'));
    else if (args[0] === 'run') {
      if (!(world.shortcuts ?? []).includes(args[1])) res = fail(`shortcut not found: ${args[1]}`);
      else { world.ranShortcuts = [...(world.ranShortcuts ?? []), args[1]]; res = ok(''); }
    } else res = fail('unknown shortcuts verb');
  } else if (base === 'open') {
    logEvent(logPath, { tool: 'open', args });
    const app = args[args.indexOf('-a') + 1];
    if (!(world.installed ?? []).includes(app)) res = fail(`Unable to find application named '${app}'`);
    // `openStaysBehind` models a launch that does not come forward (the owner is busy in another app):
    // the app is running afterwards, the front app is unchanged.
    else if (world.openStaysBehind) { world.running = [...new Set([...(world.running ?? [world.front.name]), app])]; res = ok(''); }
    else { world.front = { name: app, pid: world.pids?.[app] ?? 4242, window: app }; res = ok(''); }
  } else if (base === 'cp') {
    copyFileSync(args[0], args[1]); res = ok('');
  } else {
    res = fail(`fake: unknown tool ${cmd}`, 127);
  }
  saveWorld(worldPath, world);
  return res;
}
