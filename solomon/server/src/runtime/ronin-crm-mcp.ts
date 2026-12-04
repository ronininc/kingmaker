// RONIN CRM — Solomon reads and (governed) writes the operator's REAL CRM over its own MCP server.
//
// The operator's CRM is ronininc.org (Cloudflare Worker + D1). It already serves an operator MCP at
// /mcp/solomon (situation_report, list_leads, get_contact, set_contact_status, add_note, move_deal,
// …), token-gated by an admin-minted bearer (role=solomon, crm:read + crm:write, 90-day default).
// Until now Solomon never reached it: the generic MCP binding was code-complete but nothing
// registered it, it expected a different tool vocabulary (crm.pullLeadsWithNewNotes …), and the
// MCP client 406'd on Streamable HTTP. So every CRM answer came from a two-row local store.
//
// This module is the typed client for that server. It is INERT until configured — no token, no
// traffic — and every call passes the network policy's 'crm' outbound channel first. Writes are
// never issued from here directly by a turn: planCrm proposes them and only an operator "go ahead"
// runs them, with a ledger receipt (the CRM itself also stamps actor='solomon' on every write).

import { homeCrm, homeCrmDefaultMcpUrl, NO_CRM_OFFER } from './home-crm.js';
import { GenericMcpConnector, parseMcpServerConfig, type McpServerConfig, type McpToolCallResult, type McpToolDescriptor, type McpToolListResult } from './generic-mcp-connector.js';
import { assertOutboundChannelAllowed } from './network-policy.js';
import { composeFallbackReadiness, normalizeRevenueReadiness, type RevenueReadiness } from './revenue-operator.js';
import { crmTransportLock } from './crm-transport-lock.js';

export interface McpToolCaller {
  callTool(toolName: string, toolArguments?: Record<string, unknown>): Promise<McpToolCallResult>;
  /** The server's live tool list (the CRM bridge reads it); optional so a fixed fake can omit it. */
  listTools?(): Promise<McpToolListResult>;
}

export type RoninContactStatus = 'lead' | 'active' | 'customer' | 'archived';
export const RONIN_CONTACT_STATUSES: readonly RoninContactStatus[] = ['lead', 'active', 'customer', 'archived'];

export interface RoninContact {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  status: string;
  source?: string | null;
  tags?: string | null;
  /** Unix seconds, as the CRM stores it. */
  created_at: number;
}
export interface RoninDeal { id: string; title: string; value_cents: number; stage_id: string; updated_at: number }
export interface RoninMeeting { id: string; title: string; status: string; starts_at: number | null; meet_url?: string | null }
export interface RoninActivity { type: string; actor: string; created_at: number }
export interface RoninContactDetail { contact: RoninContact; deals: RoninDeal[]; meetings: RoninMeeting[]; activities: RoninActivity[] }
/** One broken (or bot-walled) reference the CRM's site crawl found, with the page that links to it. */
export interface RoninSiteRef { url: string; status: number | string; from: string }

/** The CRM's scan_site result: crawl + passive exposure + website-need, each possibly {status:'timeout'}. */
export interface RoninSiteScan {
  domain: string;
  elapsed_ms?: number;
  summary?: string;
  crawl?: {
    status?: string; origin?: string; pages_checked?: number; assets_checked?: number; external_checked?: number;
    broken_pages?: RoninSiteRef[]; broken_assets?: RoninSiteRef[]; broken_external?: RoninSiteRef[];
    blocked_external?: RoninSiteRef[]; insecure_links?: RoninSiteRef[]; truncated?: boolean; truncated_reason?: string | null;
  };
  /** The JavaScript pass: pages rendered in a real browser (the CRM's Browser Run binding). */
  render?: {
    status?: string; error?: string; pages_rendered?: number; truncated?: boolean; truncated_reason?: string | null;
    failed_requests?: RoninSiteRef[]; page_errors?: Array<{ page: string; message: string }>; console_errors?: Array<{ page: string; message: string }>;
    script_links_found?: number; script_links_checked?: number; broken_script_links?: RoninSiteRef[]; blocked_script_links?: RoninSiteRef[];
  };
  exposure?: { status?: string; score?: number; summary?: string; findings?: Array<{ severity: string; finding: string }> };
  need?: { status?: string; score?: number; reason?: string };
}

export interface RevenueWorkflowStatus {
  workflow: { state: 'active' | 'stopped'; changed_by: string | null; changed_at: number | null };
  /** `attestation_statement` is the exact words the operator attests for THIS batch (count, hash and their name inside);
   *  the CRM returns it to a token that names the operator and approves only on those words, verbatim. */
  approval_batch: { count: number; manifest_hash: string; attestation_statement?: string; drafts: Array<{ id: string; audience?: string; channel?: string; to_name?: string | null; subject?: string }> };
}

export interface RoninSituation {
  contacts_by_status: Array<{ status: string; n: number }>;
  pipeline: Array<{ name: string; n: number; value_cents: number }>;
  meetings_by_status: Array<{ status: string; n: number }>;
  unread_replies: number;
  active_campaigns: number;
  revenue_received_cents: number;
  payments_received: number;
  autopilot: { enabled: boolean; reply_triage?: unknown; auto_booking?: unknown };
}

