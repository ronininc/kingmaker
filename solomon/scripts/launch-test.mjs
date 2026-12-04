import { spawnSync } from 'node:child_process';
import { describeSpawnFailure, runNpmOrExit } from './lib/npm-command.mjs';
const tests = [
  'tests/command-runtime-smoke/run.ts','tests/connector-runtime/run.ts','tests/github-readonly-connector/run.ts','tests/engineering-suite/run.ts','tests/google-workspace-suite/run.ts','tests/operations-intelligence/run.ts','tests/temporal-intelligence/run.ts','tests/solomon-os-shell/run.ts','tests/solomon-workspace-state-machine/run.ts','tests/kingmaker-ui-convergence/run.ts','tests/voice-lifecycle-fence/run.ts','tests/voice-inspection-selection/run.ts','tests/voice-weather-graph/run.ts','tests/voice-spoken-rail/run.ts','tests/active-evidence-acquisition/run.ts','tests/release-candidate/run.ts','tests/digital-twin-runtime/run.ts','tests/evidence-dashboard-visual/run.ts','tests/evidence-governed-runtime/run.ts','tests/execution-runtime/run.ts','tests/launch-route-hardening/run.ts','tests/launch-persistence-recovery/run.ts','tests/launch-workspace-qa/run.ts','tests/launch-smoke/run.ts','tests/live-workspace-frontend/run.ts','tests/live-workspace-runtime/run.ts','tests/perception-runtime/run.ts','tests/policy-runtime/run.ts','tests/reality-construction/run.ts','tests/runtime-orchestrator/run.ts','tests/verification-runtime/run.ts'
];
// Every step reports WHY it failed (spawn error, signal, or exit status) — a
// failed spawn has status null, and exiting on that without printing
// result.error made launch:test die silently on Windows (npm is npm.cmd there).
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: false, ...options });
  const failure = describeSpawnFailure(result, `${command} ${args.join(' ')}`);
  if (failure) {
    console.error(`[launch:test] ${failure}`);
    process.exit(typeof result.status === 'number' && result.status !== 0 ? result.status : 1);
  }
}
runNpmOrExit(['--prefix', 'server', 'run', 'build']);
runNpmOrExit(['--prefix', 'app', 'run', 'build']);
for (const test of tests) run(process.execPath, ['--experimental-sqlite', './server/node_modules/tsx/dist/cli.mjs', test]);
run(process.execPath, ['--experimental-sqlite', './server/node_modules/tsx/dist/cli.mjs', 'scripts/launch-health-report.ts'], { env: { ...process.env, LAUNCH_TESTS_RUN: tests.join(',') } });
run('git', ['diff', '--check']);
