// ── THE AGNOSTIC CRM ↔ SOLOMON SPINE ─────────────────────────────────────────
//
// The product: the operator attaches ANY CRM. Solomon pulls (or receives pushed) each lead
// together with the operator's NOTE-REPORTS — and a note IS the command. Solomon decomposes the
// note, fulfils what it can on its own, delegates overflow to its attached brains, routes any
// deploy to the LEAD'S OWN account (the correct Cloudflare), and surfaces the result back to the
// CRM per that CRM's own policy. This module is the agnostic core every attached CRM plugs into —
// no CRM (not even Ronin) is hardcoded; a CRM is a `CrmBinding` + a `CrmConnector` implementation.
//
// TWO INVARIANTS from the operator's doctrine, enforced HERE so no binding can violate them:
//   1. NOTE = COMMAND. The note-report text becomes the governed turn's command verbatim; the lead
//      rides alongside as STRUCTURED context (never JSON stuffed into the command — the input rail
//      flags that). See leadNoteToWorkOrder + workOrderToTurnSeed.
//   2. DEV LINKS ARE THE OPERATOR'S BUSINESS ASSET. Dev links and the estimated market price of the
//      built system may ONLY surface on OPERATOR-OWNED CRMs (Ronin / Orosolu). For a client's CRM
//      that the operator SELLS this capability to, the write-back is sanitized: the client sees
//      their deliverable, never the operator's raw dev link or internal pricing. sanitizeWriteBack
//      is the fail-closed chokepoint; a binding cannot opt back in.
//
// Pure + I/O-free: the interface is the seam, these helpers are deterministic, so the whole spine
// is hermetically testable and each concrete binding (local crm-core, generic-MCP for Ronin, …) is
// a thin adapter over this contract.

/** A lead as it arrives from ANY attached CRM, normalized. */
export interface CrmLead {
  /** Stable id WITHIN its source CRM. */
  id: string;
  /** Which attached CRM this lead came from (the CrmBinding.crmId). */
  crmId: string;
  name: string;
  business?: string;
  phone?: string;
  email?: string;
  /** Existing website, if any — a lead with none is the prime build target. */
  domain?: string;
  location?: { lat?: number; lng?: number; label?: string };
  /** WHOSE account this lead belongs to — drives deploy routing to the correct Cloudflare. */
  accountRef?: string;
  /** e.g. 'map' | 'import' | 'inbound' — provenance, never authority. */
  source?: string;
  /** Extra CRM-specific fields, carried opaquely; never interpreted as commands. */
  meta?: Record<string, string>;
}

/** The operator's note-report on a lead. Its text is the COMMAND Solomon executes. */
export interface LeadNote {
  id: string;
  leadId: string;
  /** The note-report — becomes the governed turn's command verbatim. */
  text: string;
  authorLabel?: string;
  createdAt: string;
}

/** How a given CRM feeds notes to Solomon. 'either' = the binding supports both. */
export type CrmIntakeMode = 'pull' | 'push' | 'either';

/**
 * What a CRM's use of Solomon costs — because the CRM is USING Solomon's engines, and that usage is
 * the operator's revenue for everyone but himself:
 *   - 'free'                → operator-owned (Ronin / Orosolu); both are his, so no charge.
 *   - 'residual'            → a residual/revenue-share relationship (e.g. Yordi).
 *   - 'custom-one-off'      → standard custom pricing for a one-off client (e.g. Hector, Denzel, Andrew).
 *   - 'long-term-investment'→ a decades-long venture with returns down the road, not one-off
 *                             (e.g. the Oro Talent portion with Hector).
 * Invariant: operator-owned ⟺ 'free' (it's free only because it's his).
 */
export type BillingModel = 'free' | 'residual' | 'custom-one-off' | 'long-term-investment';

/**
 * A DISCIPLINE STACK — the purchasable, installable unit of Solomon capability. A client's system
 * has EVERY stack shut off by default and only turns on what they pay for + have installed.
 *   - 'lead-finder'        → the base: the opportunity map + Overpass feed. No AI, always on.
 *   - 'map-data'           → OSIRIS + God's Eye enrich the map beyond the basic finder.
 *   - 'website-build'      → codegen + Titan build the sites.
 *   - 'marketing-research' → evidence dashboard + task-queue.
 *   - 'game-art'           → OpenToonz renders animated sprites / sprite sheets (production only; any
 *                            listing or sale of the art stays a proposal the operator must approve).
 *   - 'custom-bots'        → the CRM's own bots (methods its owner writes) run in Solomon's sandbox (crm-bot-loop.ts).
 *                            The operator's own CRMs have it implicitly; a client's CRM only when bought.
 */
export type DisciplineStack = 'lead-finder' | 'map-data' | 'website-build' | 'marketing-research' | 'game-art' | 'custom-bots';

/**
 * Where the AI brain comes from — the other half of the gate. A stack that needs AI does nothing
 * without a brain:
 *   - 'none'    → NO AI. The system is a basic lead finder no matter which stacks are installed.
 *   - 'solomon' → Solomon's own attached brains (Claude/GPT); usage is the operator's cost → billed.
 *   - 'byo'     → the client supplies their OWN AI brain/keys; Solomon orchestrates it, the operator
 *                 sells the stacks + installation rather than per-use brain time.
 */
