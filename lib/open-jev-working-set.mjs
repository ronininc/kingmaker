import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readFile, open, mkdtemp, writeFile, rm, realpath, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { connectArmor } from './armor-connection.mjs';
import { pullOpenJevTensors, validateReleaseTensorManifest } from './open-jev-tensor-pull.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const requireFact = (value, message) => { if (!value) throw new Error(message); };

async function shaFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function fingerprint(info) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
}

async function runAdapter(binary, header, table, prompt, tokens, timeoutMs, signal, context, threads, promptStyle, grammar) {
  return new Promise(resolve => {
    const child = spawn(binary, [header, table, String(tokens), String(context), String(threads), promptStyle, ...(grammar ? [grammar] : [])], {
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      killSignal: 'SIGKILL',
    });
    let error;
    let stdout = '';
    let stderr = '';
    child.on('error', value => { error = value; });
    child.stdout.setEncoding('utf8').on('data', text => { stdout += text; });
    child.stderr.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-512 * 1024); });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    child.on('close', (code, signal) => resolve({ code, signal, error: error?.message, stdout, stderr }));
  });
}

async function bundledAdapter() {
  const directory = fileURLToPath(new URL('../bin/jev-tensors/', import.meta.url));
  const pins = JSON.parse(await readFile(join(directory, 'pins.json'), 'utf8'));
  const adapter = join(directory, 'jev-tensor-slot');
  const library = join(directory, 'libllama.0.dylib');
  requireFact(await shaFile(library) === pins.libllamaSha256, 'Working-set library pin mismatch');
  return { adapter, adapterSha256: pins.adapterSha256, libllamaSha256: pins.libllamaSha256 };
}

export async function openJevWorkingSetReadiness(config) {
  const capabilities = { completeCheckpointRequired: false, tensorAddressable: true,
    placement: 'CPU file-backed tensor slots', quantizedKv: 'q8_0', requiresPinnedManifest: true };
  try {
    const { adapter, adapterSha256 } = config ?? await bundledAdapter();
    requireFact(adapter && /^[a-f0-9]{64}$/.test(adapterSha256) &&
      await shaFile(adapter) === adapterSha256, 'Missing or unpinned working-set adapter');
    return { present: true, ...capabilities };
  } catch (error) {
    return { present: false, ...capabilities, reason: error.message };
  }
}

