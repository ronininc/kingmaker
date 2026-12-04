// lib/brain-library-fetch.mjs — the Brain Library fetch/materialize layer (tool streaming,
// 2026-11-11). In the 4.4.5 line this module is the model-shaped range fetcher (portion
// reads of model weights, GGUF spans). This build writes it GENERALIZED from the start:
// the fetch seam every library item kind materializes through, with tools as the first
// non-model kind — a tool item's platform archive is pulled through the access layer
// (lib/brain-library-access.mjs: segment pull, catalog-hash acceptance, resident store)
// and materialized here as an unpacked binary tree the machine can actually run.
//
// Materializing a tool:
//   1. The catalog item (lib/brain-library.mjs, kingmaker.tools/1) names, per platform,
//      a release archive split into hashed parts and the whole archive's SHA-256. Only a
//      platform whose payloadStatus is 'staged' can materialize; a declared-not-staged
//      platform is REFUSED here, fail closed — staging the payload is a packaging step,
//      and no code path in this module invents hashes or serves a partial tool.
//   2. access.download('tool:<id>@<platform>') pulls the parts through the range path
//      and accepts the assembled archive only against the catalog hash.
//   3. The archive unpacks into <toolsDir>/<id>/<version>/<platform>/ with the
//      extensions system's bundle safety (lib/extensions.mjs unpackBundle: zip-slip,
//      symlinks and oversize totals refused). The declared `bin` entry is made
//      executable, and a materialization receipt is written beside the tree.
//   4. Registration (the tool-calling layer): a record lands in the persistent tool
//      registry (<toolsDir>/tools-registry.json) and a lib/mcp.mjs-shaped descriptor is
//      exported for the surface that lists callable tools; when the caller injects the
//      REA/MCP-hub `addConnector` dep — the exact dep lib/cli.mjs injects for
//      extensions — the tool is also registered as a connector with the same spec
//      shape installExtension uses ({ kind: 'mcp', name, command, args, env, path,
//      extension }).
//
// The docker-image-tar lane (2026-11-13, the second format): the tool IS a Docker
// image (a `docker save` archive; `bin` names the image). Nothing unpacks. The order
// in materializeDockerImageTool is the safety property: adoption first (an image the
// node already carries registers in place, no pull), otherwise the parts pull through
// the SAME access-layer download and the archive is hash-verified BEFORE any byte
// reaches docker; only then does it stream into `docker load`, and the image's local
// presence is re-inspected before anything registers. The registry record is honest
// about the shape: binPath is null (no filesystem binary exists), and the record
// carries the image plus its execution shape (docker run against the image).
//
// Idempotent: re-materializing the same archive hash reuses the tree on disk.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { toolPlatformKey } from './brain-library.mjs';
import { unpackBundle } from './extensions.mjs';

