// North Star security posture proof (item 7).
//
// Static regression guard for the Electron + sidecar security posture touched by
// this North Star work: context-isolated allowlisted preload IPC, no raw
// ipcRenderer/process/require in the renderer, subprocess sidecars spawned
// without a shell, and new routes that never leak process.env/secrets.

import { readFileSync, existsSync } from 'node:fs';

const assert = (c, m) => { if (!c) throw new Error(m); };
const read = (f) => { assert(existsSync(f), `missing ${f}`); return readFileSync(f, 'utf8'); };

// 1. Electron main: hardened webPreferences.
const main = read('desktop/main.mjs');
assert(main.includes('contextIsolation: true'), 'contextIsolation must be true');
assert(main.includes('nodeIntegration: false'), 'nodeIntegration must be false');
assert(!/webSecurity:\s*false/.test(main), 'webSecurity must not be disabled');
assert(!/nodeIntegrationInWorker:\s*true/.test(main), 'nodeIntegrationInWorker must not be true');
assert(!/enableRemoteModule:\s*true/.test(main), 'remote module must not be enabled');

// 2. Preload: typed, allowlisted, frozen contextBridge; no raw ipcRenderer/process leak.
const preload = read('desktop/preload.mjs');
assert(preload.includes('contextBridge.exposeInMainWorld'), 'preload must use contextBridge');
assert(preload.includes('ALLOWED_INVOKE'), 'preload must allowlist IPC channels');
assert(preload.includes('Object.freeze'), 'exposed surface must be frozen');
// The bridge must not hand the renderer the raw ipcRenderer, process, or require.
assert(!/exposeInMainWorld\([^)]*ipcRenderer/.test(preload.replace(/\s+/g, ' ')), 'must not expose raw ipcRenderer');
assert(!preload.includes("exposeInMainWorld('process'") && !/process\.env/.test(preload), 'must not expose process/env');

// 3. Voice sidecar: subprocesses spawned WITHOUT a shell (no shell injection),
//    with timeouts, and no eval.
const sidecar = read('server/src/runtime/voice/local-voice-sidecar.ts');
assert(sidecar.includes("import { spawn }"), 'sidecar uses child_process.spawn');
assert(!/shell:\s*true/.test(sidecar), 'sidecar must not spawn with shell: true');
assert(!/\beval\(/.test(sidecar), 'sidecar must not eval');
assert(sidecar.includes('SIGKILL') && sidecar.includes('timeoutMs'), 'sidecar must supervise with a timeout/kill');
assert(/network at inference/i.test(sidecar), 'sidecar documents no-network inference');

// 4. New readiness/sidecar routes must not serialize process.env or secrets.
for (const routeFile of [
  'server/src/routes/connector-capability-readiness.ts',
  'server/src/routes/grounded-response.ts',
  'server/src/routes/grounded-proposal.ts',
  'server/src/routes/voice-sidecar.ts',
  'server/src/routes/grounded-godot.ts',
]) {
  const src = read(routeFile);
  assert(!/res\.json\([^)]*process\.env/.test(src.replace(/\s+/g, ' ')), `${routeFile} must not return process.env`);
  assert(!/JSON\.stringify\(process\.env/.test(src), `${routeFile} must not stringify process.env`);
}

// 5. Server binds loopback-safe (enforced at boot).
const index = read('server/src/index.ts');
assert(index.includes('assertSafeRuntimeBindHost'), 'server must assert a safe (loopback) bind host');

console.log('NORTH_STAR_SECURITY_PROOF PASS');
