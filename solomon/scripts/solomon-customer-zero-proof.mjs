import path from 'node:path';
import {
  launchPackagedRuntime,
  requestJson,
  stopPackagedRuntime,
  writeJsonProof,
} from './solomon-packaged-runtime-utils.mjs';

const reportRelativePath = path.join('.test-runtime', 'proofs', 'customer-zero-proof.json');
const tenantId = 'primary';
const runId = `customer-zero-${Date.now()}`;
const query = 'What happened in AI this month?';

function dataOf(response) {
  return response.body?.data ?? response.body;
}

function sourceCount(data, key) {
  return Array.isArray(data?.[key]) ? data[key].length : 0;
}

function providerKeysAbsent() {
  return !process.env.OPENAI_API_KEY
    && !process.env.ANTHROPIC_API_KEY
    && !process.env.RONIN_INFERENCE_URL
    && !process.env.RONIN_HOSTED_INFERENCE_URL;
}

function externalProviderUsed(data) {
  const values = [
    data?.providerUsed,
    data?.modelUsed,
    ...(Array.isArray(data?.providersUsed) ? data.providersUsed : []),
  ].map((value) => String(value || '').toLowerCase());
  return values.some((value) => /openai|anthropic|ronin-hosted|hosted-inference/.test(value));
}

function validateEvaluation(label, response, expectedPersona) {
  const data = dataOf(response);
  const checks = [];
  const add = (name, passed, detail) => checks.push({ name: `${label}: ${name}`, passed, status: passed ? 'PASS' : 'FAIL', detail });

  add('request succeeded', response.ok === true && response.body?.ok !== false, `status=${response.status}`);
  add('native internet retrieval used', data?.internetUsed === true && data?.inquiryPipeline?.onlineApproved === true, `internetUsed=${data?.internetUsed} onlineApproved=${data?.inquiryPipeline?.onlineApproved}`);
  add('source materials attached', sourceCount(data, 'sourceMaterials') > 0, `sourceMaterials=${sourceCount(data, 'sourceMaterials')}`);
  add('source triage attached', data?.sourceTriage?.schemaVersion === 'source-triage-v1' && sourceCount(data, 'acceptedSources') > 0 && Array.isArray(data?.rejectedSources), `accepted=${sourceCount(data, 'acceptedSources')} rejected=${sourceCount(data, 'rejectedSources')}`);
  add('source validation prompt exposed', typeof data?.sourceValidationPrompt === 'string' && data.sourceValidationPrompt.includes('Only these sources satisfied Solomon'), String(data?.sourceValidationPrompt || '').slice(0, 180));
  add('Truth Envelope attached', data?.truthEnvelope?.schemaVersion === 'truth-envelope-v1' && data?.truthEnvelope?.internetUsed === true && typeof data?.truthEnvelopeHash === 'string', `truthEnvelope=${data?.truthEnvelope?.schemaVersion} hash=${data?.truthEnvelopeHash ? 'present' : 'missing'}`);
  add('audit recorded', typeof data?.auditHash === 'string' && data.auditHash.length > 0 && data?.sessionHistory?.id, `audit=${data?.auditHash ?? 'missing'} session=${data?.sessionHistory?.id ?? 'missing'}`);
  add('Project Twin updated', data?.projectTwin?.schemaVersion === 'project-twin-v1' && data?.projectTwin?.domain === 'evaluation', `projectTwin=${data?.projectTwin?.twinId ?? 'missing'}`);
  add('persona rendered without changing canonical answer', data?.persona?.profile === expectedPersona && typeof data?.personaRenderedAnswer === 'string' && data.personaRenderedAnswer.length > 0 && typeof data?.answer === 'string' && data.answer.length > 0, `persona=${data?.persona?.profile ?? 'missing'}`);
  add('external provider not used', !externalProviderUsed(data), `providerUsed=${data?.providerUsed ?? 'missing'} providersUsed=${JSON.stringify(data?.providersUsed ?? [])}`);

  return { data, checks };
}

async function evaluate(baseUrl, body) {
  return requestJson(baseUrl, '/api/evaluate', {
    method: 'POST',
    timeoutMs: 45000,
    headers: { 'x-tenant-id': tenantId },
    body,
  });
}