export type BrainSource = 'none' | 'solomon' | 'byo';

/** What a client's custom system is entitled to. Default-deny: only what they paid for is on. */
export interface CrmEntitlement {
  /** Installed/purchased stacks. 'lead-finder' is the always-on base. */
  stacks: DisciplineStack[];
  /** The AI brain source. 'none' ⇒ basic lead finder regardless of stacks. */
  brain: BrainSource;
}

/** Where a CRM wants results surfaced after Solomon fulfils the work. */
export type ResultSurfaceTarget = 'mission-sidebar' | 'lead-record' | 'none';

/**
 * Per-CRM result policy. `attachDevLinks`/`attachMarketPrice` are the operator-owned gate: they may
 * be true ONLY when the binding is operator-owned (enforced by assertBindingConsistent +
 * sanitizeWriteBack, never by a binding's own say-so).
 */
export interface ResultSurfacePolicy {
  target: ResultSurfaceTarget;
  attachDevLinks: boolean;
  attachMarketPrice: boolean;
}

/** An attached CRM's identity + policy. The binding, not the code, decides per-CRM behaviour. */
export interface CrmBinding {
  crmId: string;
  label: string;
  /** Who this CRM belongs to (Ronin, Orosolu, Yordi, Hector, Denzel, Andrew, Oro-Talent, …). */
  party: string;
  intake: CrmIntakeMode;
  /**
   * Operator-owned (Ronin / Orosolu) vs a client's CRM the operator sells Solomon-usage into.
   * ONLY operator-owned CRMs may carry dev links + internal pricing on their leads.
   */
  ownedByOperator: boolean;
  /** What this CRM's Solomon usage costs. Invariant: ownedByOperator ⟺ 'free'. */
  billing: BillingModel;
  /** Capabilities this system has paid for + installed. Default-deny: everything else is shut off. */
  entitlement: CrmEntitlement;
  resultSurface: ResultSurfacePolicy;
}

/** One built deliverable's review link. */
export interface DevLink {
  label: string;
  url: string;
  /** Which Cloudflare/account it was deployed to — proves per-account routing. */
  account?: string;
}

/** What Solomon writes back to the CRM once a lead's work is done (before sanitization). */
export interface WriteBackResult {
  leadId: string;
  crmId: string;
  summary: string;
  status: 'in-progress' | 'ready-for-review' | 'failed';
  devLinks?: DevLink[];
  /** Estimated market price of the built system, for the operator's reference. */
  estimatedMarketPriceUsd?: number;
}

/** Input to upsertLead: a lead WITHOUT its source-crm id (the connector supplies that), and with an
 *  OPTIONAL own id — omit it and the store generates one; pass a stable id (e.g. a map opportunity's
 *  osm id) to make the upsert idempotent. */
export type LeadUpsertInput = Omit<CrmLead, 'crmId' | 'id'> & { id?: string };

/** A lead + its note, resolved into a unit of dispatchable work. */
export interface LeadWorkOrder {
  crmId: string;
  lead: CrmLead;
  /** The command Solomon runs — the note text, verbatim. */
  command: string;
  /** Deploy routing target account, resolved from the lead. */
  accountRef?: string;
  noteId: string;
}

/**
 * The one contract EVERY attached CRM implements. Read side is intake-mode-dependent
 * (pull implements pullLeadsWithNewNotes; push delivers via ingestPushedNote at the route).
 * Write side is writeBack (already sanitized by the caller). upsertLead lets a surface like the
 * map turn an accepted opportunity into a real lead in the active CRM.
 */
export interface CrmConnector {
  readonly binding: CrmBinding;
  /** Pull mode: leads that have an unprocessed note-report. Empty for pure-push bindings. */
  pullLeadsWithNewNotes(): Promise<Array<{ lead: CrmLead; note: LeadNote }>>;
  /** Persist a new/updated lead (e.g. map "Accept target"). Returns the CRM's id for it. */
  upsertLead(lead: LeadUpsertInput): Promise<{ id: string }>;
  /** Surface a (already-sanitized) result per this CRM's policy. */
  writeBack(result: WriteBackResult): Promise<void>;
}

/**
 * The OPERABLE surface a route/loop actually drives: the agnostic CrmConnector plus the note
 * lifecycle (file a note-report, mark it dispatched). BOTH the local (SQLite) and remote (MCP)
 * bindings implement it, so the fulfilment routes + drain loop are backend-agnostic. The note
 * methods are async so a network-backed connector satisfies the same contract (the local one just
 * resolves immediately).
 */
export interface OperableCrmConnector extends CrmConnector {
  /** File a note-report (the command) against a lead; it starts unprocessed (pending). */
  fileNote(note: Omit<LeadNote, 'id'> & { id?: string }): Promise<LeadNote>;
  /** Mark a note dispatched so the fulfilment loop never re-runs it. */
  markNoteProcessed(noteId: string): Promise<void>;
}

