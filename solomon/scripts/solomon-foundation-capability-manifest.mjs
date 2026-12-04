import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { resolveCad } from './lib/cad-candidates.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = path.join(ROOT, 'desktop', 'build');
const OUT = path.join(BUILD, 'foundation-capabilities.json');
const ENGINE_CATALOG = path.join(ROOT, 'contracts', 'solomon-engine-catalog.json');
const has = (relative) => existsSync(path.join(ROOT, relative));
const staged = (relative) => existsSync(path.join(BUILD, relative));
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const canonicalize = (value) => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, canonicalize(child)]));
  return value;
};
const canonicalSha256 = (value) => createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
const command = (...candidates) => candidates.find((candidate) => existsSync(candidate)) ?? null;

const voiceManifestPath = path.join(BUILD, 'voice-runtime', 'manifest.json');
const managedDimos = path.join(os.homedir(), 'Library', 'Application Support', 'solomon-desktop', 'runtimes', 'dimos-venv', 'bin', 'dimos');
const managedCliHub = process.env.SOLOMON_CLI_HUB_BIN || path.join(process.env.SOLOMON_UPSTREAM_ROOT || path.join(os.homedir(), 'Projects', 'TSS', '.solomon-upstreams'), 'venv-cli-anything', process.platform === 'win32' ? 'Scripts/cli-hub.exe' : 'bin/cli-hub');
const managedPlaywright = path.join(os.homedir(), 'Library', 'Application Support', 'solomon-desktop', 'runtimes', 'playwright-browsers');
const openScad = resolveCad('openscad');
const freeCad = resolveCad('freecad');
const blender = resolveCad('blender');
const godot = command('/opt/homebrew/bin/godot', '/Applications/Godot.app/Contents/MacOS/Godot');
const xcode = existsSync('/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild');
const dimosObservationWired = has('server/src/spatial/dimos-scene-adapter.ts') && has('server/src/routes/spatial.ts');
let voice = null;
try { voice = JSON.parse(readFileSync(voiceManifestPath, 'utf8')); } catch { /* absent is represented below */ }
const engineCatalog = JSON.parse(readFileSync(ENGINE_CATALOG, 'utf8'));

