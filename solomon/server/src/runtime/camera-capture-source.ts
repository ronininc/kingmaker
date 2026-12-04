// Acquires images for authorized visible viewers. Deadlines acquire media, never poll status.
import { CAMERA_ID, fetchCameraFrame, type FrameProbe } from './place-intel.js';
import { getNetworkPolicyMode, outboundChannelApproved } from './network-policy.js';
import { onRuntimeStatusChanged } from './status-changes.js';

export const CAMERA_CAPTURE_MS = 15_000;
export const CAMERA_CAPTURE_BYTES = 4_000_000;
export interface CameraCapture {
  id: string; revision: number; frameRevision: number;
  state: 'capturing' | 'ready' | 'unavailable' | 'blocked';
  source: FrameProbe['source']; observedAt: string | null; capturedAt: string | null;
  contentType: string | null; error: string | null;
}
interface Entry { view: CameraCapture; bytes?: Buffer; nextAt: number; controller?: AbortController }
interface Viewer { ids: string[]; authorized(): boolean; changed(): void }
export function cameraCaptureAllowed(): boolean {
  return getNetworkPolicyMode() === 'STANDARD' && outboundChannelApproved('rest');
}
export function createCameraCaptureSource(deps: {
  acquire?: (id: string, signal: AbortSignal) => Promise<FrameProbe>;
  allowed?: () => boolean; subscribePolicy?: (changed: () => void) => () => void;
  now?: () => number; schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancel?: (timer: ReturnType<typeof setTimeout>) => void;
} = {}) {
  const acquire = deps.acquire ?? ((id, signal) => fetchCameraFrame(id, { fresh: true, signal, cache: false }));
  const allowed = deps.allowed ?? cameraCaptureAllowed, now = deps.now ?? Date.now;
  const schedule = deps.schedule ?? setTimeout, cancel = deps.cancel ?? clearTimeout;
  const entries = new Map<string, Entry>(), viewers = new Set<Viewer>();
  let sequence = 0, active = 0, timer: ReturnType<typeof setTimeout> | undefined;
  let stopPolicy = () => {}, disposed = false;
  const notify = (id: string) => { for (const viewer of [...viewers]) if (viewer.ids.includes(id)) {
    try { viewer.changed(); } catch { /* one closed observer cannot stop capture */ }
  } };
  const stamp = (entry: Entry) => { entry.view.revision = ++sequence; notify(entry.view.id); };
  const remove = (viewer: Viewer) => {
    viewers.delete(viewer);
    for (const id of viewer.ids) if (![...viewers].some(other => other.ids.includes(id))) {
      entries.get(id)?.controller?.abort(); entries.delete(id);
    }
    if (!viewers.size) { stopPolicy(); stopPolicy = () => {}; }
  };
  const prune = () => { for (const viewer of [...viewers]) if (!viewer.authorized()) remove(viewer); };
  const bytesUsed = () => [...entries.values()].reduce((n, entry) => n + (entry.bytes?.length ?? 0), 0);
  const pump = () => {
    if (timer) cancel(timer); timer = undefined;
    if (disposed) return;
    prune();
    if (!allowed()) {
      for (const entry of entries.values()) {
        entry.controller?.abort(); entry.bytes = undefined;
        if (entry.view.state !== 'blocked') {
          Object.assign(entry.view, { state: 'blocked', frameRevision: 0, source: 'unknown', observedAt: null,
            capturedAt: null, contentType: null, error: 'NETWORK_POLICY' }); stamp(entry);
        }
        entry.nextAt = now();
      }
      return;
    }
    for (const [id, entry] of entries) {
      if (active >= 2) break;
      if (entry.controller || entry.nextAt > now()) continue;
      const controller = new AbortController(); entry.controller = controller; active++;
      entry.view.state = 'capturing'; entry.view.error = null; stamp(entry);
      void Promise.resolve().then(() => {
        if (controller.signal.aborted || !allowed() || entries.get(id) !== entry) throw new Error('CAPTURE_CANCELLED');
        return acquire(id, controller.signal);
      }).then(probe => {
        prune();
        if (controller.signal.aborted || !allowed() || entries.get(id) !== entry) return;
        const bytes = probe.bytes;
        const valid = probe.ok && (probe.source === 'upstream-image' || probe.source === 'streetview')
          && /^image\/(jpeg|png|gif|webp)$/.test(probe.contentType ?? '') && bytes && bytes.length > 0
          && bytes.length <= CAMERA_CAPTURE_BYTES;
        if (valid && bytesUsed() - (entry.bytes?.length ?? 0) + bytes.length <= 16_000_000) {
          entry.bytes = bytes;
          Object.assign(entry.view, { state: 'ready', source: probe.source, contentType: probe.contentType,
            observedAt: probe.observedAt ?? null, capturedAt: new Date(now()).toISOString(), error: null,
            frameRevision: sequence + 1 });
        } else {
          entry.view.state = 'unavailable';
          entry.view.error = valid ? 'CAPTURE_MEMORY_BUDGET'
            : /^[A-Z0-9_]{1,80}$/.test(probe.error ?? '') ? probe.error! : 'NO_VERIFIED_FRAME';
          if (!entry.bytes) { entry.view.source = probe.source; entry.view.frameRevision = 0; }
        }
        stamp(entry);
      }, () => {
        if (controller.signal.aborted || entries.get(id) !== entry) return;
        entry.view.state = 'unavailable'; entry.view.error = 'CAPTURE_FAILED'; stamp(entry);
      }).finally(() => {
        active--; entry.controller = undefined;
        entry.nextAt = now() + (entry.view.state === 'blocked' ? 0 : CAMERA_CAPTURE_MS); pump();
      });
    }
    const pending = [...entries.values()].filter(entry => !entry.controller);
    if (active < 2 && pending.length) {
      const delay = Math.max(0, Math.min(...pending.map(entry => entry.nextAt)) - now());
      timer = schedule(pump, delay); timer.unref?.();
    }
  };
  return {
    watch(ids: string[], authorized: () => boolean, changed: () => void): () => void {
      if (disposed || !authorized()) throw new Error('CAPTURE_AUTHORITY_REQUIRED');
      if (!ids.length || ids.length > 6 || new Set(ids).size !== ids.length || ids.some(id => !CAMERA_ID.test(id))) throw new Error('BAD_CAMERA_IDS');
      if (viewers.size >= 32 || new Set([...entries.keys(), ...ids]).size > 24) throw new Error('CAPTURE_CAPACITY');
      const viewer = { ids: [...ids], authorized, changed }; viewers.add(viewer);
      for (const id of ids) if (!entries.has(id)) entries.set(id, { nextAt: now(), view: { id, revision: ++sequence,
        frameRevision: 0, state: 'capturing', source: 'unknown', observedAt: null, capturedAt: null, contentType: null, error: null } });
      if (viewers.size === 1) stopPolicy = (deps.subscribePolicy ?? onRuntimeStatusChanged)(pump);
      pump();
      let stopped = false;
      return () => { if (stopped) return; stopped = true; remove(viewer); pump(); };
    },
    snapshot(ids: string[]): CameraCapture[] { return ids.map(id => ({ ...entries.get(id)!.view })); },
    frame(id: string, revision: number): { bytes: Buffer; contentType: string } | null {
      prune(); const entry = entries.get(id);
      return allowed() && entry?.bytes && entry.view.frameRevision === revision
        ? { bytes: entry.bytes, contentType: entry.view.contentType! } : null;
    },
    dispose() { disposed = true; for (const viewer of [...viewers]) remove(viewer); if (timer) cancel(timer); timer = undefined; },
  };
}
export const cameraCaptureSource = createCameraCaptureSource();
