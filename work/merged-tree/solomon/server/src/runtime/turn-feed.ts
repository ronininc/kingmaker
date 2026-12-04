import { AsyncLocalStorage } from 'node:async_hooks';

// WHAT SOLOMON IS DOING, WHILE IT IS DOING IT.
//
// ── WHY A CARD WAS NOT ENOUGH ────────────────────────────────────────────────
//
// Evidence arrived as one object at the END of a turn and rendered as a card. So
// everything between hearing the words and finishing the work was invisible: which
// route was chosen, whether an engine was reached, whether it asked instead of
// acting, whether the thing it said it would do actually ran. The operator's
// complaint is exactly this — "I have nothing to show the voice is reaching the
// right engine" — and it was true, because nothing emitted that fact until the
// work was already over. On a render or a generation, "already over" is minutes.
//
// A card also cannot show a FAILURE that happens mid-turn: a turn that dies before
// it produces evidence produces no card either, so the surface goes quiet and
// quiet is indistinguishable from thinking.
//
// ── WHAT THIS IS ─────────────────────────────────────────────────────────────
//
// An append-only, per-conversation stream of what the runtime is doing right now.
// Publishers call it as they pass each real transition — the same discipline the
// RuntimeExecutionTrace uses: emitted DURING the transition, never reconstructed
// afterward from prose.
//
// Bounded on purpose. A feed that grows without limit is a memory leak wearing a
// dashboard, and an operator only ever reads the recent tail.
//
// ── WHY THE STORAGE KEY IS NAMESPACED BY TENANT ──────────────────────────────
//
// conversationId is CLIENT-SUPPLIED and guessable. When every buffer, subscriber
// set and fan-out was keyed on conversationId ALONE, three cross-tenant attacks
// were possible on the /turn path (which binds its conversationId from the body):
//   • PRE-CLAIM  — tenant B registers+publishes a guessable id before victim A first
//                  publishes, becoming the buffer owner, so A's later events are
//                  tagged to B and B reads them (and A is denied its own feed).
//   • INJECTION  — B running a turn on A's id pushes events into A's shared buffer,
//                  read back as if A produced them.
//   • DENIAL     — B floods A's id past the bounded tail, evicting A's own events.
// A layer of owner-tracking (claim-once buffer owner, foreign-owner teardown) could
// stop a FLIP of a shared buffer's owner tag, but not the three above, because A and
// B still wrote to the same physical key.
//
// The root fix: the effective storage key is `${tenant}␟${conversationId}`. Tenant B
// operating on conversationId X touches key `B␟X`; A's X is key `A␟X`. Different
// buffer, different subscribers, different fan-out — so NO cross-tenant interaction
// is possible by construction, and the owner-tracking apparatus is gone. Every
// production publisher writes under its OWN request-bound tenant (passed explicitly
// as options.tenantId), so the write namespace cannot be hijacked even by
// re-registering the id: the registration map is only a resolution FALLBACK for the
// untenanted local/single-operator path, never the authority for a tenanted write.

export type TurnFeedPhase =
  | 'heard'      // a transcript arrived
  | 'engine_planned' // semantic load distributor assigned an engine and weight
  | 'routed'     // the router chose an engine
  | 'asked'      // Solomon needed a fact and asked for it
  | 'proposed'   // an engine described what it would do, awaiting confirmation
  | 'directed'   // the operator changed a running task at a live checkpoint
  | 'executing'  // the engine started real work
  | 'executed'   // the engine finished, with something to point at
  | 'answered'   // words were produced for the operator
  | 'failed';    // a lane could not do what it said

export interface TurnFeedEvent {
  seq: number;
  at: string;
  /** The PLAIN conversationId the caller published under — never the namespaced key. */
  conversationId: string;
  /**
   * The ONE turn (question/task) this line belongs to. Every typed turn of a console session shares a
   * conversationId, so without this two questions asked back to back were indistinguishable on the feed
   * and the board could only ever show one of them. Absent when published outside a turn.
   */
  turnId?: string;
  phase: TurnFeedPhase;
  /** The engine this line is ABOUT — the fact the operator says they cannot see. */
  engine: string | null;
  /** One human-readable line. The feed is read by a person, not only parsed. */
  detail: string;
  meta?: Record<string, unknown>;
}

type Handler = (event: TurnFeedEvent) => void;