const capabilities = [
  { id: 'voice.wake', label: 'Wake word', present: Boolean(voice?.sidecar), wired: true, packaged: staged('voice-runtime/solomon-wake-spotter'), proof: 'INSTALLED_PROOF_REQUIRED' },
  { id: 'voice.vad', label: 'Voice activity detection', present: Boolean(voice?.stt?.vadModel), wired: true, packaged: staged('voice-runtime/models/vad/ggml-silero-v5.1.2.bin'), proof: 'INSTALLED_PROOF_REQUIRED' },
  { id: 'voice.stt', label: 'Speech to text', present: Boolean(voice?.stt), wired: true, packaged: staged('voice-runtime/stt/whisper-cli'), proof: 'INSTALLED_PROOF_REQUIRED' },
  { id: 'voice.tts', label: 'Speech output', present: Boolean(voice?.tts), wired: true, packaged: staged('voice-runtime/tts/solomon-kokoro-tts/solomon-kokoro-tts'), proof: 'INSTALLED_PROOF_REQUIRED', note: 'macOS hot path uses the system say service; Kokoro remains packaged fallback.' },
  { id: 'voice.speaker', label: 'Speaker personalization', present: Boolean(voice?.speaker), wired: true, packaged: staged('voice-runtime/speaker/solomon-speaker-id') && staged('voice-runtime/models/speaker-id/speaker-embedding-campplus-zh-en.onnx'), proof: 'INSTALLED_PROOF_REQUIRED' },
  { id: 'guardrails.nemo', label: 'NeMo semantic guardrails', present: staged('guardrails-runtime/solomon-guardrails'), wired: true, packaged: staged('guardrails-runtime/solomon-guardrails') && staged('guardrails-config/config.yml'), proof: 'INSTALLED_PROOF_REQUIRED' },
  { id: 'reasoning.ollama', label: 'Ollama local reasoner', present: true, wired: true, packaged: false, proof: 'INSTALLED_PROOF_REQUIRED', note: 'Ollama is the inference executable; bootstrap provisions its weights into Solomon-managed runtime storage.' },
  { id: 'render.godot', label: 'Godot Twin Renderer project', present: has('godot/solomon-twin-renderer/project.godot') && Boolean(godot), wired: has('server/src/spatial/spatial-godot-adapter.ts'), packaged: staged('runtime/godot/solomon-twin-renderer/project.godot'), proof: 'INSTALLED_RENDER_PROOF_REQUIRED', note: 'The renderer project is packaged; the Godot executable remains a pinned external host dependency.' },
  { id: 'spatial.solomon', label: 'Solomon spatial exploration loop', present: has('server/src/spatial/spatial-exploration-engine.ts'), wired: true, packaged: staged('runtime/server/index.mjs'), proof: 'INSTALLED_WORKFLOW_PROOF_REQUIRED' },
  { id: 'spatial.dimos', label: 'dimensionalOS upstream adapter', present: existsSync(managedDimos), wired: has('server/src/runtime/dimos-runtime.ts') && dimosObservationWired, packaged: false, proof: 'EXTERNAL_RUNTIME_HEALTH_REQUIRED', note: 'Managed Python 3.12 runtime with read-only MCP inventory and an observation-to-scene adapter. Physical actions remain behind Solomon governance.' },
  { id: 'automation.cli-anything', label: 'CLI-Anything agent-native software hub', present: existsSync(managedCliHub), wired: has('server/src/runtime/cli-anything-runtime.ts'), packaged: false, proof: 'GOVERNED_WORKFLOW_PROOF_REQUIRED', note: 'Full downstream harness control after Solomon authorizes the workflow. CLI-Anything has no reciprocal authority into Solomon.' },
  { id: 'fabrication.cad', label: 'OpenSCAD / FreeCAD / Blender toolchain', present: Boolean(openScad && freeCad && blender), wired: has('server/src/runtime/fabrication-toolchain.ts'), packaged: false, proof: 'EXTERNAL_RUNTIME_HEALTH_REQUIRED', note: 'Bounded OpenSCAD enclosure generation is wired; FreeCAD and Blender are detected engineering/render adapters. Manufacturing is never implied.' },
  { id: 'browser.automation', label: 'Structured browser automation', present: existsSync(managedPlaywright), wired: has('server/src/runtime/playwright-browser-runtime.ts'), packaged: staged('playwright-browsers/solomon-runtime-manifest.json'), proof: 'INSTALLED_WORKFLOW_PROOF_REQUIRED', note: 'Pinned Playwright Chromium is packaged for isolated DOM/text/link observation and evidence screenshots; no persistent browser profile or silent writes.' },
  { id: 'device.macos', label: 'macOS native control bridge', present: has('server/src/runtime/native-control/macos-control-foundation.ts'), wired: true, packaged: staged('runtime/server/index.mjs'), proof: 'OS_PERMISSIONS_AND_INSTALLED_PROOF_REQUIRED' },
  { id: 'release.xcode', label: 'Full Xcode release toolchain', present: xcode, wired: true, packaged: false, proof: xcode ? 'EXTERNAL_RUNTIME_HEALTH_REQUIRED' : 'MANUAL_ADMIN_INSTALL_REQUIRED', note: xcode ? 'Full Xcode is installed; signing identities and notarization still require release proof.' : 'Apple requires an interactive App Store/admin installation. Command Line Tools alone cannot sign and notarize the full release.' },
];

mkdirSync(BUILD, { recursive: true });
const payload = {
  schemaVersion: 'solomon-foundation-capabilities-v1',
  generatedAt: new Date().toISOString(),
  source: 'desktop packaging stage',
  engineInstallation: {
    catalogSchemaVersion: engineCatalog.schemaVersion,
    catalogDigest: canonicalSha256(engineCatalog),
    defaultProfile: engineCatalog.defaultProfile,
    defaultSelectedEngineIds: engineCatalog.engines.map((engine) => engine.id),
    governedCoreEngineIds: engineCatalog.engines.filter((engine) => engine.required).map((engine) => engine.id),
    ownershipModel: 'SOLOMON_OWNED_CAPABILITIES_WITH_MANAGED_DEPENDENCIES',
  },
  definitions: {
    present: 'Source or staged dependency exists.',
    wired: 'A Solomon execution path calls the capability.',
    packaged: 'The package contains the required internal artifact; external dependencies are explicitly marked.',
    proof: 'Installed-product proof state. Packaging never upgrades this field to proven.',
  },
  capabilities,
};
writeFileSync(OUT, JSON.stringify(payload, null, 2));
writeFileSync(`${OUT}.sha256`, `${sha256(OUT)}  foundation-capabilities.json\n`);
console.log(`[foundation] wrote ${OUT}`);