/** Run a release working set. The complete GGUF is never opened by the adapter. */
export async function runOpenJevWorkingSet({
  release, manifestBytes, manifestSha256, metadata, partsDir, checkpointSource, localHousing = false, tierDir,
  remoteNames = [], adapter, adapterSha256, prompt, tierMode = 'ssd', signal, context = 512, threads = 2, promptStyle = 'raw', grammar, maxTokens = 1, timeoutMs = 120_000,
  withStagedSet,
}) {
  requireFact(grammar === undefined || ['balanced-row/1', 'evidence-plan/1'].includes(grammar), 'Unknown working-set grammar');
  requireFact((typeof withStagedSet === 'function' || typeof prompt === 'string' && prompt.length > 0 && prompt.length <= 32_768) &&
    Number.isInteger(maxTokens) && maxTokens >= 1 && maxTokens <= 768 &&
    Number.isInteger(context) && context >= 128 && context <= 2048 &&
    ['raw', 'gemma', 'granite', 'chatml', 'qwen-no-think', 'qwen-think'].includes(promptStyle) &&
    Number.isInteger(threads) && threads >= 1 && threads <= 8 && Number.isInteger(timeoutMs) && timeoutMs >= 1_000 && timeoutMs <= 600_000, 'Invalid execution budget');
  let libllamaSha256;
  if (adapter === undefined && adapterSha256 === undefined) {
    ({ adapter, adapterSha256, libllamaSha256 } = await bundledAdapter());
  }
  requireFact(/^[a-f0-9]{64}$/.test(adapterSha256) &&
    await shaFile(adapter) === adapterSha256, 'Working-set adapter pin mismatch');
  signal?.throwIfAborted();
  requireFact(!localHousing || (checkpointSource && remoteNames.length === 0),
    'Local housing requires pinned local bytes and no release-network access');
  const { manifest } = validateReleaseTensorManifest(manifestBytes, manifestSha256, release,
    localHousing ? 'kingmaker/local-housing' : undefined);
  const { header, source } = manifest;
  requireFact(['ssd', 'split-parts'].includes(tierMode), 'Unknown tensor placement');
  if (tierMode === 'ssd') {
    const capacity = await statfs(tierDir);
    const required = manifest.tensors.reduce((sum, tensor) => sum + tensor.length, header.length);
    const available = capacity.bavail * capacity.bsize;
    requireFact(available - required >= 2 * 1024 ** 3,
      'Insufficient SSD workspace: ' + required + ' bytes of tensors, ' + available + ' bytes available with a 2 GiB reserve');
  }
  requireFact(metadata.length === header.length && digest(metadata) === header.sha256, 'Metadata header pin mismatch');
  const armor = connectArmor();
  const scanner = armor.modules['scan.mjs'];
  requireFact(typeof scanner.classifyBuffer === 'function' && typeof scanner.dataRecord === 'function',
    'Armor data intake unavailable');
  const start = performance.now();
  const tier = await mkdtemp(join(await realpath(tierDir), 'jev-tensor-set-'));
  const headerPath = join(tier, 'metadata.gguf-header');
  const table = join(tier, 'slots.tsv');
  const parts = new Map();
  try {
    let partOffset = 0;
    if (checkpointSource) {
      requireFact(tierMode === 'ssd' && await shaFile(checkpointSource) === source.sha256,
        'Cached release source hash mismatch');
    }
    for (const part of source.parts) {
      const file = checkpointSource ? await realpath(checkpointSource) : join(await realpath(partsDir), part.name);
      const handle = await open(file, 'r');
      const info = await handle.stat({ bigint: true });
      parts.set(part.name, { file, handle, fingerprint: fingerprint(info), base: checkpointSource ? partOffset : 0 });
      partOffset += part.size;
      requireFact(info.isFile() && info.size === BigInt(checkpointSource ? source.bytes : part.size), 'Pinned part size mismatch');
    }

    const remote = remoteNames.length ? await pullOpenJevTensors({
      release, manifestSha256, manifestBytes: checkpointSource ? manifestBytes : undefined, names: remoteNames,
    }) : { tensors: new Map(), receipt: null };
    const slots = new Map();
    const buffer = Buffer.alloc(4 * 1024 * 1024);
    for (const [index, tensor] of manifest.tensors.entries()) {
      signal?.throwIfAborted();
      const incoming = remote.tensors.get(tensor.name);
      const bytesHash = createHash('sha256');
      const diskTier = tierMode === 'ssd' || incoming || tensor.ranges.length > 1;
      const diskPath = diskTier && join(tier, String(index) + '.tensor');
      const output = diskTier ? await open(diskPath, 'wx', 0o400) : null;
      let probe;
      try {
        if (incoming) {
          bytesHash.update(incoming);
          probe = incoming.subarray(0, 8192);
          await output.writeFile(incoming);
        } else {
          for (const range of tensor.ranges) {
            const { handle, base } = parts.get(range.part);
            for (let at = 0; at < range.length;) {
              const count = Math.min(buffer.length, range.length - at);
              const { bytesRead } = await handle.read(buffer, 0, count, base + range.offset + at);
              requireFact(bytesRead > 0, 'Truncated tensor ' + tensor.name);
              const bytes = buffer.subarray(0, bytesRead);
              probe ??= Buffer.from(bytes.subarray(0, 8192));
              bytesHash.update(bytes);
              if (output) await output.writeFile(bytes);
              at += bytesRead;
            }
          }
        }
      } finally {
        await output?.close();
      }
      const sha256 = bytesHash.digest('hex');
      requireFact(sha256 === tensor.sha256, 'Tensor hash mismatch for ' + tensor.name);
      requireFact(scanner.classifyBuffer(probe) === 'data' &&
        scanner.dataRecord(sha256).target_sha256 === sha256, 'Armor refused tensor ' + tensor.name);
      const first = tensor.ranges[0];
      slots.set(tensor.name, {
        path: diskPath || parts.get(first.part).file, offset: diskTier ? 0 : first.offset,
        bytes: tensor.length, sha256, source: incoming ? 'release-range' : 'verified-local-part',
      });
    }
    async function verifyParts() {
      for (const part of parts.values()) {
        requireFact(part.fingerprint === fingerprint(await stat(part.file, { bigint: true })),
          'Part changed while in use');
      }
    }
    await verifyParts();
    const rows = [...slots].map(([name, slot]) => [name, slot.path, slot.offset, slot.bytes]);
    requireFact(rows.every(row => row.every(field => !/[\r\n\t]/.test(String(field)))), 'Invalid tensor table field');
    await writeFile(headerPath, metadata, { mode: 0o400 });
    await writeFile(table, rows.map(row => row.join('\t')).join('\n') + '\n', { mode: 0o400 });
    const stagingMs = Math.round(performance.now() - start);
    let attempt = 0;
    let active = false;
    let sessionOpen = true;
    const execute = async ({ prompt, grammar, signal: attemptSignal = signal, maxTokens = 1 }) => {
      requireFact(sessionOpen && !active, 'The staged working set is closed or already executing');
      requireFact(typeof prompt === 'string' && prompt.length > 0 && prompt.length <= 32_768 &&
        Number.isInteger(maxTokens) && maxTokens > 0 && maxTokens <= 768 &&
        (grammar === undefined || ['balanced-row/1', 'evidence-plan/1'].includes(grammar)), 'Invalid staged execution request');
      active = true;
      try {
        await verifyParts();
        const executionStart = performance.now();
        const execution = await runAdapter(adapter, headerPath, table, prompt, maxTokens, timeoutMs, attemptSignal, context, threads, promptStyle, grammar);
        await verifyParts();
        const names = [...new Set([...execution.stderr.matchAll(/^JEV_SLOT (\S+) \d+$/gm)].map(match => match[1]))];
        const consumed = names.map(name => ({ name, bytes: slots.get(name)?.bytes, source: slots.get(name)?.source }));
        const tokenTimes = [...execution.stderr.matchAll(/^JEV_TOKEN (\d+) (\d+)$/gm)].map(row => Number(row[2]));
        const measuredDecodeRate = tokenTimes.length > 1 && tokenTimes.at(-1) > tokenTimes[0]
          ? 1000 * (tokenTimes.length - 1) / (tokenTimes.at(-1) - tokenTimes[0]) : null;
        const receipt = {
          schema: 'open-jev.working-set/1', model: manifest.model, quant: source.quant, manifestSha256,
          adapterSha256, libllamaSha256, pull: remote.receipt, placement: 'CPU file-backed tensor slots', tierMode,
          tokenTimes, measuredDecodeRate,
          metadataTranslation: execution.stderr.split('\n').filter(line => line.startsWith('JEV_TRANSLATION ')),
          grammar: { requested: grammar ?? null, applied: execution.stderr.match(/^JEV_GRAMMAR (\S+)$/m)?.[1] ?? null },
          stagingMs: attempt++ === 0 ? stagingMs : 0,
          policy: { context, threads, promptStyle, key: 'q8_0', value: 'q8_0', flashAttention: true, embeddedTemplate: 'disabled' },
          actualCache: execution.stderr.split('\n').filter(line => /K \(q8_0\).*V \(q8_0\)/.test(line)),
          completeCheckpointInput: false, selectedCount: slots.size, consumed,
          selectedBytes: [...slots.values()].reduce((sum, slot) => sum + slot.bytes, 0),
          workingBytes: consumed.reduce((sum, slot) => sum + (slot.bytes ?? 0), 0),
          tierBytes: [...slots.values()].filter(slot => slot.path.startsWith(tier + '/')).reduce((sum, slot) => sum + slot.bytes, 0),
          elapsedMs: Math.round(performance.now() - start), executionMs: Math.round(performance.now() - executionStart),
          armorVersion: armor.info.version,
        };
        return { ...execution, receipt };
      } finally { active = false; }
    };
    try {
      return await (withStagedSet ? withStagedSet(execute) : execute({ prompt, grammar, signal, maxTokens }));
    } finally { sessionOpen = false; }
  } finally {
    for (const part of parts.values()) await part.handle.close();
    await rm(tier, { recursive: true, force: true });
  }
}