async function run() {
  const report = {
    status: 'CUSTOMER_ZERO_FAILED',
    startedAt: new Date().toISOString(),
    completedAt: null,
    query,
    baseUrl: null,
    providerKeysAbsent: providerKeysAbsent(),
    checks: [],
    blockers: [],
    typed: null,
    voice: null,
    stopProof: null,
  };
  let runtime = null;

  function addCheck(name, passed, detail) {
    report.checks.push({ name, passed, status: passed ? 'PASS' : 'FAIL', detail });
    if (!passed) report.blockers.push(`${name}: ${detail}`);
  }

  try {
    runtime = await launchPackagedRuntime({
      runtimeSource: 'current-package',
      failIfAlreadyRunning: true,
      timeoutMs: 80000,
      env: {
        OPENAI_API_KEY: '',
        ANTHROPIC_API_KEY: '',
        RONIN_INFERENCE_URL: '',
        RONIN_HOSTED_INFERENCE_URL: '',
      },
    });
    report.baseUrl = runtime.baseUrl;

    await requestJson(runtime.baseUrl, '/api/runtime-build-info/reset-local-runtime-data', {
      method: 'POST',
      timeoutMs: 30000,
      body: { confirmation: 'RESET_LOCAL_RUNTIME_DATA', actorId: 'customer-zero-proof' },
    }).catch(() => null);

    const typedResponse = await evaluate(runtime.baseUrl, {
      tenantId,
      userId: `${runId}-typed`,
      sessionId: `${runId}-typed`,
      query,
      surfaceOrigin: 'chat',
      inputMode: 'text',
      promptOrigin: 'text',
      personaProfile: 'professional',
    });
    const voiceResponse = await evaluate(runtime.baseUrl, {
      tenantId,
      userId: `${runId}-voice`,
      sessionId: `${runId}-voice`,
      query,
      source: 'SOLOMON_FLOATING_VOICE_PANEL',
      surfaceOrigin: 'voice_panel',
      inputMode: 'voice',
      promptOrigin: 'voice',
      personaProfile: 'rogue',
    });

    const typed = validateEvaluation('typed', typedResponse, 'professional');
    const voice = validateEvaluation('voice', voiceResponse, 'rogue');
    report.typed = {
      decisionId: typed.data?.decisionId,
      sourceMaterialsCount: sourceCount(typed.data, 'sourceMaterials'),
      acceptedCount: sourceCount(typed.data, 'acceptedSources'),
      rejectedCount: sourceCount(typed.data, 'rejectedSources'),
      truthEnvelopeHash: typed.data?.truthEnvelopeHash ?? null,
      projectTwinId: typed.data?.projectTwin?.twinId ?? null,
      answerPreview: String(typed.data?.answer ?? '').slice(0, 800),
    };
    report.voice = {
      decisionId: voice.data?.decisionId,
      sourceMaterialsCount: sourceCount(voice.data, 'sourceMaterials'),
      acceptedCount: sourceCount(voice.data, 'acceptedSources'),
      rejectedCount: sourceCount(voice.data, 'rejectedSources'),
      truthEnvelopeHash: voice.data?.truthEnvelopeHash ?? null,
      projectTwinId: voice.data?.projectTwin?.twinId ?? null,
      answerPreview: String(voice.data?.personaRenderedAnswer ?? voice.data?.answer ?? '').slice(0, 800),
    };

    for (const check of [...typed.checks, ...voice.checks]) addCheck(check.name, check.passed, check.detail);
    addCheck('provider keys absent in proof environment', providerKeysAbsent(), 'OpenAI/Anthropic/Ronin hosted provider env keys are blank for this process');
    addCheck(
      'typed and voice use same governed evaluate surface',
      typed.data?.truthEnvelope?.sourceMode === voice.data?.truthEnvelope?.sourceMode
        && typed.data?.inquiryPipeline?.sourcePath === voice.data?.inquiryPipeline?.sourcePath
        && typed.data?.projectTwin?.domain === voice.data?.projectTwin?.domain
        && sourceCount(typed.data, 'acceptedSources') > 0
        && sourceCount(voice.data, 'acceptedSources') > 0,
      `typed=${typed.data?.inquiryPipeline?.sourcePath ?? 'missing'} voice=${voice.data?.inquiryPipeline?.sourcePath ?? 'missing'}`,
    );

    report.status = report.blockers.length === 0 ? 'CUSTOMER_ZERO_PASS' : 'CUSTOMER_ZERO_FAILED';
  } catch (error) {
    report.blockers.push(error instanceof Error ? error.message : String(error));
  } finally {
    if (runtime) {
      report.stopProof = await stopPackagedRuntime(runtime).catch((error) => ({ stopped: false, blocker: error instanceof Error ? error.message : String(error) }));
    }
    report.completedAt = new Date().toISOString();
    writeJsonProof(reportRelativePath, report);
  }

  if (report.status !== 'CUSTOMER_ZERO_PASS') {
    console.error(`${report.status}: ${report.blockers.join('; ')}`);
    process.exit(1);
  }
  console.log(`${report.status}: ${report.checks.length} checks passed; report=${reportRelativePath}`);
}

await run();