// UNIT SEPARATOR — already the project's tenant/id joiner (see conversation.ts session-load key).
// A conversationId cannot contain it, and a tenant id is a validated slug, so `${tenant}␟${id}`
// is an unambiguous, collision-free namespace. The untenanted local namespace is the empty
// tenant: `␟${id}`.
const SEP = '␟';

/** The effective storage key: the feed is namespaced by tenant so no two tenants share one. */
function feedKey(tenantId: string | null | undefined, conversationId: string): string {
  return `${String(tenantId ?? '').trim()}${SEP}${String(conversationId ?? '').trim()}`;
}

// All keyed by the NAMESPACED feedKey, except tenantSubscribers (keyed by tenant) and
// conversationTenants (keyed by plain conversationId — the fallback resolver for a bare publish).
const subscribers = new Map<string, Set<Handler>>();
const tenantSubscribers = new Map<string, Set<Handler>>();
const conversationTenants = new Map<string, string>();
const recent = new Map<string, TurnFeedEvent[]>();
let seq = 0;

/** Per-conversation replay depth: enough to see the turn you just spoke. */
const RECENT_MAX = 200;
/** Namespaced conversations retained at all — a bound on the whole structure, not each entry. */
const CONVERSATION_MAX = 100;
/**
 * Conversation→tenant links retained. This map is the FALLBACK that resolves which tenant a
 * bare publishTurnEvent (no explicit tenantId — the raw/local path and the tenant-wide activation
 * fan-out) belongs to. It carries its own oldest-eviction bound; an active conversation re-keys to
 * newest each turn so it is never evicted while live. It is NOT the authority for a tenanted write:
 * a production publisher passes options.tenantId, so a hijacker who re-registers an id cannot move
 * that publisher's events out of its own namespace.
 */
const CONVERSATION_TENANT_MAX = 2000;
/**
 * Hard cap on a conversationId USED AS A MAP KEY. The count caps above bound how
 * MANY ids are retained, not how LARGE each is: /api/conversation/turn is
 * guest-reachable and its 2 MB JSON limit let a caller send a nearly-2 MB
 * conversationId, so up to CONVERSATION_TENANT_MAX such keys could retain
 * gigabytes of key data (a memory-exhaustion DoS). A real conversationId is a
 * short UUID-ish token; anything longer is rejected here — normalizeConversationId
 * returns '' so every keying path treats it as absent (register/publish no-op,
 * lookups miss), exactly like an empty id.
 */
const CONVERSATION_ID_MAX = 200;

/** Trim a conversationId and enforce the length cap; '' means "not a usable id". */
function normalizeConversationId(raw: unknown): string {
  const id = String(raw ?? '').trim();
  return id.length > CONVERSATION_ID_MAX ? '' : id;
}

// ── WHICH TURN IS THIS LINE ABOUT ────────────────────────────────────────────
//
// ~150 publishers call publishTurnEvent deep inside a turn; threading a turn id through every one of them
// would be a rewrite. Instead POST /turn runs the whole turn inside runInTurnScope and every event published
// from that async call chain (timers and promise continuations it created included) is stamped with the
// turn's id. The scope CLOSES when the turn returns, so a long-lived worker that happened to be started
// inside one turn can never stamp a later turn's events with the wrong id; work that outlives its turn on
// purpose (a backgrounded heavy lane) captures currentTurnId() up front and passes it explicitly.
interface TurnScope { turnId: string; open: boolean }
const turnScope = new AsyncLocalStorage<TurnScope>();
const TURN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;

/** A client-supplied turn id, or '' when it is not a short safe token (it becomes a map key on the client). */
export function normalizeTurnId(raw: unknown): string {
  const id = typeof raw === 'string' ? raw.trim() : '';
  return TURN_ID_PATTERN.test(id) ? id : '';
}

/** Run one turn so every turn-feed event it publishes carries `turnId`. An unusable id runs unscoped. */
export async function runInTurnScope<T>(turnId: unknown, fn: () => Promise<T>): Promise<T> {
  const id = normalizeTurnId(turnId);
  if (!id) return fn();
  const scope: TurnScope = { turnId: id, open: true };
  try { return await turnScope.run(scope, fn); } finally { scope.open = false; }
}

