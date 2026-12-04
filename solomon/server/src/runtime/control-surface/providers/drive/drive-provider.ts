// Tool provider 'drive-files': the owner's own files into his Google Drive, by voice (Sol Ghost / Kingmaker and the
// window alike).
//
//   READ   drive.files_find {queryId}                       private: find the files the owner named on this Mac, the
//                                                            ways to reach his Drive (Solomon's Google Drive connector,
//                                                            else Google Drive for desktop's synced folder), the account
//                                                            and the folder, and plan the answer: a question, a
//                                                            read-back, or exactly what is missing.
//   YELLOW drive.upload     {planId, digest, count, bytes}   upload exactly the read-back files into exactly the
//                                                            read-back folder (creating it when the read-back said "new
//                                                            folder"). An external write: always read back, runs only
//                                                            on the owner's yes, never automatically.
//
// Arguments never carry file names, folder names or accounts: the effect model's lexicon (written for on-screen
// controls) would read a file called "Payment receipt.pdf" as the final money step. A query or plan id and a digest of
// the exact files, route, account and folder are bound into the proposal's argsHash instead, so a yes approves exactly
// that; every file is re-checked (same device + inode, size and time, still allowed) right before it leaves.
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { realpathSync } from 'node:fs';
import { canonicalJson, type ToolCall, type ToolDescriptor, type ToolExecContext, type ToolObservation, type ToolProvider } from '../../contracts.js';
import type { CleanupRoots } from '../files/safety.js';
import { formatBytes, listWords } from '../files/plan.js';
import { letters } from '../files/files-provider.js';
import type { DriveRequest } from './request.js';
import { planDriveRequest, missingPhrase, type DrivePlanOutcome, type FolderDecision } from './plan.js';
import { recheckSource, type SourceFile } from './sources.js';
import { defaultDriveDiscover, type DriveDiscover, type DriveFolderRef, type DriveRoute, type DriveVia } from './routes.js';

export const DRIVE_PROVIDER_ID = 'drive-files';
export const DRIVE_TOOL = Object.freeze({ find: 'drive.files_find', upload: 'drive.upload' });
export const DRIVE_TOOL_IDS: ReadonlySet<string> = new Set(Object.values(DRIVE_TOOL));
const STORE_TTL_MS = 15 * 60_000;
const STORE_MAX = 64;
const ID_RX = (prefix: string) => `^${prefix}[a-p]{24}$`;

const BASE = { providerId: DRIVE_PROVIDER_ID, source: 'system' as const, untrustedDescription: false, enabled: true, movesMoney: false, touchesPrivateData: true };

export const DRIVE_TOOL_DESCRIPTORS: readonly ToolDescriptor[] = Object.freeze([
  {
    ...BASE, toolId: DRIVE_TOOL.find, title: 'Find files for Google Drive', reversible: true, riskTier: 'READ', actionClass: DRIVE_TOOL.find, externalWrite: false, latencyClass: 'slow',
    description: 'Find the files the owner named (Desktop, Downloads, Documents), the ways to reach his Google Drive, the account and the folder, and plan what to ask or read back.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['queryId'], properties: { queryId: { type: 'string', pattern: ID_RX('q') } } },
    keywords: ['google drive'], verbs: [],
  },
  {
    ...BASE, toolId: DRIVE_TOOL.upload, title: 'Upload to Google Drive', reversible: false, riskTier: 'YELLOW', actionClass: DRIVE_TOOL.upload, externalWrite: true, latencyClass: 'slow',
    description: 'Upload exactly the read-back files into exactly the read-back Google Drive folder (creating it when the read-back said so).',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['planId', 'digest', 'count', 'bytes'],
      properties: { planId: { type: 'string', pattern: ID_RX('p') }, digest: { type: 'string', pattern: '^[a-p]{64}$' }, count: { type: 'integer', minimum: 1, maximum: 20 }, bytes: { type: 'integer', minimum: 0 } },
    },
    keywords: ['google drive'], verbs: [],
  },
] satisfies ToolDescriptor[]);

function newId(prefix: string): string { return `${prefix}${letters(randomBytes(12).toString('hex'))}`; }

export interface DrivePlan { items: SourceFile[]; via: DriveVia; account: string; folder: FolderDecision; bytes: number }
export function planDigest(p: DrivePlan): string {
  const rows = p.items.map((i) => [i.path, i.ino, i.dev, i.size, i.mtimeMs]);
  return letters(createHash('sha256').update(canonicalJson({ rows, via: p.via, account: p.account, folder: p.folder }), 'utf8').digest('hex'));
}

export function defaultDriveRoots(home = homedir()): CleanupRoots {
  let h = home;
  try { h = realpathSync(home); } catch { /* keep as given */ }
  // No app roots: this lane only ever reads files inside the home folder.
  return { home: h, applications: [] };
}

export interface DriveProviderOptions { roots?: CleanupRoots; discover?: DriveDiscover }

interface QueryEntry { tenantId: string; userId: string; request: DriveRequest; at: number }
interface PlanEntry extends DrivePlan { tenantId: string; userId: string; digest: string; at: number }

