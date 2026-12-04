import { spawn } from 'node:child_process';

const DEFAULT_RUNTIME_URL = 'http://127.0.0.1:3001/api/runtime-build-info';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseMacWindowState(output) {
  const values = String(output ?? '').trim().split(',').map((value) => value.trim().toLowerCase());
  if (values.length < 2) return null;
  return { minimized: values[0] === 'true', main: values[1] === 'true' };
}

export async function probeRuntimeIdentity({
  fetchImpl = globalThis.fetch,
  runtimeUrl = DEFAULT_RUNTIME_URL,
  timeoutMs = 5_000,
} = {}) {
  try {
    const response = await fetchImpl(runtimeUrl, { signal: AbortSignal.timeout(timeoutMs) });
    const envelope = await response.json();
    const info = envelope?.data ?? envelope;
    return {
      reachable: true,
      ok: response.ok,
      buildId: info?.buildId ?? info?.buildIdentity?.buildId ?? null,
      sourceRef: info?.sourceRef ?? info?.gitCommit ?? info?.buildIdentity?.sourceRef ?? null,
    };
  } catch (error) {
    return {
      reachable: false,
      ok: false,
      buildId: null,
      sourceRef: null,
      diagnostic: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function waitForExactRuntime({
  expectedBuildId,
  expectedSourceRef,
  fetchImpl = globalThis.fetch,
  runtimeUrl = DEFAULT_RUNTIME_URL,
  timeoutMs = 120_000,
  intervalMs = 350,
}) {
  const deadline = Date.now() + timeoutMs;
  let lastReason = 'runtime has not responded';
  while (Date.now() < deadline) {
    try {
      const response = await fetchImpl(runtimeUrl, { signal: AbortSignal.timeout(5_000) });
      const envelope = await response.json();
      const info = envelope?.data ?? envelope;
      const actualBuildId = info?.buildId ?? info?.buildIdentity?.buildId;
      const actualSourceRef = info?.sourceRef ?? info?.gitCommit ?? info?.buildIdentity?.sourceRef;
      if (!response.ok) {
        lastReason = `runtime returned HTTP ${response.status}`;
      } else if (actualBuildId !== expectedBuildId || actualSourceRef !== expectedSourceRef) {
        lastReason = `runtime identity is ${actualBuildId ?? 'unknown'}/${actualSourceRef ?? 'unknown'}`;
      } else {
        return { ...info, buildId: actualBuildId, sourceRef: actualSourceRef };
      }
    } catch (error) {
      lastReason = error instanceof Error ? error.message : String(error);
    }
    await delay(intervalMs);
  }
  throw new Error(`Exact packaged runtime did not become healthy within ${timeoutMs}ms: ${lastReason}`);
}

function run(command, args, { cwd, allowFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0 || allowFailure) resolve({ code, stdout, stderr });
      else reject(new Error(`${command} exited ${code}: ${stderr.trim() || stdout.trim() || 'no diagnostic'}`));
    });
  });
}

async function verifyMacWindow({ cwd }) {
  const result = await run('osascript', [
    '-e',
    'tell application "System Events" to tell process "Solomon" to return {value of attribute "AXMinimized" of window 1, value of attribute "AXMain" of window 1}',
  ], { cwd, allowFailure: true });
  if (result.code !== 0) {
    const diagnostic = result.stderr.trim();
    if (/not authorized|not permitted|assistive access|-1743/i.test(diagnostic)) {
      return { state: 'UNVERIFIED_ACCESSIBILITY_PERMISSION', diagnostic: diagnostic || null };
    }
    throw new Error(`Solomon window verification failed: ${diagnostic || 'no window response'}`);
  }
  const state = parseMacWindowState(result.stdout);
  if (!state) throw new Error(`Solomon window state could not be parsed: ${result.stdout.trim() || 'empty response'}`);
  if (state.minimized || !state.main) {
    throw new Error(`Solomon is healthy but its window is not restored (minimized=${state.minimized}, main=${state.main}).`);
  }
  return { state: 'VISIBLE_MAIN_WINDOW_VERIFIED', ...state };
}

async function waitForMacWindow({ cwd, timeoutMs = 30_000 }) {
  const activate = await run('osascript', ['-e', 'tell application id "com.ronin.solomon" to activate'], { cwd, allowFailure: true });
  if (activate.code !== 0 && !/not running|-600/i.test(activate.stderr)) {
    throw new Error(`Could not activate Solomon: ${activate.stderr.trim() || `osascript exited ${activate.code}`}`);
  }
  const deadline = Date.now() + timeoutMs;
  let lastError = 'Solomon has not created a window yet.';
  while (Date.now() < deadline) {
    try {
      return await verifyMacWindow({ cwd });
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(350);
  }
  throw new Error(`Solomon window did not become visible and main within ${timeoutMs}ms: ${lastError}`);
}

async function waitForMacProcessExit({ executablePath, cwd, timeoutMs = 30_000 }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await run('pgrep', ['-f', executablePath], { cwd, allowFailure: true });
    if (result.code === 1) return;
    if (result.code !== 0) throw new Error(`Could not inspect the existing Solomon process: ${result.stderr.trim() || `pgrep exited ${result.code}`}`);
    await delay(500);
  }
  throw new Error('The existing windowless Solomon process did not exit after a graceful quit request.');
}

async function restartMacRuntime({ packaged, stamp, cwd, recovery }) {
  const quit = await run('osascript', ['-e', 'tell application id "com.ronin.solomon" to quit'], { cwd, allowFailure: true });
  if (quit.code !== 0 && !/not running|-600/i.test(quit.stderr)) {
    throw new Error(`Could not request a graceful Solomon restart: ${quit.stderr.trim() || `osascript exited ${quit.code}`}`);
  }
  await waitForMacProcessExit({ executablePath: packaged.exePath, cwd });
  await run('open', [packaged.installDir], { cwd });
  const runtime = await waitForExactRuntime({ expectedBuildId: stamp.buildId, expectedSourceRef: stamp.sourceRef });
  const window = await waitForMacWindow({ cwd });
  return { runtime, window: { ...window, recovery } };
}

export async function launchExactPackagedRuntime({ packaged, stamp, cwd, platform = process.platform }) {
  if (platform === 'darwin') {
    const resident = await probeRuntimeIdentity();
    if (resident.reachable && resident.ok
      && (resident.buildId !== stamp.buildId || resident.sourceRef !== stamp.sourceRef)) {
      return restartMacRuntime({ packaged, stamp, cwd, recovery: 'GRACEFUL_VERSION_RESTART' });
    }
    await run('open', [packaged.installDir], { cwd });
  } else {
    const child = spawn(packaged.exePath, [], { cwd, detached: true, stdio: 'ignore' });
    child.unref();
  }

  const runtime = await waitForExactRuntime({
    expectedBuildId: stamp.buildId,
    expectedSourceRef: stamp.sourceRef,
  });

  let window = { state: 'NOT_APPLICABLE' };
  if (platform === 'darwin') {
    // A second open is deliberate: Electron's second-instance handler restores an
    // already-resident minimized/windowless Solomon instead of silently no-oping.
    await run('open', [packaged.installDir], { cwd });
    try {
      window = await waitForMacWindow({ cwd });
    } catch (error) {
      const recovered = await restartMacRuntime({ packaged, stamp, cwd, recovery: 'GRACEFUL_WINDOWLESS_RESTART' });
      return recovered;
    }
  }
  return { runtime, window };
}
