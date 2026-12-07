import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { demonstrationRequest, intakeDemonstration, intakeNamedText, youtubeDemonstrationLink } from './demonstration-intake.mjs';
import { scopedVideo } from './named-source-resolver.mjs';
import { linkedMediaURL } from './linked-media-fetch.mjs';
import { buildMethodFile } from './method-writing.mjs';
import { checkOpenMontageRepository, githubAcquisition, isOpenMontageReference, vetGithubLink } from './link-acquisition.mjs';

const acquire = /\b(?:learn (?:from|this|it|how)|absorb|make (?:this|it) our own|add (?:a |this )?(?:connector|plugin)|draft (?:a |this )?connector)\b/i;
const ignoredNames = /(?:^\.|credential|secret|password|token|private.key)/i;

const checkers = Object.freeze({
  repository: 'Run project tests and compare the recreated behavior against the original.',
  code: 'Run the code’s tests and compare the recreated behavior against the original.',
  'fleet-history': 'Reproduce the relevant failure and verify the fix with the repository’s checks.',
  connector: 'Prove each declared action against the live service with scoped local credential lending.',
  demonstration: 'Replicate the procedure and compare the result against the demonstrated end state.',
  document: 'Trace load-bearing claims and test claims that have a checker.',
});

/** Deliberate owner request for one source. Video never falls through to text or file intake. */
export function distillRequest(text) {
  const match = /^\s*(?:kingmaker,\s*)?(?:please\s+)?distill\s+(\S+)(?:\s+to\s+(\S[\s\S]{0,3999}?))?\s*$/i.exec(text);
  if (!match) return null;
  const source = URL.parse(match[1]);
  const prompt = match[2]?.trim();
  if (!source || source.protocol !== 'https:' || source.port || source.username || source.password) {
    return { error: 'Use one public HTTPS URL for distill.' };
  }
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'].includes(source.hostname)) {
    if (prompt) return { error: 'Distill the video first, then pair its verified method with the repository method.' };
    const video = youtubeDemonstrationLink(source.href);
    try { scopedVideo(video ?? ''); }
    catch { return { error: 'Use one public YouTube watch link for distill.' }; }
    return { kind: 'demonstration', source: video };
  }
  const repo = githubAcquisition('learn from ' + source.href);
  if (repo && /^\/[^/]+\/[^/]+\/?$/.test(source.pathname) && !source.search && !source.hash) {
    return { kind: 'repository', source: repo.url, reference: repo, ...(prompt ? { prompt } : {}) };
  }
  if (prompt) return { error: 'An execution request requires a repository URL.' };
  if (!linkedMediaURL(source.href)) return { error: 'That documentation URL is outside the public source scope.' };
  return { kind: 'document', source: source.href, reference: { linked: source.href, kind: 'theory' } };
}

export async function distillSource({ request, state, runtimeHome, resources, watch }) {
  if (request.error) return { status: 'refused', reason: request.error };
  if (request.kind === 'demonstration') {
    await watch(request.source);
    return { status: 'watch-requested' };
  }
  if (request.kind === 'repository' && isOpenMontageReference(request.reference)) {
    const repository = process.env.KINGMAKER_OPENMONTAGE_REPOSITORY || join(homedir(), 'Projects', 'OpenMontage');
    const intake = await checkOpenMontageRepository({ reference: request.reference, repository, state, runtimeHome });
    if (!request.prompt) return { ...intake, status: 'checked',
      reason: 'Repository checks passed. Provide the operation as Distill <repository URL> to <task>.' };
    const { runRepositoryDistiller } = await import('./repository-distiller.mjs');
    return runRepositoryDistiller({ state, runtimeHome, scan: intake.scan,
      receiptPath: intake.output, repository: intake.repository, prompt: request.prompt });
  }
  const result = await acquireFromSource({ request, state, runtimeHome, resources, collectSpec: true });
  const id = 'distill-' + randomUUID();
  const title = request.kind === 'repository'
    ? `${request.reference.owner}/${request.reference.repo}`
    : new URL(request.source).hostname;
  const notes = result.intake?.capabilitySpec?.readme ?? result.reference?.excerpts?.join('\n');
  const text = buildMethodFile({
    id, task: title, draftOnly: true, proposal: { title, domain: request.kind,
      steps: [{ type: 'reason', id: 'review', preamble: result.checker }] },
    provenance: {
      source: request.source, ...(notes ? { sourceExcerpt: { text: notes.slice(0, 1800) } } : {}), sourceReceipt: result.output, status: 'unverified-draft',
      hardware: { required: null, status: 'requirements-unverified' },
      ...(result.intake ? { repository: result.intake } : {}),
    },
  });
  const methodPath = join(dirname(result.output), id + '.method.md');
  await writeFile(methodPath, text, { flag: 'wx', mode: 0o600 });
  return { ...result, methodPath, methodSha256: createHash('sha256').update(text).digest('hex') };
}