/**
 * A market forecast as the CRM's Markets room stores it — the kronos-relay's own snake_case shape.
 * The relay pushes these to the CRM (the single source of truth); Solomon READS them from here, it
 * is not written to. Advisory only: a forecast is a prediction, never certified evidence for a trade.
 */
export interface RoninMarketForecast {
  symbol: string;
  asset_class: string;
  horizon: string;
  model: string;
  direction: string;
  pct_move: number;
  confidence: number;
  close_now: number;
  close_pred: number;
  observed_at?: string;
}

/** One contact as the CRM's import tools take it — the shape Solomon's MAP step produces. */
export interface RoninContactRecord { name?: string; email?: string; phone?: string; status?: RoninContactStatus; tags?: string; source?: string }
export type RoninImportRow =
  | { row: number; outcome: 'create' | 'created'; name: string; contactId?: string }
  | { row: number; outcome: 'duplicate'; name: string; existingId: string; matchedOn: 'email' | 'phone' }
  | { row: number; outcome: 'skipped'; reason: string };
/** The CRM's import result. On a dry run this IS the diff the operator confirms; nothing was written. */
export interface RoninImportResult {
  ok: boolean; dryRun: boolean; created: number; wouldCreate: number; duplicates: number; skipped: number;
  rows: RoninImportRow[]; errors: string[];
}
/** The CRM caps one import call at 500 records (import_contacts inputSchema). */
export const RONIN_IMPORT_MAX = 500;

export const RONIN_CRM_LABEL = 'Ronin Inc CRM (ronininc.org)';

/** The CRM's text/JSON tool result → data; an isError result → a thrown, readable error. */
/** One person (or agent) on the team, as the CRM's team_status tool reports them (the Seeker dock). */
export interface RoninTeamMember {
  name: string;
  kind: string | null;          // e.g. human / agent / bot, as the CRM says
  role: string | null;
  status: string | null;
  current_task: string | null;
  last_active_at: string | null;
  blockers: string[];
}
/** team_status: { spoken, members, generated_at }. `spoken` is the CRM's own read-aloud summary. */
export interface RoninTeamStatus { spoken: string; members: RoninTeamMember[]; generated_at: string | null }

/** A CRM that predates a tool answers with one of these (MCP -32601 / "unknown tool" / …). */
export const CRM_MISSING_TOOL = /unknown tool|not found|no such tool|method not found|unsupported tool|-32601/i;

const textOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);
/** team_status data → the typed shape, strictly: a member with no name is dropped, blockers become strings. */
export function normalizeTeamStatus(raw: unknown): RoninTeamStatus {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const members = (Array.isArray(r.members) ? r.members : []).flatMap((m): RoninTeamMember[] => {
    const x = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
    const name = textOrNull(x.name);
    if (!name) return [];
    const b = x.blockers;
    const blockers = (Array.isArray(b) ? b : b == null ? [] : [b]).map(textOrNull).filter((v): v is string => !!v);
    return [{ name, kind: textOrNull(x.kind), role: textOrNull(x.role), status: textOrNull(x.status), current_task: textOrNull(x.current_task), last_active_at: textOrNull(x.last_active_at), blockers }];
  });
  return { spoken: textOrNull(r.spoken) ?? '', members, generated_at: textOrNull(r.generated_at) };
}

/** A tool result's data (structuredContent, else the first text parsed as JSON); a failed call throws, naming the CRM. */
export function toolData(call: McpToolCallResult, tool: string, label: string = RONIN_CRM_LABEL): unknown {
  const r = call.result as { content?: Array<{ type?: string; text?: string }>; structuredContent?: unknown; isError?: boolean } | undefined;
  const text = r?.content?.find((c) => c?.type === 'text' && typeof c.text === 'string')?.text;
  // isError is honoured where the MCP spec puts it (the tool result) as well as lifted: a caller that does not lift it
  // must never turn a failed send into "done".
  if (!call.ok || call.isError || r?.isError === true) throw new Error(`${label} ${tool} failed: ${call.error ?? text ?? 'the tool reported an error'}`);
  if (r?.structuredContent !== undefined) return r.structuredContent;
  if (typeof text === 'string') { try { return JSON.parse(text); } catch { return text; } }
  return r ?? null;
}

export class RoninCrm {
  readonly label = RONIN_CRM_LABEL;
  constructor(private readonly mcp: McpToolCaller) {}

