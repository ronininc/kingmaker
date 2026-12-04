// Tool provider 'files': deleting by voice, the safe way (Sol Ghost and the window alike).
//
//   READ   files.cleanup_find   {queryId}                      private: find what the owner named, group it into families
//                                                               (one base name across versions) and plan the answer: a
//                                                               question, a read-back, or "nothing to do".
//   YELLOW files.stage          {planId, digest, count, bytes}  move exactly the confirmed items into
//                                                               ~/Desktop/Sol Ghost — To Delete/ with a manifest. Always read
//                                                               back and run only on the owner's yes.
//   GREEN  files.restore_staged {}                              "put them back": every staged item to its original path.
//   GREEN  files.trash_staged   {}                              "delete them": ONLY the staged items, to the macOS Trash
//                                                               (recoverable). Operator decision 2026-10-06: the staging
//                                                               step is the safety step, so the final delete is one spoken
//                                                               word from the owner. It can only ever move what the owner
//                                                               already confirmed into the To Delete folder (same device +
//                                                               inode as the manifest says), and only into the Trash.
//                                                               Emptying the Trash stays RED with its two-word challenge.
//
// Arguments never carry file names. The owner's file names are data, and the effect model's lexicon (written for
// on-screen controls) would read a file called "Payment receipt.pdf" as the final money step or "Delete me.txt" as a
// destructive control. A query or plan id plus a digest of the exact items is bound into the proposal's argsHash
// instead, so a yes approves exactly those items; the provider re-checks every one before it moves anything. The
// spoken read-back names them.
//
// execute() runs only behind the ToolGate (approval consumed, verdict recomputed). Who may do what is the broker's:
// a private READ needs an owner; a local program or MCP client may only PROPOSE (and only the on-screen Confirm click
// confirms its proposal); an unverified voice gets the owner-only answer.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  canAuthorize, canonicalJson, currentTurnPrincipal,
  type ToolCall, type ToolDescriptor, type ToolExecContext, type ToolObservation, type ToolProvider,
} from '../../contracts.js';
import { planCleanup, type PlanOutcome } from './plan.js';
import { parseStagedCommand, type CleanupRequest } from './request.js';
import { stagingFolder, type CleanupRoots } from './safety.js';
import { findCandidates, readBundleInfoFromPlist, spotlightFind, type Candidate, type SearchDeps } from './search.js';
import { macTrasher, plannedFrom, restoreStaged, stagedSummary, stageItems, trashStaged, type PlannedItem, type Trasher } from './staging.js';

export const FILES_PROVIDER_ID = 'files';
export const FILE_TOOL = Object.freeze({ find: 'files.cleanup_find', stage: 'files.stage', restore: 'files.restore_staged', trash: 'files.trash_staged' });
export const FILE_TOOL_IDS: ReadonlySet<string> = new Set(Object.values(FILE_TOOL));
const STORE_TTL_MS = 15 * 60_000;
const STORE_MAX = 64;

const BASE = { providerId: FILES_PROVIDER_ID, source: 'system' as const, untrustedDescription: false, enabled: true, externalWrite: false, movesMoney: false, touchesPrivateData: true, latencyClass: 'fast' as const };
const ID_RX = (prefix: string) => `^${prefix}[a-p]{24}$`;

export const FILE_TOOL_DESCRIPTORS: readonly ToolDescriptor[] = Object.freeze([
  {
    ...BASE, toolId: FILE_TOOL.find, title: 'Find files to clean up', reversible: true, riskTier: 'READ', actionClass: FILE_TOOL.find, latencyClass: 'slow',
    description: 'Find the files or apps the owner named (Downloads, Desktop, Documents, Applications), group versions, and plan what to ask or read back.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['queryId'], properties: { queryId: { type: 'string', pattern: ID_RX('q') } } },
    keywords: ['cleanup', 'versions', 'duplicates', 'installers'], verbs: [],
  },
  {
    ...BASE, toolId: FILE_TOOL.stage, title: 'Move to the To Delete folder', reversible: true, riskTier: 'YELLOW', actionClass: FILE_TOOL.stage,
    description: 'Move exactly the confirmed items into the To Delete folder on the Desktop, with a manifest so they can be put back.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['planId', 'digest', 'count', 'bytes'],
      properties: { planId: { type: 'string', pattern: ID_RX('p') }, digest: { type: 'string', pattern: '^[a-p]{64}$' }, count: { type: 'integer', minimum: 1, maximum: 50 }, bytes: { type: 'integer', minimum: 0 } },
    },
    keywords: ['to delete folder'], verbs: [],
  },
  {
    ...BASE, toolId: FILE_TOOL.restore, title: 'Restore the To Delete folder', reversible: true, riskTier: 'GREEN', actionClass: FILE_TOOL.restore,
    description: 'Put everything in the To Delete folder back where it came from.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    keywords: ['to delete folder'], verbs: [],
  },
  {
    ...BASE, toolId: FILE_TOOL.trash, title: 'Trash the staged items', reversible: true, riskTier: 'GREEN', actionClass: FILE_TOOL.trash,
    description: 'Move only the items staged in the To Delete folder to the macOS Trash. Never empties the Trash.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    keywords: ['to delete folder'], verbs: [],
  },
] satisfies ToolDescriptor[]);

