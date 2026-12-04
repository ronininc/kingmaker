// OSASCRIPT BACKEND — the osascript / System Events accessibility lane as a generic MacBackend (WP3).
//
// A refactor of the macos-control-foundation.ts primitives through the injectable MacExec seam:
//  - element matching happens HERE, in TypeScript (exact > whole-word > substring; a tie asks), and the
//    AppleScript only presses ONE element by index after re-verifying its role + label, bound to the
//    pid the operator was shown — never "the first element whose title contains the label";
//  - a secure field is never read or typed into; credential apps and privacy panes are PROHIBITED;
//    shell apps (Terminal/iTerm) are RED;
//  - text goes through the clipboard, capped at 2000 chars, and the owner's clipboard is saved first and
//    restored afterwards;
//  - no `do shell script`, no generic AppleScript tool: only the fixed scripts in osascript-scripts.ts.
import { platform as osPlatform } from 'node:os';
import {
  bindingMismatch, compactOutline, driftResult, isSecureRole, matchElements, MAX_PASTE_CHARS, newEvidenceFile, parseKeyCombo, refocusBound, resolveInsideEvidenceDir, typingRefusal,
  type MacActionResult, type MacBackend, type MacBinding, type MacEvidence, type MacFindResult, type MacFrontmost, type MacNode, type MacProcess, type MacProcessSnapshot, type MacTarget,
} from './backend.js';
import { getDefaultMacExec, type MacExec, type MacExecResult } from './exec.js';
import {
  ACTIVATE_SCRIPT, AX_LOCATE_JS, AX_PRESS_JS, AX_SNAPSHOT_JS, FOCUS_PROCESS_SCRIPT, FRONTMOST_SCRIPT, HIDE_SCRIPT, jxaArgs, keysScript, mediaScript, menuScript, osascriptArgs,
  PASTE_SCRIPT, PRESS_SCRIPT, QUIT_SCRIPT, RUNNING_APPS_SCRIPT, SCROLL_SCRIPT, SNAPSHOT_SCRIPT, VOLUME_SCRIPT, WINDOW_CLOSE_SCRIPT,
} from './osascript-scripts.js';
import { listShortcuts as listShortcutsCli, runShortcut as runShortcutCli } from './shortcuts.js';

