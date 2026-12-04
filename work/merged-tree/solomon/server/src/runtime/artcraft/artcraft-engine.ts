// ARTCRAFT ENGINE — Solomon driving an ArtCraft app under governance (the adapter pattern).
//
// One call runs one pipeline job (artcraft-jobs) end to end:
//   1. WRITE jobs need the operator's go-ahead (operatorConfirmed). Without it nothing runs.
//   2. The app is detected on disk (artcraft-apps); a missing app is reported with how to install it.
//   3. Inputs must live under Solomon's data root (the ArtCraft inbox is <data root>/artcraft/inbox).
//   4. The hash-chained audit records the job STARTED (app, pinned commit, binary sha256, input digests)
//      BEFORE anything runs; if the audit cannot be written, the job does not run.
//   5. Each step is one contained CLI call (artcraft-runner: OS sandbox, no network, writes only to the job
//      directory). FilmCraft's encode holds the one heavy slot on the 8 GB box, preemptible by a live turn.
//   6. Outputs are verified from bytes on disk (magic bytes, PNG size, sha256) and by the app's own read of
//      them (PDF info, media probe, image info) against what was asked. Then PRODUCED or FAILED is audited,
//      and a receipt.json lands next to the outputs, signed with the governance key ('audit_signing/runtime').
//      verifyArtcraftReceipt re-checks that signature and every output's bytes later.
//
// An operator pin (SOLOMON_<APP>_CLI_SHA256) is checked against the binary's bytes right before the run: a binary
// that changed since it was pinned is refused and never started.
//
// READ jobs (PDF info, media probe) run on the asking turn, contained the same way, and are audited.
// Nothing here sends, publishes or moves money: outputs stay on this computer.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { appendAuditEvent } from '../../storage/db.js';
import { getDataRoot, getGeneratedMediaDir } from '../../utils/runtime-paths.js';
import { canonicalJson } from '../../utils/canonical-json.js';
import { describeHeavyRefusal } from '../heavy-job-admission.js';
import { runPacedHeavyJob } from '../paced-heavy-job.js';
import { MP4_MOOV_MAX_BYTES, readFileHead, readMp4Moov, sha256FileStreamed } from './artcraft-fs.js';
import { signGovernedPayload, verifyGovernedPayload } from '../key-hierarchy.js';
import { artcraftApp, artcraftPin, artcraftPinEnvKey, resolveArtcraftApp, type ArtcraftAppId, type ArtcraftInstall } from './artcraft-apps.js';
import { ARTCRAFT_JOB_APP, ARTCRAFT_WRITE_JOBS, FILMCRAFT_TICKS_PER_SECOND, lastJson, planArtcraftJob, type ArtcraftJob, type ArtcraftOutput, type StepResult } from './artcraft-jobs.js';
import { runArtcraftContained, type ArtcraftContainment, type ArtcraftSpawn } from './artcraft-runner.js';

export const ARTCRAFT_ADAPTER_ID = 'media.artcraft_crafting_apps';
export const ARTCRAFT_TRUTH_BOUNDARY = 'ArtCraft apps are open-source programs installed on this computer. Solomon runs their command-line tools in a sandbox with no network, checks every file they write, and keeps the outputs local. Nothing is published or sent.';

export type ArtcraftRunStatus = 'PRODUCED' | 'ANSWERED' | 'NOT_INSTALLED' | 'REFUSED' | 'FAILED' | 'DEFERRED';

export interface VerifiedArtcraftOutput { role: string; path: string; mime: string; bytes: number; sha256: string }

export interface ArtcraftStepRecord { label: string; args: string[]; code: number; ms: number; timedOut: boolean }