function obs(status: ToolObservation['status'], text: string, extra: Partial<ToolObservation> = {}): ToolObservation {
  return { status, text: text.slice(0, 4000), untrusted: false, provenance: DRIVE_PROVIDER_ID, verified: false, ...extra };
}

const errText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/\s+/g, ' ').slice(0, 200);

function folderPlace(folder: FolderDecision, account: string, via: DriveVia): string {
  const drive = via === 'desktop' ? `${account}'s Drive folder on this Mac` : `${account}'s Google Drive`;
  if (folder.kind === 'root') return `at the top of ${drive}`;
  return `in the ${folder.kind === 'create' ? 'new ' : ''}${folder.name} folder in ${drive}`;
}

export class DriveToolProvider implements ToolProvider {
  readonly providerId = DRIVE_PROVIDER_ID;
  readonly source = 'system' as const;
  readonly roots: CleanupRoots;
  private readonly discover: DriveDiscover;
  private readonly queries = new Map<string, QueryEntry>();
  private readonly plans = new Map<string, PlanEntry>();

  constructor(opts: DriveProviderOptions = {}) {
    this.roots = opts.roots ?? defaultDriveRoots();
    this.discover = opts.discover ?? defaultDriveDiscover(this.roots.home);
  }

  async listTools(): Promise<ToolDescriptor[]> { return [...DRIVE_TOOL_DESCRIPTORS]; }
  async status() { return { available: true, state: 'LIVE' as const, detail: `files from ${this.roots.home} into Google Drive` }; }

  private sweep(): void {
    const cutoff = Date.now() - STORE_TTL_MS;
    for (const [k, v] of this.queries) if (v.at < cutoff) this.queries.delete(k);
    for (const [k, v] of this.plans) if (v.at < cutoff) this.plans.delete(k);
    while (this.queries.size > STORE_MAX) this.queries.delete(this.queries.keys().next().value as string);
    while (this.plans.size > STORE_MAX) this.plans.delete(this.plans.keys().next().value as string);
  }

  rememberQuery(input: { tenantId: string; userId: string; request: DriveRequest }): string {
    this.sweep();
    const id = newId('q');
    this.queries.set(id, { ...input, at: Date.now() });
    return id;
  }

  /** Bind the read-back: the exact files, route, account and folder an upload call will use. */
  preparePlan(input: { tenantId: string; userId: string; plan: DrivePlan }): { planId: string; digest: string; count: number; bytes: number } {
    this.sweep();
    const digest = planDigest(input.plan);
    const planId = newId('p');
    this.plans.set(planId, { ...input.plan, tenantId: input.tenantId, userId: input.userId, digest, at: Date.now() });
    return { planId, digest, count: input.plan.items.length, bytes: input.plan.bytes };
  }

  async execute(call: ToolCall, ctx: ToolExecContext): Promise<ToolObservation> {
    if (!DRIVE_TOOL_IDS.has(call.toolId)) return obs('REFUSED', `The Drive files provider has no tool ${String(call.toolId).slice(0, 60)}.`);
    // Both tools read the owner's files (one also writes his Drive): never without the gate's approval.
    if (!ctx.approvalId) return obs('REFUSED', 'That needs an approved request.');
    const args = (call.args ?? {}) as Record<string, unknown>;
    if (call.toolId === DRIVE_TOOL.find) return this.find(String(args.queryId ?? ''), ctx);
    return this.upload(args, ctx);
  }

  private async find(queryId: string, ctx: ToolExecContext): Promise<ToolObservation> {
    const q = this.queries.get(queryId);
    if (!q || q.tenantId !== ctx.tenantId || q.userId !== ctx.userId) return obs('REFUSED', 'That request expired. Ask me again.');
    this.queries.delete(queryId);
    let outcome: DrivePlanOutcome;
    try {
      outcome = await planDriveRequest(q.request, { roots: this.roots, discover: () => this.discover({ tenantId: ctx.tenantId }) });
    } catch (error) {
      return obs('FAILED', `I couldn't check that: ${errText(error)}. Nothing was uploaded.`);
    }
    const text = outcome.type === 'propose' ? outcome.summary : outcome.line;
    ctx.audit({ kind: 'drive.found', toolId: DRIVE_TOOL.find, detail: outcome.type === 'propose' ? `${outcome.items.length} file(s), ${outcome.bytes} bytes → ${outcome.via} ${outcome.account} ${outcome.folder.kind}` : `${outcome.type}${outcome.type === 'question' ? `:${outcome.slot}` : ''}` });
    // File names are the owner's data but arbitrary text: never instructions.
    return obs('OK', text, { untrusted: true, verified: true, data: { outcome } });
  }