  private async call<T>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
    return toolData(await this.mcp.callTool(tool, args), tool) as T;
  }

  /** Every tool the CRM lists right now, with its schema, hints and gate (the CRM bridge's catalog). */
  async tools(): Promise<McpToolDescriptor[]> {
    if (!this.mcp.listTools) throw new Error(`${RONIN_CRM_LABEL} does not list its tools to this client.`);
    const listed = await this.mcp.listTools();
    if (!listed.ok) throw new Error(`${RONIN_CRM_LABEL} tools/list failed: ${listed.error ?? 'unknown error'}`);
    return listed.tools;
  }

  /** Call ANY listed CRM tool by name — the CRM bridge's one door. The caller owns the gate. */
  callTool<T = unknown>(tool: string, args: Record<string, unknown> = {}): Promise<T> { return this.call<T>(tool, args); }

  situationReport(): Promise<RoninSituation> { return this.call('situation_report'); }

  /**
   * The latest market forecasts the CRM holds (its Markets room). Solomon plugs INTO the CRM and
   * reads them; the relay pushes them to the CRM, never to Solomon. Returns [] when the CRM exposes
   * no such tool yet, so an un-upgraded CRM degrades to "none held" rather than throwing.
   */
  async marketForecasts(opts: { limit?: number } = {}): Promise<RoninMarketForecast[]> {
    const data = await this.call<{ forecasts?: RoninMarketForecast[] }>('market_forecasts', { limit: Math.min(Math.max(opts.limit ?? 50, 1), 200) });
    return Array.isArray(data?.forecasts) ? data.forecasts : [];
  }

  async listLeads(opts: { q?: string; status?: RoninContactStatus; limit?: number } = {}): Promise<RoninContact[]> {
    const data = await this.call<{ leads?: RoninContact[] }>('list_leads', { ...(opts.q && { q: opts.q }), ...(opts.status && { status: opts.status }), limit: Math.min(Math.max(opts.limit ?? 25, 1), 100) });
    const leads = Array.isArray(data?.leads) ? data.leads : [];
    rememberRoninContactNames(leads.map((l) => l.name));
    return leads;
  }

  getContact(contactId: string): Promise<RoninContactDetail> { return this.call('get_contact', { contact_id: contactId }); }

  /**
   * Contacts whose name matches — exact (normalised) first, then contains. The CRM's name search (list_leads q)
   * reaches every contact, not just the newest page. Matching is re-checked here, so a CRM that predates q (and
   * returns its newest page unfiltered) can never hand back the wrong people; the newest 100 are also scanned for
   * a name the spoken phrase CONTAINS ("Valley Titans site" → Valley Titans), which a substring search cannot see.
   */
  async findContacts(name: string): Promise<RoninContact[]> {
    const want = normName(name);
    if (!want) return [];
    const pick = (rows: RoninContact[]): RoninContact[] => {
      const exact = rows.filter((c) => normName(c.name) === want);
      return exact.length ? exact : rows.filter((c) => normName(c.name).includes(want) || want.includes(normName(c.name)));
    };
    const searched = pick(await this.listLeads({ q: name.trim(), limit: 25 }));
    return searched.length ? searched : pick(await this.listLeads({ limit: 100 }));
  }

  /**
   * findContacts, then — only when nothing matches — the closest name, for a name speech-to-text got slightly
   * wrong ("valley tightens" → Valley Titans). Each spoken word is searched, candidates are scored word by word,
   * and exactly one clear winner is accepted; `heardAs` carries what was said so the caller says it matched a
   * near name. Anything less certain returns no match and the caller says so — never a guess.
   */
  async resolveContact(name: string): Promise<{ matches: RoninContact[]; heardAs?: string }> {
    const matches = await this.findContacts(name);
    if (matches.length) return { matches };
    const words = normName(name).split(' ').filter((w) => w.length >= 3 && !NAME_FILLER.has(w)).slice(0, 4);
    if (!words.length) return { matches: [] };
    const pool = new Map<string, RoninContact>();
    for (const rows of await Promise.all(words.map((w) => this.listLeads({ q: w, limit: 50 })))) for (const c of rows) pool.set(c.id, c);
    const ranked = [...pool.values()].map((c) => ({ c, score: nameSimilarity(name, c.name) })).sort((a, b) => b.score - a.score);
    const [best, next] = ranked;
    if (!best || best.score < FUZZY_ACCEPT || (next && best.score - next.score < FUZZY_MARGIN)) return { matches: [] };
    return { matches: [best.c], heardAs: name };
  }

  setContactStatus(contactId: string, status: RoninContactStatus): Promise<unknown> { return this.call('set_contact_status', { contact_id: contactId, status }); }
  addNote(contactId: string, body: string): Promise<unknown> { return this.call('add_note', { contact_id: contactId, body }); }
  moveDeal(dealId: string, stageId: string): Promise<unknown> { return this.call('move_deal', { deal_id: dealId, stage_id: stageId }); }

  /**
   * The CRM owns import: it validates and dedupes (email, then phone digits; against its records and
   * within the batch). dryRun defaults TRUE and writes nothing — the result is the per-row diff. A commit
   * needs a crm:write token and creates only rows that are not duplicates; it never overwrites.
   */
  importContacts(records: RoninContactRecord[], opts: { dryRun?: boolean; source?: string } = {}): Promise<RoninImportResult> {
    if (records.length > RONIN_IMPORT_MAX) throw new Error(`${RONIN_CRM_LABEL} import is capped at ${RONIN_IMPORT_MAX} records per call (got ${records.length}).`);
    return this.call('import_contacts', { records, dry_run: opts.dryRun !== false, ...(opts.source && { source: opts.source }) });
  }

  // ── Engine floor (the CRM's own engines, driven over MCP; writes are governed in route-dispatch) ──
  ventures(): Promise<Record<string, unknown>> { return this.call('list_ventures'); }
  acquisitions(): Promise<Record<string, unknown>> { return this.call('acquisitions_snapshot'); }
  findDeals(opts: { q?: string | null; stage?: string; limit?: number } = {}): Promise<{ total: number; deals: Array<{ id: string; address: string; city?: string | null; state?: string | null; stage: string; arv_cents?: number | null; repair_cents?: number | null; mao_cents?: number | null }> }> {
    return this.call('list_acquisition_deals', { ...(opts.q && { q: opts.q }), ...(opts.stage && { stage: opts.stage }), limit: Math.min(Math.max(opts.limit ?? 5, 1), 50) });
  }
  partners(): Promise<Record<string, unknown>> { return this.call('partners_snapshot'); }
  listSkills(q: string | null, limit = 50): Promise<{ count: number; skills: Array<{ slug: string; name: string; description?: string }> }> { return this.call('list_skills', { ...(q && { q }), limit }); }
  getSkill(slug: string): Promise<{ slug: string; name?: string; description?: string }> { return this.call('get_skill', { slug }); }
  recommendStack(goal: string): Promise<{ goal?: string; confident?: boolean; recipe?: { title?: string; note?: string; stack?: string[] }; buildOrder?: string[] }> { return this.call('recommend_stack', { goal }); }
  listCampaigns(status?: 'draft' | 'active' | 'paused' | 'completed'): Promise<{ campaigns: Array<{ id: string; name: string; status: string; campaign_kind?: string }> }> { return this.call('list_campaigns', { ...(status && { status }), limit: 20 }); }
  controlSignals(): Promise<{ signals: Array<{ id: string; source?: string; directive?: string; created_at?: number }> }> { return this.call('list_control_signals', { status: 'pending', limit: 25 }); }
  runAutopilot(): Promise<unknown> { return this.call('run_autopilot'); }
  /** One command runs the CRM's day (its own routines); arms internal daemons only. */
  runDay(armSafe = true): Promise<Record<string, unknown>> { return this.call('run_day', { arm_safe: armSafe }); }
  setAutopilot(enabled: boolean): Promise<unknown> { return this.call('set_autopilot', { enabled }); }
  sendBookingLink(meetingId: string): Promise<unknown> { return this.call('send_booking_link', { meeting_id: meetingId }); }
  outreachControl(campaignId: string, action: 'activate' | 'pause'): Promise<unknown> { return this.call('outreach_control', { campaign_id: campaignId, action }); }
  /**
   * The CRM's site engines in one read-only call: crawl (broken pages/assets/links), passive exposure and
   * website-need. No domain = the CRM's own public site. The CRM bounds it to ~16 s (MCP budget is 20 s).
   */
  scanSite(domain: string | null): Promise<RoninSiteScan> { return this.call('scan_site', domain ? { domain } : {}); }
  /** Revenue mission control: Start/Stop state + the exact frozen wholesale draft batch and its manifest hash. */
  revenueWorkflowStatus(): Promise<RevenueWorkflowStatus> { return this.call('revenue_workflow_status'); }
  /** Internal sourcing, analysis and drafting only — no send, publish, contract, purchase or spend authority. */
  startRevenueWorkflow(): Promise<Record<string, unknown>> { return this.call('start_revenue_workflow'); }
  /** Kill switch: disarms controllable daemons, pauses active campaigns, preserves every queue. */
  stopRevenueWorkflow(): Promise<Record<string, unknown>> { return this.call('stop_revenue_workflow'); }
  /** Approves ONLY the batch whose bytes hash to manifestHash (the one the operator heard); never transmits. */
  /** Relays the operator's attestation: the statement they heard, verbatim, for the hash it names. */
  approveWholesaleBatch(manifestHash: string, attestation: string): Promise<Record<string, unknown>> { return this.call('approve_wholesale_batch', { manifest_hash: manifestHash, attestation }); }
  /**
   * The engine floor's readiness for making money: workflow, daemons, deliverability, payments, campaigns,
   * approvals and the CRM's own blockers (revenue_readiness), plus the frozen wholesale batch. A CRM that
   * predates revenue_readiness is read through the older tools (revenue_workflow_status + situation_report +
   * list_campaigns) and the result SAYS the CRM needs a deploy for engine-health detail. Read-only.
   */
  async revenueReadiness(): Promise<RevenueReadiness> {
    let raw: unknown;
    try {
      raw = await this.call('revenue_readiness');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const missing = /unknown tool|not found|no such tool|method not found|unsupported tool|-32601/i.test(msg);
      const [workflow, situation, campaigns] = await Promise.all([
        this.call('revenue_workflow_status'),
        this.call('situation_report'),
        this.call('list_campaigns', { limit: 20 }),
      ]);
      return composeFallbackReadiness({
        workflow, situation, campaigns,
        note: missing
          ? 'Your CRM does not report engine health yet (no revenue_readiness tool), so I cannot see daemons, deliverability or payments — the CRM needs a deploy for engine-health detail'
          : `The CRM's revenue_readiness read failed (${msg.slice(0, 120)}), so this is the basic view without daemons, deliverability or payments`,
      });
    }
    // The wholesale batch is what an approval binds to; revenue_readiness may not carry it, so read it too.
    let wholesale: { count?: unknown; manifest_hash?: unknown } | null = null;
    try { wholesale = (await this.revenueWorkflowStatus())?.approval_batch ?? null; } catch { wholesale = null; }
    return normalizeRevenueReadiness(raw, wholesale);
  }
  /**
   * The owner's status brief since `since` (unix seconds): per-engine revenue + state, new leads with
   * source, and the latest content post vs its average — the CRM's live reads (read-only). Returns null
   * when the CRM predates the owner_brief tool, so the brief falls back to situation_report + list_leads.
   */
  async ownerBrief(since: number): Promise<Record<string, unknown> | null> {
    try {
      const data = await this.call<Record<string, unknown>>('owner_brief', { since: Math.floor(since) });
      return data && typeof data === 'object' ? data : null;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/unknown tool|not found|no such tool|method not found|unsupported tool|-32601/i.test(msg)) return null;
      throw error;
    }
  }
  /**
   * Where everyone is: the CRM's team_status (the Seeker dock) — each member's role, status, current task, last
   * activity and blockers, plus a `spoken` summary. READ-ONLY: it takes no arguments and changes nothing, so a turn
   * runs it with no approval. Returns null when the CRM predates the tool, so the caller says so instead of failing.
   */
  async teamStatus(): Promise<RoninTeamStatus | null> {
    try {
      return normalizeTeamStatus(await this.call('team_status'));
    } catch (error) {
      if (CRM_MISSING_TOOL.test(error instanceof Error ? error.message : String(error))) return null;
      throw error;
    }
  }
  /** Every CRM daemon and whether it is on (read). */
  daemonSwitchboard(): Promise<unknown> { return this.call('daemon_switchboard'); }
  /** The CRM machine's own health (read). */
  machineHealth(): Promise<unknown> { return this.call('machine_health'); }
  /** Turn ONE daemon on or off. Only after the operator's go-ahead (governed in route-dispatch). */
  setDaemon(id: string, on: boolean): Promise<Record<string, unknown>> { return this.call('set_daemon', { id, on, operator_go_ahead: true }); }
  addDeal(address: string): Promise<{ ok: boolean; id: string }> { return this.call('add_deal', { address }); }
  setDealValues(dealId: string, arvCents: number, repairCents: number): Promise<unknown> { return this.call('set_deal_values', { deal_id: dealId, arv_cents: arvCents, repair_cents: repairCents }); }
  underwriteDeal(dealId: string): Promise<Record<string, unknown>> { return this.call('underwrite_deal', { deal_id: dealId }); }
  /** Comps ARV proposal from county sales (does not set the underwriting ARV). */
  estimateArv(dealId: string): Promise<Record<string, unknown>> { return this.call('estimate_arv', { deal_id: dealId }); }
  /** Operator confirmation: the comps ARV + a repair level become the underwriting numbers. */
  confirmArv(dealId: string, level: 'light' | 'medium' | 'heavy'): Promise<Record<string, unknown>> { return this.call('confirm_arv', { deal_id: dealId, repair_level: level }); }
  dispositionDeal(dealId: string): Promise<Record<string, unknown>> { return this.call('disposition_deal', { deal_id: dealId }); }
  createPartner(input: { name: string; email: string; kind: 'referral' | 'affiliate' | 'reseller' }): Promise<Record<string, unknown>> { return this.call('create_partner', { ...input, status: 'active' }); }
  syncPartnerProgram(id: 'partnerstack' | 'impact' | 'gohighlevel'): Promise<Record<string, unknown>> { return this.call('sync_partner_program', { id }); }
  createBlog(title: string, topics: string[]): Promise<{ ok: boolean; slug?: string; url?: string }> { return this.call('create_blog', { title, topics }); }
  resolveControlSignal(id: string, resolution: 'applied' | 'rejected' | 'acknowledged'): Promise<unknown> { return this.call('resolve_control_signal', { id, resolution }); }

  /** One contact: created, or the existing one returned (matched on email/phone). Never overwrites. */
  captureContact(record: RoninContactRecord): Promise<{ ok: boolean; created: boolean; contact_id: string; matched_on?: 'email' | 'phone' }> {
    return this.call('capture_contact', record as Record<string, unknown>);
  }

  // ── Outbound dispatch lane (slice3-plan §3): the CRM sends the owner-approved batch, Solomon never sends ──────
  // Only runtime/outbound-dispatch.ts and runtime/outbound-crm-verify.ts call these, behind gates G1–G11 (the CRM
  // bridge's catalog never offers the send/spend tools: crm-tool-bridge.ts SOLOMON_LANE_ONLY_TOOLS). There is no
  // method here that arms the CRM lane: it is switched on only from a CRM admin session (two-key arming, D6).
  /** The lane's switch, caps, sender, bounce window and verifier, read strictly (the CRM throws rather than default). */
  outboundLaneStatus(): Promise<RoninOutboundLaneStatus> { return this.call('outbound_lane_status'); }
  /** One verdict per address, cheapest stage first (cache, local, MX, paid provider while the CRM's daily cap lasts). */
  verifyEmails(emails: string[], maxAgeDays = 30): Promise<unknown> {
    return this.call('verify_emails', { emails: emails.slice(0, 50), max_age_days: Math.min(Math.max(Math.floor(maxAgeDays), 1), 30) });
  }
  /** Hands over the sealed batch exactly as approved; the CRM re-hashes it. Idempotent on (batch_id, hash). Transmits nothing. */
  outboundBatchSubmit(input: { batchId: string; manifestHash: string; sealed: Record<string, unknown>; approval: { approvalId: string; approvedBy: string; approvedAt: string } }): Promise<Record<string, unknown>> {
    return this.call('outbound_batch_submit', {
      batch_id: input.batchId, manifest_hash: input.manifestHash, sealed: input.sealed,
      approval: { approval_id: input.approval.approvalId, approved_by: input.approval.approvedBy, approved_at: input.approval.approvedAt },
    });
  }
  /** Sends ONE approved item, keyed batch_id:item_id. A replay of a key already claimed returns its stored state (0 sends). */
  outboundDispatch(batchId: string, itemId: string): Promise<RoninOutboundDispatchResult> { return this.call('outbound_dispatch', { batch_id: batchId, item_id: itemId }); }
  /** Halts the named batch, or every ACCEPTED batch when batchId is null. Idempotent; never resumes anything. */
  outboundHalt(batchId: string | null, reason: string): Promise<{ halted?: unknown; already_halted?: unknown; unknown?: unknown }> { return this.call('outbound_halt', { ...(batchId ? { batch_id: batchId } : {}), reason: String(reason ?? '').slice(0, 300) }); }
  /** The lane's outcome feed after a cursor (seq), oldest first. */
  outboundEvents(afterSeq: number, limit = 200): Promise<{ events?: unknown; next_seq?: unknown; has_more?: unknown }> {
    return this.call('outbound_events', { after_seq: Math.max(0, Math.floor(afterSeq) || 0), limit: Math.min(Math.max(Math.floor(limit), 1), 200) });
  }
  /** One keyset page of the CRM's suppressions (addresses and domains). */
  suppressionList(after: { created_at: unknown; email: unknown } | null, limit = 500): Promise<Record<string, unknown>> {
    return this.call('suppression_list', { after, limit: Math.min(Math.max(Math.floor(limit), 1), 500) });
  }
  /** Adds suppressions (insert-or-ignore; the CRM stores them as "solomon:<reason>"). There is no removal tool, on either side. */
  suppressionAdd(entries: Array<{ email?: string; domain?: string; reason: string; source_ref: string }>): Promise<{ added?: unknown; existing?: unknown; rejected?: unknown }> {
    return this.call('suppression_add', { entries: entries.slice(0, 200) });
  }
}