export function sourceAcquisitionRequest(text, attachments = []) {
  const repository = githubAcquisition(text);
  if (repository) return { kind: 'repository', reference: repository };
  const video = demonstrationRequest(text, attachments);
  if (!acquire.test(text) && !video && !/\bwatch\b.{0,130}\blearn\b/i.test(text)) return null;
  const api = /\b(?:api docs?|api documentation|openapi|swagger|connector)\b/i.test(text);
  const inline = [...text.matchAll(/(?:^|\s)(?:"(\/[^"\n]+)"|(\/[^\s"]+))(?=$|[\s.!?])/g)]
    .map(match => match[1] ?? match[2]).filter(value => extname(value));
  const files = [...new Set([...attachments, ...inline].filter(value => typeof value === 'string' && isAbsolute(value)))];
  const link = /https:\/\/[^\s"]+/i.exec(text)?.[0];
  if (video && (video.references?.length || (!api && /\b(?:watch|video|tutorial)\b/i.test(text)))) {
    return { kind: 'demonstration', reference: video };
  }
  if (link && !files.length && !api) {
    const kind = /\b(?:theory|paper|course|official documentation|standard)\b/i.test(text) ? 'theory' :
      /\b(?:article|essay|blog|publication)\b/i.test(text) ? 'article' : null;
    if (kind) return { kind: 'document', reference: { linked: link, kind } };
  }
  if (!files.length && !link && !/\bthis source\b/i.test(text)) return null;
  if (files.length !== 1) return { kind: api ? 'connector' : 'unknown', reference: {} };
  const file = files[0];
  const ext = extname(file).toLowerCase();
  const kind = api || (/openapi|swagger/i.test(basename(file)) && ext === '.json') ? 'connector'
    : /\b(?:commit|diff|patch)\b/i.test(text) && ['.diff', '.patch'].includes(ext) ? 'fleet-history'
    : ['.js', '.ts', '.py', '.c', '.rs', '.go', '.mjs', '.swift'].includes(ext) ? 'code'
    : ['.md', '.pdf', '.txt', '.docx'].includes(ext) ? 'document' : 'unknown';
  return { kind, reference: { file } };
}

async function readOpenApi(file) {
  if (!file || ignoredNames.test(basename(file)) || extname(file).toLowerCase() !== '.json') {
    throw Error('Supply one local OpenAPI JSON document to draft read-only actions.');
  }
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await fd.stat();
    if (!info.isFile() || info.size < 1 || info.size > 4_000_000) throw Error('OpenAPI document exceeds the local review budget.');
    const buffer = Buffer.alloc(info.size + 1);
    const { bytesRead } = await fd.read(buffer);
    if (bytesRead !== info.size) throw Error('OpenAPI document changed during reading.');
    const bytes = buffer.subarray(0, bytesRead);
    const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!/^3\.[01]\.\d+$/.test(doc.openapi) || !doc.paths || typeof doc.paths !== 'object') throw Error('Expected an OpenAPI 3.0 or 3.1 document.');
    const routes = Object.entries(doc.paths)
      .filter(([path, value]) => /^\/[a-zA-Z0-9_/{}.,-]{1,220}$/.test(path) && value?.get)
      .slice(0, 64);
    return {
      sourceSha256: createHash('sha256').update(bytes).digest('hex'),
      declaration: {
        schema: 'kingmaker.connector-review-draft/1',
        // No server values, examples, headers, auth settings, or parameter defaults leave the source document.
        actions: routes.map(([path]) => ({ method: 'GET', path, status: 'draft', liveCalls: 0 })),
      },
    };
  } finally {
    await fd.close();
  }
}

/** Every handler here returns draft material. A checker name is a requirement, not evidence of passage. */
export async function acquireFromSource({ request, state, runtimeHome, resources, collectSpec = false }) {
  const directory = join(runtimeHome, 'data', 'artifacts', randomUUID());
  const file = request.reference.file;
  const evidence = {
    schema: 'kingmaker.acquisition-source-receipt/1',
    sourceKind: request.kind,
    ...(file && !ignoredNames.test(basename(file)) ? { sourceName: basename(file) } : {}),
    checker: checkers[request.kind] ?? null,
    checkerStatus: 'not-run',
    status: 'unverified-draft',
  };
  try {
    if (request.kind === 'repository') {
      const result = await vetGithubLink({ reference: request.reference, state, collectSpec });
      evidence.intake = { receipt: result.path, verdict: result.verdict, commit: result.commit, license: result.license,
        ...(result.capabilitySpec ? { capabilitySpec: result.capabilitySpec } : {}) };
      evidence.reason = result.reason;
    } else if (request.kind === 'demonstration') {
      const result = await intakeDemonstration({ reference: request.reference, runtimeHome, resources });
      evidence.intake = { output: result.output, sourceSha256: result.sourceSha256, replication: result.replication };
      evidence.reason = 'Local video intake completed. The procedure is still to confirm.';
    } else if (request.kind === 'document' && request.reference.linked) {
      const events = [];
      evidence.events = events;
      evidence.reference = await intakeNamedText({ source: request.reference.linked, kind: request.reference.kind,
        resources, record: event => events.push(event) });
      evidence.reason = 'Source excerpts are retained as unverified reference material pending their checker.';
    } else if (request.kind === 'connector') {
      Object.assign(evidence, await readOpenApi(file));
      evidence.reason = 'Read-only actions were drafted from the document. Live service calls and intake approval are still required.';
    } else {
      evidence.reason = evidence.checker
        ? 'The source class has a checker. Its analysis and checker have not run.'
        : 'No independent checker is defined for this source.';
    }
  } catch (error) {
    evidence.reason = error.message.split('\n')[0].slice(0, 250);
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const output = join(directory, 'Acquisition draft.json');
  await writeFile(output, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return { ...evidence, output };
}