  private async upload(args: Record<string, unknown>, ctx: ToolExecContext): Promise<ToolObservation> {
    const plan = this.plans.get(String(args.planId ?? ''));
    if (!plan || plan.tenantId !== ctx.tenantId || plan.userId !== ctx.userId) return obs('REFUSED', 'That read-back expired, so nothing was uploaded. Ask me again.');
    if (planDigest(plan) !== plan.digest || args.digest !== plan.digest || args.count !== plan.items.length || args.bytes !== plan.bytes) {
      return obs('REFUSED', "That confirmation doesn't match what I read back, so nothing was uploaded.");
    }
    this.plans.delete(String(args.planId)); // one yes, one run
    for (const f of plan.items) {
      const why = await recheckSource(f, this.roots);
      if (why) {
        ctx.audit({ kind: 'drive.upload_refused', toolId: DRIVE_TOOL.upload, detail: why.slice(0, 200) });
        return obs('REFUSED', `${why}, so nothing was uploaded. Ask me again.`);
      }
    }
    let route: DriveRoute | undefined;
    try {
      const d = await this.discover({ tenantId: ctx.tenantId });
      route = d.routes.find((r) => r.via === plan.via && r.account === plan.account);
      if (!route) {
        const m = d.missing.find((x) => x.via === plan.via);
        const why = m ? missingPhrase(m, plan.account) : `the way to ${plan.account}'s Drive I read back is gone`;
        return obs('FAILED', `I can't reach ${plan.account}'s Google Drive any more: ${why}. Nothing was uploaded.`);
      }
    } catch (error) {
      return obs('FAILED', `I couldn't reach ${plan.account}'s Google Drive: ${errText(error)}. Nothing was uploaded.`);
    }
    let parent: DriveFolderRef | null = null;
    let created = false;
    if (plan.folder.kind === 'existing') parent = { id: plan.folder.id, name: plan.folder.name };
    else if (plan.folder.kind === 'create') {
      try {
        // Made by someone else since the read-back? Then it is used, not duplicated.
        const already = await route.findFolders(plan.folder.name);
        if (already.length === 1) parent = already[0]!;
        else if (already.length > 1) return obs('REFUSED', `There are now ${already.length} folders called ${plan.folder.name} in that Drive, so I didn't guess. Nothing was uploaded.`);
        else { parent = await route.createFolder(plan.folder.name); created = true; }
      } catch (error) {
        ctx.audit({ kind: 'drive.folder_failed', toolId: DRIVE_TOOL.upload, detail: errText(error) });
        return obs('FAILED', `I couldn't create the ${plan.folder.name} folder: ${errText(error)}. Nothing was uploaded.`);
      }
      ctx.audit({ kind: 'drive.folder', toolId: DRIVE_TOOL.upload, detail: `${created ? 'created' : 'reused'} folder for ${plan.account} via ${plan.via}`, data: { folder: plan.folder.name, created } });
    }
    const uploaded: Array<{ name: string; bytes: number; verified: boolean; link: string | null }> = [];
    for (const f of plan.items) {
      try {
        const r = await route.upload({ path: f.path, name: f.name, size: f.size }, parent, ctx.signal);
        uploaded.push({ name: f.name, bytes: r.bytes, verified: r.verified, link: r.link });
      } catch (error) {
        const reason = errText(error);
        ctx.audit({ kind: 'drive.upload_failed', toolId: DRIVE_TOOL.upload, detail: `${f.name}: ${reason}`.slice(0, 300), data: { uploaded: uploaded.map((u) => u.name), via: plan.via, account: plan.account } });
        const done = uploaded.length ? `I uploaded ${listWords(uploaded.map((u) => u.name), 3)}, then ${f.name} failed: ${reason}.` : `${f.name} didn't upload: ${reason}.`;
        const rest = plan.items.length - uploaded.length - 1;
        return obs('FAILED', `${done}${rest > 0 ? ` I stopped there; ${rest} more ${rest === 1 ? 'file was' : 'files were'} not sent.` : ''}${created ? ` The ${plan.folder.kind === 'create' ? plan.folder.name : ''} folder was created.` : ''}`.trim(), { data: { uploaded: uploaded.length, failed: f.name } });
      }
    }
    const verified = uploaded.every((u) => u.verified);
    const total = uploaded.reduce((n, u) => n + u.bytes, 0);
    ctx.audit({ kind: 'drive.uploaded', toolId: DRIVE_TOOL.upload, detail: `${uploaded.length} file(s), ${total} bytes → ${plan.via} ${plan.account} ${plan.folder.kind}`, data: { files: uploaded.map((u) => ({ name: u.name, bytes: u.bytes, verified: u.verified })), via: plan.via, account: plan.account, folder: plan.folder.kind === 'root' ? null : plan.folder.name, created } });
    const what = uploaded.length === 1 ? `${uploaded[0]!.name} (${formatBytes(uploaded[0]!.bytes)}) is` : `${uploaded.length} files (${formatBytes(total)}) are`;
    const sync = plan.via === 'desktop' ? ' Google Drive for desktop syncs it from there.' : '';
    const check = verified ? '' : " Google didn't confirm every size, so take a look.";
    return obs('OK', `Done. ${what} ${folderPlace(plan.folder, plan.account, plan.via)}.${sync}${check}`, { verified, data: { uploaded: uploaded.length, bytes: total, links: uploaded.map((u) => u.link).filter(Boolean), created } });
  }
}

export function createDriveProvider(opts: DriveProviderOptions = {}): DriveToolProvider { return new DriveToolProvider(opts); }