export interface ArtcraftRunResult {
  adapterId: typeof ARTCRAFT_ADAPTER_ID;
  status: ArtcraftRunStatus;
  executed: boolean;
  app: ArtcraftAppId;
  kind: ArtcraftJob['kind'];
  jobId: string;
  jobDir: string | null;
  spoken: string;
  reason: string | null;
  outputs: VerifiedArtcraftOutput[];
  steps: ArtcraftStepRecord[];
  containment: ArtcraftContainment | null;
  /** A READ job's answer (the app's JSON). */
  read: unknown;
  receiptPath: string | null;
  /** True when the receipt carries a governance signature (false: receipt.json says why it is unsigned). */
  receiptSigned: boolean;
  /** The first image or video the job wrote (for the evidence board), or null. */
  previewPath: string | null;
  binarySha256: string | null;
  truthBoundary: string;
}

export interface ArtcraftRunContext {
  tenantId: string;
  userId: string;
  /** The operator's explicit go-ahead. Required for every WRITE job. */
  operatorConfirmed: boolean;
  lane?: 'live' | 'background';
  /** Ends a background step's wait for room (a paced job waits rather than failing for a full slot). */
  signal?: AbortSignal;
}

export interface ArtcraftRunDeps {
  resolve?: (app: ArtcraftAppId) => ArtcraftInstall;
  spawn?: ArtcraftSpawn;
  admit?: typeof runPacedHeavyJob;
  audit?: typeof appendAuditEvent;
  /** Where job directories go (default <generated media>/artcraft). */
  outRoot?: string;
  /** Inputs must be inside one of these (default: the data root). */
  inputRoots?: string[];
  /** Where the operator's binary pins are read (default process.env). */
  env?: NodeJS.ProcessEnv;
  /** Signs the receipt core (default: the governance key 'audit_signing/runtime'). */
  sign?: (segment: string) => { keyId: string; signature: string };
  now?: () => number;
}

/** Where the operator (or Solomon's own pipeline) drops media for ArtCraft jobs. */
export function artcraftInboxDir(): string {
  const dir = join(getDataRoot(), 'artcraft', 'inbox');
  mkdirSync(dir, { recursive: true });
  return dir;
}

// Streamed (artcraft-fs.ts): an input video or a rendered reel is never read whole into memory on the 8 GB box.
function sha256File(path: string): string {
  return sha256FileStreamed(path);
}