/** The turn the current async context is running, while that turn is still open. */
export function currentTurnId(): string | null {
  const scope = turnScope.getStore();
  return scope?.open ? scope.turnId : null;
}

function trimConversations(): void {
  while (recent.size > CONVERSATION_MAX) {
    const oldest = recent.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    recent.delete(oldest);
  }
}

export function publishTurnEvent(
  conversationId: string,
  phase: TurnFeedPhase,
  detail: string,
  options: { engine?: string | null; meta?: Record<string, unknown>; tenantId?: string; turnId?: string | null } = {},
): TurnFeedEvent | null {
  const id = normalizeConversationId(conversationId);
  if (!id) return null;
  const turnId = normalizeTurnId(options.turnId) || currentTurnId() || '';
  // The write namespace is the caller's AUTHORITATIVE tenant when supplied (every production
  // publisher supplies it, from its request-bound tenant); otherwise fall back to the registration
  // link for the raw/local path. Because the key encodes the tenant, this event can only ever land
  // in the caller's OWN namespace — never injected into, nor able to deny or pre-claim, another
  // tenant's conversation feed.
  const explicit = options.tenantId != null ? String(options.tenantId).trim() : '';
  const tenant = explicit || conversationTenants.get(id) || '';
  const key = feedKey(tenant, id);
  seq += 1;
  const event: TurnFeedEvent = {
    seq,
    at: new Date().toISOString(),
    conversationId: id,
    ...(turnId ? { turnId } : {}),
    phase,
    engine: options.engine ?? null,
    detail: String(detail ?? ''),
    ...(options.meta ? { meta: options.meta } : {}),
  };

  const buffer = recent.get(key) ?? [];
  buffer.push(event);
  while (buffer.length > RECENT_MAX) buffer.shift();
  recent.set(key, buffer);
  trimConversations();

  // A subscriber that throws must not stop the turn it is watching, nor prevent
  // the remaining subscribers from seeing the event. Observation never gets to
  // break the thing being observed.
  for (const handler of subscribers.get(key) ?? []) {
    try { handler(event); } catch { /* a broken watcher is not the runtime's problem */ }
  }
  if (tenant) for (const handler of tenantSubscribers.get(tenant) ?? []) {
    try { handler(event); } catch { /* observation never breaks execution */ }
  }
  return event;
}

export function registerTurnConversation(conversationId: string, tenantId: string): void {
  const id = normalizeConversationId(conversationId);
  const tenant = String(tenantId ?? '').trim();
  if (!id || !tenant) return;
  // Re-key so the active conversation becomes the NEWEST entry. Map preserves
  // insertion order and set() on an existing key does not refresh it, so without
  // the delete an active-but-old conversation could be chosen for eviction below.
  conversationTenants.delete(id);
  conversationTenants.set(id, tenant);
  // Bounded lifecycle: evict oldest links beyond the cap. A live conversation re-registers on its
  // next turn, so tenant fan-out for a bare publish is never lost. Note this map is only a fallback
  // resolver: a re-register cannot move a tenanted (explicit-tenantId) publisher's events across
  // namespaces, so the pre-fix pre-claim/flood attacks on this map no longer reach the feed.
  while (conversationTenants.size > CONVERSATION_TENANT_MAX) {
    const oldest = conversationTenants.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    conversationTenants.delete(oldest);
  }
}

export function subscribeTenantTurnFeed(tenantId: string, handler: Handler): () => void {
  const tenant = String(tenantId ?? '').trim();
  if (!tenant) return () => {};
  const set = tenantSubscribers.get(tenant) ?? new Set<Handler>();
  set.add(handler); tenantSubscribers.set(tenant, set);
  return () => { const live = tenantSubscribers.get(tenant); live?.delete(handler); if (live?.size === 0) tenantSubscribers.delete(tenant); };
}

// ── THE LOCAL CONSOLE AUDIENCE ─────────────────────────────────────────────────────────────────────
// Work published by a process on THIS machine (a local dev workflow) belongs on the console of the operator
// at this machine — whatever tenant that console is signed in under. The tenant-wide feed route marks a
// subscription here only when it comes from a DIRECT local peer (loopback socket, no relay headers), so a
// tenant is in this set only while a console physically on this machine is watching it. A remote viewer
// (tunnel / tailscale / paired device) never adds its tenant. Reference-counted: one entry per open stream.
const localConsoleTenants = new Map<string, number>();

