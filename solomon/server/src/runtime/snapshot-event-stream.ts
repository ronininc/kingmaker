// A snapshot on connection and on source changes, with one pending snapshot
// under socket pressure. No state-fetch timers; the interval only keeps SSE alive.
import type { Response } from 'express';

export function streamSnapshots(res: Response, options: {
  event: string;
  snapshot(): unknown;
  subscribe(changed: () => void): () => void;
}): void {
  let closed = false;
  let ready = false;
  let blocked = false;
  let dirty = false;
  let unsubscribe = () => {};
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    if (heartbeat) clearInterval(heartbeat);
  };
  const send = () => {
    if (closed) return;
    if (res.writableEnded || res.destroyed) { cleanup(); return; }
    if (!ready || blocked) { dirty = true; return; }
    dirty = false;
    try {
      blocked = !res.write(`event: ${options.event}\ndata: ${JSON.stringify(options.snapshot())}\n\n`);
    } catch { cleanup(); res.end(); }
  };
  res.on('close', cleanup);
  res.on('finish', cleanup);
  res.on('error', cleanup);
  // Subscribe before the snapshot, so there is no read/subscription gap.
  try { unsubscribe = options.subscribe(send); } catch (error) { cleanup(); throw error; }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  ready = true;
  send();
  res.on('drain', () => { blocked = false; if (dirty) send(); });
  if (!closed) {
    heartbeat = setInterval(() => {
      if (res.writableEnded || res.destroyed) { cleanup(); return; }
      if (!blocked) blocked = !res.write(': keep-alive\n\n');
    }, 15_000);
    heartbeat.unref?.();
  }
}
