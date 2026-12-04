// ArtCraft turn — what Solomon says and does when the operator names an ArtCraft app.
//
//   status ("ArtCraft status", "FilmCraft status")         → an answer from the install doctor
//   a READ job (what's in this PDF, probe this clip)        → run now, contained, audited, answered
//   a WRITE job (cut, make, lay out, ingest)                → read back exactly what will be made; it runs only on
//                                                             the operator's "go ahead", and the go-ahead acts on the
//                                                             BINDING (the job + its input digests), never on a
//                                                             fresh look at the inbox
//
// Pure planning apart from the inbox listing, the doctor and the read jobs. route-dispatch maps this onto a
// RoutePlan and shows the result on the evidence board.

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { artcraftApp, artcraftDoctor, resolveArtcraftApp, type ArtcraftAppId, type ArtcraftInstall } from './artcraft-apps.js';
import { artcraftInboxDir, artcraftLibraryDir, runArtcraftJob, type ArtcraftRunDeps, type ArtcraftRunResult } from './artcraft-engine.js';
import { updateHashFromFile } from './artcraft-fs.js';
import { parseArtcraftRequest, type ArtcraftIntentDeps, type InboxEntry } from './artcraft-intent.js';
import { ARTCRAFT_JOB_APP, ARTCRAFT_WRITE_JOBS, planArtcraftJob, type ArtcraftJob } from './artcraft-jobs.js';

export type ArtcraftTurn =
  | { kind: 'answer'; spoken: string; failed?: string; evidence?: { label: string; value: string; detail?: string } }
  | { kind: 'confirm'; app: ArtcraftAppId; spoken: string; binding: string; run: () => Promise<ArtcraftRunResult> }
  /** A go-ahead whose binding still matches: run it now. */
  | { kind: 'run'; app: ArtcraftAppId; spoken: string; binding: string; run: () => Promise<ArtcraftRunResult> };

export interface ArtcraftTurnDeps {
  intent?: Partial<ArtcraftIntentDeps>;
  resolve?: (app: ArtcraftAppId) => ArtcraftInstall;
  run?: ArtcraftRunDeps;
}

const BINDING_PREFIX = 'artcraft:v1:';

function liveInbox(): InboxEntry[] {
  const dir = artcraftInboxDir();
  return readdirSync(dir).filter((name) => !name.startsWith('.')).map((name) => {
    const path = join(dir, name);
    const st = statSync(path);
    return { path, mtimeMs: st.mtimeMs, isDir: st.isDirectory() };
  });
}

function intentDeps(over: Partial<ArtcraftIntentDeps> = {}): ArtcraftIntentDeps {
  return {
    inbox: over.inbox ?? artcraftInboxDir(),
    listInbox: over.listInbox ?? liveInbox,
    readText: over.readText ?? ((p) => readFileSync(p, 'utf8')),
    libraryDir: over.libraryDir ?? artcraftLibraryDir(),
  };
}