/** Letters only (a-p), so an id or digest can never look like a card number to the effect model's Luhn check. */
export function letters(hex: string): string { return hex.replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16))); }
function newId(prefix: string): string { return `${prefix}${letters(randomBytes(12).toString('hex'))}`; }
export function itemsDigest(items: PlannedItem[]): string {
  const rows = items.map((i) => [i.path, i.ino, i.dev, i.isDir, i.size, i.mtimeMs]);
  return letters(createHash('sha256').update(canonicalJson({ rows }), 'utf8').digest('hex'));
}

export function defaultCleanupRoots(home = homedir()): CleanupRoots {
  const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
  const h = real(home);
  const apps = ['/Applications', join(h, 'Applications')].filter((p) => existsSync(p)).map(real);
  return { home: h, applications: apps.length ? apps : ['/Applications'] };
}

export interface FilesProviderOptions {
  roots?: CleanupRoots;
  trasher?: Trasher;
  search?: SearchDeps;
  now?: () => Date;
}

interface QueryEntry { tenantId: string; userId: string; request: CleanupRequest; at: number }
interface PlanEntry { tenantId: string; userId: string; items: PlannedItem[]; digest: string; label: string; bytes: number; at: number }

function obs(status: ToolObservation['status'], text: string, extra: Partial<ToolObservation> = {}): ToolObservation {
  return { status, text: text.slice(0, 4000), untrusted: false, provenance: FILES_PROVIDER_ID, verified: false, ...extra };
}

export class FilesToolProvider implements ToolProvider {
  readonly providerId = FILES_PROVIDER_ID;
  readonly source = 'system' as const;
  readonly roots: CleanupRoots;
  private readonly trasher: Trasher;
  private readonly searchDeps: SearchDeps;
  private readonly now: () => Date;
  private readonly queries = new Map<string, QueryEntry>();
  private readonly plans = new Map<string, PlanEntry>();

  constructor(opts: FilesProviderOptions = {}) {
    this.roots = opts.roots ?? defaultCleanupRoots();
    this.trasher = opts.trasher ?? macTrasher();
    this.searchDeps = opts.search ?? { mdfind: process.platform === 'darwin' ? spotlightFind : null, readBundleInfo: readBundleInfoFromPlist };
    this.now = opts.now ?? (() => new Date());
  }

  async listTools(): Promise<ToolDescriptor[]> { return [...FILE_TOOL_DESCRIPTORS]; }
  async status() { return { available: true, state: 'LIVE' as const, detail: `cleanup in ${this.roots.home}; staging folder ${stagingFolder(this.roots)}` }; }

  private sweep(): void {
    const cutoff = Date.now() - STORE_TTL_MS;
    for (const [k, v] of this.queries) if (v.at < cutoff) this.queries.delete(k);
    for (const [k, v] of this.plans) if (v.at < cutoff) this.plans.delete(k);
    while (this.queries.size > STORE_MAX) this.queries.delete(this.queries.keys().next().value as string);
    while (this.plans.size > STORE_MAX) this.plans.delete(this.plans.keys().next().value as string);
  }

  /** The request a find call will run (the call itself carries only the id). */
  rememberQuery(input: { tenantId: string; userId: string; request: CleanupRequest }): string {
    this.sweep();
    const id = newId('q');
    this.queries.set(id, { ...input, at: Date.now() });
    return id;
  }

  /** The exact items a stage call will move, bound by digest. */
  preparePlan(input: { tenantId: string; userId: string; stage: Candidate[]; label: string; labelFor: (c: Candidate) => string }): { planId: string; digest: string; count: number; bytes: number } {
    this.sweep();
    const items = input.stage.map((c) => plannedFrom(c, input.labelFor(c)));
    const digest = itemsDigest(items);
    const bytes = Math.round(items.reduce((n, i) => n + i.size, 0));
    const planId = newId('p');
    this.plans.set(planId, { tenantId: input.tenantId, userId: input.userId, items, digest, label: input.label, bytes, at: Date.now() });
    return { planId, digest, count: items.length, bytes };
  }

  async stagedCount(): Promise<number> { return (await stagedSummary(this.roots)).count; }

  /** Agent-path parity for "delete them" / "put them back". A principal that cannot authorize binds only the explicit
   *  To Delete folder phrases, never depending on what is staged (no existence oracle). */
  async grammar(input: { utterance: string }): Promise<ToolCall[] | null> {
    const cmd = parseStagedCommand(input.utterance);
    if (!cmd) return null;
    const p = currentTurnPrincipal();
    if (!cmd.explicit) {
      if (p && !canAuthorize(p)) return null;
      if ((await this.stagedCount()) === 0) return null;
    }
    return [{ toolId: cmd.action === 'trash' ? FILE_TOOL.trash : FILE_TOOL.restore, args: {} }];
  }

