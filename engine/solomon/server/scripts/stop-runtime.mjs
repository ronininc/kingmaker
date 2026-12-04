import { spawnSync } from 'node:child_process';

const TARGET_PORT = 3001;
const TARGET_PATTERN = 'dist/server/src/index.js';

function run(command, args) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function extractIntegers(text) {
  return text
    .split(/[^0-9]+/)
    .map((value) => Number.parseInt(value, 10))
    .filter((value) => Number.isInteger(value) && value > 0);
}

function unique(values) {
  return [...new Set(values)];
}

function killWithPkill() {
  const pkill = run('pkill', ['-f', TARGET_PATTERN]);
  if (pkill.error) {
    console.log(`[stop-runtime] pkill unavailable: ${pkill.error.message}`);
    return [];
  }

  if (![0, 1].includes(pkill.status ?? 1)) {
    console.log(`[stop-runtime] pkill exited with status ${pkill.status ?? 'unknown'}`);
  }

  return [];
}

function windowsPidsByCommandLine() {
  const script = [
    "$matches = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*dist/server/src/index.js*' } | Select-Object -ExpandProperty ProcessId",
    "if ($matches) { $matches -join ' ' }",
  ].join('; ');
  const result = run('powershell', ['-NoProfile', '-Command', script]);
  if (result.error) {
    console.log(`[stop-runtime] PowerShell command lookup unavailable: ${result.error.message}`);
    return [];
  }
  return extractIntegers(result.stdout);
}

function windowsPidsByPort() {
  const script = [
    `$conn = Get-NetTCPConnection -LocalPort ${TARGET_PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess`,
    "if ($conn) { $conn -join ' ' }",
  ].join('; ');
  const result = run('powershell', ['-NoProfile', '-Command', script]);
  if (result.error) {
    console.log(`[stop-runtime] PowerShell port lookup unavailable: ${result.error.message}`);
    return [];
  }
  return extractIntegers(result.stdout);
}

function unixPidsByPort() {
  const lsof = run('lsof', ['-ti', `tcp:${TARGET_PORT}`]);
  if (!lsof.error && [0, 1].includes(lsof.status ?? 1)) {
    return extractIntegers(lsof.stdout);
  }

  const fuser = run('fuser', ['-n', 'tcp', String(TARGET_PORT)]);
  if (!fuser.error && [0, 1].includes(fuser.status ?? 1)) {
    return extractIntegers(fuser.stdout);
  }

  return [];
}

function killWindows(pids) {
  if (pids.length === 0) return;
  const result = run('taskkill', ['/F', '/T', ...pids.flatMap((pid) => ['/PID', String(pid)])]);
  if (result.error) {
    console.log(`[stop-runtime] taskkill unavailable: ${result.error.message}`);
    return;
  }
  if (![0, 128, 255].includes(result.status ?? 1)) {
    console.log(`[stop-runtime] taskkill exited with status ${result.status ?? 'unknown'}`);
  }
}

function killUnix(pids) {
  if (pids.length === 0) return;
  const result = run('kill', ['-TERM', ...pids.map((pid) => String(pid))]);
  if (result.error) {
    console.log(`[stop-runtime] kill unavailable: ${result.error.message}`);
  }
}

function main() {
  if (process.platform === 'win32') {
    const pids = unique([...windowsPidsByCommandLine(), ...windowsPidsByPort()]).filter((pid) => pid !== process.pid);
    if (pids.length === 0) {
      console.log('[stop-runtime] No existing Solomon runtime detected.');
      return;
    }

    console.log(`[stop-runtime] Terminating PIDs: ${pids.join(', ')}`);
    killWindows(pids);
    return;
  }

  killWithPkill();
  const pids = unique(unixPidsByPort()).filter((pid) => pid !== process.pid);
  if (pids.length === 0) {
    console.log('[stop-runtime] No existing Solomon runtime detected.');
    return;
  }

  console.log(`[stop-runtime] Terminating PIDs: ${pids.join(', ')}`);
  killUnix(pids);
}

main();