function inputsOf(job: ArtcraftJob): string[] {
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

/** What the operator heard: the job and a digest of every input as it was when read back. */
export function artcraftBinding(job: ArtcraftJob): string {
  const digest = createHash('sha256');
  digest.update(JSON.stringify(job));
  for (const input of inputsOf(job)) {
    try {
      const st = statSync(input);
      // A file input is streamed into the digest (same value, bounded memory: it may be a GB-class video).
      if (st.isDirectory()) digest.update(readdirSync(input).sort().join('\n'));
      else updateHashFromFile(digest, input);
    } catch { digest.update('missing'); }
  }
  return `${BINDING_PREFIX}${Buffer.from(JSON.stringify(job)).toString('base64url')}:${digest.digest('hex')}`;
}

export function parseArtcraftBinding(binding: string): { job: ArtcraftJob; digest: string } | null {
  if (!binding.startsWith(BINDING_PREFIX)) return null;
  const [encoded, digest] = binding.slice(BINDING_PREFIX.length).split(':');
  try {
    const job = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as ArtcraftJob;
    return job && typeof job === 'object' && typeof job.kind === 'string' && job.kind in ARTCRAFT_JOB_APP && digest ? { job, digest } : null;
  } catch { return null; }
}

function doctorAnswer(): ArtcraftTurn {
  const rows = artcraftDoctor();
  const ready = rows.filter((r) => r.ok);
  const missing = rows.filter((r) => r.state === 'NOT_INSTALLED');
  const mismatched = rows.filter((r) => r.state === 'PIN_MISMATCH');
  const verdict = (v: string) => v === 'USABLE_NOW' ? 'usable now' : v === 'USABLE_WITH_WORKAROUNDS' ? 'usable with workarounds' : 'watch list';
  const refused = mismatched.length ? ` Found but refused, because the binary does not match its pin: ${mismatched.map((r) => r.name).join(', ')}.` : '';
  const spoken = ready.length
    ? `${ready.length} of 7 ArtCraft apps are installed: ${ready.map((r) => `${r.name} (${verdict(r.verdict)}${r.pinned ? ', pinned' : ''})`).join(', ')}.${refused}${missing.length ? ` Not installed: ${missing.map((r) => r.name).join(', ')}.` : ''}`
    : mismatched.length
      ? `No ArtCraft app can run right now.${refused}`
      : 'No ArtCraft app is installed on this computer yet. Each one is built from its open-source repo with cargo; the evaluation in docs/ARTCRAFT_EVALUATION_2026-10-06.md has the steps.';
  return { kind: 'answer', spoken, evidence: { label: 'ArtCraft', value: `${ready.length}/7 installed`, detail: rows.map((r) => `${r.name}: ${r.state}`).join(' · ') } };
}

function caution(app: ArtcraftAppId): string {
  const a = artcraftApp(app);
  if (a.verdict === 'WATCH_LIST') return ` ${a.name} is on the watch list: fine for a trial, not for client work yet.`;
  return a.caution ? ` ${a.caution}` : '';
}

export async function planArtcraftTurn(
  transcript: string,
  ctx: { tenantId: string; userId: string; confirmedBinding?: string },
  deps: ArtcraftTurnDeps = {},
): Promise<ArtcraftTurn | null> {
  const resolve = deps.resolve ?? resolveArtcraftApp;
  const run = (job: ArtcraftJob, operatorConfirmed: boolean) => runArtcraftJob(job, { tenantId: ctx.tenantId, userId: ctx.userId, operatorConfirmed, lane: 'background' }, { resolve, ...deps.run });

  // The go-ahead: act on exactly what was read back, and only if every input is still what it was.
  if (ctx.confirmedBinding !== undefined && ctx.confirmedBinding.startsWith(BINDING_PREFIX)) {
    const bound = parseArtcraftBinding(ctx.confirmedBinding);
    if (!bound) return { kind: 'answer', spoken: 'I lost track of the ArtCraft job I read back. Nothing was made. Ask again.', failed: 'ARTCRAFT_BINDING_UNREADABLE' };
    if (artcraftBinding(bound.job) !== ctx.confirmedBinding) {
      return { kind: 'answer', spoken: 'A file changed since I read the job back, so nothing was made. Ask again and I will read back the new version.', failed: 'ARTCRAFT_BINDING_STALE' };
    }
    const app = ARTCRAFT_JOB_APP[bound.job.kind];
    return { kind: 'run', app, spoken: `Running ${artcraftApp(app).name}.`, binding: ctx.confirmedBinding, run: () => run(bound.job, true) };
  }

  const intent = parseArtcraftRequest(transcript, intentDeps(deps.intent));
  if (!intent) return null;
  if (intent.kind === 'status') return doctorAnswer();
  if (intent.kind === 'needs') return { kind: 'answer', spoken: intent.spoken, failed: 'ARTCRAFT_INPUT_NEEDED' };

  const app = artcraftApp(intent.app);
  const install = resolve(intent.app);
  if (!install.ok) {
    return { kind: 'answer', spoken: `${install.reason} ${install.remediation}`.trim(), failed: 'ARTCRAFT_NOT_INSTALLED', evidence: { label: app.name, value: install.state, detail: install.reason } };
  }

  if (!ARTCRAFT_WRITE_JOBS.has(intent.job.kind)) {
    const result = await run(intent.job, false);
    return { kind: 'answer', spoken: result.spoken, ...(result.executed ? {} : { failed: result.reason ?? result.status }), evidence: { label: app.name, value: result.status, detail: result.containment?.detail } };
  }

  let describe: string;
  try {
    describe = planArtcraftJob(intent.job, '<job folder>', (p) => readFileSync(p, 'utf8')).describe;
  } catch (error) {
    return { kind: 'answer', spoken: `I could not read the input for ${app.name}: ${error instanceof Error ? error.message : String(error)}. Nothing was made.`, failed: 'ARTCRAFT_INPUT_UNREADABLE' };
  }
  const binding = artcraftBinding(intent.job);
  return {
    kind: 'confirm', app: intent.app, binding,
    spoken: `I will ${describe}. It runs on this computer in a sandbox with no network.${caution(intent.app)} Say go ahead to make it.`,
    run: () => run(intent.job, true),
  };
}
