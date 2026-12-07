import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { scanLearningMethod } from './learning-armor-scan.mjs';

const run = promisify(execFile);
const openMontageCanonical = 'https://github.com/OpenMontageInc/OpenMontage';
const openMontageLinks = new Set([
  openMontageCanonical.toLowerCase(),
  'https://github.com/calesthio/openmontage',
]);
const openMontageLicenseSha256 = '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0';

export function isOpenMontageReference(reference) {
  return typeof reference?.url === 'string' && openMontageLinks.has(reference.url.toLowerCase());
}

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const permissive = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD']);
const intent = /\b(?:add (?:a |this )?plugin|learn (?:from|this|it)|make (?:this|it) our own|recreate (?:this|it)|absorb|dock (?:this|it)|vet (?:this|it|the link)|hook (?:this|it) up)\b/i;

export function githubAcquisition(text) {
  if (!intent.test(text)) return null;
  const matches = [...text.matchAll(/https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]{1,100})(?=$|[\s/?#),])/gi)];
  if (matches.length !== 1) return null;
  const [, owner, raw] = matches[0];
  const repo = raw.replace(/\.git$/i, '');
  if (!repo || repo === '.' || repo === '..') return null;
  return { owner, repo, url: `https://github.com/${owner}/${repo}` };
}

async function githubJson(path, signal, maxBytes) {
  let response;
  try {
    response = await fetch('https://api.github.com' + path, {
      redirect: 'manual', headers: { accept: 'application/vnd.github+json', 'user-agent': 'Kingmaker-Link-Vet' }, signal,
    });
  } catch (error) {
    const code = error.cause?.code ?? error.name;
    const detail = typeof code === 'string' && /^[A-Za-z0-9_]+$/.test(code) ? ` (${code})` : '';
    throw Error(`GitHub request failed for ${path}${detail}`, { cause: error });
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (response.status >= 300 && response.status < 400) {
      throw Error(`GitHub redirect refused for ${path} (HTTP ${response.status}). Use the canonical repository URL.`);
    }
    throw Error(`GitHub returned HTTP ${response.status} for ${path}`);
  }
  const chunks = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.byteLength;
    if (size > maxBytes) throw Error('Repository response exceeded the review budget');
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function githubText(record, expected, limit) {
  if (record?.encoding !== 'base64' || typeof record.content !== 'string' ||
      !Number.isSafeInteger(record.size) || record.size < 1 || record.size > limit) {
    throw Error('Unsupported or oversized repository text');
  }
  const bytes = Buffer.from(record.content, 'base64');
  if (bytes.length !== record.size ||
      createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== expected) {
    throw Error('Repository blob did not match its Git object ID');
  }
  return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), sha256: sha(bytes), bytes: bytes.length };
}

export async function vetGithubLink({ reference, state, collectSpec = false }) {
  const receipt = { id: randomUUID(), url: reference.url, at: new Date().toISOString(), verdict: 'skip', scanned: [] };
  const base = `/repos/${encodeURIComponent(reference.owner)}/${encodeURIComponent(reference.repo)}`;
  const signal = AbortSignal.timeout(45_000);
  const get = (suffix, limit = 262_144) => githubJson(base + suffix, signal, limit);
  try {
    const repo = await get('');
    const expectedName = `${reference.owner}/${reference.repo}`.toLowerCase();
    if (repo.private !== false || repo.full_name?.toLowerCase() !== expectedName || typeof repo.default_branch !== 'string') {
      throw Error('Repository identity or visibility does not match the link');
    }
    const tip = await get('/commits/' + encodeURIComponent(repo.default_branch));
    if (!/^[0-9a-f]{40}$/.test(tip.sha) || !/^[0-9a-f]{40}$/.test(tip.commit?.tree?.sha)) throw Error('GitHub did not resolve a pinned source tree');
    receipt.commit = tip.sha;
    receipt.claim = typeof repo.description === 'string' ? repo.description.slice(0, 400) : null;
    receipt.license = repo.license?.spdx_id ?? null;
    if (!permissive.has(receipt.license)) {
      receipt.verdict = 'license-first';
      throw Error('Repository metadata does not identify a permitted license for absorption');
    }
    const license = await get('/license?ref=' + tip.sha);
    if (license.license?.spdx_id !== receipt.license) {
      receipt.verdict = 'license-first';
      throw Error('GitHub license metadata and the pinned license response disagree');
    }
    receipt.licenseSha256 = githubText(license, license.sha, 65_536).sha256;
    const tree = await get('/git/trees/' + tip.commit.tree.sha + '?recursive=1');
    if (tree.sha !== tip.commit.tree.sha || tree.truncated || !Array.isArray(tree.tree)) throw Error('Repository tree was incomplete');
    const files = tree.tree.filter(item => item.type !== 'tree');
    if (!files.length || files.length > 20 || files.some(file =>
      file.type !== 'blob' || !['100644', '100755'].includes(file.mode) ||
      !Number.isSafeInteger(file.size) || file.size < 1 || file.size > 65_536 ||
      !/^[0-9a-f]{40}$/.test(file.sha))) throw Error('The tree exceeds the text-only intake review budget');
    const docs = files.find(file => /^readme(?:\.[a-z]+)?$/i.test(file.path));
    if (!docs) throw Error('No root README is available to check how the repository describes its interface');
    const code = files.filter(file => /\.(?:c|cpp|go|rs|js|mjs|ts|py|rb|java|swift|sh)$/i.test(file.path));
    if (!code.length) throw Error('No callable source surface was found in the reviewed tree');
    let readme;
    for (const file of files) {
      const content = githubText(await get('/git/blobs/' + file.sha), file.sha, 65_536);
      if (content.text.includes('\0')) throw Error('Binary source is outside the text-only review budget');
      const result = await scanLearningMethod(content.text);
      if (result.sha256 !== content.sha256) throw Error('Armor receipt does not match the pinned blob bytes');
      receipt.scanned.push({ path: file.path, sha256: result.sha256, verdict: result.record.verdict });
      if (collectSpec && file === docs) readme = content.text.slice(0, 2000);
    }
    receipt.documentation = { path: docs.path, sha256: receipt.scanned.find(file => file.path === docs.path)?.sha256 };
    if (collectSpec) {
      const isCheck = file => /(?:^|\/)(?:tests?|specs?)(?:\/|[._-])|[._-](?:test|spec)\./i.test(file.path);
      receipt.capabilitySpec = {
        readme,
        invocationCandidates: code.filter(file => !isCheck(file)).map(({ path }) => path),
        checkCandidates: code.filter(isCheck).map(({ path }) => path),
      };
    }
    receipt.reason = 'Pinned source and documentation passed lexical intake. Callable interface review, instruction audit and dock registration remain open.';
  } catch (error) {
    receipt.reason = error.message;
  }
  const directory = join(state, 'link-acquisition');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, receipt.id + '.json');
  await writeFile(path, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return { ...receipt, path };
}

/** Check an owner's existing OpenMontage checkout for read-only local use.
 * The generic remote absorption budget and permissive-license check remain separate.
 */
export async function checkOpenMontageRepository({ reference, repository, state, runtimeHome }) {
  if (!isOpenMontageReference(reference)) throw Error('OPENMONTAGE_SOURCE_IDENTITY_REQUIRED');
  if (typeof repository !== 'string' || !isAbsolute(repository)) {
    throw Error('OPENMONTAGE_ABSOLUTE_REPOSITORY_REQUIRED');
  }
  const root = await realpath(repository);
  const git = async args => (await run('/usr/bin/git', ['-C', root, ...args], {
    timeout: 15_000, maxBuffer: 128 * 1024,
  })).stdout;
  if ((await git(['rev-parse', '--show-toplevel'])).trim() !== root) {
    throw Error('OPENMONTAGE_CHECKOUT_ROOT_REQUIRED');
  }
  const origin = (await git(['config', '--local', '--get', 'remote.origin.url'])).trim();
  if (!isOpenMontageReference({ url: origin.replace(/\.git$/i, '') })) {
    throw Error('OPENMONTAGE_CHECKOUT_ORIGIN_MISMATCH');
  }
  const revision = (await git(['rev-parse', 'HEAD'])).trim();
  const licenseSha256 = sha(await git(['show', `${revision}:LICENSE`]));
  if (licenseSha256 !== openMontageLicenseSha256) throw Error('OPENMONTAGE_LICENSE_PIN_MISMATCH');

  const { scanOpenMontageEgress } = await import('./openmontage-egress.mjs');
  const scan = await scanOpenMontageEgress({ repository: root, state, runtimeHome });
  if (scan.verdict !== 'pass' || scan.baseRevision !== revision ||
      !scan.files.length || scan.files.length !== scan.counts.pass + scan.counts.exempt ||
      scan.counts.held !== 0 || scan.counts.refused !== 0) {
    throw Error(`OPENMONTAGE_INTAKE_CHECK_FAILED: ${scan.output}`);
  }

  const receipt = {
    schema: 'kingmaker.openmontage-intake/1', at: new Date().toISOString(),
    url: openMontageCanonical, requestedUrl: reference.url, repository: root, revision,
    license: 'AGPL-3.0', licenseSha256, checkerStatus: 'passed',
    egressReceipt: scan.output, egressSha256: sha(await readFile(scan.output)), counts: scan.counts,
    scope: 'Local checkout intake and source scan; execution requires separate dock verification.',
  };
  const directory = join(state, 'link-acquisition');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const output = join(directory, randomUUID() + '.json');
  await writeFile(output, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return { ...receipt, scan, output };
}