export const SNAPSHOT_MAX_ITEMS = 250;
const clean = (v: string | undefined, max = 240): string => {
  const t = String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t === 'missing value' ? '' : t.slice(0, max);
};
const errText = (r: MacExecResult): string => clean(r.stderr || r.error || `exit ${r.code}`, 300);
const APP_NAME_RX = /^[\p{L}\p{N} .+&'()_-]{1,80}$/u;

/** Parse the FRONTMOST_SCRIPT output. */
export function parseFrontmost(stdout: string): MacFrontmost | null {
  const [app = '', pid = '', window = '', role = '', subrole = ''] = String(stdout).replace(/\r/g, '').replace(/\n+$/, '').split('\t');
  if (!clean(app)) return null;
  const n = Number(pid);
  return { app: clean(app), pid: Number.isFinite(n) && n > 0 ? n : null, window: clean(window), focusedRole: clean(role), focusedSecure: isSecureRole(clean(role), clean(subrole)) };
}

/** Parse the SNAPSHOT_SCRIPT output into the frontmost header + nodes (refs are 'ax:<pid>:<index>'). */
export function parseSnapshot(stdout: string): { front: MacFrontmost | null; nodes: MacNode[] } {
  const lines = String(stdout).replace(/\r/g, '').split('\n');
  const [app = '', pid = '', window = ''] = (lines.shift() ?? '').split('\t');
  const pidN = Number(pid);
  const front: MacFrontmost | null = clean(app) ? { app: clean(app), pid: Number.isFinite(pidN) && pidN > 0 ? pidN : null, window: clean(window) } : null;
  const nodes: MacNode[] = [];
  for (const line of lines) {
    const m = line.match(/^(\d+)\t/);
    if (!m) continue; // a value containing a newline spills onto a continuation line; drop it
    const [idx, role = '', subrole = '', title = '', description = '', value = '', focused = ''] = line.split('\t');
    const secure = isSecureRole(clean(role), clean(subrole));
    const label = clean(title) || clean(description);
    nodes.push({
      ref: `ax:${front?.pid ?? 0}:${idx}`, role: clean(role, 80), subrole: clean(subrole, 80) || undefined, label,
      description: clean(description) || undefined, value: secure ? null : (clean(value, 200) || null), focused: focused === '1', secure,
    });
  }
  return { front, nodes };
}

function parseRef(ref: string | undefined): { pid: number; index: number } | null {
  const m = String(ref ?? '').match(/^ax:(\d+):(\d+)$/);
  return m ? { pid: Number(m[1]), index: Number(m[2]) } : null;
}

/** Parse AX_LOCATE_JS output: name, pid, active. */
export function parseProcessLine(stdout: string): MacProcess | null {
  const [app = '', pid = '', active = ''] = String(stdout).replace(/\r/g, '').trim().split('\t');
  const n = Number(pid);
  return clean(app) && Number.isFinite(n) && n > 0 ? { app: clean(app), pid: n, frontmost: active === '1' } : null;
}

/**
 * Parse AX_SNAPSHOT_JS output (one pid's window, read by the AX C API). Refs are 'axp:<pid>:<index>' — a
 * different walk (and so a different index) than System Events' 'ax:' refs, which must never be confused.
 */
export function parseAxSnapshot(stdout: string): MacProcessSnapshot | null {
  const lines = String(stdout).replace(/\r/g, '').split('\n');
  const [app = '', pid = '', window = '', active = ''] = (lines.shift() ?? '').split('\t');
  const pidN = Number(pid);
  if (!clean(app) || !Number.isFinite(pidN) || pidN <= 0) return null;
  const nodes: MacNode[] = [];
  for (const line of lines) {
    if (!/^\d+\t/.test(line)) continue;
    const [idx, role = '', subrole = '', title = '', description = '', value = '', focused = '', identifier = ''] = line.split('\t');
    const secure = isSecureRole(clean(role), clean(subrole));
    nodes.push({
      ref: `axp:${pidN}:${idx}`, role: clean(role, 80), subrole: clean(subrole, 80) || undefined, label: clean(title) || clean(description),
      description: clean(description) || undefined, value: secure ? null : (clean(value, 200) || null), focused: focused === '1', secure,
      identifier: clean(identifier, 120) || undefined,
    });
  }
  return { proc: { app: clean(app), pid: pidN, frontmost: active === '1' }, window: clean(window), nodes };
}

function parseAxpRef(ref: string | undefined): { pid: number; index: number } | null {
  const m = String(ref ?? '').match(/^axp:(\d+):(\d+)$/);
  return m ? { pid: Number(m[1]), index: Number(m[2]) } : null;
}
const sameProc = (x: MacProcess, y: MacProcess): boolean => x.pid === y.pid && x.app.toLowerCase() === y.app.toLowerCase();

export interface OsascriptBackendOptions { exec?: MacExec; platform?: NodeJS.Platform }

export class OsascriptMacBackend implements MacBackend {
  readonly kind = 'osascript' as const;
  private readonly exec: MacExec;
  private readonly platform: NodeJS.Platform;
  constructor(opts: OsascriptBackendOptions = {}) {
    this.exec = opts.exec ?? getDefaultMacExec();
    this.platform = opts.platform ?? osPlatform();
  }

  private osa(lines: string[], argv: Array<string | number> = [], timeoutMs = 15_000): Promise<MacExecResult> {
    return this.exec.run('osascript', osascriptArgs(lines, argv), { timeoutMs });
  }
  private jxa(lines: string[], argv: Array<string | number> = [], timeoutMs = 15_000): Promise<MacExecResult> {
    return this.exec.run('osascript', jxaArgs(lines, argv), { timeoutMs });
  }
  private unsupported(): MacActionResult { return { status: 'UNAVAILABLE', detail: 'The osascript lane needs macOS.' }; }

  async available(): Promise<{ ok: boolean; detail: string }> {
    if (this.platform !== 'darwin') return { ok: false, detail: 'unsupported_platform' };
    const r = await this.osa(FRONTMOST_SCRIPT, [], 5_000);
    return r.code === 0 && parseFrontmost(r.stdout) ? { ok: true, detail: 'accessibility_effective' } : { ok: false, detail: `accessibility_not_effective: ${errText(r)}` };
  }

  async frontmost(): Promise<MacFrontmost | null> {
    if (this.platform !== 'darwin') return null;
    const r = await this.osa(FRONTMOST_SCRIPT, [], 8_000);
    return r.code === 0 ? parseFrontmost(r.stdout) : null;
  }

  private async snapshot(pid?: number | null): Promise<{ front: MacFrontmost | null; nodes: MacNode[]; error?: string }> {
    if (this.platform !== 'darwin') return { front: null, nodes: [], error: 'unsupported_platform' };
    const r = await this.osa(SNAPSHOT_SCRIPT, [pid ? String(pid) : '', SNAPSHOT_MAX_ITEMS], 20_000);
    if (r.code !== 0) return { front: null, nodes: [], error: errText(r) };
    return parseSnapshot(r.stdout);
  }

  async observe(): Promise<MacNode[]> { return (await this.snapshot()).nodes; }

  async find(query: { label: string; role?: string; app?: string }): Promise<MacFindResult> {
    const snap = await this.snapshot();
    if (query.app && snap.front && snap.front.app.toLowerCase() !== query.app.toLowerCase()) return { status: 'NOT_FOUND', candidates: [] };
    return matchElements(snap.nodes, query);
  }

  async listApps(): Promise<string[]> {
    if (this.platform !== 'darwin') return [];
    const r = await this.osa(RUNNING_APPS_SCRIPT, [], 8_000);
    return r.code === 0 ? r.stdout.split(',').map((s) => clean(s)).filter(Boolean) : [];
  }

  async screenshot(): Promise<MacEvidence> {
    if (this.platform !== 'darwin') return { ok: false, detail: 'unsupported_platform' };
    const target = newEvidenceFile('mac-screen');
    const r = await this.exec.run('screencapture', ['-x', target.path], { timeoutMs: 15_000 });
    return r.code === 0 ? { ok: true, path: target.path, url: target.url, detail: 'captured' } : { ok: false, detail: `screencapture_failed: ${errText(r)}` };
  }

  async ocr(evidencePath: string): Promise<{ ok: boolean; text: string; detail: string }> {
    const path = resolveInsideEvidenceDir(evidencePath);
    if (!path) return { ok: false, text: '', detail: 'image_outside_evidence_dir' };
    const bin = String(process.env.SOLOMON_TESSERACT ?? '').trim() || 'tesseract';
    const r = await this.exec.run(bin, [path, 'stdout', '-l', 'eng'], { timeoutMs: 60_000 });
    return r.code === 0 ? { ok: true, text: r.stdout.replace(/\r/g, '').trim(), detail: 'ocr' } : { ok: false, text: '', detail: `ocr_unavailable: ${errText(r)}` };
  }

  /**
   * LOSING FOCUS IS NOT DRIFT: bring the bound process back (System Events, by the pinned pid, else by name;
   * never a launch) and re-verify the app and pid in front — see refocusBound. Every action script still
   * re-checks `frontmost of p` by pid at the moment it acts, so a switch after this point is TARGET_DRIFT.
   */
  async refocus(bind: MacBinding): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    const b = await refocusBound(bind, {
      front: () => this.frontmost(),
      focus: async (x) => {
        const r = await this.osa(FOCUS_PROCESS_SCRIPT, [typeof x.pid === 'number' ? x.pid : '', clean(x.app, 80)], 10_000);
        return r.code === 0 ? null : { refuse: /TARGET_DRIFT/.test(r.stderr) ? errText(r) : `the bound app is not running: ${errText(r)}` };
      },
    });
    if (b.result) return b.result;
    return { status: 'OK', detail: b.refocused ? `Brought ${b.front!.app} back to the front.` : `${b.front!.app} is in front.`, data: { refocused: b.refocused === true } };
  }

  // ── Pressing in the background (the AX C API by pid; see AX_PRESS_JS) ─────────────────────────────

  async locate(bind: MacBinding): Promise<{ proc?: MacProcess; result?: MacActionResult }> {
    if (this.platform !== 'darwin') return { result: this.unsupported() };
    const app = clean(bind.app, 80);
    const pid = typeof bind.pid === 'number' ? bind.pid : null;
    if (!app && pid === null) return { result: { status: 'UNAVAILABLE', detail: 'No app is bound to this step.' } };
    const r = await this.jxa(AX_LOCATE_JS, [pid ?? '', app], 10_000);
    if (r.code !== 0) {
      // Quit, relaunched under another pid, or never running: drift, and nothing is pressed anywhere.
      if (/TARGET_DRIFT|NOT_RUNNING/.test(r.stderr)) return { result: driftResult(errText(r)) };
      return { result: { status: 'UNAVAILABLE', detail: `The running apps could not be read: ${errText(r)}` } };
    }
    const proc = parseProcessLine(r.stdout);
    if (!proc) return { result: { status: 'UNAVAILABLE', detail: 'The running apps could not be read.' } };
    if ((pid !== null && proc.pid !== pid) || (app && proc.app.toLowerCase() !== app.toLowerCase())) return { result: driftResult(`found ${proc.app} pid ${proc.pid}, not ${app || '?'} pid ${pid ?? '?'}`) };
    return { proc };
  }

  async observeProcess(proc: MacProcess): Promise<MacProcessSnapshot | null> {
    if (this.platform !== 'darwin') return null;
    const r = await this.jxa(AX_SNAPSHOT_JS, [proc.pid, SNAPSHOT_MAX_ITEMS], 20_000);
    return r.code === 0 ? parseAxSnapshot(r.stdout) : null;
  }

  async pressInBackground(target: MacTarget, proc: MacProcess): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    let node: MacNode | undefined;
    const ref = parseAxpRef(target.ref);
    if (ref && ref.pid === proc.pid) {
      // A ref from observeProcess of THIS pid, re-bound a moment ago by label and role: the press script
      // re-verifies role, label and identifier at that index before acting (and refuses on any change).
      node = { ref: target.ref!, role: target.role ?? '', label: target.label ?? '', value: null, focused: false, secure: false, identifier: target.identifier };
    } else {
      // Otherwise re-read THAT pid's tree now and re-bind by label and role: exactly one, or nothing is pressed.
      const snap = await this.observeProcess(proc);
      if (!snap) return { status: 'UNAVAILABLE', detail: `${proc.app}'s controls could not be read from the background.` };
      if (!sameProc(snap.proc, proc)) return driftResult(`${proc.app} pid ${proc.pid} is now ${snap.proc.app} pid ${snap.proc.pid}`);
      const found = matchElements(snap.nodes, { label: target.label ?? '', role: target.role });
      if (found.status === 'AMBIGUOUS') return { status: 'NEEDS_DISAMBIGUATION', detail: `More than one control in ${proc.app} matches "${target.label}". Which one?`, candidates: found.candidates };
      if (found.status === 'NOT_FOUND') return { status: 'NEEDS_DISAMBIGUATION', detail: `I can't find "${target.label}" in ${proc.app}.`, candidates: found.candidates };
      node = found.node!;
      if (node.secure) return { status: 'REFUSED', refusal: 'PROHIBITED', detail: 'That is a secure (password) field. I never act on it; you have to.' };
    }
    const at = parseAxpRef(node.ref)!;
    if (!node.role || !node.label) return { status: 'UNAVAILABLE', detail: 'The control has no role or label to re-verify, so it is not pressed in the background.' };
    const r = await this.jxa(AX_PRESS_JS, [proc.pid, proc.app, at.index, node.role, node.label, node.identifier ?? ''], 20_000);
    if (r.code !== 0) {
      // Every refusal below is raised BEFORE the press action, so nothing was pressed.
      if (/NO_AXPRESS/.test(r.stderr)) return { status: 'UNAVAILABLE', detail: `"${node.label}" has no accessibility press action, so it can't be pressed with ${proc.app} in the background`, data: { reason: 'no_ax_press' } };
      if (/TARGET_DRIFT/.test(r.stderr)) return driftResult(errText(r));
      if (/PROHIBITED/.test(r.stderr)) return { status: 'REFUSED', refusal: 'PROHIBITED', detail: 'That is a secure (password) field. I never act on it; you have to.' };
      // A timeout may have cut the script off at any point, the press included: say exactly that (FAILED is final).
      if (r.timedOut) return { status: 'FAILED', detail: `The press of "${node.label}" in ${proc.app} timed out; I can't tell whether it landed.` };
      return { status: 'FAILED', detail: `The press did not run: ${errText(r)}` };
    }
    // The press action was sent. AXError 0 means the app acknowledged it; anything else (Calculator's SwiftUI
    // keypad answers kAXErrorCannotComplete to presses it performs, live 2026-10-07) may still have landed, so it
    // is OK-but-unacknowledged: never FAILED (which invites a second press) and never a fallback re-focus.
    const axError = Number(String(r.stdout).replace(/\r/g, '').trim().split('\t')[4] ?? '0') || 0;
    const acknowledged = axError === 0;
    return {
      status: 'OK',
      detail: acknowledged ? `Pressed "${node.label}" in ${proc.app} without bringing it forward.` : `Sent the press to "${node.label}" in ${proc.app} without bringing it forward, but ${proc.app} did not acknowledge it (AX error ${axError}).`,
      matched: node, data: { background: true, acknowledged, axError },
    };
  }

  /** Resolve a click target to ONE node in the bound app (exact > word > substring; ties ask). */
  private async resolveTarget(target: MacTarget, bind: MacBinding): Promise<{ node?: MacNode; front?: MacFrontmost; result?: MacActionResult }> {
    if (bind.app || typeof bind.pid === 'number') {
      const re = await this.refocus(bind);
      if (re.status !== 'OK') return { result: re };
    }
    // Re-read the tree NOW (after any re-focus) and re-bind the target by ref, label and role.
    const snap = await this.snapshot();
    if (!snap.front) return { result: { status: 'UNAVAILABLE', detail: `The screen could not be read: ${snap.error ?? 'unknown'}` } };
    const drift = bindingDrift(snap.front, bind);
    if (drift) return { result: drift };
    if (target.ref && target.ref.startsWith('ax:')) {
      const node = snap.nodes.find((n) => n.ref === target.ref);
      if (!node || (target.label && node.label.toLowerCase() !== target.label.toLowerCase() && (node.description ?? '').toLowerCase() !== target.label.toLowerCase())) {
        return { result: { status: 'REFUSED', refusal: 'target_drift', detail: 'The screen changed since I showed you; nothing was clicked.' } };
      }
      return { node, front: snap.front };
    }
    const found = matchElements(snap.nodes, { label: target.label ?? '', role: target.role });
    if (found.status === 'FOUND') return { node: found.node, front: snap.front };
    if (found.status === 'AMBIGUOUS') return { result: { status: 'NEEDS_DISAMBIGUATION', detail: `More than one control matches "${target.label}". Which one?`, candidates: found.candidates } };
    return { result: { status: 'NEEDS_DISAMBIGUATION', detail: `I can't find "${target.label}" on screen.`, candidates: found.candidates } };
  }

  private async pressNode(node: MacNode, front: MacFrontmost, act: 'press' | 'focus'): Promise<MacActionResult> {
    const ref = parseRef(node.ref);
    if (!ref || !front.pid) return { status: 'FAILED', detail: 'The element has no addressable reference.' };
    const wantLabel = node.label;
    const r = await this.osa(PRESS_SCRIPT, [ref.pid, ref.index, node.role, wantLabel, act], 20_000);
    if (r.code !== 0) {
      return /TARGET_DRIFT/.test(r.stderr)
        ? { status: 'REFUSED', refusal: 'target_drift', detail: 'The screen changed since I showed you; nothing was clicked.' }
        : { status: 'FAILED', detail: `The ${act} did not run: ${errText(r)}` };
    }
    return { status: 'OK', detail: `${act === 'press' ? 'Pressed' : 'Focused'} "${wantLabel}" in ${front.app}.`, matched: node };
  }

  async click(target: MacTarget, bind: MacBinding): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    // A named target app is a binding too: the snapshot below reads the FRONT app.
    const resolved = await this.resolveTarget(target, { ...bind, app: bind.app ?? (clean(target.app, 80) || undefined) });
    if (resolved.result) return resolved.result;
    const node = resolved.node!;
    if (node.secure) return { status: 'REFUSED', refusal: 'PROHIBITED', detail: 'That is a secure (password) field. I never act on it; you have to.' };
    return this.pressNode(node, resolved.front!, 'press');
  }

  /** Focus an element (legacy native-control focus route). */
  async focusElement(target: MacTarget, bind: MacBinding): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    const resolved = await this.resolveTarget(target, bind);
    if (resolved.result) return resolved.result;
    if (resolved.node!.secure) return { status: 'REFUSED', refusal: 'PROHIBITED', detail: 'That is a secure (password) field. I never act on it; you have to.' };
    return this.pressNode(resolved.node!, resolved.front!, 'focus');
  }

  async type(text: string, bind: MacBinding & { allowRed?: boolean }): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    const value = String(text ?? '').replace(/\u0000/g, '');
    if (!value.trim()) return { status: 'FAILED', detail: 'Nothing to type.' };
    if (value.length > MAX_PASTE_CHARS) return { status: 'REFUSED', refusal: 'too_long', detail: `That is ${value.length} characters; I type at most ${MAX_PASTE_CHARS} at a time.` };
    if (bind.app || typeof bind.pid === 'number') {
      const re = await this.refocus(bind);
      if (re.status !== 'OK') return re.refusal === 'target_drift' ? { ...re, detail: 'The screen changed since I showed you; nothing was typed.' } : re;
    }
    const front = await this.frontmost();
    const drift = front ? bindingDrift(front, bind) : null;
    if (drift) return drift;
    const refusal = typingRefusal(front, { allowRed: bind.allowRed });
    if (refusal) return refusal;
    // Save the owner's clipboard, stage the text, paste bound to the pid, then ALWAYS restore.
    const saved = await this.exec.run('pbpaste', [], { timeoutMs: 5_000 });
    try {
      const staged = await this.exec.run('pbcopy', [], { input: value, timeoutMs: 5_000 });
      if (staged.code !== 0) return { status: 'FAILED', detail: 'The text could not be staged on the clipboard.' };
      const pasted = await this.osa(PASTE_SCRIPT, [front!.pid ?? 0], 10_000);
      if (pasted.code !== 0) {
        return /TARGET_DRIFT/.test(pasted.stderr)
          ? { status: 'REFUSED', refusal: 'target_drift', detail: 'The screen changed since I showed you; nothing was typed.' }
          : { status: 'FAILED', detail: `Typing failed: ${errText(pasted)}` };
      }
      return { status: 'OK', detail: `Typed ${value.length} characters into ${front!.app}.` };
    } finally {
      if (saved.code === 0) await this.exec.run('pbcopy', [], { input: saved.stdoutBuffer, timeoutMs: 5_000 });
    }
  }

  private async boundFront(bind: MacBinding): Promise<{ front?: MacFrontmost; result?: MacActionResult }> {
    if (bind.app || typeof bind.pid === 'number') {
      const re = await this.refocus(bind);
      if (re.status !== 'OK') return { result: re };
    }
    const front = await this.frontmost();
    if (!front || !front.pid) return { result: { status: 'UNAVAILABLE', detail: 'The frontmost app could not be read.' } };
    const drift = bindingDrift(front, bind);
    return drift ? { result: drift } : { front };
  }

  async hotkey(keys: string[], bind: MacBinding): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    const combo = parseKeyCombo(keys);
    if (!combo) return { status: 'FAILED', detail: `I can't parse the key combination ${JSON.stringify(keys)}.` };
    const b = await this.boundFront(bind);
    if (b.result) return b.result;
    const r = await this.osa(keysScript(combo.modifiers, combo.keyCode !== null), [b.front!.pid!, combo.keyCode ?? combo.key], 10_000);
    return r.code === 0 ? { status: 'OK', detail: `Pressed ${combo.canonical} in ${b.front!.app}.` } : driftOr(r, 'The key press did not run');
  }

  async scroll(direction: 'up' | 'down', amount: number, bind: MacBinding): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    if (direction !== 'up' && direction !== 'down') return { status: 'FAILED', detail: 'Scroll direction must be up or down.' };
    const b = await this.boundFront(bind);
    if (b.result) return b.result;
    const n = Math.max(1, Math.min(8, Math.round(Number(amount) || 1)));
    const r = await this.osa(SCROLL_SCRIPT, [b.front!.pid!, direction === 'down' ? 121 : 116, n], 10_000);
    return r.code === 0 ? { status: 'OK', detail: `Scrolled ${direction} ${n}.` } : driftOr(r, 'The scroll did not run');
  }

  private appArg(app: string): string | null {
    const a = clean(app, 80);
    return APP_NAME_RX.test(a) ? a : null;
  }

  async openApp(app: string): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    const a = this.appArg(app);
    if (!a) return { status: 'FAILED', detail: 'That app name is empty or unsafe.' };
    const r = await this.exec.run('open', ['-a', a], { timeoutMs: 15_000 });
    return r.code === 0 ? { status: 'OK', detail: `Opened ${a}.` } : { status: 'FAILED', detail: `I couldn't open ${a}: ${errText(r)}` };
  }
  async focusApp(app: string): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    const a = this.appArg(app);
    if (!a) return { status: 'FAILED', detail: 'That app name is empty or unsafe.' };
    const r = await this.osa(ACTIVATE_SCRIPT, [a], 10_000);
    return r.code === 0 ? { status: 'OK', detail: `Switched to ${a}.` } : { status: 'FAILED', detail: `I couldn't switch to ${a}: ${errText(r)}` };
  }
  async quitApp(app: string): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    const a = this.appArg(app);
    if (!a) return { status: 'FAILED', detail: 'That app name is empty or unsafe.' };
    const r = await this.osa(QUIT_SCRIPT, [a], 15_000);
    return r.code === 0 ? { status: 'OK', detail: `Asked ${a} to quit.` } : { status: 'FAILED', detail: `I couldn't quit ${a}: ${errText(r)}` };
  }
  async hideApp(app: string): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    const a = this.appArg(app);
    if (!a) return { status: 'FAILED', detail: 'That app name is empty or unsafe.' };
    const r = await this.osa(HIDE_SCRIPT, [a], 10_000);
    return r.code === 0 ? { status: 'OK', detail: `Hid ${a}.` } : { status: 'FAILED', detail: `I couldn't hide ${a}: ${errText(r)}` };
  }

  async menu(path: string[], bind: MacBinding): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    const parts = (Array.isArray(path) ? path : []).map((p) => clean(p, 80)).filter(Boolean);
    if (parts.length < 2 || parts.length > 3) return { status: 'FAILED', detail: 'A menu path needs 2 or 3 parts, e.g. ["File", "New Note"].' };
    const b = await this.boundFront(bind);
    if (b.result) return b.result;
    const r = await this.osa(menuScript(parts.length as 2 | 3), [b.front!.pid!, ...parts], 15_000);
    return r.code === 0 ? { status: 'OK', detail: `Chose ${parts.join(' > ')} in ${b.front!.app}.` } : driftOr(r, 'The menu item was not chosen');
  }

  async windowClose(bind: MacBinding): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    const b = await this.boundFront(bind);
    if (b.result) return b.result;
    const r = await this.osa(WINDOW_CLOSE_SCRIPT, [b.front!.pid!], 10_000);
    return r.code === 0 ? { status: 'OK', detail: `Closed the front ${b.front!.app} window.` } : driftOr(r, 'The window was not closed');
  }

  async media(action: 'play' | 'pause' | 'next' | 'previous'): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    if (!['play', 'pause', 'next', 'previous'].includes(action)) return { status: 'FAILED', detail: 'Unknown media action.' };
    const running = await this.listApps();
    const player = running.includes('Spotify') ? 'Spotify' : running.includes('Music') ? 'Music' : null;
    if (!player) return { status: 'FAILED', detail: 'No media player (Music or Spotify) is running.' };
    const r = await this.osa(mediaScript(player), [action], 10_000);
    return r.code === 0 ? { status: 'OK', detail: `${player}: ${action}.` } : { status: 'FAILED', detail: `Media control failed: ${errText(r)}` };
  }

  async volume(input: { level?: number; delta?: number; mute?: boolean }): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    if (typeof input.mute === 'boolean') {
      const r = await this.osa(VOLUME_SCRIPT, ['mute', input.mute ? 'true' : 'false'], 5_000);
      return r.code === 0 ? { status: 'OK', detail: input.mute ? 'Muted.' : 'Unmuted.' } : { status: 'FAILED', detail: errText(r) };
    }
    let level = typeof input.level === 'number' ? input.level : null;
    if (level === null && typeof input.delta === 'number') {
      const cur = await this.osa(VOLUME_SCRIPT, ['get'], 5_000);
      const now = Number(cur.stdout.trim());
      if (cur.code !== 0 || !Number.isFinite(now)) return { status: 'FAILED', detail: 'The current volume could not be read.' };
      level = now + input.delta;
    }
    if (level === null) return { status: 'FAILED', detail: 'Say a level, a change, or mute.' };
    const bounded = Math.max(0, Math.min(100, Math.round(level)));
    const r = await this.osa(VOLUME_SCRIPT, ['set', bounded], 5_000);
    return r.code === 0 ? { status: 'OK', detail: `Volume ${bounded}.`, data: { level: bounded } } : { status: 'FAILED', detail: errText(r) };
  }

  async undo(bind: MacBinding): Promise<MacActionResult> { return this.hotkey(['cmd', 'z'], bind); }

  async listShortcuts(): Promise<{ ok: boolean; names: string[]; detail: string }> {
    if (this.platform !== 'darwin') return { ok: false, names: [], detail: 'unsupported_platform' };
    return listShortcutsCli(this.exec);
  }
  async runShortcut(name: string): Promise<MacActionResult> {
    if (this.platform !== 'darwin') return this.unsupported();
    return runShortcutCli(this.exec, name);
  }

  /** The compact outline for provider.observe() (exposed for the legacy lane too). */
  static outline(nodes: MacNode[]): string { return compactOutline(nodes); }
}

/** A binding check: the frontmost app/pid must still be the one the operator was shown (after any re-focus). */
export function bindingDrift(front: MacFrontmost, bind: MacBinding): MacActionResult | null {
  const why = bindingMismatch(front, bind);
  return why ? driftResult(why) : null;
}

function driftOr(r: MacExecResult, what: string): MacActionResult {
  return /TARGET_DRIFT/.test(r.stderr)
    ? { status: 'REFUSED', refusal: 'target_drift', detail: 'The screen changed since I showed you; nothing was changed.' }
    : { status: 'FAILED', detail: `${what}: ${errText(r)}` };
}
