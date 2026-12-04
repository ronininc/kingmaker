// BOARD PRESENCE — is the owner looking at the outreach batch right now? (slice 2, plan §4/§6)
//
// The takeover opens /api/outbound/events?view=board; the route holds one presence for as long as that
// stream is open. The voice grammar only honours the bare whole-utterance phrases ("send all", "drop number
// 3") while a board is open: without one, "send all" has no object and Solomon asks "Send all of what?".
// In-process and per tenant; counted, so two open windows keep it open until both close.

const open = new Map<string, number>();

/** Mark a board open. Returns the release, which is idempotent. */
export function openBoardPresence(tenantId: string): () => void {
  const key = String(tenantId ?? '').trim();
  open.set(key, (open.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (open.get(key) ?? 1) - 1;
    if (left > 0) open.set(key, left); else open.delete(key);
  };
}

export function isBoardOpen(tenantId: string): boolean {
  return (open.get(String(tenantId ?? '').trim()) ?? 0) > 0;
}

/** Test seam. */
export function __resetBoardPresenceForTests(): void { open.clear(); }
