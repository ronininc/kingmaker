#!/usr/bin/env node
import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveVoiceTranscription } from '../lib/parakeet-runtime.mjs';

// The engine build owns these resources. sol-ghost is deliberately separate: it
// comes from the signature/hash-verified Kingmaker payload after this check.
export const ENGINE_RUNTIME_COMPONENTS = Object.freeze([
  'kingmaker-runtime',
  'voice-runtime',
  'guardrails-runtime',
  'guardrails-config',
  'agent-runtime',
  'knowledge-runtime',
  'playwright-browsers',
  'chrome-connector',
  'app.asar',
]);

export const REQUIRED_RUNTIMES = Object.freeze([...ENGINE_RUNTIME_COMPONENTS, 'sol-ghost']);

// Markers are files the product actually opens, not sentinel files made only to
// satisfy packaging. Generic components must additionally contain a real file.
export const COMPONENT_MARKERS = Object.freeze({
  'kingmaker-runtime': Object.freeze(['server/index.mjs', 'app/dist/index.html']),
  'voice-runtime': Object.freeze(['stt/whisper-cli', 'models/stt/ggml-base.bin']),
  'app.asar': Object.freeze(['desktop/headless-server.mjs']),
});

function realFiles(root, relative = '') {
  const dir = relative ? join(root, relative) : root;
  const found = [];
  for (const name of readdirSync(dir)) {
    const rel = relative ? `${relative}/${name}` : name;
    const st = lstatSync(join(root, rel));
    if (st.isSymbolicLink()) {
      let target;
      try { target = realpathSync(join(root, rel)); } catch { throw new Error(`broken runtime symlink: ${rel}`); }
      const inside = relativePath(realpathSync(root), target);
      if (inside === '..' || inside.startsWith('../')) throw new Error(`runtime symlink escapes component: ${rel}`);
      found.push(rel);
      continue;
    }
    if (!st.isDirectory() && !st.isFile()) throw new Error(`unsafe runtime entry: ${rel}`);
    if (st.isDirectory()) found.push(...realFiles(root, rel));
    else found.push(rel);
  }
  return found;
}

const relativePath = (root, target) => relative(resolve(root), resolve(target));

// Electron packages this component either as an unpacked directory or a sealed ASAR.
function verifyPackedHeadlessMarker(path, bytes) {
  const fail = () => { throw new Error('invalid packed app.asar headless runtime marker'); };
  const fd = openSync(path, 'r');
  try {
    const top = Buffer.alloc(16);
    if (readSync(fd, top, 0, top.length, 0) !== top.length || top.readUInt32LE(0) !== 4) fail();
    const packLength = top.readUInt32LE(4);
    const headerLength = top.readUInt32LE(12);
    const dataStart = 8 + packLength;
    if (headerLength < 2 || headerLength > 8 * 1024 * 1024 ||
        dataStart > bytes || 16 + headerLength > dataStart ||
        top.readUInt32LE(8) + 4 !== packLength) fail();
    const header = Buffer.alloc(headerLength);
    if (readSync(fd, header, 0, header.length, 16) !== header.length) fail();
    let entry;
    try { entry = JSON.parse(header.toString('utf8')).files?.desktop?.files?.['headless-server.mjs']; } catch { fail(); }
    if (!entry || entry.unpacked || entry.link ||
        typeof entry.offset !== 'string' || !/^\d{1,15}$/.test(entry.offset) ||
        !Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size > 8 * 1024 * 1024 ||
        entry.integrity?.algorithm !== 'SHA256' || !/^[a-f0-9]{64}$/.test(entry.integrity.hash ?? '')) fail();
    const offset = Number(entry.offset);
    if (offset > bytes - dataStart || entry.size > bytes - dataStart - offset) fail();
    const data = Buffer.alloc(entry.size);
    if (readSync(fd, data, 0, data.length, dataStart + offset) !== data.length ||
        createHash('sha256').update(data).digest('hex') !== entry.integrity.hash) fail();
    return data;
  } finally { closeSync(fd); }
}

export function readVerifiedHeadlessRuntime(resources) {
  const path = join(resolve(resources),'app.asar');
  const st = lstatSync(path);
  if (st.isFile()) return verifyPackedHeadlessMarker(path,st.size);
  if (!st.isDirectory()) throw new Error('unsafe app.asar runtime component');
  const desktop = join(path,'desktop');
  if (!lstatSync(desktop).isDirectory()) throw new Error('unsafe unpacked headless runtime directory');
  const target=join(desktop,'headless-server.mjs');
  const marker=lstatSync(target);
  if(!marker.isFile()||!marker.size||marker.size>8*1024*1024) throw new Error('unsafe unpacked headless runtime marker');
  return readFileSync(target);
}

export function validateEngineRuntimeClosure(root) {
  root = resolve(root);
  for (const component of ENGINE_RUNTIME_COMPONENTS) {
    const path = join(root, component);
    let st;
    try { st = lstatSync(path); } catch { throw new Error(`engine resource tree is incomplete: missing ${component}`); }
    if (st.isSymbolicLink() || (!st.isDirectory() && !st.isFile())) throw new Error(`engine resource component is unsafe: ${component}`);
    if (component === 'app.asar' && st.isFile()) { readVerifiedHeadlessRuntime(root); continue; }
    let markers=COMPONENT_MARKERS[component] ?? [];
    if (component==='voice-runtime') {
      const manifest=join(path,'manifest.json');
      let m={};
      let manifestStat;
      try { manifestStat=lstatSync(manifest); } catch (e) { if(e.code!=='ENOENT')throw e; }
      if(manifestStat) {
        if(!manifestStat.isFile()||!manifestStat.size||manifestStat.size>65536) throw new Error('Invalid voice runtime manifest');
        try { m=JSON.parse(readFileSync(manifest,'utf8')); }
        catch { throw new Error('Invalid voice runtime manifest'); }
        if(!m||typeof m!=='object'||Array.isArray(m))throw new Error('Invalid voice runtime manifest');
      }
      if (Object.hasOwn(m,'parakeetV3')) {
        if (resolveVoiceTranscription({root:path}).engine!=='parakeet-v3') throw new Error('Declared Parakeet v3 does not have its pinned, local PCM helper and model');
        markers=['stt/kingmaker-parakeet','tts/kokoro-ane-server','models/fluid-audio/parakeet-tdt-0.6b-v3/parakeet-source-receipt.json'];
      }
    }
    for (const marker of markers) {
      let markerStat;
      try { markerStat = lstatSync(join(path, marker)); } catch { throw new Error(`engine resource tree is incomplete: missing ${component}/${marker}`); }
      if (!markerStat.isFile() || markerStat.isSymbolicLink() || markerStat.size === 0) throw new Error(`engine runtime marker is not a nonempty regular file: ${component}/${marker}`);
    }
    if (component==='app.asar') readVerifiedHeadlessRuntime(root);
    const files = st.isFile() ? [component] : realFiles(path);
    if (!files.length) throw new Error(`engine resource component is empty: ${component}`);
  }
  return { root, components: [...ENGINE_RUNTIME_COMPONENTS] };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = validateEngineRuntimeClosure(process.argv[2] ?? '');
    console.log(`verified ${result.components.length} engine runtime components at ${result.root}`);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}
