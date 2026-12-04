import { existsSync, readFileSync } from 'node:fs';
const assert = (condition, message) => { if (!condition) throw new Error(message); };
for (const file of ['scripts/solomon-tomorrow-deployment-gate.mjs','docs/TOMORROW_DEPLOYMENT_GATE.md','package.json']) assert(existsSync(file), `missing ${file}`);
const all = ['scripts/solomon-tomorrow-deployment-gate.mjs','docs/TOMORROW_DEPLOYMENT_GATE.md','package.json'].map((file) => readFileSync(file, 'utf8')).join('\n');
for (const marker of ['TOMORROW_DEPLOYMENT_GATE_BEGIN','README_ARCHITECTURE_COVERAGE','MISSION_RUNTIME_PROOF','CONNECTOR_ORCHESTRATION_PROOF','NORTH_STAR_COMPLETION_PROOF','SHELL_DASHBOARD_VALIDATION','SOLOMON_RUN_PACKAGE_GATES','publicSaasReady: false','autonomousExecutionReady: false','solomon:tomorrow-deployment-gate']) assert(all.includes(marker), `missing ${marker}`);
console.log('tomorrow deployment gate test passed');
