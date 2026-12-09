import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';
import { demonstrationRequest, intakeDemonstration, intakeNamedText } from './demonstration-intake.mjs';
import { githubAcquisition, vetGithubLink } from './link-acquisition.mjs';
import { reviewNpmRelease } from './repo-npm-release.mjs';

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

export function sourceAcquisitionRequest(text, attachments = []) {
  const repository = githubAcquisition(text);
  if (repository) return { kind: 'repository', reference: repository,
    ...(/\b(?:app[- ]building|build a (?:web )?app|build apps)\b/i.test(text) ? { reviewAppInterface: true } : {}) };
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
export async function acquireFromSource({ request, state, runtimeHome, resources }) {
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
      const result = await vetGithubLink({ reference: request.reference, state, reviewAppInterface: request.reviewAppInterface === true });
      if (result.declaredAppInterface) {
        const release = await reviewNpmRelease({declared: result.declaredAppInterface, reference: request.reference,
          sourceCommit: result.commit});
        evidence.releaseReview = release;
        const draft = {
          schema: 'kingmaker.repo-app-method-draft/1',
          status: 'awaiting-runner-and-owner-review',
          source: { url: request.reference.url, commit: result.commit, license: result.license,
            licenseSha256: result.licenseSha256, documentation: result.documentation },
          interface: result.declaredAppInterface,
          release,
          boundaries: { workspaceOutputOnly: true, noNetworkDuringRun: true, noHostSecrets: true },
          remainingChecks: ['verify signed release and match exact source commit', 'pin and verify transitive dependencies', 'approve scoped proposal',
            'build and test in an isolated runner', 'verify real app behavior and the output digest', 'test reuse'],
          executable: false,
        };
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const method = join(directory,'App builder method draft.json');
        await writeFile(method, JSON.stringify(draft, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        evidence.methodDraft = method;
      }
      evidence.intake = { receipt: result.path, sourceUrl: request.reference.url, verdict: result.verdict,
        commit: result.commit, license: result.license, documentation: result.documentation };
      if (result.verdict === 'interface-only') {
        evidence.reason = 'Pinned the license and README. No tool was installed: ' + result.reason;
      } else {
        evidence.reason = result.reason;
      }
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
