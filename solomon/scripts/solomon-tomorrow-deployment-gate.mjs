import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const runPackageGates = process.env.SOLOMON_RUN_PACKAGE_GATES === 'true';
const tokenlessEnv = { ...process.env, OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', GOOGLE_API_KEY: '', AZURE_OPENAI_API_KEY: '' };
const gates = [
  ['README_ARCHITECTURE_COVERAGE', null, true],
  ['MISSION_RUNTIME_PROOF', ['npm', 'run', 'solomon:mission-runtime-events-proof'], true],
  ['MISSION_RUNTIME_TEST', ['npm', 'run', 'test:mission-runtime-events'], true],
  ['CONNECTOR_ORCHESTRATION_PROOF', ['npm', 'run', 'solomon:connector-orchestration-proof'], true],
  ['CONNECTOR_ORCHESTRATION_TEST', ['npm', 'run', 'test:connector-orchestration'], true],
  ['MISSION_ACTION_LEDGER_PROOF', ['npm', 'run', 'solomon:mission-action-ledger-proof'], true],
  ['MISSION_ACTION_LEDGER_TEST', ['npm', 'run', 'test:mission-action-ledger'], true],
  ['CONNECTOR_PERMISSION_GRANTS_PROOF', ['npm', 'run', 'solomon:connector-permission-grants-proof'], true],
  ['CONNECTOR_PERMISSION_GRANTS_TEST', ['npm', 'run', 'test:connector-permission-grants'], true],
  ['LOCAL_DEVICE_FALLBACK_PROOF', ['npm', 'run', 'solomon:local-device-fallback-proof'], true],
  ['LOCAL_DEVICE_FALLBACK_TEST', ['npm', 'run', 'test:local-device-fallback-orchestration'], true],
  ['DECISION_CONSOLE_UX_PROOF', ['npm', 'run', 'solomon:decision-console-ux-proof'], true],
  ['DECISION_CONSOLE_UX_TEST', ['npm', 'run', 'test:decision-console-ux-routing'], true],
  ['DECISION_CONSOLE_SHAPESHIFT_PROOF', ['npm', 'run', 'solomon:decision-console-shapeshift-proof'], true],
  ['DECISION_CONSOLE_SHAPESHIFT_TEST', ['npm', 'run', 'test:decision-console-shapeshift'], true],
  ['NATIVE_RUNTIME_READINESS_TEST', ['npm', 'run', 'test:native-runtime-readiness'], true],
  ['VOICE_RUNTIME_CAPTURE_TEST', ['npm', 'run', 'test:voice-runtime-capture'], true],
  ['NORTH_STAR_COMPLETION_PROOF', ['npm', 'run', 'solomon:north-star-completion-stack-proof'], true],
  ['NORTH_STAR_COMPLETION_TEST', ['npm', 'run', 'test:north-star-completion-stack'], true],
  ['PERSONAL_CONSOLE_BRIDGE_PROOF', ['npm', 'run', 'solomon:personal-console-runtime-bridge-proof'], true],
  ['SERVER_BUILD', ['npm', 'run', 'build:server'], true],
  ['APP_BUILD', ['npm', 'run', 'build:app'], true],
  ['SHELL_DASHBOARD_VALIDATION', ['node', '--experimental-sqlite', './server/node_modules/tsx/dist/cli.mjs', 'tests/solomon-os-shell/run.ts'], true],
  ['DATA_LEAKAGE_PROOF', ['npm', 'run', 'solomon:data-leakage-proof'], false, false],
  ['PRIMARY_CONSTANT_AUDIT', ['npm', 'run', 'solomon:primary-constant-audit'], false, false],
  ['PACKAGE_TEST', ['npm', 'run', 'package:test'], false, true],
  ['CLEAN_INSTALL_VALIDATION', ['npm', 'run', 'solomon:validate:clean-install'], false, true],
  ['DEPLOYMENT_RUNTIME_PROOF', ['npm', 'run', 'solomon:deployment-runtime-proof'], false, true],
];

function readmeCoverage() {
  const readme = readFileSync('README.md', 'utf8');
  const required = ['not a chatbot', 'Digital Twin Engine', 'Project Twin', 'Evidence', 'Voice', 'CodeGen', 'Fabrication', 'Connector', 'Truth', 'No fake completion'];
  const missing = required.filter((marker) => !readme.toLowerCase().includes(marker.toLowerCase()));
  return { status: missing.length ? 'FAIL' : 'PASS', summary: missing.length ? `README missing markers: ${missing.join(', ')}` : 'README architecture markers present.' };
}

function runGate([id, command, required, supervisedLaunch = false]) {
  if (id === 'README_ARCHITECTURE_COVERAGE') return { id, required, ...readmeCoverage() };
  if (supervisedLaunch && !runPackageGates) return { id, required, status: 'DEFERRED', summary: 'Packaged-app launch requires an authorized supervised session. Set SOLOMON_RUN_PACKAGE_GATES=true only for that session.' };
  const startedAt = new Date().toISOString();
  const result = spawnSync(command[0], command.slice(1), { env: tokenlessEnv, encoding: 'utf8', maxBuffer: 1024 * 1024 * 12 });
  const completedAt = new Date().toISOString();
  return { id, required, command: command.join(' '), status: result.status === 0 ? 'PASS' : 'FAIL', startedAt, completedAt, exitCode: result.status, stdoutTail: String(result.stdout ?? '').slice(-1200), stderrTail: String(result.stderr ?? '').slice(-1200), summary: result.status === 0 ? 'Gate passed.' : 'Gate failed; deployment is blocked until repaired.' };
}

const results = gates.map(runGate);
const requiredPass = results.filter((gate) => gate.required).every((gate) => gate.status === 'PASS');
const optionalPass = results.filter((gate) => !gate.required).every((gate) => gate.status === 'PASS');
const releaseReady = requiredPass && optionalPass;
const summary = { gateId: 'tomorrow-full-readme-deployment-gate', generatedAt: new Date().toISOString(), requiredPass, optionalPass, releaseReady, publicSaasReady: false, autonomousExecutionReady: false, noFakeReadiness: true, results };
console.log('TOMORROW_DEPLOYMENT_GATE_BEGIN');
console.log(JSON.stringify(summary, null, 2));
console.log('TOMORROW_DEPLOYMENT_GATE_END');
if (!releaseReady) process.exit(1);