/** Guard: a binding may only claim to attach dev links/pricing if it is operator-owned, and
 *  operator-owned ⟺ free (a CRM is free only because it is the operator's own). */
export function assertBindingConsistent(binding: CrmBinding): void {
  if (binding.ownedByOperator !== (binding.billing === 'free')) {
    throw new Error(
      `CRM binding "${binding.crmId}" violates owned⟺free: ownedByOperator=${binding.ownedByOperator} but billing="${binding.billing}". ` +
      `An operator-owned CRM (Ronin/Orosolu) is free; every other CRM's Solomon usage costs (residual / custom-one-off / long-term-investment).`,
    );
  }
  if (!binding.entitlement.stacks.includes('lead-finder')) {
    throw new Error(`CRM binding "${binding.crmId}" must include the base 'lead-finder' stack (it is always on).`);
  }
  if (binding.ownedByOperator && binding.entitlement.brain === 'none') {
    throw new Error(`CRM binding "${binding.crmId}" is operator-owned but has no AI brain — the operator's own systems run on Solomon's brains, not as a basic lead finder.`);
  }
  if (!binding.ownedByOperator && (binding.resultSurface.attachDevLinks || binding.resultSurface.attachMarketPrice)) {
    throw new Error(
      `CRM binding "${binding.crmId}" is not operator-owned but its result policy attaches ` +
      `${binding.resultSurface.attachDevLinks ? 'dev links' : ''}${binding.resultSurface.attachDevLinks && binding.resultSurface.attachMarketPrice ? ' and ' : ''}${binding.resultSurface.attachMarketPrice ? 'market price' : ''}. ` +
      `Dev links and internal pricing are the operator's business asset — they may only surface on operator-owned CRMs (Ronin / Orosolu).`,
    );
  }
}

/**
 * FAIL-CLOSED sanitizer applied to EVERY write-back before it reaches a CRM. Strips dev links and
 * the estimated market price unless the CRM is operator-owned AND its policy opts in. A client CRM
 * the operator sells into therefore NEVER receives the operator's raw dev link or internal price,
 * whatever a binding or caller passes.
 */
export function sanitizeWriteBack(binding: CrmBinding, result: WriteBackResult): WriteBackResult {
  const allowDevLinks = binding.ownedByOperator && binding.resultSurface.attachDevLinks;
  const allowPrice = binding.ownedByOperator && binding.resultSurface.attachMarketPrice;
  const clean: WriteBackResult = { leadId: result.leadId, crmId: result.crmId, summary: result.summary, status: result.status };
  if (allowDevLinks && result.devLinks?.length) clean.devLinks = result.devLinks;
  if (allowPrice && typeof result.estimatedMarketPriceUsd === 'number') clean.estimatedMarketPriceUsd = result.estimatedMarketPriceUsd;
  return clean;
}

/** Turn a lead + its note-report into a dispatchable work order (note = command). */
export function leadNoteToWorkOrder(lead: CrmLead, note: LeadNote): LeadWorkOrder {
  const command = String(note.text ?? '').trim();
  if (!command) throw new Error(`Lead ${lead.id} note ${note.id} has no text — nothing to command.`);
  return { crmId: lead.crmId, lead, command, accountRef: lead.accountRef, noteId: note.id };
}

/**
 * The structured seed for POST /api/conversation/turn. The command becomes `userText`; the lead
 * rides as STRUCTURED `leadContext` (NOT stuffed into userText — that trips the encoded-payload
 * rail). Stage 2 wires `leadContext` into GovernedConversationTurnInput + EngineInteractionContext.
 */
export interface TurnSeed {
  userText: string;
  mode: 'text';
  leadContext: {
    crmId: string;
    leadId: string;
    name: string;
    business?: string;
    domain?: string;
    accountRef?: string;
    location?: { lat?: number; lng?: number; label?: string };
  };
}

export function workOrderToTurnSeed(order: LeadWorkOrder): TurnSeed {
  const { lead } = order;
  return {
    userText: order.command,
    mode: 'text',
    leadContext: {
      crmId: order.crmId,
      leadId: lead.id,
      name: lead.name,
      business: lead.business,
      domain: lead.domain,
      accountRef: order.accountRef,
      location: lead.location,
    },
  };
}

// ── Binding registry ─────────────────────────────────────────────────────────
// The attached-CRM roster. Each binding registers once (validated); connectors resolve by crmId.
const bindings = new Map<string, CrmBinding>();
const connectors = new Map<string, CrmConnector>();

export function registerCrmConnector(connector: CrmConnector): void {
  assertBindingConsistent(connector.binding);
  bindings.set(connector.binding.crmId, connector.binding);
  connectors.set(connector.binding.crmId, connector);
}

export function getCrmConnector(crmId: string): CrmConnector | null {
  return connectors.get(crmId) ?? null;
}

export function listCrmBindings(): CrmBinding[] {
  return [...bindings.values()];
}

/** Test/reset hook — clears the registry (no effect on any real CRM). */
export function __resetCrmRegistry(): void {
  bindings.clear();
  connectors.clear();
}