/** outbound_lane_status, as the CRM reports it (schema 'lane-v1'). Validated strictly by dispatch-store parseLaneStatus. */
export interface RoninOutboundLaneStatus {
  enabled: boolean; workflow_state: string; sender: string | null; daily_cap: number; min_spacing_sec: number; max_bounce_rate: number;
  lane_sent_today: number; shared_sent_today: number; shared_cap: number; bounce: { bounced: number; window: number };
  breaker_tripped: boolean; sender_paused_until: string | null; sender_blocked: boolean; verifier: { configured: boolean; provider: string | null };
  verify_cap_left: number; day: string; schema: 'lane-v1';
  /** The CRM's unsubscribe endpoint: every item body must carry it + encodeURIComponent(unsubscribeToken) as its own link. */
  unsubscribe_url_prefix: string;
}

/** outbound_dispatch's answer for one item. SENT is recorded only from a receipt that carries the Gmail message id. */
export interface RoninOutboundDispatchResult {
  status: 'sent' | 'deferred' | 'refused' | 'failed' | 'unknown' | 'halted';
  code?: string | null;
  receipt?: { provider?: string; provider_message_id?: string | null; thread_id?: string | null; sent_at?: string | number | null; event_id?: string | null } | null;
  detail?: string;
  retry_after_sec?: number;
}

