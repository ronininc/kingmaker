#!/usr/bin/env tsx
/**
 * ARTCRAFT ADAPTER — Solomon driving the open-source ArtCraft creative apps under governance.
 *
 * Hermetic (always run; the CLI is a recorded stand-in, so nothing here needs a binary):
 *   ACA-01  the registry: seven apps, each MIT OR Apache-2.0 (permissive to Solomon's own licence gate), a pinned
 *           40-hex commit, the Ronin engine it serves, a verdict, and every network path written down
 *   ACA-02  the resolver: SOLOMON_<APP>_CLI → SOLOMON_ARTCRAFT_BIN_DIR → <data root>/artcraft/bin → PATH; a relative
 *           or missing override is NOT_INSTALLED with the install steps, never a guess; with SOLOMON_<APP>_CLI_SHA256
 *           set, a binary that does not hash to it (or a pin that is not a sha256) is PIN_MISMATCH
 *   ACA-03  intent is opt-in by name: an action addressed to a named app (or "ArtCraft status", "FilmCraft status")
 *           is ArtCraft's; a question about an app, a tool search, or the same action with no app named is not
 *   ACA-04  the router sends named-app requests to the create lane and leaves "find tools like FilmCraft" to research;
 *           the turn's plain-status lane ("status", "how are you") leaves an ArtCraft status ask to the create lane
 *   ACA-05  parsing: the reel defaults (15 s from 0, the Clipper transcript beside the clip as captions), a missing
 *           caption file is a stated need, quoted headlines, two-line thumbnails, one-pager headline/body, the newest
 *           inbox folder for LightCraft, EffectCraft title cards
 *   ACA-06  pure job helpers: the 4:5 centre crop, WinAnsi folding for PrintCraft, whisper JSON → SRT, the MP4 size read
 *   ACA-07  governance: a WRITE without the go-ahead never spawns; an input outside the data root is refused; a missing
 *           app is NOT_INSTALLED; no audit means no run; a failed step or a wrong output is FAILED and audited, never
 *           PRODUCED; the heavy encode goes through the heavy-slot door and a refusal is DEFERRED
 *   ACA-08  a produced job writes STARTED and PRODUCED audit rows and a receipt with every output's sha256, signed with
 *           the governance key; verifyArtcraftReceipt passes it, and fails a changed output, an edited receipt and an
 *           unsigned one. A binary that no longer matches its pin is refused at run time and never spawned
 *   ACA-09  the go-ahead acts on the binding it read back; a changed input makes the binding stale and nothing runs;
 *           "ArtCraft status" reports a binary that fails its pin as refused
 *   ACA-10  the contained command: bubblewrap / sandbox-exec with the network unshared, the job folder the only
 *           writable path, the data root hidden
 *   ACA-11  8 GB box: hashes and checks read files in bounded pieces (a GB-class video or render is never read whole):
 *           streamed digests equal whole-file ones across 1 MiB chunk edges, the read-back binding is unchanged, and an
 *           MP4's size comes from its moov box even after a large mdat
 *
 * Live (only with SOLOMON_ARTCRAFT_BIN_DIR pointing at built CLIs, and a usable OS sandbox; otherwise SKIPPED):
 *   ACA-L1  the jail really has no network: a contained curl cannot reach the internet
 *   ACA-L2  each app's pipeline job runs for real inside the jail and its outputs verify
 *           (FilmCraft's ~50 s encode only with SOLOMON_ARTCRAFT_LIVE_HEAVY=1)
 *   ACA-L3  END TO END THROUGH SOLOMON: "PrintCraft, make a PDF of <proposal>" on the create lane → read back with a
 *           binding → "go ahead" re-plan → PrintCraft runs → a verified PDF, audit rows on the hash chain
 *
 * Run: npm run test:artcraft-adapter
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

const harness = createResultsHarness('ARTCRAFT ADAPTER — OPEN-SOURCE CREATIVE APPS UNDER GOVERNANCE');
const check = harness.check;
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const WHISPER = { transcription: [
  { offsets: { from: 8820, to: 9800 }, text: ' Why do most restaurants' },
  { offsets: { from: 9800, to: 11220 }, text: ' fail in their first year?' },
  { offsets: { from: 11220, to: 12490 }, text: ' It is not the food. It is' },
  { offsets: { from: 12490, to: 13280 }, text: ' the money.' },
] };

async function main(): Promise<void> {
  harness.start();
  const runtimeRoot = initMetaGovernanceTestRuntime('solomon-artcraft-adapter-');
  process.env.NODE_ENV = 'test';
  await bootstrapMetaGovernanceStorage();
  const dataRoot = process.env.SOLOMON_DATA_DIR as string;
  const liveBinDir = process.env.SOLOMON_ARTCRAFT_BIN_DIR;
  delete process.env.SOLOMON_ARTCRAFT_BIN_DIR;
  for (const app of ['PHOTOCRAFT', 'VECTORCRAFT', 'FILMCRAFT', 'LIGHTCRAFT', 'EFFECTCRAFT', 'PRINTCRAFT', 'DESIGNCRAFT']) delete process.env[`SOLOMON_${app}_CLI`];

  const apps = await import('../../server/src/runtime/artcraft/artcraft-apps.js');
  const intent = await import('../../server/src/runtime/artcraft/artcraft-intent.js');
  const jobs = await import('../../server/src/runtime/artcraft/artcraft-jobs.js');
  const engine = await import('../../server/src/runtime/artcraft/artcraft-engine.js');
  const turn = await import('../../server/src/runtime/artcraft/artcraft-turn.js');
  const runner = await import('../../server/src/runtime/artcraft/artcraft-runner.js');
  const { licenseMayAutoStage } = await import('../../server/src/runtime/capability-scout.js');
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { shouldUseSystemStatusSummary } = await import('../../server/src/runtime/governed-conversation-service.js');
  const { getDb } = await import('../../server/src/storage/db.js');

  // ── ACA-01 registry ────────────────────────────────────────────────────────────────────────────────
  {
    const list = apps.ARTCRAFT_APPS;
    check('ACA-01a seven apps, one per ArtCraft repo', list.length === 7 && new Set(list.map((a) => a.id)).size === 7 && list.every((a) => a.repo === `https://github.com/storytold/${a.id}`), list.map((a) => a.id).join(','));
    check('ACA-01b every app is MIT OR Apache-2.0 and permissive to the capability scout', list.every((a) => a.licenseSpdx === 'MIT OR Apache-2.0' && licenseMayAutoStage(a.licenseSpdx)), list.map((a) => a.licenseSpdx).join(','));
    check('ACA-01c every app is pinned to the commit the evaluation built', list.every((a) => /^[0-9a-f]{40}$/.test(a.verifiedCommit) && /^\d+\.\d+\.\d+$/.test(a.verifiedVersion)), list.map((a) => a.verifiedCommit.slice(0, 7)).join(','));
    check('ACA-01d every app names the Ronin engine it serves, its task, its verdict and its network paths', list.every((a) => a.serves && a.pipelineTask && ['USABLE_NOW', 'USABLE_WITH_WORKAROUNDS', 'WATCH_LIST'].includes(a.verdict) && a.verdictWhy && a.networkPaths), list.map((a) => `${a.id}:${a.verdict}`).join(' '));
    check('ACA-01e a verdict short of USABLE_NOW carries a spoken caution', list.every((a) => a.verdict === 'USABLE_NOW' || Boolean(a.caution)), list.filter((a) => a.verdict !== 'USABLE_NOW').map((a) => a.id).join(','));
  }

  // ── ACA-02 resolver ────────────────────────────────────────────────────────────────────────────────
  {
    const files = new Set(['/opt/ac/printcraft-cli', '/srv/solomon/artcraft/bin/photocraft-cli', '/usr/local/bin/filmcraft-cli', '/explicit/designcraft-cli']);
    const shaOf = (p: string) => (p.endsWith('printcraft-cli') ? 'a'.repeat(64) : 'b'.repeat(64));
    const host = (env: NodeJS.ProcessEnv) => ({ env, isFile: (p: string) => files.has(p), solomonBinDir: () => '/srv/solomon/artcraft/bin', sha256: shaOf });
    const env = { PATH: '/usr/bin:/usr/local/bin', SOLOMON_ARTCRAFT_BIN_DIR: '/opt/ac', SOLOMON_DESIGNCRAFT_CLI: '/explicit/designcraft-cli', SOLOMON_VECTORCRAFT_CLI: 'relative/vectorcraft-cli' };
    const r = (id: Parameters<typeof apps.resolveArtcraftApp>[0]) => apps.resolveArtcraftApp(id, host(env));
    check('ACA-02a an explicit SOLOMON_<APP>_CLI wins', r('designcraft').ok && r('designcraft').source === 'env', JSON.stringify(r('designcraft')));
    check('ACA-02b SOLOMON_ARTCRAFT_BIN_DIR, then Solomon\'s own bin folder, then PATH', r('printcraft').source === 'env-dir' && r('photocraft').source === 'solomon-dir' && r('filmcraft').source === 'path', `${r('printcraft').source} ${r('photocraft').source} ${r('filmcraft').source}`);
    const rel = r('vectorcraft');
    check('ACA-02c a relative override is NOT_INSTALLED with the reason, never resolved', !rel.ok && rel.state === 'NOT_INSTALLED' && /not an existing absolute file/.test(rel.reason), rel.reason);
    const none = r('lightcraft');
    check('ACA-02d a missing app says how to build and place it', !none.ok && /cargo build --release -p lightcraft-cli/.test(none.remediation) && /artcraft\/bin/.test(none.remediation), none.remediation);
    const pinnedOk = apps.resolveArtcraftApp('printcraft', host({ ...env, SOLOMON_PRINTCRAFT_CLI_SHA256: 'A'.repeat(64) }));
    const pinnedBad = apps.resolveArtcraftApp('printcraft', host({ ...env, SOLOMON_PRINTCRAFT_CLI_SHA256: 'c'.repeat(64) }));
    const pinnedJunk = apps.resolveArtcraftApp('printcraft', host({ ...env, SOLOMON_PRINTCRAFT_CLI_SHA256: 'latest' }));
    check('ACA-02e a matching sha256 pin (any case) resolves as pinned', pinnedOk.ok && pinnedOk.pinned && pinnedOk.sha256 === 'a'.repeat(64), pinnedOk.reason);
    check('ACA-02f a binary that does not hash to its pin, or a pin that is not a sha256, is PIN_MISMATCH', !pinnedBad.ok && pinnedBad.state === 'PIN_MISMATCH' && /will not be run/.test(pinnedBad.reason) && !pinnedJunk.ok && pinnedJunk.state === 'PIN_MISMATCH' && /not a sha256/.test(pinnedJunk.reason), `${pinnedBad.reason} | ${pinnedJunk.reason}`);
    check('ACA-02g without a pin the binary is never hashed', r('printcraft').pinned === false && r('printcraft').sha256 === null, JSON.stringify(r('printcraft')));
  }

  // ── ACA-03 / ACA-04 intent and router ─────────────────────────────────────────────────────────────
  {
    const yes = [
      'FilmCraft, cut this clip to 15 seconds with captions',
      'PrintCraft, make a PDF of proposal.txt',
      'use PhotoCraft to make this a carousel image that says "Run your shop on autopilot"',
      'VectorCraft make a thumbnail that says "Why most restaurants fail"',
      'DesignCraft, lay out a one-pager from flyer.txt',
      'LightCraft, ingest the photo folder',
      'EffectCraft render a title card that says "Why most restaurants fail"',
      'ArtCraft status',
      'FilmCraft status',
      "what's the status of PrintCraft",
      'is FilmCraft installed?',
      'can you have FilmCraft cut this clip to 15 seconds',
      "PrintCraft, what's in proposal.pdf",
    ];
    const no = [
      'what is FilmCraft?',
      'is PrintCraft any good',
      'find me open source tools like FilmCraft',
      'cut this clip to 15 seconds with captions',
      'make me a thumbnail for the blog',
      'make a pdf of the proposal',
      'DesignCraft status report',
    ];
    const missYes = yes.filter((t) => !intent.isArtcraftRequest(t));
    const missNo = no.filter((t) => intent.isArtcraftRequest(t));
    check('ACA-03a an action addressed to a named app (or the status ask) is ArtCraft\'s', missYes.length === 0, missYes.join(' | ') || `${yes.length} matched`);
    check('ACA-03b questions, tool searches and un-named requests are not', missNo.length === 0, missNo.join(' | ') || `${no.length} left alone`);
    const statusAsks = ['ArtCraft status', 'FilmCraft status', "what's the status of PrintCraft"];
    const routes = [...yes.slice(0, 7), "PrintCraft, what's in proposal.pdf", ...statusAsks].map((t) => inferWorkflowRoute(t, 'UNKNOWN'));
    check('ACA-04a named-app requests, a named-file read and the status asks route to the create lane', routes.every((r) => r === 'create'), routes.join(','));
    // The turn answers "status" with the connector/engine summary before any lane runs: an ArtCraft status ask must
    // pass through to the create lane, and the plain status questions must still get the summary.
    const summaryTaken = statusAsks.filter((t) => shouldUseSystemStatusSummary(t));
    const summaryKept = ['status', 'system status', 'how are you'].filter((t) => shouldUseSystemStatusSummary(t));
    check('ACA-04d the plain-status lane leaves an ArtCraft status ask to ArtCraft and still answers "status"', summaryTaken.length === 0 && summaryKept.length === 3, `taken: ${summaryTaken.join(' | ') || 'none'}; kept ${summaryKept.length}/3`);
    const discovery = inferWorkflowRoute('find me open source tools like FilmCraft for editing video', 'UNKNOWN');
    check('ACA-04b "find tools like FilmCraft" stays tool discovery (research)', discovery === 'research', discovery);
    const plain = inferWorkflowRoute('cut this clip to 15 seconds with captions', 'UNKNOWN');
    check('ACA-04c the same reel ask with no app named is not sent to ArtCraft', !intent.isArtcraftRequest('cut this clip to 15 seconds with captions'), plain);
  }

  // ── ACA-05 parsing ──────────────────────────────────────────────────────────────────────────────────
  {
    const inbox = '/inbox';
    const entries = [
      { path: '/inbox/ep12.mp4', mtimeMs: 5 }, { path: '/inbox/ep12.transcript.json', mtimeMs: 5 }, { path: '/inbox/old.mov', mtimeMs: 1 },
      { path: '/inbox/brand.jpg', mtimeMs: 3 }, { path: '/inbox/proposal.txt', mtimeMs: 4 }, { path: '/inbox/flyer.txt', mtimeMs: 2 },
      { path: '/inbox/oct-shoot', mtimeMs: 9, isDir: true }, { path: '/inbox/sept-shoot', mtimeMs: 1, isDir: true },
    ];
    const texts: Record<string, string> = { '/inbox/proposal.txt': '# Ronin proposal\n\nBody', '/inbox/flyer.txt': 'Keep the money you make\n\nMost restaurants fail on cash flow.' };
    const deps = { inbox, listInbox: () => entries, readText: (p: string) => texts[p] ?? '', libraryDir: '/lib' };
    const reel = intent.parseArtcraftRequest('FilmCraft, cut this clip to 15 seconds with captions', deps);
    check('ACA-05a the reel: newest clip, 15 s from 0, the Clipper transcript beside it as captions', reel?.kind === 'job' && reel.job.kind === 'reel-cut' && reel.job.clipPath === '/inbox/ep12.mp4' && reel.job.seconds === 15 && reel.job.startSeconds === 0 && reel.job.captionsPath === '/inbox/ep12.transcript.json', JSON.stringify(reel));
    const named = intent.parseArtcraftRequest('FilmCraft, cut old.mov to 20 seconds starting at 1:05', deps);
    check('ACA-05b a named clip, a length and a start time are honoured', named?.kind === 'job' && named.job.kind === 'reel-cut' && named.job.clipPath === '/inbox/old.mov' && named.job.seconds === 20 && named.job.startSeconds === 65 && named.job.captionsPath === null, JSON.stringify(named));
    const startFirst = intent.parseArtcraftRequest('FilmCraft, starting at 8.8 seconds cut ep12.mp4 to 15 seconds', deps);
    check('ACA-05b2 the start time is never read as the length', startFirst?.kind === 'job' && startFirst.job.kind === 'reel-cut' && startFirst.job.startSeconds === 8.8 && startFirst.job.seconds === 15, JSON.stringify(startFirst));
    const noCaps = intent.parseArtcraftRequest('FilmCraft, cut old.mov to 15 seconds with captions', deps);
    check('ACA-05c captions asked for but none beside the clip: a stated need, not a silent cut', noCaps?.kind === 'needs' && /old\.srt, \.vtt or Clipper transcript/.test(noCaps.spoken), JSON.stringify(noCaps));
    const carousel = intent.parseArtcraftRequest('PhotoCraft, make brand.jpg a carousel image that says "Run your shop on autopilot"', deps);
    check('ACA-05d the carousel takes the quoted headline', carousel?.kind === 'job' && carousel.job.kind === 'carousel-image' && carousel.job.headline === 'Run your shop on autopilot', JSON.stringify(carousel));
    const thumb = intent.parseArtcraftRequest('VectorCraft, make a thumbnail that says "Why most restaurants fail in year one"', deps);
    check('ACA-05e the thumbnail splits a long headline into two balanced lines', thumb?.kind === 'job' && thumb.job.kind === 'thumbnail-card' && thumb.job.line1 === 'Why most restaurants' && thumb.job.line2 === 'fail in year one', JSON.stringify(thumb));
    const pdf = intent.parseArtcraftRequest('PrintCraft, make a PDF of proposal.txt', deps);
    check('ACA-05f the PDF is titled from the file\'s first line', pdf?.kind === 'job' && pdf.job.kind === 'pdf-from-text' && pdf.job.title === 'Ronin proposal', JSON.stringify(pdf));
    const one = intent.parseArtcraftRequest('DesignCraft, lay out a one-pager from flyer.txt', deps);
    check('ACA-05g the one-pager: first line headline, the rest body', one?.kind === 'job' && one.job.kind === 'one-pager' && one.job.headline === 'Keep the money you make' && one.job.body === 'Most restaurants fail on cash flow.', JSON.stringify(one));
    const ingest = intent.parseArtcraftRequest('LightCraft, ingest the photo folder', deps);
    const ingestNamed = intent.parseArtcraftRequest('LightCraft, import sept-shoot into the library', deps);
    check('ACA-05h LightCraft takes the named folder, else the newest, into Solomon\'s library', ingest?.kind === 'job' && ingest.job.kind === 'library-ingest' && ingest.job.folderPath === '/inbox/oct-shoot' && ingest.job.libraryDir === '/lib' && ingestNamed?.kind === 'job' && ingestNamed.job.kind === 'library-ingest' && ingestNamed.job.folderPath === '/inbox/sept-shoot', `${JSON.stringify(ingest)} ${JSON.stringify(ingestNamed)}`);
    const title = intent.parseArtcraftRequest('EffectCraft, make a 4 second title card that says "Why most restaurants fail"', deps);
    check('ACA-05i the EffectCraft title card: two lines, the asked length', title?.kind === 'job' && title.job.kind === 'title-card' && title.job.seconds === 4 && title.job.line2 !== null, JSON.stringify(title));
    const empty = intent.parseArtcraftRequest('FilmCraft, cut this clip to 15 seconds', { ...deps, listInbox: () => [] });
    check('ACA-05j an empty inbox is a stated need with the inbox path', empty?.kind === 'needs' && empty.spoken.includes('/inbox'), JSON.stringify(empty));
  }

  // ── ACA-06 pure helpers ─────────────────────────────────────────────────────────────────────────────
  {
    const wide = jobs.centreCrop45(1125, 725);
    const tall = jobs.centreCrop45(1000, 2000);
    check('ACA-06a the 4:5 centre crop', wide.width === 580 && wide.height === 725 && wide.x === 272 && wide.y === 0 && tall.width === 1000 && tall.height === 1250 && tall.y === 375, `${JSON.stringify(wide)} ${JSON.stringify(tall)}`);
    const folded = jobs.winAnsiSafe('dash — quotes “x” → done ✓ 中');
    check('ACA-06b WinAnsi folding keeps what PrintCraft draws, folds arrows and checks, counts the rest', folded.text === 'dash — quotes “x” -> done [x] ?' && folded.unprintable === 1, `${folded.text} (${folded.unprintable})`);
    const srt = jobs.whisperJsonToSrt(WHISPER) ?? '';
    check('ACA-06c whisper JSON → SRT in source time, upper-case like the Clipper', srt.startsWith('1\n00:00:08,820 --> 00:00:09,800\nWHY DO MOST RESTAURANTS\n') && srt.split('-->').length === 5, srt.slice(0, 80));
    const tkhd = Buffer.alloc(200);
    tkhd.write('ftyp', 4, 'latin1');
    tkhd.write('tkhd', 40, 'latin1');
    tkhd[44] = 0;
    tkhd.writeUInt32BE(1080 * 65536, 44 + 76);
    tkhd.writeUInt32BE(1920 * 65536, 44 + 80);
    const size = engine.mp4VideoSize(tkhd);
    check('ACA-06d the MP4 size is read from the video track header', size?.width === 1080 && size?.height === 1920, JSON.stringify(size));
  }

  // ── ACA-07 / ACA-08 governance with a recorded CLI ────────────────────────────────────────────────
  const inbox = engine.artcraftInboxDir();
  writeFileSync(join(inbox, 'proposal.txt'), '# Ronin proposal\n\nWe run your books → every day.\n');
  const outRoot = join(dataRoot, 'generated-media', 'artcraft-test');
  const fakeBin = join(runtimeRoot, 'bin', 'printcraft-cli');
  mkdirSync(join(runtimeRoot, 'bin'), { recursive: true });
  writeFileSync(fakeBin, 'stand-in');
  const installed = () => ({ app: 'printcraft' as const, state: 'AVAILABLE' as const, ok: true, bin: fakeBin, source: 'env' as const, pinned: false, sha256: null, reason: 'found', remediation: '' });
  const auditRows: Array<{ mutationType: string; entityId?: string }> = [];
  const audit = ((row: { mutationType: string; entityId?: string }) => { auditRows.push(row); return {} as never; }) as never;
  const spawns: string[][] = [];
  /** PrintCraft stand-in: `run --script` writes the PDF the script names; `info` reports it. */
  const printcraftStandIn = (opts: { badPdf?: boolean; failBuild?: boolean } = {}) => async (inv: { args: string[]; jobDir: string }) => {
    spawns.push(inv.args);
    const containment = { osSandbox: null, networkKernelBlocked: true, envScrubbed: true as const, detail: 'recorded' };
    if (inv.args[0] === 'run') {
      if (opts.failBuild) return { code: 1, stdout: '', stderr: 'printcraft-cli: boom', timedOut: false, aborted: false, ms: 1, containment };
      const script = JSON.parse(readFileSync(inv.args[2], 'utf8')) as Array<{ tool: string; args: { path?: string } }>;
      const save = script.find((s) => s.tool === 'doc_save');
      writeFileSync(save?.args.path as string, opts.badPdf ? 'not a pdf' : '%PDF-1.7\n%stand-in\n');
      return { code: 0, stdout: '{"bytes":20}', stderr: '', timedOut: false, aborted: false, ms: 1, containment };
    }
    return { code: 0, stdout: JSON.stringify({ pages: 1, title: 'Ronin proposal', author: 'Solomon' }), stderr: '', timedOut: false, aborted: false, ms: 1, containment };
  };
  const pdfJob = { kind: 'pdf-from-text' as const, textPath: join(inbox, 'proposal.txt'), title: 'Ronin proposal', author: 'Solomon', header: null };
  const ctx = { tenantId: 'primary', userId: 'artcraft-test', operatorConfirmed: true };
  const base = { resolve: installed, audit, outRoot };
  {
    spawns.length = 0;
    const refused = await engine.runArtcraftJob(pdfJob, { ...ctx, operatorConfirmed: false }, { ...base, spawn: printcraftStandIn() as never });
    check('ACA-07a a WRITE without the go-ahead is REFUSED and never spawns', refused.status === 'REFUSED' && refused.reason === 'OPERATOR_CONFIRMATION_REQUIRED' && spawns.length === 0, `${refused.status} spawns=${spawns.length}`);
    const outside = join(runtimeRoot, 'outside.txt');
    writeFileSync(outside, 'x');
    const out = await engine.runArtcraftJob({ ...pdfJob, textPath: outside }, ctx, { ...base, spawn: printcraftStandIn() as never });
    check('ACA-07b an input outside the data root is refused', out.status === 'REFUSED' && out.reason === 'ARTCRAFT_INPUT_OUTSIDE_GOVERNED_ROOT' && spawns.length === 0, `${out.status} ${out.reason}`);
    const missing = await engine.runArtcraftJob(pdfJob, ctx, { ...base, resolve: () => apps.resolveArtcraftApp('printcraft', { env: {}, isFile: () => false, solomonBinDir: () => null, sha256: () => '' }), spawn: printcraftStandIn() as never });
    check('ACA-07c a missing app is NOT_INSTALLED with the install steps', missing.status === 'NOT_INSTALLED' && /cargo build/.test(missing.spoken) && spawns.length === 0, missing.spoken);
    const noAudit = await engine.runArtcraftJob(pdfJob, ctx, { ...base, audit: (() => { throw new Error('chain offline'); }) as never, spawn: printcraftStandIn() as never });
    check('ACA-07d no audit row, no run', noAudit.status === 'REFUSED' && /ARTCRAFT_AUDIT_UNAVAILABLE/.test(noAudit.reason ?? '') && spawns.length === 0, `${noAudit.status} ${noAudit.reason}`);
    auditRows.length = 0;
    const failedStep = await engine.runArtcraftJob(pdfJob, ctx, { ...base, spawn: printcraftStandIn({ failBuild: true }) as never });
    check('ACA-07e a failed step is FAILED, says why, and is audited', failedStep.status === 'FAILED' && !failedStep.executed && /boom/.test(failedStep.spoken) && auditRows.map((r) => r.mutationType).join(',') === 'ARTCRAFT_JOB_STARTED,ARTCRAFT_JOB_FAILED', `${failedStep.spoken} | ${auditRows.map((r) => r.mutationType)}`);
    auditRows.length = 0;
    const badPdf = await engine.runArtcraftJob(pdfJob, ctx, { ...base, spawn: printcraftStandIn({ badPdf: true }) as never });
    check('ACA-07f a file that is not what it claims is FAILED, never PRODUCED', badPdf.status === 'FAILED' && /not a PDF file/.test(badPdf.spoken) && badPdf.outputs.length === 0, badPdf.spoken);
    const heavyCalls: unknown[] = [];
    const refuseSlot = (async (req: unknown) => { heavyCalls.push(req); return { ok: false, refusal: { state: 'DEFERRED', reason: 'another render holds the slot', code: 'BUSY', retryable: true } }; }) as never;
    const clip = join(inbox, 'clip.mp4');
    writeFileSync(clip, 'stand-in clip');
    let heavySpawned = 0;
    const filmStandIn = (async (inv: { args: string[] }) => {
      heavySpawned += inv.args.includes('file.exportMedia') ? 1 : 0;
      const containment = { osSandbox: null, networkKernelBlocked: true, envScrubbed: true as const, detail: 'recorded' };
      const stdout = inv.args.includes('import') ? '{"errors":[],"items":[8]}' : '{"sequence":7}';
      return { code: 0, stdout, stderr: '', timedOut: false, aborted: false, ms: 1, containment };
    }) as never;
    const deferred = await engine.runArtcraftJob({ kind: 'reel-cut', clipPath: clip, startSeconds: 0, seconds: 15, captionsPath: null }, ctx, { ...base, resolve: () => ({ ...installed(), app: 'filmcraft' }) as never, spawn: filmStandIn, admit: refuseSlot });
    const req = heavyCalls[0] as { kind?: string; estimatedMb?: number; preemptible?: boolean } | undefined;
    check('ACA-07g the FilmCraft encode asks the heavy-slot door (render, measured 1.2 GB, preemptible); a refusal is DEFERRED and the encode never starts', deferred.status === 'DEFERRED' && req?.kind === 'render' && req.estimatedMb === 1200 && req.preemptible === true && heavySpawned === 0, `${deferred.status} ${JSON.stringify(req)}`);

    auditRows.length = 0;
    spawns.length = 0;
    const ok = await engine.runArtcraftJob(pdfJob, ctx, { ...base, spawn: printcraftStandIn() as never });
    const receipt = ok.receiptPath && existsSync(ok.receiptPath) ? JSON.parse(readFileSync(ok.receiptPath, 'utf8')) : null;
    check('ACA-08a a good run is PRODUCED with the verified PDF', ok.status === 'PRODUCED' && ok.executed && ok.outputs.length === 1 && ok.outputs[0].mime === 'application/pdf' && /^[0-9a-f]{64}$/.test(ok.outputs[0].sha256), ok.spoken);
    check('ACA-08b STARTED then PRODUCED are audited for the job', auditRows.map((r) => r.mutationType).join(',') === 'ARTCRAFT_JOB_STARTED,ARTCRAFT_JOB_PRODUCED' && auditRows.every((r) => r.entityId === ok.jobId), auditRows.map((r) => r.mutationType).join(','));
    check('ACA-08c the receipt pins the app commit, binary hash, steps and output digests', receipt?.verifiedCommit === apps.artcraftApp('printcraft').verifiedCommit && /^[0-9a-f]{64}$/.test(receipt?.binarySha256) && receipt?.outputs?.[0]?.sha256 === ok.outputs[0].sha256 && receipt?.steps?.length === 2, JSON.stringify(receipt?.steps?.map((s: { label: string }) => s.label)));
    const body = readFileSync(join(ok.jobDir as string, 'body.txt'), 'utf8');
    check('ACA-08d the text PrintCraft gets is WinAnsi-safe ("→" folded to "->")', body.includes('books -> every day') && !body.includes('→'), body.trim());

    const verified = engine.verifyArtcraftReceipt(ok.receiptPath as string);
    check('ACA-08e the receipt is signed with the governance key and verifies against the bytes on disk', ok.receiptSigned && receipt?.signature?.keyId && verified.ok, `${verified.detail} (key ${receipt?.signature?.keyId})`);
    const pdfPath = ok.outputs[0].path;
    const original = readFileSync(pdfPath);
    writeFileSync(pdfPath, Buffer.concat([original, Buffer.from('%tampered\n')]));
    const changed = engine.verifyArtcraftReceipt(ok.receiptPath as string);
    writeFileSync(pdfPath, original);
    check('ACA-08f an output changed after signing fails verification', !changed.ok && /changed since the receipt was signed/.test(changed.detail), changed.detail);
    const edited = JSON.parse(readFileSync(ok.receiptPath as string, 'utf8'));
    edited.binarySha256 = '0'.repeat(64);
    const editedPath = join(ok.jobDir as string, 'receipt-edited.json');
    writeFileSync(editedPath, JSON.stringify(edited));
    const forged = engine.verifyArtcraftReceipt(editedPath);
    check('ACA-08g an edited receipt fails its signature', !forged.ok && /signature does not match/.test(forged.detail), forged.detail);

    const unsigned = await engine.runArtcraftJob(pdfJob, ctx, { ...base, spawn: printcraftStandIn() as never, sign: () => { throw new Error('key hierarchy offline'); } });
    const unsignedCheck = engine.verifyArtcraftReceipt(unsigned.receiptPath as string);
    check('ACA-08h a signing failure still delivers the verified output but the receipt says it is unsigned and why', unsigned.status === 'PRODUCED' && !unsigned.receiptSigned && !unsignedCheck.ok && /unsigned \(key hierarchy offline\)/.test(unsignedCheck.detail), unsignedCheck.detail);

    auditRows.length = 0;
    spawns.length = 0;
    const fakeSha = createHash('sha256').update(readFileSync(fakeBin)).digest('hex');
    const pinWrong = await engine.runArtcraftJob(pdfJob, ctx, { ...base, env: { SOLOMON_PRINTCRAFT_CLI_SHA256: 'f'.repeat(64) }, spawn: printcraftStandIn() as never });
    check('ACA-08i a binary that changed since it was pinned is refused at run time, never spawned, and audited', pinWrong.status === 'REFUSED' && pinWrong.reason === 'ARTCRAFT_BINARY_PIN_MISMATCH' && spawns.length === 0 && auditRows.map((r) => r.mutationType).join(',') === 'ARTCRAFT_BINARY_PIN_MISMATCH', `${pinWrong.spoken} | ${auditRows.map((r) => r.mutationType)}`);
    const pinRight = await engine.runArtcraftJob(pdfJob, ctx, { ...base, env: { SOLOMON_PRINTCRAFT_CLI_SHA256: fakeSha }, spawn: printcraftStandIn() as never });
    const pinnedReceipt = JSON.parse(readFileSync(pinRight.receiptPath as string, 'utf8'));
    check('ACA-08j a binary that matches its pin runs, and the receipt says it was pinned', pinRight.status === 'PRODUCED' && pinnedReceipt.binaryPinned === true && pinnedReceipt.binarySha256 === fakeSha, `${pinRight.status} pinned=${pinnedReceipt.binaryPinned}`);
  }

  // ── ACA-09 binding ─────────────────────────────────────────────────────────────────────────────────
  {
    const tctx = { tenantId: 'primary', userId: 'artcraft-test' };
    const tdeps = { resolve: installed as never, run: { ...base, spawn: printcraftStandIn() as never } };
    const proposed = await turn.planArtcraftTurn('PrintCraft, make a PDF of proposal.txt', tctx, tdeps);
    check('ACA-09a a WRITE is read back with a binding, not run', proposed?.kind === 'confirm' && proposed.binding.startsWith('artcraft:v1:') && /Say go ahead/.test(proposed.spoken) && /no network/.test(proposed.spoken), proposed && 'spoken' in proposed ? proposed.spoken : String(proposed));
    const binding = proposed?.kind === 'confirm' ? proposed.binding : '';
    const goAhead = await turn.planArtcraftTurn('PrintCraft, make a PDF of proposal.txt', { ...tctx, confirmedBinding: binding }, tdeps);
    const ran = goAhead?.kind === 'run' ? await goAhead.run() : null;
    check('ACA-09b the go-ahead runs exactly the job read back', goAhead?.kind === 'run' && ran?.status === 'PRODUCED', `${goAhead?.kind} ${ran?.status}`);
    writeFileSync(join(inbox, 'proposal.txt'), '# Ronin proposal\n\nA different body.\n');
    const stale = await turn.planArtcraftTurn('PrintCraft, make a PDF of proposal.txt', { ...tctx, confirmedBinding: binding }, tdeps);
    check('ACA-09c an input changed after the read-back: the binding is stale and nothing runs', stale?.kind === 'answer' && stale.failed === 'ARTCRAFT_BINDING_STALE', JSON.stringify(stale));
    process.env.SOLOMON_PRINTCRAFT_CLI = fakeBin;
    process.env.SOLOMON_PRINTCRAFT_CLI_SHA256 = 'e'.repeat(64);
    const status = await turn.planArtcraftTurn('ArtCraft status', tctx);
    delete process.env.SOLOMON_PRINTCRAFT_CLI;
    delete process.env.SOLOMON_PRINTCRAFT_CLI_SHA256;
    check('ACA-09d "ArtCraft status" names a binary that fails its pin as refused, not as missing', status?.kind === 'answer' && /refused, because the binary does not match its pin: PrintCraft/.test(status.spoken) && !/Not installed:[^.]*PrintCraft/.test(status.spoken), status && 'spoken' in status ? status.spoken : String(status));
  }

  // ── ACA-10 containment ─────────────────────────────────────────────────────────────────────────────
  const jobDir = join(dataRoot, 'generated-media', 'artcraft-contain');
  mkdirSync(jobDir, { recursive: true });
  const contained = await runner.containArtcraftCommand({ bin: '/usr/bin/true', args: [], jobDir, readOnly: [], timeoutMs: 1000 });
  if (contained.ok && contained.containment.osSandbox) {
    const args = contained.args.join(' ');
    const linux = contained.containment.osSandbox === 'linux-bwrap';
    check('ACA-10a the network is unshared / denied', linux ? contained.args.includes('--unshare-net') : args.includes('(deny network*)'), contained.containment.detail);
    check('ACA-10b the job folder is the only writable path and the data root is hidden', linux
      ? contained.args.filter((a, i) => contained.args[i - 1] === '--bind').length === 1 && args.includes(`--bind ${jobDir} ${jobDir}`) && contained.args.includes('--tmpfs')
      : args.includes('(allow file-write*'), args.slice(0, 240));
    check('ACA-10c the child environment carries no Solomon secrets', !Object.keys(contained.env).some((k) => /TOKEN|SECRET|KEY|PASSWORD|SOLOMON_/.test(k)) && contained.env.HOME === jobDir, Object.keys(contained.env).join(','));
  } else {
    check('ACA-10 no usable OS sandbox: the default policy refuses to run', !contained.ok && /ARTCRAFT_OS_SANDBOX_UNAVAILABLE/.test(contained.detail), contained.ok ? 'ran uncontained' : contained.detail);
  }

  // ── ACA-11 bounded reads (8 GB box) ───────────────────────────────────────────────────────────────
  {
    const fsx = await import('../../server/src/runtime/artcraft/artcraft-fs.js');
    const { randomBytes } = await import('node:crypto');
    const dir = join(dataRoot, 'aca-11'); mkdirSync(dir, { recursive: true });
    const sizes = [0, 1, 1024 * 1024 - 1, 1024 * 1024, 1024 * 1024 + 1, 3 * 1024 * 1024 + 77];
    const same = sizes.every((size) => {
      const p = join(dir, `f${size}`); writeFileSync(p, randomBytes(size));
      const whole = createHash('sha256').update(readFileSync(p)).digest('hex');
      const a = createHash('sha256'); a.update('job'); a.update(readFileSync(p));
      const b = createHash('sha256'); b.update('job'); fsx.updateHashFromFile(b, p);
      return fsx.sha256FileStreamed(p) === whole && a.digest('hex') === b.digest('hex');
    });
    check('ACA-11a streamed digests equal whole-file digests (plain and the read-back binding) across 1 MiB edges', same, sizes.join(','));
    const box = (type: string, body: Buffer) => { const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length, 0); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
    const tkhd = Buffer.alloc(4 + 76 + 8); tkhd.write('tkhd', 0, 'latin1'); tkhd.writeUInt32BE(1080 * 65536, 80); tkhd.writeUInt32BE(1920 * 65536, 84);
    const mp4 = join(dir, 'late-moov.mp4');
    writeFileSync(mp4, Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('mdat', randomBytes(2 * 1024 * 1024)), box('moov', box('trak', tkhd))]));
    const moov = fsx.readMp4Moov(mp4);
    const size = moov ? engine.mp4VideoSize(moov) : null;
    check('ACA-11b an MP4 size comes from its moov box alone, found past a 2 MB mdat', Boolean(moov) && (moov as Buffer).length < 1024 && size?.width === 1080 && size?.height === 1920, `${moov?.length} ${JSON.stringify(size)}`);
    const verified = engine.verifyArtcraftOutput({ role: 'reel', file: 'late-moov.mp4', mime: 'video/mp4', check: 'mp4', expect: { width: 1080, height: 1920 } } as never, mp4);
    check('ACA-11c output verification reads bounded pieces and still checks magic, size and sha256', verified.ok && (verified as { record: { sha256: string } }).record.sha256 === createHash('sha256').update(readFileSync(mp4)).digest('hex'), JSON.stringify(verified).slice(0, 200));
  }

  // ── Live ───────────────────────────────────────────────────────────────────────────────────────────
  const sandboxReady = contained.ok && Boolean(contained.containment.osSandbox);
  if (!liveBinDir || !existsSync(liveBinDir) || !sandboxReady) {
    console.log(`  SKIP ACA-L1..L3: ${!sandboxReady ? 'no usable OS sandbox' : 'SOLOMON_ARTCRAFT_BIN_DIR is not set to built ArtCraft CLIs'}`);
  } else {
    process.env.SOLOMON_ARTCRAFT_BIN_DIR = liveBinDir;
    const curl = ['/usr/bin/curl', '/bin/curl'].find((p) => existsSync(p));
    if (curl) {
      const probe = await runner.runArtcraftContained({ bin: curl, args: ['-sS', '--max-time', '8', '-o', '/dev/null', 'https://example.com'], jobDir, readOnly: [], timeoutMs: 15_000 });
      check('ACA-L1 the jail has no network: a contained curl cannot reach the internet', probe.code !== 0 && probe.containment.networkKernelBlocked, `exit ${probe.code}: ${probe.stderr.trim().slice(0, 120)}`);
    }
    const live = { tenantId: 'primary', userId: 'artcraft-live', operatorConfirmed: true };
    writeFileSync(join(inbox, 'feed-tools.md'), readFileSync(join(REPO, 'docs', 'FEED_TOOLS_EVALUATION_2026-10-02.md'), 'utf8'));
    cpSync(join(REPO, 'app', 'public', 'solomon-brand.jpg'), join(inbox, 'brand.jpg'));
    writeFileSync(join(inbox, 'flyer.txt'), 'Keep the money you make\n\nMost restaurants do not fail because of the food. They fail because of cash flow. Ronin runs your books, your outreach and your follow-ups every day, so the money you earn stays in the business.\n');
    mkdirSync(join(inbox, 'oct-shoot'), { recursive: true });
    for (const f of ['tfl-00001.07550.jpg', 'tfl-00001.07458.jpg']) cpSync(join(REPO, 'tests', 'place-intel', 'fixtures', 'frames', f), join(inbox, 'oct-shoot', f));
    cpSync(join(REPO, 'app', 'public', 'solomon-brand.jpg'), join(inbox, 'oct-shoot', 'brand.jpg'));
    const cases: Array<{ name: string; job: Parameters<typeof engine.runArtcraftJob>[0] }> = [
      { name: 'PrintCraft proposal PDF', job: { kind: 'pdf-from-text', textPath: join(inbox, 'feed-tools.md'), title: 'Feed-surfaced tools evaluation', author: 'Solomon', header: 'Ronin Inc' } },
      { name: 'PhotoCraft carousel image', job: { kind: 'carousel-image', imagePath: join(inbox, 'brand.jpg'), headline: 'Run your shop on autopilot' } },
      { name: 'VectorCraft thumbnail card', job: { kind: 'thumbnail-card', line1: 'Why most restaurants', line2: 'fail in year one' } },
      { name: 'DesignCraft one-pager', job: { kind: 'one-pager', headline: 'Keep the money you make', body: 'Most restaurants do not fail because of the food. They fail because of cash flow.', title: 'Ronin one-pager' } },
      { name: 'LightCraft library ingest', job: { kind: 'library-ingest', folderPath: join(inbox, 'oct-shoot'), libraryDir: engine.artcraftLibraryDir(), album: 'oct shoot' } },
      { name: 'EffectCraft title card', job: { kind: 'title-card', line1: 'WHY MOST', line2: 'RESTAURANTS FAIL', seconds: 3 } },
    ];
    const ffmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
    if (process.env.SOLOMON_ARTCRAFT_LIVE_HEAVY === '1' && ffmpeg) {
      const ep = join(inbox, 'ep12.mp4');
      spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=30', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=30:sample_rate=48000', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', ep]);
      writeFileSync(join(inbox, 'ep12.transcript.json'), JSON.stringify(WHISPER));
      cases.push({ name: 'FilmCraft 15 s reel with captions', job: { kind: 'reel-cut', clipPath: ep, startSeconds: 8.82, seconds: 15, captionsPath: join(inbox, 'ep12.transcript.json') } });
    } else {
      console.log('  SKIP ACA-L2 FilmCraft reel: set SOLOMON_ARTCRAFT_LIVE_HEAVY=1 (about a minute of encoding)');
    }
    for (const c of cases) {
      const r = await engine.runArtcraftJob(c.job, live);
      const signed = r.receiptPath ? engine.verifyArtcraftReceipt(r.receiptPath) : { ok: false, detail: 'no receipt' };
      check(`ACA-L2 ${c.name}`, r.status === 'PRODUCED' && r.outputs.length > 0 && r.containment?.networkKernelBlocked === true && signed.ok, `${r.status} ${r.spoken} ${r.outputs.map((o) => `${o.role}:${o.bytes}B`).join(' ')} [${r.steps.map((s) => `${s.label} ${s.ms}ms`).join(', ')}] receipt: ${signed.detail}`);
    }

    // END TO END THROUGH SOLOMON: the operator's words on the create lane, the read-back, the go-ahead.
    const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
    // The whole voice path runs pinned to the real binary's bytes.
    const realPrintcraft = apps.resolveArtcraftApp('printcraft');
    process.env.SOLOMON_PRINTCRAFT_CLI_SHA256 = createHash('sha256').update(readFileSync(realPrintcraft.bin as string)).digest('hex');
    const words = 'PrintCraft, make a PDF of feed-tools.md';
    const route = inferWorkflowRoute(words, 'UNKNOWN');
    const rctx = { tenantId: 'primary', userId: 'artcraft-live', conversationId: 'artcraft-e2e', transcript: words };
    const proposal = await planRoute(route, rctx);
    const binding = proposal.kind === 'READY' ? proposal.binding : undefined;
    check('ACA-L3a the words reach the create lane and are read back for a go-ahead', route === 'create' && proposal.kind === 'READY' && proposal.confirmFirst === true && Boolean(binding), `${route} ${proposal.kind} ${'spoken' in proposal ? proposal.spoken : ''}`);
    const confirmed = await planRoute(route, { ...rctx, confirmedBinding: binding });
    const done = confirmed.kind === 'READY' ? await confirmed.execute() : null;
    const output = done?.output as { outputs?: Array<{ sha256: string; url: string | null }>; networkKernelBlocked?: boolean; receiptSigned?: boolean } | undefined;
    check('ACA-L3b "go ahead": the pinned PrintCraft runs in the jail, the PDF verifies, the receipt is signed', done?.executed === true && output?.networkKernelBlocked === true && output?.receiptSigned === true && Boolean(output?.outputs?.[0]?.url), `${done?.spoken} ${JSON.stringify(output?.outputs)}`);
    delete process.env.SOLOMON_PRINTCRAFT_CLI_SHA256;
    const rows = getDb().prepare(`SELECT mutationType FROM governed_mutation_events WHERE tenantId = 'primary' AND entityType = 'artcraft_job' AND userId = 'artcraft-live' ORDER BY rowid`).all() as Array<{ mutationType: string }>;
    const types = rows.map((r) => r.mutationType);
    check('ACA-L3c the run is on the hash-chained audit: STARTED then PRODUCED', types.slice(-2).join(',') === 'ARTCRAFT_JOB_STARTED,ARTCRAFT_JOB_PRODUCED', types.join(','));
    if (done?.artifactId && existsSync(done.artifactId)) console.log(`\n  receipt: ${readFileSync(done.artifactId, 'utf8')}\n`);
  }

  rmSync(runtimeRoot, { recursive: true, force: true });
  harness.finish();
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
