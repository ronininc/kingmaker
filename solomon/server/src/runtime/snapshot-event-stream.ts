// A snapshot on connection and on source changes, with one pending snapshot
// under socket pressure. No state-fetch timers; the interval only keeps SSE alive.
//
// Optional DISCRETE events ride the same stream: unlike snapshots (coalesced — only the latest matters) each one is
// delivered once, in order, queued (bounded) while the socket is under pressure. `initial` replays the ones a client
// that connects late should still hear; `discrete` subscribes to new ones.
import type { Response } from 'express';

export interface DiscreteStreamEvent { event: string; data: unknown }

const MAX_QUEUED_DISCRETE = 64;

export function streamSnapshots(res: Response, options: {
  event: string;
  snapshot(): unknown;
  subscribe(changed: () => void): () => void;
  discrete?: {
    initial?(): DiscreteStreamEvent[];
    subscribe(emit: (event: DiscreteStreamEvent) => void): () => void;
  };
}): void {
  let closed = false;
  let ready = false;
  let blocked = false;
  let dirty = false;
  const queued: string[] = [];
  let unsubscribe = () => {};
  let unsubscribeDiscrete = () => {};
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    unsubscribeDiscrete();
    if (heartbeat) clearInterval(heartbeat);
  };
  const flushQueued = () => {
    while (queued.length && !blocked && !closed) {
      try { blocked = !res.write(queued.shift()!); } catch { cleanup(); res.end(); return; }
    }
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
  const sendDiscrete = (item: DiscreteStreamEvent) => {
    if (closed) return;
    if (res.writableEnded || res.destroyed) { cleanup(); return; }
    let frame: string;
    try { frame = `event: ${item.event}\ndata: ${JSON.stringify(item.data)}\n\n`; } catch { return; }
    if (!ready || blocked) {
      if (queued.length >= MAX_QUEUED_DISCRETE) queued.shift();
      queued.push(frame);
      return;
    }
    try { blocked = !res.write(frame); } catch { cleanup(); res.end(); }
  };
  res.on('close', cleanup);
  res.on('finish', cleanup);
  res.on('error', cleanup);
  // Subscribe before the snapshot, so there is no read/subscription gap.
  try {
    unsubscribe = options.subscribe(send);
    if (options.discrete) unsubscribeDiscrete = options.discrete.subscribe(sendDiscrete);
  } catch (error) { cleanup(); throw error; }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  ready = true;
  send();
  if (options.discrete?.initial) {
    let initial: DiscreteStreamEvent[] = [];
    try { initial = options.discrete.initial(); } catch { initial = []; }
    for (const item of initial) sendDiscrete(item);
  }
  flushQueued();
  res.on('drain', () => { blocked = false; flushQueued(); if (dirty) send(); });
  if (!closed) {
    heartbeat = setInterval(() => {
      if (res.writableEnded || res.destroyed) { cleanup(); return; }
      if (!blocked) blocked = !res.write(': keep-alive\n\n');
    }, 15_000);
    heartbeat.unref?.();
  }
}