export function normName(s: string): string {
  return String(s || '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\b(?:the|inc|llc|co)\b/g, ' ').replace(/\s+/g, ' ').trim();
}

// ── Near-name matching (speech-to-text slips) ────────────────────────────────
const NAME_FILLER = new Set(['and', 'for', 'deal', 'deals', 'lead', 'leads', 'contact', 'account', 'client', 'customer', 'company']);
/** A near name is accepted only above this score, and only when it beats the runner-up by FUZZY_MARGIN. */
const FUZZY_ACCEPT = 0.75;
const FUZZY_MARGIN = 0.1;

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * 0–1 word-by-word similarity of two names: every word on EITHER side is scored against its closest word on the
 * other (1 − edit distance / length), then averaged. Symmetric, so a longer name with extra words ("Valley Titans
 * Booster Club") scores below the name that was actually said.
 */
export function nameSimilarity(a: string, b: string): number {
  const A = normName(a).split(' ').filter(Boolean);
  const B = normName(b).split(' ').filter(Boolean);
  if (!A.length || !B.length) return 0;
  const closest = (w: string, other: string[]) => Math.max(...other.map((o) => 1 - editDistance(w, o) / Math.max(w.length, o.length)));
  const scores = [...A.map((w) => closest(w, B)), ...B.map((w) => closest(w, A))];
  return scores.reduce((x, y) => x + y, 0) / scores.length;
}

/** "stage_proposal" → "Proposal" — the CRM's seeded stage ids are stage_<name>. */
export function stageName(stageId: string): string {
  const bare = String(stageId || '').replace(/^stage_/, '').replace(/_/g, ' ');
  return bare ? bare[0]!.toUpperCase() + bare.slice(1) : 'Unknown stage';
}
/** The inverse, used to address a stage by the name the operator says ("move it to proposal"). */
export function stageIdFor(name: string): string {
  return `stage_${normName(name).replace(/\s+/g, '_')}`;
}

// ── Configuration: inert until the operator connects it ─────────────────────────

export const RONIN_CRM_DEFAULT_SERVER_URL = 'https://www.ronininc.org/mcp/solomon';
/** The MCP URL to assume when none is configured: this device's home CRM (SOLOMON_HOME_CRM_URL) /mcp, else Ronin's. */
export function crmDefaultServerUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  // SOLOMON_CRM_DEFAULT=none with no CRM connected: there is no default to assume.
  if (homeCrm(env).none) return null;
  return homeCrmDefaultMcpUrl(env) ?? RONIN_CRM_DEFAULT_SERVER_URL;
}
/** The credentials-vault service the CRM token is sealed under (one row per tenant; the key handoff writes it). */
export const RONIN_CRM_VAULT_SERVICE = 'ronin-crm-mcp';
/** What the operator says to connect the CRM — every "not connected" answer points here, never at .env. */
/** The connect hint as THIS device should say it: the offer when it has no CRM, else the Ronin steps. */
export function crmConnectHint(env: NodeJS.ProcessEnv = process.env): string {
  return homeCrm(env).none ? NO_CRM_OFFER : RONIN_CRM_CONNECT_HINT;
}
export const RONIN_CRM_CONNECT_HINT = 'Say "connect my CRM" — I\'ll open your CRM admin; press Issue Solomon token and copy it, and I\'ll keep it in the vault.';

/** The one tenant whose turns reach the operator's own CRM (RONIN_CRM_TENANT, default the local owner). */
export function roninCrmOwnerTenant(env: NodeJS.ProcessEnv = process.env): string {
  return (env.RONIN_CRM_TENANT ?? 'primary').trim() || 'primary';
}

/** A Kingmaker CRM lock is valid only as the exact Ronin company/host/transport tuple emitted by its launcher.
 * undefined = unlocked behavior; null = a partial or forged binding, which fails closed. */
/**
 * Where the CRM MCP lives and how to authenticate, or null (inert). Sources, in order:
 *   1. RONIN_CRM_MCP_TOKEN (+ optional RONIN_CRM_MCP_URL) — an optional headless/dev override only
 *   2. the vault secret for service "ronin-crm-mcp": JSON {"serverUrl", "headers": {"Authorization": "Bearer …"}},
 *      sealed by the API-key handoff ("connect my CRM") — the owner's path; .env is never edited
 * The vault reader is injected so this stays pure and the secret never enters a turn.
 */
export function resolveRoninCrmConfig(
  env: NodeJS.ProcessEnv = process.env,
  readVaultSecret?: () => string | null,
): McpServerConfig | null {
  const lock = crmTransportLock(env);
  const lockedUrl = lock === undefined ? undefined : lock?.mcpUrl ?? null;
  if (lockedUrl === null) return null;
  const token = (env.RONIN_CRM_MCP_TOKEN ?? '').trim();
  if (token) {
    const serverUrl = lockedUrl ?? ((env.RONIN_CRM_MCP_URL ?? '').trim() || crmDefaultServerUrl(env));
    return serverUrl ? { serverUrl, headers: { Authorization: `Bearer ${token}` } } : null;
  }
  if (homeCrm(env).none) return null;
  const secret = readVaultSecret?.() ?? null;
  const parsed = secret ? parseMcpServerConfig(secret) : null;
  return parsed && lockedUrl ? { ...parsed, serverUrl: lockedUrl } : parsed;
}

/** An MCP caller that checks the 'crm' outbound channel before every request (localhost is exempt). */
export function policedCaller(config: McpServerConfig, env: NodeJS.ProcessEnv = process.env): McpToolCaller {
  const client = new GenericMcpConnector(config);
  return {
    callTool: async (tool, args) => {
      assertOutboundChannelAllowed('crm', config.serverUrl, env);
      return client.callTool(tool, args);
    },
    listTools: async () => {
      assertOutboundChannelAllowed('crm', config.serverUrl, env);
      return client.listTools();
    },
  };
}

// ── Known contact names — lets the router send "tell me about Iridescent Counseling" to the CRM ─────────
// The router is synchronous and must not call the CRM, so it checks names Solomon has ALREADY read from the
// CRM (every listLeads refreshes this). A name only counts on a whole-word match of at least 4 characters.
const knownNames = new Map<string, string>(); // normalised → as written
export function rememberRoninContactNames(names: string[]): void {
  for (const n of names) { const k = normName(String(n ?? '')); if (k.length >= 4) knownNames.set(k, String(n)); }
}
/** The known CRM contact this utterance names, if any (longest match wins). */
export function knownRoninContactIn(text: string): string | null {
  const t = ` ${normName(String(text ?? ''))} `;
  let best: string | null = null;
  for (const [k, v] of knownNames) if (t.includes(` ${k} `) && (!best || k.length > normName(best).length)) best = v;
  return best;
}
export function __resetRoninContactNamesForTests(): void { knownNames.clear(); }

// ── The last team status read, per tenant — held so a follow-up ("what's Maria on?") can be answered from it ─────
const heldTeamStatus = new Map<string, { status: RoninTeamStatus; readAt: number }>();
export function rememberRoninTeamStatus(tenantId: string, status: RoninTeamStatus, now: number = Date.now()): void { heldTeamStatus.set(tenantId, { status, readAt: now }); }
/** The last team_status read for this tenant (members included), or null. */
export function heldRoninTeamStatus(tenantId: string): { status: RoninTeamStatus; readAt: number } | null { return heldTeamStatus.get(tenantId) ?? null; }
export function __resetRoninTeamStatusForTests(): void { heldTeamStatus.clear(); }

// ── Resolution ────────────────────────────────────────────────────────────────

let testOverride: RoninCrm | null | undefined;
/** Test hook: force a RoninCrm (or null = not configured) regardless of env/vault. */
export function __setRoninCrmForTests(crm: RoninCrm | null | undefined): void { testOverride = crm; }

let vaultReader: (() => string | null) | undefined;
let vaultPresence: (() => boolean) | undefined;
/**
 * Wired once at server startup (runtime/ronin-crm-vault-reader wireRoninCrmVaultReader) so the vault lookup is
 * lazy and audited (see credentials-vault). `reader` releases the owner tenant's sealed config — called only when a
 * CRM client is actually built; `present` answers "is one sealed?" from vault METADATA only, so a readiness check
 * never decrypts the token.
 */
export function setRoninCrmVaultReader(reader: (() => string | null) | undefined, present?: () => boolean): void {
  vaultReader = reader;
  vaultPresence = present;
}

/** Is a CRM connection configured (token in env or the vault)? Read-only — never calls the CRM. */
export function isRoninCrmConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  if (testOverride !== undefined) return testOverride !== null;
  if (crmTransportLock(env) === null) return false;
  if (homeCrm(env).none) return (env.RONIN_CRM_MCP_TOKEN ?? '').trim() !== '' && (env.RONIN_CRM_MCP_URL ?? '').trim() !== '';
  if ((env.RONIN_CRM_MCP_TOKEN ?? '').trim()) return true;
  if (vaultPresence) { try { return vaultPresence(); } catch { return false; } }
  return resolveRoninCrmConfig(env, vaultReader) !== null;
}