function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`);
}

function jobInputs(job: ArtcraftJob): string[] {
  switch (job.kind) {
    case 'pdf-from-text': return [job.textPath];
    case 'pdf-info': return [job.pdfPath];
    case 'carousel-image': return [job.imagePath];
    case 'reel-cut': return [job.clipPath, ...(job.captionsPath ? [job.captionsPath] : [])];
    case 'media-probe': return [job.mediaPath];
    case 'library-ingest': return [job.folderPath];
    case 'thumbnail-card': case 'one-pager': case 'title-card': return [];
  }
}

/** Solomon's persistent LightCraft library (written only by library-ingest jobs). */
export function artcraftLibraryDir(): string {
  const dir = join(getDataRoot(), 'artcraft', 'library');
  mkdirSync(dir, { recursive: true });
  return dir;
}

const MAGIC: Record<ArtcraftOutput['check'], (head: Buffer) => boolean> = {
  pdf: (h) => h.subarray(0, 5).toString('latin1') === '%PDF-',
  png: (h) => h.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpeg: (h) => h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff,
  mp4: (h) => h.subarray(4, 8).toString('latin1') === 'ftyp',
  svg: (h) => /<svg[\s>]/.test(h.toString('utf8')),
  'jpeg-dir': () => true,
};

/** The first video track's size from an MP4's track header boxes (tkhd), or null. */
export function mp4VideoSize(buf: Buffer): { width: number; height: number } | null {
  for (let at = buf.indexOf('tkhd'); at >= 4; at = buf.indexOf('tkhd', at + 4)) {
    const version = buf[at + 4];
    const offset = at + 4 + (version === 1 ? 88 : 76);
    if (offset + 8 > buf.length) continue;
    const width = Math.round(buf.readUInt32BE(offset) / 65536);
    const height = Math.round(buf.readUInt32BE(offset + 4) / 65536);
    if (width > 0 && height > 0) return { width, height };
  }
  return null;
}

/** The digest a receipt records for an output: the file's sha256, or for a preview folder the sha256 of its sorted
 *  "<name>\0<sha256>" listing of JPEGs. Null when there is nothing to hash. */
export function artcraftOutputDigest(path: string, check: ArtcraftOutput['check']): string | null {
  try {
    if (check !== 'jpeg-dir') return sha256FileStreamed(path);
    const names = readdirSync(path).filter((n) => /\.jpe?g$/i.test(n)).sort();
    if (!names.length) return null;
    const listing = createHash('sha256');
    for (const name of names) listing.update(`${name}\0${sha256FileStreamed(join(path, name))}\n`);
    return listing.digest('hex');
  } catch { return null; }
}

/** Verify one output from its bytes; the reason when it is not what it claims to be. */
export function verifyArtcraftOutput(output: ArtcraftOutput, path: string): { ok: true; record: VerifiedArtcraftOutput } | { ok: false; reason: string } {
  if (!existsSync(path)) return { ok: false, reason: `${output.file} was not written.` };
  if (output.check === 'jpeg-dir') {
    const names = statSync(path).isDirectory() ? readdirSync(path).filter((n) => /\.jpe?g$/i.test(n)).sort() : [];
    if (!names.length) return { ok: false, reason: `${output.file} has no JPEG previews.` };
    let total = 0;
    for (const name of names) {
      const file = join(path, name);
      if (!MAGIC.jpeg(readFileHead(file, 4))) return { ok: false, reason: `${name} is not a JPEG file.` };
      total += statSync(file).size;
    }
    return { ok: true, record: { role: output.role, path, mime: output.mime, bytes: total, sha256: artcraftOutputDigest(path, 'jpeg-dir') as string } };
  }
  const bytes = statSync(path).size;
  if (bytes === 0) return { ok: false, reason: `${output.file} is empty.` };
  // Bounded reads only: the head for the magic and a PNG's IHDR, the moov box for an MP4's size, a streamed hash.
  const head = readFileHead(path, 512);
  if (!MAGIC[output.check](head)) return { ok: false, reason: `${output.file} is not a ${output.check.toUpperCase()} file.` };
  if (output.expect && (output.check === 'png' || output.check === 'mp4')) {
    const size = output.check === 'png'
      ? (head.length >= 24 ? { width: head.readUInt32BE(16), height: head.readUInt32BE(20) } : null)
      : mp4VideoSize(readMp4Moov(path) ?? (bytes <= MP4_MOOV_MAX_BYTES ? readFileSync(path) : Buffer.alloc(0)));
    const width = size?.width ?? 0;
    const height = size?.height ?? 0;
    if (width !== output.expect.width || height !== output.expect.height) return { ok: false, reason: `${output.file} is ${width}×${height}, not ${output.expect.width}×${output.expect.height}.` };
  }
  return { ok: true, record: { role: output.role, path, mime: output.mime, bytes, sha256: sha256FileStreamed(path) } };
}

function tail(text: string, n = 300): string {
  const t = text.trim();
  return t.length > n ? `…${t.slice(-n)}` : t;
}

function spokenForRead(job: ArtcraftJob, read: unknown): string {
  const o = read && typeof read === 'object' ? read as Record<string, unknown> : {};
  if (job.kind === 'pdf-info') {
    const title = o.title ? `"${String(o.title)}"` : 'untitled';
    return `${basename(job.pdfPath)} is a ${String(o.pages ?? '?')}-page PDF, ${title}${o.author ? ` by ${String(o.author)}` : ''}${o.encrypted ? ', password-protected' : ''}.`;
  }
  if (job.kind === 'media-probe') {
    const v = (o.video && typeof o.video === 'object' ? o.video : {}) as Record<string, unknown>;
    const seconds = Number(o.duration) / FILMCRAFT_TICKS_PER_SECOND;
    return `${basename(job.mediaPath)}: ${v.width ? `${String(v.width)}×${String(v.height)} ${String(v.codec ?? '')}`.trim() : 'no video'}${Number.isFinite(seconds) ? `, ${seconds.toFixed(1)} s` : ''}${o.audio ? ', with sound' : ''}.`;
  }
  return 'Done.';
}

function spokenForProduced(job: ArtcraftJob, outputs: VerifiedArtcraftOutput[]): string {
  const names = outputs.map((o) => basename(o.path)).join(' and ');
  switch (job.kind) {
    case 'pdf-from-text': return `PrintCraft made ${names}. I checked the title and pages in the file it wrote.`;
    case 'carousel-image': return `PhotoCraft made the carousel image ${names} at 1080 by 1350.`;
    case 'reel-cut': return `FilmCraft cut a ${job.seconds}-second vertical reel, ${names}${job.captionsPath ? ', captions burned in' : ''}. I probed it at 1080 by 1920.`;
    case 'thumbnail-card': return `VectorCraft made the thumbnail card: ${names}.`;
    case 'one-pager': return `DesignCraft laid out the one-pager: ${names}. Nothing ran off the page.`;
    case 'title-card': return `EffectCraft rendered the title card ${names} at 1080 by 1920.`;
    case 'library-ingest': {
      const count = outputs[0] ? readdirSync(outputs[0].path).filter((n) => /\.jpe?g$/i.test(n)).length : 0;
      return `LightCraft copied the photos from ${basename(job.folderPath)} into the library album "${job.album}" and exported ${count} preview${count === 1 ? '' : 's'}. The originals were not touched.`;
    }
    default: return `Made ${names}.`;
  }
}

export async function runArtcraftJob(job: ArtcraftJob, ctx: ArtcraftRunContext, deps: ArtcraftRunDeps = {}): Promise<ArtcraftRunResult> {
  const appId = ARTCRAFT_JOB_APP[job.kind];
  const app = artcraftApp(appId);
  const write = ARTCRAFT_WRITE_JOBS.has(job.kind);
  const now = deps.now ?? Date.now;
  const audit = deps.audit ?? appendAuditEvent;
  const jobId = randomUUID();
  const base: ArtcraftRunResult = {
    adapterId: ARTCRAFT_ADAPTER_ID, status: 'FAILED', executed: false, app: appId, kind: job.kind, jobId, jobDir: null,
    spoken: '', reason: null, outputs: [], steps: [], containment: null, read: null, receiptPath: null, receiptSigned: false, previewPath: null, binarySha256: null, truthBoundary: ARTCRAFT_TRUTH_BOUNDARY,
  };
  const finish = (status: ArtcraftRunStatus, spoken: string, reason: string | null, extra: Partial<ArtcraftRunResult> = {}): ArtcraftRunResult =>
    ({ ...base, ...extra, status, executed: status === 'PRODUCED' || status === 'ANSWERED', spoken, reason });

  if (write && !ctx.operatorConfirmed) {
    return finish('REFUSED', `${app.name} writes a file, so it runs only after you say go ahead. Nothing was made.`, 'OPERATOR_CONFIRMATION_REQUIRED');
  }
  const install = (deps.resolve ?? resolveArtcraftApp)(appId);
  if (!install.ok || !install.bin) {
    return finish('NOT_INSTALLED', `${install.reason} ${install.remediation}`.trim(), install.reason);
  }

  const roots = (deps.inputRoots ?? [getDataRoot()]).map((r) => { try { return realpathSync(r); } catch { return r; } });
  const inputs: Array<{ path: string; sha256: string }> = [];
  for (const input of jobInputs(job)) {
    let real: string;
    try { real = realpathSync(input); } catch { return finish('FAILED', `I can't find ${basename(input)}. Put it in the ArtCraft inbox and ask again.`, 'ARTCRAFT_INPUT_MISSING'); }
    if (!roots.some((root) => within(real, root))) return finish('REFUSED', `${basename(input)} is outside Solomon's data folder, so ${app.name} may not read it. Put it in the ArtCraft inbox.`, 'ARTCRAFT_INPUT_OUTSIDE_GOVERNED_ROOT');
    const folderJob = job.kind === 'library-ingest';
    if (folderJob ? !statSync(real).isDirectory() : !statSync(real).isFile()) return finish('FAILED', `${basename(input)} is not a ${folderJob ? 'folder' : 'file'}.`, 'ARTCRAFT_INPUT_WRONG_KIND');
    inputs.push({ path: real, sha256: folderJob ? createHash('sha256').update(readdirSync(real).sort().join('\n')).digest('hex') : sha256File(real) });
  }

  // The bytes about to run. With an operator pin, they must be exactly the pinned build.
  const binarySha256 = sha256File(install.bin);
  base.binarySha256 = binarySha256;
  const entity = { tenantId: ctx.tenantId, userId: ctx.userId || 'artcraft-engine', entityType: 'artcraft_job', entityId: jobId };
  const pin = artcraftPin(appId, deps.env ?? process.env);
  if (pin !== null && pin !== binarySha256) {
    const why = pin === '' ? `${artcraftPinEnvKey(appId)} is not a sha256` : `${app.name}'s binary hashes to ${binarySha256.slice(0, 12)}…, not the pinned ${pin.slice(0, 12)}…`;
    try { audit({ ...entity, mutationType: 'ARTCRAFT_BINARY_PIN_MISMATCH', operation: `artcraft.${job.kind}`, payload: { app: appId, kind: job.kind, binarySha256, pin: pin || null } }); } catch { /* refused either way */ }
    return finish('REFUSED', `${why}, so it was not run. Rebuild it from the pinned commit or update the pin.`, 'ARTCRAFT_BINARY_PIN_MISMATCH');
  }

  const stamp = now().toString(36);
  const jobDir = join(deps.outRoot ?? join(getGeneratedMediaDir(), 'artcraft'), appId, `${job.kind}-${stamp}-${jobId.slice(0, 8)}`);
  mkdirSync(jobDir, { recursive: true });
  const realJobDir = realpathSync(jobDir);
  const plan = planArtcraftJob(job, realJobDir, (p) => readFileSync(p, 'utf8'));
  base.jobDir = realJobDir;

  try {
    audit({
      ...entity, mutationType: write ? 'ARTCRAFT_JOB_STARTED' : 'ARTCRAFT_READ', operation: `artcraft.${job.kind}`,
      payload: { app: appId, kind: job.kind, verifiedCommit: app.verifiedCommit, binarySha256, binaryPinned: pin !== null, inputDigests: inputs.map((i) => i.sha256), operatorConfirmed: ctx.operatorConfirmed, describe: plan.describe },
    });
  } catch (error) {
    return finish('REFUSED', `The audit record could not be written, so ${app.name} was not run.`, `ARTCRAFT_AUDIT_UNAVAILABLE: ${error instanceof Error ? error.message : String(error)}`);
  }

  for (const file of plan.files) writeFileSync(join(realJobDir, file.name), file.content);
  for (const dir of plan.writable ?? []) mkdirSync(dir, { recursive: true });
  const spawn = deps.spawn ?? runArtcraftContained;
  // Background steps are paced (pressure slows them, a full slot makes them wait); a live step is admitted as is.
  const admit: typeof runPacedHeavyJob = deps.admit ?? ((req, job, opts) => runPacedHeavyJob(req, job, opts));
  const results: StepResult[] = [];
  const failed = (spoken: string, reason: string, status: ArtcraftRunStatus = 'FAILED'): ArtcraftRunResult => {
    try { audit({ ...entity, mutationType: 'ARTCRAFT_JOB_FAILED', operation: `artcraft.${job.kind}`, payload: { app: appId, kind: job.kind, status, reason: reason.slice(0, 300) } }); } catch { /* the failure itself is still reported */ }
    return finish(status, spoken, reason);
  };

  for (let guard = 0; guard < 12; guard += 1) {
    const next = plan.next(results, realJobDir);
    if (next === null) break;
    if ('error' in next) return failed(`${app.name} stopped: ${next.error} Nothing was finished.`, next.error);
    for (const file of next.writeFiles ?? []) writeFileSync(join(realJobDir, file.name), file.content);
    const invoke = (signal: AbortSignal | null) => spawn({ bin: install.bin as string, args: next.args, jobDir: realJobDir, readOnly: inputs.map((i) => i.path), writable: plan.writable ?? [], timeoutMs: next.timeoutMs, signal });
    let result;
    if (next.heavy) {
      const admitted = await admit({
        kind: 'render', estimatedMb: plan.heavyEstimateMb ?? 1200, owner: `artcraft-${appId}`, lane: ctx.lane ?? 'background',
        maxHoldMs: next.timeoutMs + 60_000, preemptible: true, ...(ctx.signal ? { signal: ctx.signal } : {}),
      }, (admission) => invoke(admission?.preemptSignal ?? null));
      if (!admitted.ok) {
        return failed(admitted.refusal.retryable
          ? `${app.name} is waiting: ${describeHeavyRefusal(admitted.refusal)} Ask again in a minute.`
          : `${app.name} cannot run on this Mac: ${describeHeavyRefusal(admitted.refusal)}`, 'ARTCRAFT_HEAVY_SLOT_REFUSED', 'DEFERRED');
      }
      result = admitted.value;
    } else {
      result = await invoke(null);
    }
    base.containment = result.containment;
    base.steps.push({ label: next.label, args: next.args, code: result.code, ms: result.ms, timedOut: result.timedOut });
    if (result.aborted) return failed(`${app.name} gave way to a live request. Ask again and it will pick up from the start.`, 'ARTCRAFT_PREEMPTED', 'DEFERRED');
    if (result.code !== 0 || result.timedOut) {
      const why = result.timedOut ? `the ${next.label} step ran past ${Math.round(next.timeoutMs / 1000)} s and was stopped` : `the ${next.label} step exited ${result.code}: ${tail(result.stderr || result.stdout)}`;
      return failed(`${app.name} did not finish: ${why}. Nothing was finished.`, why);
    }
    results.push({ code: result.code, stdout: result.stdout, stderr: result.stderr });
  }

  if (!write) {
    const read = lastJson(results[results.length - 1]?.stdout ?? '');
    if (read === null) return failed(`${app.name} answered with nothing I could read.`, 'ARTCRAFT_READ_UNPARSEABLE');
    return finish('ANSWERED', spokenForRead(job, read), null, { read });
  }

  const outputs: VerifiedArtcraftOutput[] = [];
  for (const output of plan.outputs) {
    const checked = verifyArtcraftOutput(output, join(realJobDir, output.file));
    if (!checked.ok) return failed(`${app.name} finished, but ${checked.reason} Nothing is reported as made.`, checked.reason);
    outputs.push(checked.record);
  }
  const mismatch = plan.verify?.(results) ?? null;
  if (mismatch) return failed(`${app.name} finished, but ${mismatch} Nothing is reported as made.`, mismatch);

  const receiptPath = join(realJobDir, 'receipt.json');
  const checks = new Map(plan.outputs.map((o) => [o.file, o.check]));
  // Everything except the two signature fields is the signed core (canonical JSON).
  const core = {
    schema: ARTCRAFT_RECEIPT_SCHEMA, adapterId: ARTCRAFT_ADAPTER_ID, jobId, app: appId, kind: job.kind, describe: plan.describe,
    repo: app.repo, verifiedCommit: app.verifiedCommit, license: app.licenseSpdx, binary: install.bin, binarySha256, binaryPinned: pin !== null,
    inputs, steps: base.steps, containment: base.containment,
    outputs: outputs.map(({ role, path, mime, bytes, sha256 }) => ({ role, file: basename(path), mime, bytes, sha256, check: checks.get(basename(path)) ?? 'pdf' })),
    operatorConfirmed: ctx.operatorConfirmed, network: base.containment?.networkKernelBlocked ? 'kernel-blocked' : 'not kernel-blocked', createdAt: new Date(now()).toISOString(),
  };
  let signature: { keyId: string; signature: string } | null = null;
  let signatureError: string | null = null;
  try { signature = (deps.sign ?? ((segment: string) => signGovernedPayload(ARTCRAFT_RECEIPT_KEY_PATH, segment)))(canonicalJson(core)); }
  catch (error) { signatureError = (error instanceof Error ? error.message : String(error)).slice(0, 200); }
  writeFileSync(receiptPath, `${JSON.stringify({ ...core, signature, signatureError }, null, 2)}\n`);
  try {
    audit({ ...entity, mutationType: 'ARTCRAFT_JOB_PRODUCED', operation: `artcraft.${job.kind}`, payload: { app: appId, kind: job.kind, outputDigests: outputs.map((o) => o.sha256), receiptSha256: sha256File(receiptPath), receiptSigned: Boolean(signature), networkKernelBlocked: base.containment?.networkKernelBlocked ?? false } });
  } catch { /* the STARTED row is on the chain; the receipt file carries the digests */ }
  const visual = outputs.find((o) => /^(?:image|video)\//.test(o.mime));
  const previewPath = !visual ? null : statSync(visual.path).isDirectory()
    ? (readdirSync(visual.path).filter((n) => /\.jpe?g$/i.test(n)).sort().map((n) => join(visual.path, n))[0] ?? null)
    : visual.path;
  return finish('PRODUCED', spokenForProduced(job, outputs), null, { outputs, receiptPath, receiptSigned: Boolean(signature), previewPath });
}

