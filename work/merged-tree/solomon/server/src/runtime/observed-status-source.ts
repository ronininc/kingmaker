// Coalesce source invalidations, serialize builds, and discard a build invalidated
// while it was awaiting I/O. Deadlines are state expiry events, never fetch polls.
export function observeStatus<T>(options: {
  build(): Promise<T>;
  subscribe(changed: () => void): () => void;
  signature(value: T): string;
  deadline(value: T): number | null;
}) {
  let closed = false;
  let revision = 0;
  let published = -1;
  let running = false;
  let queued = false;
  let current: T;
  let signature: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const failures = new Set<() => void>();
  let resolveReady!: () => void;
  let rejectReady!: (error: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const queue = () => {
    if (closed || running || queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; void refresh(); });
  };
  const invalidate = () => { revision++; queue(); };
  const refresh = async () => {
    if (closed || running) return;
    running = true;
    try {
      while (!closed && published !== revision) {
        const target = revision;
        const value = await options.build();
        if (closed) return;
        if (target !== revision) continue;
        const deadline = options.deadline(value);
        // The build may have crossed its own boundary while awaiting I/O. Re-read before publishing.
        if (deadline !== null && deadline <= Date.now()) { revision++; continue; }
        const nextSignature = options.signature(value);
        current = value;
        published = target;
        if (timer) clearTimeout(timer);
        timer = deadline !== null && deadline > Date.now()
          ? setTimeout(invalidate, Math.min(2_147_483_647, deadline - Date.now())) : undefined;
        timer?.unref?.();
        resolveReady();
        if (nextSignature !== signature) {
          signature = nextSignature;
          for (const listener of [...listeners]) { try { listener(); } catch { /* observation only */ } }
        }
      }
    } catch (error) {
      published = revision;
      rejectReady(error);
      for (const failed of [...failures]) { try { failed(); } catch { /* observation only */ } }
    } finally { running = false; }
  };
  const unsubscribe = options.subscribe(invalidate);
  queue();
  return {
    ready,
    snapshot: () => current,
    subscribe(changed: () => void, failed: () => void): () => void {
      listeners.add(changed); failures.add(failed);
      return () => { listeners.delete(changed); failures.delete(failed); };
    },
    close() {
      if (closed) return;
      closed = true;
      resolveReady(); // a disconnected initial reader must not wait forever
      if (timer) clearTimeout(timer);
      unsubscribe(); listeners.clear(); failures.clear();
    },
  };
}