  async execute(call: ToolCall, ctx: ToolExecContext): Promise<ToolObservation> {
    if (!FILE_TOOL_IDS.has(call.toolId)) return obs('REFUSED', `The files provider has no tool ${String(call.toolId).slice(0, 60)}.`);
    // Every files tool reads or moves the owner's files: never without the gate's approval.
    if (!ctx.approvalId) return obs('REFUSED', 'That needs an approved request.');
    const args = (call.args ?? {}) as Record<string, unknown>;
    switch (call.toolId) {
      case FILE_TOOL.find: return this.find(String(args.queryId ?? ''), ctx);
      case FILE_TOOL.stage: return this.stage(args, ctx);
      case FILE_TOOL.restore: {
        const r = await restoreStaged({ roots: this.roots, now: this.now });
        ctx.audit({ kind: 'files.restored', toolId: call.toolId, detail: `${r.restored.length} restored, ${r.skipped.length} left`, data: { restored: r.restored.map((i) => i.label), skipped: r.skipped.map((s) => s.item.label) } });
        return obs('OK', r.spoken, { verified: r.restored.length > 0 && r.skipped.length === 0, data: { restored: r.restored.length, skipped: r.skipped.length } });
      }
      case FILE_TOOL.trash: {
        const r = await trashStaged({ roots: this.roots, trasher: this.trasher, now: this.now });
        ctx.audit({ kind: 'files.trashed', toolId: call.toolId, detail: `${r.trashed.length} to the Trash, ${r.skipped.length} left, ${r.leftovers.length} untouched`, data: { trashed: r.trashed.map((i) => i.label), skipped: r.skipped.map((s) => s.item.label), leftovers: r.leftovers.length } });
        if (!r.trashed.length && (r.skipped.length || !this.trasher.available())) return obs('FAILED', r.spoken, { data: { trashed: 0 } });
        return obs('OK', r.spoken, { verified: r.trashed.length > 0 && r.skipped.length === 0, data: { trashed: r.trashed.length, skipped: r.skipped.length, leftovers: r.leftovers.length } });
      }
      default: return obs('REFUSED', 'Unknown files tool.');
    }
  }

  private async find(queryId: string, ctx: ToolExecContext): Promise<ToolObservation> {
    const q = this.queries.get(queryId);
    if (!q || q.tenantId !== ctx.tenantId || q.userId !== ctx.userId) return obs('REFUSED', 'That search request expired. Ask me again.');
    this.queries.delete(queryId);
    const found = await findCandidates(q.request, this.roots, this.searchDeps);
    const labels = found.searched.map((d) => (this.roots.applications.includes(d) ? 'Applications' : d.split('/').pop() ?? d));
    const outcome: PlanOutcome = await planCleanup({ request: q.request, candidates: found.candidates, searchedLabels: [...new Set(labels)] });
    const text = outcome.type === 'propose' ? outcome.summary : outcome.line;
    ctx.audit({ kind: 'files.found', toolId: FILE_TOOL.find, detail: `${found.candidates.length} candidates in ${found.searched.length} folders → ${outcome.type}${found.truncated ? ' (search budget reached)' : ''}` });
    // File names are the owner's data but arbitrary text: never instructions, so the observation is marked untrusted.
    return obs('OK', text, { untrusted: true, verified: true, data: { outcome, searched: labels, truncated: found.truncated, candidates: found.candidates.length } });
  }

  private async stage(args: Record<string, unknown>, ctx: ToolExecContext): Promise<ToolObservation> {
    const plan = this.plans.get(String(args.planId ?? ''));
    if (!plan || plan.tenantId !== ctx.tenantId || plan.userId !== ctx.userId) return obs('REFUSED', 'That plan expired, so I did not move anything. Ask me again.');
    if (itemsDigest(plan.items) !== plan.digest || args.digest !== plan.digest || args.count !== plan.items.length || args.bytes !== plan.bytes) {
      return obs('REFUSED', "That confirmation doesn't match what I listed, so I did not move anything.");
    }
    this.plans.delete(String(args.planId));
    const r = await stageItems({ roots: this.roots, items: plan.items, label: plan.label, requestedBy: ctx.principal.kind, now: this.now });
    if (!r.ok) {
      ctx.audit({ kind: 'files.stage_refused', toolId: FILE_TOOL.stage, detail: `${r.reason}: ${r.spoken}`.slice(0, 300) });
      return obs(r.reason === 'failed' ? 'FAILED' : 'REFUSED', r.spoken, { data: { reason: r.reason } });
    }
    let verified = true;
    for (const mi of r.items) if (!existsSync(join(stagingFolder(this.roots), mi.stagedName)) || existsSync(mi.originalPath)) verified = false;
    ctx.audit({ kind: 'files.staged', toolId: FILE_TOOL.stage, detail: `${r.items.length} items (${r.bytes} bytes) to the To Delete folder`, data: { batchId: r.batchId, items: r.items.map((i) => ({ label: i.label, from: i.originalPath, to: i.stagedName, size: i.size })) } });
    return obs('OK', r.spoken, { verified, data: { batchId: r.batchId, count: r.items.length, bytes: r.bytes } });
  }
}

export function createFilesProvider(opts: FilesProviderOptions = {}): FilesToolProvider { return new FilesToolProvider(opts); }
