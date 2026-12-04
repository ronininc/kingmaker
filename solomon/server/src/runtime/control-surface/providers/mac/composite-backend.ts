// COMPOSITE BACKEND — "ghost-os first, osascript/AX as fallback" (WP3).
//
// Each call goes to the primary backend (ghost) when it is available. The fallback is used ONLY when
// the primary answered UNAVAILABLE (it does not have that primitive, or cannot address the target
// uniquely) — a status that guarantees the primary performed nothing. A primary FAILED/REFUSED is
// final: the composite never retries an action on a second backend, so an action can never run twice.
import type { MacActionResult, MacBackend, MacBinding, MacEvidence, MacFindResult, MacFrontmost, MacNode, MacProcess, MacProcessSnapshot, MacTarget } from './backend.js';

const AVAILABILITY_TTL_MS = 30_000;

export class CompositeMacBackend implements MacBackend {
  readonly kind = 'composite' as const;
  private cache = new Map<MacBackend, { at: number; ok: boolean; detail: string }>();
  constructor(readonly primary: MacBackend | null, readonly fallback: MacBackend | null) {}

  private async isUp(b: MacBackend | null): Promise<boolean> {
    if (!b) return false;
    const hit = this.cache.get(b);
    if (hit && Date.now() - hit.at < AVAILABILITY_TTL_MS) return hit.ok;
    const a = await b.available().catch(() => ({ ok: false, detail: 'probe_failed' }));
    this.cache.set(b, { at: Date.now(), ...a });
    return a.ok;
  }
  /** Forget cached availability (settings change, kill switch). */
  invalidate(): void { this.cache.clear(); }

  async order(): Promise<MacBackend[]> {
    const out: MacBackend[] = [];
    if (await this.isUp(this.primary)) out.push(this.primary!);
    if (await this.isUp(this.fallback)) out.push(this.fallback!);
    return out;
  }

  async available(): Promise<{ ok: boolean; detail: string }> {
    // Shown to people: the Peekaboo backend is "Hands of Horus" (its own live detail already says so).
    const named = (b: MacBackend, detail: string) => (b.kind === 'peekaboo' ? (/^Hands of Horus/.test(detail) ? detail : `Hands of Horus:${detail}`) : `${b.kind}:${detail}`);
    const up = await this.order();
    if (up.length) return { ok: true, detail: up.map((b) => named(b, this.cache.get(b)?.detail ?? 'ok')).join(', ') };
    const details = [this.primary, this.fallback].filter(Boolean).map((b) => named(b!, this.cache.get(b!)?.detail ?? 'down'));
    return { ok: false, detail: details.join(', ') || 'no_backend' };
  }

  private async act(fn: (b: MacBackend) => Promise<MacActionResult>): Promise<MacActionResult> {
    let last: MacActionResult = { status: 'UNAVAILABLE', detail: 'No macOS control backend is available.' };
    for (const b of await this.order()) {
      last = await fn(b);
      if (last.status !== 'UNAVAILABLE') return last;
    }
    return last;
  }