export const ARTCRAFT_RECEIPT_SCHEMA = 'solomon.artcraft.receipt/1';
const ARTCRAFT_RECEIPT_KEY_PATH = 'audit_signing/runtime' as const;

/**
 * Re-check a job's receipt: the governance signature over its core, then every output's digest against the bytes on
 * disk now. Says why not; never throws for a bad receipt.
 */
export function verifyArtcraftReceipt(
  receiptPath: string,
  verify: (segment: string, signature: string, keyId: string) => boolean = (segment, sig, keyId) => verifyGovernedPayload(ARTCRAFT_RECEIPT_KEY_PATH, segment, sig, keyId),
): { ok: boolean; detail: string } {
  let receipt: Record<string, unknown>;
  try { receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as Record<string, unknown>; }
  catch (error) { return { ok: false, detail: `the receipt is unreadable: ${error instanceof Error ? error.message : String(error)}` }; }
  const { signature, signatureError, ...core } = receipt;
  const sig = signature as { keyId?: unknown; signature?: unknown } | null;
  if (!sig || typeof sig.keyId !== 'string' || typeof sig.signature !== 'string') return { ok: false, detail: `the receipt is unsigned (${String(signatureError ?? 'no signature')})` };
  let valid = false;
  try { valid = verify(canonicalJson(core), sig.signature, sig.keyId); } catch { valid = false; }
  if (!valid) return { ok: false, detail: 'the signature does not match the receipt' };
  const outputs = Array.isArray(core.outputs) ? core.outputs as Array<{ file?: string; sha256?: string; check?: ArtcraftOutput['check'] }> : [];
  for (const o of outputs) {
    const digest = artcraftOutputDigest(join(dirname(receiptPath), String(o.file ?? '')), o.check ?? 'pdf');
    if (!digest) return { ok: false, detail: `${String(o.file)} is missing` };
    if (digest !== o.sha256) return { ok: false, detail: `${String(o.file)} changed since the receipt was signed` };
  }
  return { ok: true, detail: `signature valid (${sig.keyId}); ${outputs.length === 1 ? '1 output matches' : `${outputs.length} outputs match`} the bytes on disk` };
}