export { toolPlatformKey };
export const TOOL_REGISTRY_FILE = 'tools-registry.json';
export const TOOL_RECEIPT_FILE = 'materialized.json';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** The persistent registry of materialized tools (one record per id+platform). */
export function readToolRegistry(toolsDir) {
  try {
    const parsed = JSON.parse(readFileSync(join(toolsDir, TOOL_REGISTRY_FILE), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

function writeToolRegistry(toolsDir, registry) {
  mkdirSync(toolsDir, { recursive: true });
  writeFileSync(join(toolsDir, TOOL_REGISTRY_FILE), `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 });
}

/**
 * The lib/mcp.mjs-shaped descriptor for a materialized tool — the shape the tool-calling
 * layer surfaces (name, description, inputSchema). The frozen TOOLS list in lib/mcp.mjs
 * is NOT edited; descriptors for streamed tools are produced here, from the registry,
 * so a pulled tool becomes callable surface without a code change.
 */
export function toolDescriptor(tool, record = null) {
  if (record?.image) {
    // A docker-image tool: no binPath exists to point at — the callable surface is
    // the image itself, run through docker. The descriptor says exactly that.
    return {
      name: tool.id,
      description: `${tool.name} ${tool.version} — a Brain Library tool shipped as a Docker image (${record.image}), streamed and loaded locally. Runs the image with the given arguments (docker run ${record.image} <args>).`,
      inputSchema: {
        type: 'object',
        properties: {
          args: { type: 'array', items: { type: 'string' }, description: 'arguments passed to the image entrypoint, in order' },
          cwd: { type: 'string', description: 'working directory for the run (defaults to the conduction workDir)' },
        },
        required: [],
      },
      tool: { id: tool.id, version: tool.version, license: tool.license, provides: [...tool.provides] },
      image: record.image, execution: record.execution, platform: record.platform,
    };
  }
  return {
    name: tool.id,
    description: `${tool.name} ${tool.version} — a Brain Library tool, streamed and materialized locally${record?.binPath ? ` (binary: ${record.binPath})` : ''}. Runs the tool's own binary with the given arguments.`,
    inputSchema: {
      type: 'object',
      properties: {
        args: { type: 'array', items: { type: 'string' }, description: 'arguments passed to the binary, in order' },
        cwd: { type: 'string', description: 'working directory for the run (defaults to the conduction workDir)' },
      },
      required: [],
    },
    tool: { id: tool.id, version: tool.version, license: tool.license, provides: [...tool.provides] },
    ...(record ? { binPath: record.binPath, dir: record.dir, platform: record.platform } : {}),
  };
}

/** Pure: where each provided command lives inside a materialized tree. */
export function binPathsFor(tool, platformPayload, dir) {
  const binAbs = join(dir, platformPayload.bin);
  const out = {};
  for (const command of tool.provides) {
    if (platformPayload.bin === command || basename(platformPayload.bin) === command) out[command] = binAbs;
    else if (existsSync(join(dir, 'bin', command))) out[command] = join(dir, 'bin', command);
    else if (existsSync(join(dir, command))) out[command] = join(dir, command);
    else out[command] = binAbs; // the declared bin IS the tool's entry (e.g. Blender.app's binary serves 'blender')
  }
  return out;
}

/**
 * Run the docker CLI once, capturing bounded output. `inputPath`, when given,
 * streams into the child's stdin (docker load reads the archive from stdin — the
 * joined archive is never copied). Resolves { code, stdout, stderr }; a spawn
 * failure (docker absent → ENOENT) rejects with the original error, which the
 * image lane turns into its named prerequisite refusal.
 */
function runDocker(dockerBin, args, { inputPath = null } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(dockerBin, args, { stdio: [inputPath ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout = (stdout + d).slice(-8192); });
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-8192); });
    child.on('error', rejectPromise);
    child.on('close', (code) => resolvePromise({ code: code ?? 1, stdout, stderr }));
    if (inputPath) {
      const input = createReadStream(inputPath);
      input.on('error', () => { try { child.kill('SIGKILL'); } catch { /* already gone */ } });
      input.pipe(child.stdin);
    }
  });
}

const dockerMissingError = (dockerBin, toolId) => new Error(`brain-library-fetch: ${toolId} is a docker-image tool, but the docker CLI ("${dockerBin}") was not found on PATH — Docker is the missing prerequisite for the docker-image-tar format; refusing (fail closed)`);

/** True when the image is already local. A dead daemon is a named refusal, never an "absent". */
async function dockerImagePresent(dockerBin, image, toolId) {
  let r;
  try { r = await runDocker(dockerBin, ['image', 'inspect', image]); }
  catch (e) { if (e?.code === 'ENOENT') throw dockerMissingError(dockerBin, toolId); throw e; }
  if (r.code === 0) return true;
  if (/cannot connect to the docker daemon|is the docker daemon running/i.test(r.stderr)) {
    throw new Error(`brain-library-fetch: ${toolId} is a docker-image tool, but the Docker daemon is not answering (docker image inspect: ${r.stderr.trim().slice(0, 160)}) — start Docker and pull again (fail closed)`);
  }
  return false;
}

/**
 * The docker-image-tar lane of materializeTool (see the module header for the
 * ordering contract). No addConnector spec is offered for an image tool: an image
 * is not an MCP stdio server, and inventing a connector for it would be a lie —
 * `connector` in the result is null, and the registry record's `execution` shape
 * is the honest callable surface. Note the `adopted` flag's meaning: an adopted
 * image's bytes were never hash-verified against the catalog archive (a local
 * image cannot be re-hashed to its save archive) — presence is the ground truth,
 * and the flag keeps that distinction on the record.
 */