  async frontmost(): Promise<MacFrontmost | null> {
    for (const b of await this.order()) { const f = await b.frontmost(); if (f) return f; }
    return null;
  }
  async observe(opts?: { app?: string }): Promise<MacNode[]> {
    const [b] = await this.order();
    return b ? b.observe(opts) : [];
  }
  async find(query: { label: string; role?: string; app?: string }): Promise<MacFindResult> {
    const [b] = await this.order();
    return b ? b.find(query) : { status: 'NOT_FOUND', candidates: [] };
  }
  async listApps(): Promise<string[]> {
    for (const b of await this.order()) { const apps = await b.listApps(); if (apps.length) return apps; }
    return [];
  }
  async screenshot(): Promise<MacEvidence> {
    let last: MacEvidence = { ok: false, detail: 'No macOS control backend is available.' };
    for (const b of await this.order()) { last = await b.screenshot(); if (last.ok) return last; }
    return last;
  }
  async ocr(path: string): Promise<{ ok: boolean; text: string; detail: string }> {
    let last = { ok: false, text: '', detail: 'No OCR backend is available.' };
    for (const b of await this.order()) { last = await b.ocr(path); if (last.ok || last.detail === 'image_outside_evidence_dir') return last; }
    return last;
  }
  click(t: MacTarget, bind: MacBinding) { return this.act((b) => b.click(t, bind)); }
  type(text: string, bind: MacBinding & { allowRed?: boolean }) { return this.act((b) => b.type(text, bind)); }
  hotkey(keys: string[], bind: MacBinding) { return this.act((b) => b.hotkey(keys, bind)); }
  scroll(d: 'up' | 'down', n: number, bind: MacBinding) { return this.act((b) => b.scroll(d, n, bind)); }
  openApp(app: string) { return this.act((b) => b.openApp(app)); }
  focusApp(app: string) { return this.act((b) => b.focusApp(app)); }
  quitApp(app: string) { return this.act((b) => b.quitApp(app)); }
  hideApp(app: string) { return this.act((b) => b.hideApp(app)); }
  menu(path: string[], bind: MacBinding) { return this.act((b) => b.menu(path, bind)); }
  windowClose(bind: MacBinding) { return this.act((b) => b.windowClose(bind)); }
  refocus(bind: MacBinding) { return this.act((b) => (b.refocus ? b.refocus(bind) : Promise.resolve<MacActionResult>({ status: 'UNAVAILABLE', detail: `${b.kind} cannot re-focus an app` }))); }
  // Pressing in the background: only a backend that can address a process by pid and press with the
  // accessibility action implements these (the osascript lane's AX C API). ghost-os does not: ghost_click
  // takes an app NAME, "auto-focuses if needed", and falls back to a synthetic click at the element's
  // screen point — which, when macOS declines that activation, lands on whatever window is in front.
  async locate(bind: MacBinding): Promise<{ proc?: MacProcess; result?: MacActionResult }> {
    let last: { proc?: MacProcess; result?: MacActionResult } = { result: { status: 'UNAVAILABLE', detail: 'No backend here can find an app without bringing it forward.' } };
    for (const b of await this.order()) {
      if (!b.locate) continue;
      last = await b.locate(bind);
      if (last.proc || last.result?.status !== 'UNAVAILABLE') return last;
    }
    return last;
  }
  async observeProcess(proc: MacProcess): Promise<MacProcessSnapshot | null> {
    for (const b of await this.order()) { if (!b.observeProcess) continue; const snap = await b.observeProcess(proc); if (snap) return snap; }
    return null;
  }
  pressInBackground(t: MacTarget, proc: MacProcess) {
    return this.act((b) => (b.pressInBackground ? b.pressInBackground(t, proc) : Promise.resolve<MacActionResult>({ status: 'UNAVAILABLE', detail: `${b.kind === 'ghost' ? 'ghost-os' : b.kind === 'peekaboo' ? 'Hands of Horus' : b.kind} cannot press a control in a background app` })));
  }
  media(a: 'play' | 'pause' | 'next' | 'previous') { return this.act((b) => b.media(a)); }
  volume(v: { level?: number; delta?: number; mute?: boolean }) { return this.act((b) => b.volume(v)); }
  undo(bind: MacBinding) { return this.act((b) => b.undo(bind)); }
  async listShortcuts(): Promise<{ ok: boolean; names: string[]; detail: string }> {
    let last = { ok: false, names: [] as string[], detail: 'No Shortcuts backend is available.' };
    for (const b of await this.order()) { last = await b.listShortcuts(); if (last.ok) return last; }
    return last;
  }
  runShortcut(name: string) { return this.act((b) => b.runShortcut(name)); }
  async shutdown(): Promise<void> {
    this.invalidate();
    await Promise.all([this.primary?.shutdown?.(), this.fallback?.shutdown?.()]);
  }
}