/** The operator's real CRM, when configured for this tenant; else null and callers use the local store. */
/** The MCP server URL the owner's CRM is connected at, or null when none is connected. */
export function ownerCrmServerUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  return resolveRoninCrmConfig(env, vaultReader)?.serverUrl ?? null;
}

export function resolveRoninCrm(tenantId: string, env: NodeJS.ProcessEnv = process.env): RoninCrm | null {
  if (testOverride !== undefined) return testOverride;
  if (tenantId !== roninCrmOwnerTenant(env)) return null;
  const config = resolveRoninCrmConfig(env, vaultReader);
  if (!config) return null;
  const crm = new RoninCrm(policedCaller(config, env));
  // Warm the known-contact names once per process so "tell me about <contact>" routes to the CRM from the start.
  if (!warmed) { warmed = true; void crm.listLeads({ limit: 100 }).catch(() => { warmed = false; }); }
  return crm;
}
let warmed = false;

// ── Connection changes (a token sealed or replaced) — events, never polled ──────────
const connectionListeners = new Set<() => void>();
/** Subscribe to "the CRM connection changed" (feature readiness listens). Returns an unsubscribe. */
export function onRoninCrmConnectionChanged(listener: () => void): () => void {
  connectionListeners.add(listener);
  return () => { connectionListeners.delete(listener); };
}
/**
 * A CRM token was just sealed (or replaced): drop the warm state so the NEXT turn builds its client from the new
 * token and re-reads the contact names from the CRM it now points at, then tell the listeners.
 */
export function noteRoninCrmConnectionChanged(): void {
  warmed = false;
  knownNames.clear();
  for (const listener of connectionListeners) {
    try { listener(); } catch { /* one broken listener never blocks the others */ }
  }
}
