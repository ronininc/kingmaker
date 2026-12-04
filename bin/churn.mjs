#!/usr/bin/env node
// bin/churn.mjs — churn CLI. Every command maps to a manifest tool (lib/tools.mjs).
//   churn --home <dir> submit <job.json>     -> submit_job
//   churn --home <dir> run                   -> run_churn (executor drain, unattended)
//   churn --home <dir> state [jobId]         -> job_state
//   churn --home <dir> release <jobId>       -> release_parked (owner record must exist)
//   churn --home <dir> release-intent <jobId> -> release_parked_intent (intent-approval record; ambiguous parks only)
//   churn tools                              -> print the tool manifest
import { readFileSync } from 'node:fs';
import { TOOL_MANIFEST, tools } from '../lib/tools.mjs';
import { ensureHome } from '../lib/jobs.mjs';

const argv = process.argv.slice(2);
let home = process.env.CHURN_HOME ?? 'churn-home';
const rest = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--home') home = argv[++i];
  else rest.push(argv[i]);
}
const [cmd, arg] = rest;
const print = (v) => process.stdout.write(`${JSON.stringify(v, null, 2)}\n`);

try {
  if (cmd === 'tools') print(TOOL_MANIFEST);
  else if (cmd === 'init') { ensureHome(home); print({ home, ready: true }); }
  else if (cmd === 'submit') {
    const jobArg = JSON.parse(readFileSync(arg, 'utf8'));
    print(await tools.submit_job(home, jobArg));
  } else if (cmd === 'run') print(await tools.run_churn(home));
  else if (cmd === 'state') print(await tools.job_state(home, { job: arg ?? null }));
  else if (cmd === 'release') print(await tools.release_parked(home, { job: arg }));
  else if (cmd === 'release-intent') print(await tools.release_parked_intent(home, { job: arg }));
  else { process.stderr.write('usage: churn [--home <dir>] init|submit <job.json>|run|state [jobId]|release <jobId>|release-intent <jobId>|tools\n'); process.exit(2); }
} catch (err) {
  process.stderr.write(`churn: ${err.message}\n`);
  process.exit(1);
}