/** Mark `tenantId` as watched by a console on this machine. Returns an idempotent release. */
export function markLocalConsoleTenant(tenantId: string): () => void {
  const tenant = String(tenantId ?? '').trim();
  if (!tenant) return () => {};
  localConsoleTenants.set(tenant, (localConsoleTenants.get(tenant) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (localConsoleTenants.get(tenant) ?? 1) - 1;
    if (left > 0) localConsoleTenants.set(tenant, left); else localConsoleTenants.delete(tenant);
  };
}

/** Tenants a console on this machine is currently watching. */
export function localConsoleTenantIds(): string[] {
  return [...localConsoleTenants.keys()];
}

/**
 * Is there a window on this machine that can show the evidence wall, globe, box or board right now? The desktop app
 * always has its renderer. A headless launcher (Sol Ghost, the Linux service: desktop/headless-server.mjs sets
 * SOLOMON_HEADLESS=1) has one only while a console holds the turn feed open. With none, a spoken line never sends
 * the operator to a wall or a board that does not exist (operator 2026-10-07: "the evidence dashboard is UI, not
 * actual function"). No tenant → any console on this machine counts.
 */
export function displaySurfaceAttached(tenantId?: string | null): boolean {
  if (process.env.SOLOMON_HEADLESS !== '1') return true;
  const tenant = String(tenantId ?? '').trim();
  return tenant ? localConsoleTenants.has(tenant) : localConsoleTenants.size > 0;
}

function subscribeKey(key: string, handler: Handler): () => void {
  const set = subscribers.get(key) ?? new Set<Handler>();
  set.add(handler);
  subscribers.set(key, set);
  return () => {
    const live = subscribers.get(key);
    if (!live) return;
    live.delete(handler);
    // Drop the key when the last watcher leaves, so a long-running process does
    // not accumulate an empty Set per conversation it ever streamed.
    if (live.size === 0) subscribers.delete(key);
  };
}

/** Raw per-conversation subscribe — the untenanted local/single-operator namespace. */
export function subscribeTurnFeed(conversationId: string, handler: Handler): () => void {
  const id = normalizeConversationId(conversationId);
  if (!id) return () => {};
  return subscribeKey(feedKey('', id), handler);
}

/**
 * Tenant-scoped subscription. Subscribes to the namespaced key `${boundTenantId}␟${conversationId}`,
 * so it only ever receives events published UNDER boundTenantId. Because publishers write under their
 * own tenant's namespace, a subscriber bound to tenant A cannot receive tenant B's events for the same
 * conversationId — the isolation is structural in the key, not a runtime ownership check.
 */
export function subscribeTenantScopedTurnFeed(
  conversationId: string,
  boundTenantId: string,
  handler: Handler,
): () => void {
  const id = normalizeConversationId(conversationId);
  const tenant = String(boundTenantId ?? '').trim();
  return subscribeKey(feedKey(tenant, id), handler);
}

/** The tail, so a surface that connects mid-turn is not blank until the next event (local namespace). */
export function recentTurnEvents(conversationId: string): TurnFeedEvent[] {
  return [...(recent.get(feedKey('', normalizeConversationId(conversationId))) ?? [])];
}

/**
 * Tenant-scoped snapshot replay for the SSE feed. Returns the buffered tail of the caller's OWN
 * namespace `${boundTenantId}␟${conversationId}` — which, by construction, only ever holds events
 * published under boundTenantId. Another tenant's events for the same conversationId live in a
 * different key and can never be returned here, so no owner check is needed or possible to bypass.
 */
export function recentTurnEventsForTenant(conversationId: string, boundTenantId: string): TurnFeedEvent[] {
  return [...(recent.get(feedKey(boundTenantId, normalizeConversationId(conversationId))) ?? [])];
}

export function __resetTurnFeed(): void {
  subscribers.clear();
  tenantSubscribers.clear();
  localConsoleTenants.clear();
  conversationTenants.clear();
  recent.clear();
  seq = 0;
}

/** Subscriber count for a namespaced conversation feed (tenantId omitted → the local namespace). */
export function __turnFeedSubscriberCount(conversationId: string, tenantId?: string): number {
  return subscribers.get(feedKey(tenantId ?? '', conversationId))?.size ?? 0;
}
