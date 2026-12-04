// server-runner.mjs — the production light server from the tree, over harness state.
// Env: VOICE_PROOF_PORT, VOICE_PROOF_STATE (light state dir), VOICE_PROOF_MODELS (store).
import { createLightRuntimeServer, listenLightRuntime } from '/home/hatch/workspace/kingmaker-4.4/work/merged-tree/light-runtime/server.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const assetsDir = '/home/hatch/workspace/kingmaker-4.4/work/merged-tree/light-runtime';
const stateDir = process.env.VOICE_PROOF_STATE;
const engineStateDir = mkdtempSync(join(tmpdir(), 'voice-proof-engine-')); // no engine: native fallback honestly unavailable
const server = createLightRuntimeServer({
  assetsDir, stateDir, profileDir: engineStateDir, engineStateDir,
  env: { ...process.env, KINGMAKER_LIGHT_VOICE_MODELS: process.env.VOICE_PROOF_MODELS },
});
const addr = await listenLightRuntime(server, Number(process.env.VOICE_PROOF_PORT || 8941));
console.log(`voice-proof server on http://127.0.0.1:${addr.port} (state: ${stateDir})`);
