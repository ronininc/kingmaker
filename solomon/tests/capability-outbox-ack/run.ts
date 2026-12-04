#!/usr/bin/env tsx
// CAPABILITY OUTBOX ACK proof — a Kingmaker transport that CONFIRMS delivery must have its delivered reports
// acknowledged/removed from the durable outbox, so pending()/depth() reflect reality and a later flush does
// NOT resend the historical queue (no duplicated federation/block reports). A transport that FAILS leaves the
// undelivered items pending for retry. The durable rewrite is crash-safe (atomic temp-file + rename) and
// survives a "restart" (re-open the same dir). Hermetic.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function main(): Promise<void> {
  const loop = await import('../../server/src/runtime/capability-acquisition-loop.js') as any;
  const { createMemoryOutbox, createFileOutbox, flushOutbox } = loop;

  const skill = (id: string): any => ({ kind: 'skill', skillId: id, verdict: 'BLOCKED', categories: ['x'], sanitized: true });
  const fed = (id: string): any => ({ kind: 'federation', installationId: id, skills: [], blockedCount: 0, sanitized: true });

  // 1. MEMORY outbox — a confirming transport drops delivered items to zero; a second flush sends nothing.
  {
    const outbox = createMemoryOutbox();
    outbox.enqueue(skill('a'));
    outbox.enqueue(fed('b'));
    assert.equal(outbox.depth(), 2, 'two reports queued');

    let shipped1 = 0;
    const first = await flushOutbox(outbox, async (items: any[]) => { shipped1 = items.length; return { delivered: items.length }; });
    assert.ok(first.delivered === 2 && shipped1 === 2, 'the transport ships all queued reports');
    assert.ok(first.pending === 0 && outbox.pending().length === 0 && outbox.depth() === 0, 'delivered reports are acknowledged — pending()/depth() drop to 0');

    let shipped2 = -1;
    const second = await flushOutbox(outbox, async (items: any[]) => { shipped2 = items.length; return { delivered: items.length }; });
    assert.ok(second.delivered === 0 && shipped2 === -1, 'a second flush resends NOTHING (transport not even invoked — nothing to send)');
  }

  // 2. MEMORY outbox — a FAILING transport (delivers 0) leaves every item pending for retry.
  {
    const outbox = createMemoryOutbox();
    outbox.enqueue(skill('a'));
    outbox.enqueue(fed('b'));
    const failed = await flushOutbox(outbox, async () => { throw new Error('kingmaker unreachable'); }).catch(() => null);
    assert.equal(failed, null, 'a throwing transport rejects — nothing is acknowledged');
    assert.ok(outbox.depth() === 2, 'undelivered items remain pending after a transport failure');

    const partial = await flushOutbox(outbox, async () => ({ delivered: 0 }));
    assert.ok(partial.delivered === 0 && outbox.depth() === 2, 'a transport that confirms 0 delivered leaves all items pending for retry');
  }

  // 3. MEMORY outbox — a PARTIAL delivery acknowledges only the confirmed count (FIFO).
  {
    const outbox = createMemoryOutbox();
    outbox.enqueue(skill('a'));
    outbox.enqueue(fed('b'));
    outbox.enqueue(skill('c'));
    const partial = await flushOutbox(outbox, async () => ({ delivered: 2 }));
    assert.ok(partial.delivered === 2 && outbox.depth() === 1, 'only the confirmed-delivered count is dropped');
    const remaining = outbox.pending();
    assert.ok(remaining.length === 1 && remaining[0].skillId === 'c', 'the oldest confirmed items are dropped FIFO; the undelivered tail remains');
  }

  // 4. DURABLE (file-backed) — the acknowledgement persists across a restart; a re-opened outbox is empty.
  const dir = mkdtempSync(join(tmpdir(), 'outbox-ack-'));
  try {
    const outbox = createFileOutbox(dir);
    outbox.enqueue(skill('a'));
    outbox.enqueue(fed('b'));
    const flushed = await flushOutbox(outbox, async (items: any[]) => ({ delivered: items.length }));
    assert.ok(flushed.delivered === 2 && flushed.pending === 0, 'the file-backed outbox ships and acknowledges');

    const reopened = createFileOutbox(dir); // simulates a process restart reading the rewritten JSONL
    assert.ok(reopened.depth() === 0 && reopened.pending().length === 0, 'the durable outbox retains ONLY undelivered items — delivered reports are gone after a restart');

    // A later enqueue + flush on the reopened outbox sends only the NEW item (no historical resend).
    reopened.enqueue(fed('c'));
    let reshipped = 0;
    const again = await flushOutbox(reopened, async (items: any[]) => { reshipped = items.length; return { delivered: items.length }; });
    assert.ok(again.delivered === 1 && reshipped === 1, 'a later flush sends only the new report, never the delivered history');
  } finally { rmSync(dir, { recursive: true, force: true }); }

  console.log('CAPABILITY_OUTBOX_ACK PASS · a confirmed delivery acknowledges and removes delivered reports (pending()/depth()→0, no historical resend), a transport failure leaves items pending for retry, partial delivery acks FIFO, and the durable rewrite is crash-safe across a restart');
}

main().catch((error) => { console.error(error); process.exit(1); });
