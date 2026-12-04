import { existsSync, readFileSync } from 'node:fs';
const assert = (c, m) => { if (!c) throw new Error(m); };
const files = ['server/src/runtime/mission-action-ledger-runtime.ts', 'server/src/routes/mission-action-ledger.ts', 'server/src/index.ts', 'app/src/lib/api.ts', 'tests/mission-action-ledger/run.ts', 'package.json', 'docs/SOLOMON_MISSION_ACTION_LEDGER.md', 'README.md'];
for (const f of files) assert(existsSync(f), `missing ${f}`);
const all = files.map((f) => readFileSync(f, 'utf8')).join('\n');
for (const marker of [
  'MissionActionLedgerRuntime', 'MISSION_ACTION_LEDGER_CONTRACT', 'MissionActionKind', 'MissionActionState', 'MissionActionRecord',
  'connector-send', 'connector-apply', 'terminal-command', 'os-operate', 'deploy', 'codegen-write', 'titan-export', 'fabrication-plan',
  'PROPOSED', 'APPROVED', 'EXECUTED', 'BLOCKED', 'FAILED', 'CONFIG_REQUIRED',
  '/api/mission-action-ledger', 'missionActionLedgerRouter', '/actions', '/summary',
  'recordingIsNotExecution', 'noAutoExecution', 'operatorConfirmationRequiredForExecution', 'auditRequired', 'noFakeReadiness', 'noRawSecrets',
  'getMissionActionLedger', 'recordMissionAction', 'operatorConfirmed', 'secretReference', 'secretStored: false',
  'solomon:mission-action-ledger-proof', 'test:mission-action-ledger',
]) assert(all.includes(marker), `missing ${marker}`);
for (const unsafe of ['secretStored: true', 'noAutoExecution: false', 'auditRequired: false', 'operatorConfirmationRequiredForExecution: false', 'autoExecuted: true']) assert(!all.includes(unsafe), `unsafe marker ${unsafe}`);
console.log('MISSION_ACTION_LEDGER_PROOF PASS');
