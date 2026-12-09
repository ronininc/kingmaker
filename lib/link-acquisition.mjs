import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scanLearningMethod } from './learning-armor-scan.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const permissive = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD']);
const intent = /\b(?:add (?:a |this )?plugin|learn (?:from|this|it|how to use)|turn (?:this|it) into (?:a |my |your )?(?:local )?(?:tool|plugin|capability)|make (?:this|it) our own|recreate (?:this|it)|absorb|dock (?:this|it)|vet (?:this|it|the link)|hook (?:this|it) up)\b/i;

export function githubAcquisition(text) {
  if (!intent.test(text)) return null;
  const matches = [...text.matchAll(/https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]{1,100})(?=$|[\s/?#),])/gi)];
  if (matches.length !== 1) return null;
  const [, owner, raw] = matches[0];
  const repo = raw.replace(/\.git$/i, '');
  if (!repo || repo === '.' || repo === '..') return null;
  const tail = text.slice(matches[0].index + matches[0][0].length);
  const commit = /^\/tree\/([a-f0-9]{40})(?=$|[\s/?#),])/i.exec(tail)?.[1]?.toLowerCase();
  return { owner, repo, url: `https://github.com/${owner}/${repo}${commit ? '/tree/' + commit : ''}`,
    ...(commit ? { commit } : {}) };
}

async function githubJson(path, signal, maxBytes) {
  const response = await fetch('https://api.github.com' + path, {
    redirect: 'error', headers: { accept: 'application/vnd.github+json', 'user-agent': 'Kingmaker-Link-Vet' }, signal,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error(`GitHub returned HTTP ${response.status}`);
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

// The package manifest declares an interface, not authority to run its code.
export function describePackageEntrypoint({text, path, sha256}, expectedName) {
  let p;
  try { p = JSON.parse(text); } catch { return null; }
  if (p?.private === true || p?.name?.toLowerCase() !== expectedName.toLowerCase() ||
      !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(p.version ?? '')) return null;
  const name = p.name.split('/').at(-1);
  const value = typeof p.bin === 'string' ? p.bin : p.bin?.[name];
  if (typeof value !== 'string') return null;
  const entry = value.replace(/^\.\//, '');
  if (entry.length > 200 || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/.test(entry) ||
      !/\.(?:[cm]?js)$/.test(entry)) return null;
  return { name: p.name, version: p.version, manifestPath: path, manifestSha256: sha256, command: name, entry };
}
export async function vetGithubLink({ reference, state, reviewAppInterface = false }) {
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
    if (reference.commit && !/^[a-f0-9]{40}$/.test(reference.commit)) throw Error('Source pin must be a full Git commit hash');
    const tip = await get('/commits/' + encodeURIComponent(reference.commit ?? repo.default_branch));
    if (reference.commit && reference.commit !== tip.sha) throw Error('GitHub commit differs from the requested source pin');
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
    // Review the published interface first. A large tree can still supply pinned
    // documentation, but that does not give it permission to install or run.
    const overview = await get('/readme?ref=' + tip.sha);
    if (typeof overview.path !== 'string' || !/^readme(?:\.[a-z]+)?$/i.test(overview.path) ||
        !/^[0-9a-f]{40}$/.test(overview.sha)) throw Error('No verified root README is available');
    const documented = githubText(overview, overview.sha, 65_536);
    receipt.documentation = { path: overview.path, sha256: documented.sha256, bytes: documented.bytes };
    receipt.verdict = 'interface-only';
    if (reviewAppInterface) {
      const expected = reference.repo.toLowerCase();
      for (const manifestPath of ['package.json', 'packages/' + expected + '/package.json']) {
        let manifest;
        try { manifest = await get('/contents/' + manifestPath + '?ref=' + tip.sha); }
        catch (error) {
          if (error.message === 'GitHub returned HTTP 404') continue;
          throw error;
        }
        if (manifest.path !== manifestPath || !/^[0-9a-f]{40}$/.test(manifest.sha)) continue;
        const source = githubText(manifest, manifest.sha, 65_536);
        const declared = describePackageEntrypoint({...source, path: manifestPath}, expected);
        if (declared) {
          receipt.declaredAppInterface = declared;
          break;
        }
      }
    }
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
    for (const file of files) {
      const content = githubText(await get('/git/blobs/' + file.sha), file.sha, 65_536);
      if (content.text.includes('\0')) throw Error('Binary source is outside the text-only review budget');
      const result = await scanLearningMethod(content.text);
      if (result.sha256 !== content.sha256) throw Error('Armor receipt does not match the pinned blob bytes');
      receipt.scanned.push({ path: file.path, sha256: result.sha256, verdict: result.record.verdict });
    }
    if (docs.path !== overview.path || docs.sha !== overview.sha) throw Error('The source tree does not match the pinned README');
    receipt.documentation = { ...receipt.documentation, validatedWithSourceTree: true };
    receipt.verdict = 'text-intake-only';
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
