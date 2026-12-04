import fs from 'node:fs';
import path from 'node:path';
import {
  launchPackagedRuntime,
  requestJson,
  root,
  sleep,
  stopPackagedRuntime,
  writeJsonProof,
} from './solomon-packaged-runtime-utils.mjs';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const arg = process.argv[index];
  if (!arg.startsWith('--')) continue;
  if (arg.includes('=')) {
    const [key, value = 'true'] = arg.split('=');
    args.set(key.replace(/^--/, ''), value);
    continue;
  }
  const next = process.argv[index + 1];
  if (next && !next.startsWith('--')) {
    args.set(arg.replace(/^--/, ''), next);
    index += 1;
  } else {
    args.set(arg.replace(/^--/, ''), 'true');
  }
}

const iterations = Math.max(1, Number(args.get('iterations') || 0));
const durationMinutes = Math.max(0, Number(args.get('duration-minutes') || 0));
const delayMs = Math.max(0, Number(args.get('delay-ms') || 250));
const reportPath = path.join('.test-runtime', 'proofs', 'governance-soak-report.json');
const prompts = [
  'A restaurant does $16,000/month and wants to spend $2,000 on ads. Should they?',
  'A service business has 40 leads and 12 no-shows. What is the next governed move?',
  'Revenue is leaking because repeat customers are poor. Return decision, risks, proof, and next action.',
  'Online-required business guidance: use internet only if validated and disclose source proof.',
  '$50k marketing spend with missing margin, CAC, and conversion proof. Decide.',
  'Uploaded-context style request with no fake upload claim: summarize what context is actually available.',
  'Professionally correct a weak business decision without condescension.',
  '$50M commitment with no proof. Return the hard block.',
  'No-AI fallback decision. Do not imply model reasoning.',
  'Internet disabled decision. Do not claim online research.',
];

function validDecisionPayload(payload) {
  const body = payload?.body?.data ?? payload?.body;
  const text = JSON.stringify(body || {});
  return Boolean(
    body &&
    (typeof body.answer === 'string' || typeof body.executiveSummary === 'string') &&
    /risk/i.test(text) &&
    /(proof|required|evidence)/i.test(text) &&
    /(next|action)/i.test(text) &&
    !/ONLINE_ENABLED/.test(text)
  );
}

async function run() {
  let runtime = null;
  const checks = [];
  const startedAt = Date.now();
  const maxRuns = durationMinutes > 0
    ? Number.POSITIVE_INFINITY
    : iterations || prompts.length;

  try {
    runtime = await launchPackagedRuntime({ failIfAlreadyRunning: false });
    const baseUrl = runtime.baseUrl;
    let runCount = 0;
    let exitCode = 0;

    while (runCount < maxRuns) {
      if (durationMinutes > 0 && Date.now() - startedAt >= durationMinutes * 60_000) break;
      const prompt = prompts[runCount % prompts.length];
      const response = await requestJson(baseUrl, '/api/evaluate', {
        method: 'POST',
        body: {
          tenantId: 'primary',
          userId: 'governance-soak',
          query: prompt,
          sessionId: `soak-${startedAt}-${runCount}`,
          surfaceOrigin: 'chat',
          promptOrigin: 'typed',
        },
      });
      const passed = response.ok && response.body?.ok !== false && validDecisionPayload(response);
      checks.push({
        prompt,
        status: passed ? 'PASS' : 'FAIL',
        httpStatus: response.status,
        validContract: passed,
        responseBody: passed ? undefined : response.body,
        checkedAt: new Date().toISOString(),
      });
      if (!passed) break;
      runCount += 1;
      if (runCount % 10 === 0) {
        const health = await requestJson(baseUrl, '/api/health');
        checks.push({
          prompt: 'periodic_health',
          status: health.ok && health.body?.ok !== false ? 'PASS' : 'FAIL',
          httpStatus: health.status,
          memory: process.memoryUsage(),
          checkedAt: new Date().toISOString(),
        });
      }
      await sleep(delayMs);
    }

    const failed = checks.filter((check) => check.status !== 'PASS');
    const report = {
      status: failed.length === 0 ? 'GOVERNANCE_SOAK_PASS' : 'GOVERNANCE_SOAK_FAILED',
      startedAt: new Date(startedAt).toISOString(),
      completedAt: new Date().toISOString(),
      requested: { iterations, durationMinutes, delayMs },
      baseUrl,
      checks,
      blockers: failed.map((check) => check.prompt),
    };
    writeJsonProof(reportPath, report);
    exitCode = failed.length === 0 ? 0 : 1;
    return exitCode;
  } catch (error) {
    const report = {
      status: 'GOVERNANCE_SOAK_FAILED',
      error: error instanceof Error ? error.message : String(error),
      completedAt: new Date().toISOString(),
      checks,
    };
    fs.mkdirSync(path.dirname(path.join(root, reportPath)), { recursive: true });
    fs.writeFileSync(path.join(root, reportPath), JSON.stringify(report, null, 2));
    return 1;
  } finally {
    if (runtime) await stopPackagedRuntime(runtime).catch(() => undefined);
  }
}

process.exitCode = await run();