async function materializeDockerImageTool(access, tool, { platform, toolsDir, payload, dockerBin, log }) {
  const image = payload.bin;
  const sourceId = `tool:${tool.id}@${platform}`;
  const dir = join(toolsDir, tool.id, tool.version, platform);
  const receiptLoc = join(dir, TOOL_RECEIPT_FILE);

  let receipt = null;
  try { receipt = JSON.parse(readFileSync(receiptLoc, 'utf8')); } catch { /* not materialized yet */ }

  let adopted = false;
  if (await dockerImagePresent(dockerBin, image, tool.id)) {
    if (receipt?.archiveSha256 === payload.sha256 && receipt?.image === image) {
      adopted = receipt.adopted === true; // reuse carries the record's provenance — an adopted image stays adopted, never laundered into pulled-and-verified
      log('tool_reused', { id: tool.id, platform, image });
    } else {
      adopted = true; // apply-don't-redownload: the node already carries this image
      log('tool_adopted', { id: tool.id, platform, image });
    }
  } else {
    // Pull through the SAME access-layer download as the zip lane — the assembled
    // archive is accepted only against the catalog hash there, and re-verified
    // here — and only AFTER that does any byte reach docker.
    const pullReceipt = await access.download(sourceId);
    const archive = await readFile(pullReceipt.path);
    if (sha256(archive) !== payload.sha256) throw new Error(`brain-library-fetch: pulled archive for ${sourceId} does not match the catalog hash — refused, docker load never ran`);
    let load;
    try { load = await runDocker(dockerBin, ['load'], { inputPath: pullReceipt.path }); }
    catch (e) { if (e?.code === 'ENOENT') throw dockerMissingError(dockerBin, tool.id); throw e; }
    if (load.code !== 0) throw new Error(`brain-library-fetch: docker load of ${sourceId} failed (exit ${load.code}): ${load.stderr.trim().slice(0, 200)} — refused`);
    if (!(await dockerImagePresent(dockerBin, image, tool.id))) {
      throw new Error(`brain-library-fetch: docker load of ${sourceId} completed but image "${image}" is not present locally afterward — refused`);
    }
    log('tool_materialized', { id: tool.id, platform, image, bytes: pullReceipt.bytes });
  }

  receipt = {
    id: tool.id, version: tool.version, platform, sourceId, format: 'docker-image-tar', image,
    archiveSha256: payload.sha256, archiveBytes: payload.size, adopted,
    materializedAt: new Date().toISOString(),
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(receiptLoc, `${JSON.stringify(receipt, null, 2)}\n`);
  const registryRecord = {
    id: tool.id, name: tool.name, version: tool.version, license: tool.license, platform,
    format: 'docker-image-tar', image,
    provides: [...tool.provides], dir, binPath: null, binPaths: {},
    execution: { type: 'docker-run', command: 'docker', args: ['run', '--rm', image], image },
    archiveSha256: payload.sha256, sourceId, adopted, registeredAt: new Date().toISOString(),
  };
  const registry = readToolRegistry(toolsDir);
  registry[`${tool.id}@${platform}`] = registryRecord;
  writeToolRegistry(toolsDir, registry);
  return { tool, platform, sourceId, dir, image, binPath: null, binPaths: {}, receipt, registryRecord, descriptor: toolDescriptor(tool, registryRecord), connector: null };
}

/**
 * Pull + materialize one catalog tool for one platform. `access` is a
 * createBrainLibraryAccess over sources that include `tool:<id>@<platform>`
 * (buildCatalogSources with a toolPayloadDir). Throws — fail closed — when the
 * platform is missing, declared-not-staged, not served by the access layer, or
 * the pulled archive fails the catalog hash (the access layer refuses that
 * itself before this module ever sees bytes).
 * → { tool, platform, sourceId, dir, binPath, binPaths, receipt, registryRecord, descriptor, connector }
 */
export async function materializeTool(access, tool, { platform = toolPlatformKey(), toolsDir, addConnector = null, dockerBin = process.env.DOCKER_BIN ?? 'docker', log = () => {} } = {}) {
  if (!toolsDir) throw new Error('brain-library-fetch: materializeTool needs a toolsDir');
  const payload = tool.platforms?.[platform];
  if (!payload) throw new Error(`brain-library-fetch: ${tool.id} has no build for ${platform} (catalog declares: ${Object.keys(tool.platforms ?? {}).join(', ') || 'none'})`);
  if (payload.payloadStatus !== 'staged') {
    throw new Error(`brain-library-fetch: ${tool.id} ${tool.version} for ${platform} is declared-not-staged — the part layout is declared in the catalog but the payload packaging step has not staged real parts/hashes; refusing to pull (fail closed)`);
  }
  const sourceId = `tool:${tool.id}@${platform}`;
  const dir = join(toolsDir, tool.id, tool.version, platform);
  const receiptLoc = join(dir, TOOL_RECEIPT_FILE);

  // The second format lane: a docker-image tool materializes by loading an image,
  // never by unpacking a tree (materializeDockerImageTool, above).
  if (payload.format === 'docker-image-tar') {
    return materializeDockerImageTool(access, tool, { platform, toolsDir, payload, dockerBin, log });
  }

  // Idempotent reuse: the same archive already materialized here is not re-pulled.
  let existing = null;
  try { existing = JSON.parse(readFileSync(receiptLoc, 'utf8')); } catch { /* not materialized yet */ }
  let pullReceipt = null;
  if (!existing || existing.archiveSha256 !== payload.sha256 || !existsSync(join(dir, payload.bin))) {
    pullReceipt = await access.download(sourceId); // segment pull + catalog-hash acceptance (throws on mismatch / unknown source)
    const archive = await readFile(pullReceipt.path);
    if (sha256(archive) !== payload.sha256) throw new Error(`brain-library-fetch: pulled archive for ${sourceId} does not match the catalog hash — refused`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const entries = unpackBundle(archive, dir); // extensions-grade safety: no zip-slip, no links, bounded total
    const binAbs = join(dir, payload.bin);
    if (!existsSync(binAbs)) throw new Error(`brain-library-fetch: ${tool.id}'s archive does not contain its declared bin "${payload.bin}" — refused`);
    chmodSync(binAbs, 0o755);
    existing = {
      id: tool.id, version: tool.version, platform, sourceId,
      archiveSha256: payload.sha256, archiveBytes: pullReceipt.bytes, entries,
      materializedAt: new Date().toISOString(),
    };
    writeFileSync(receiptLoc, `${JSON.stringify(existing, null, 2)}\n`);
    log('tool_materialized', { id: tool.id, platform, entries, bytes: pullReceipt.bytes });
  } else {
    log('tool_reused', { id: tool.id, platform });
  }

  const binPaths = binPathsFor(tool, payload, dir);
  for (const p of Object.values(binPaths)) { try { chmodSync(p, 0o755); } catch { /* the declared bin above is the hard requirement */ } }
  const registryRecord = {
    id: tool.id, name: tool.name, version: tool.version, license: tool.license, platform,
    provides: [...tool.provides], dir, binPath: binPaths[tool.provides[0]] ?? join(dir, payload.bin), binPaths,
    archiveSha256: payload.sha256, sourceId, registeredAt: new Date().toISOString(),
  };
  const registry = readToolRegistry(toolsDir);
  registry[`${tool.id}@${platform}`] = registryRecord;
  writeToolRegistry(toolsDir, registry);

  // The REA/MCP-hub registration, when the caller wires it (lib/cli.mjs injects the same
  // dep for extensions). A registration failure is recorded, never fatal: the tool IS
  // materialized and in the registry either way, and the conductor's path needs only the
  // binary. The descriptor is returned regardless — it is the tool-calling layer's shape.
  let connector = null;
  if (addConnector) {
    try {
      const r = await addConnector({ kind: 'mcp', name: tool.id, command: registryRecord.binPath, args: [], env: {}, path: dir, extension: tool.id });
      connector = { ok: Boolean(r?.ok), ...(r?.error ? { error: String(r.error).slice(0, 200) } : {}) };
    } catch (e) { connector = { ok: false, error: String(e?.message ?? e).slice(0, 200) }; }
    registryRecord.connector = connector;
    writeToolRegistry(toolsDir, registry);
  }

  return { tool, platform, sourceId, dir, binPath: registryRecord.binPath, binPaths, receipt: existing, registryRecord, descriptor: toolDescriptor(tool, registryRecord), connector };
}
