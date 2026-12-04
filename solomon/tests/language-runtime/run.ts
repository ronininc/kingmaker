#!/usr/bin/env tsx
import type { DecisionRequest, DecisionResponse } from '../../contracts/types.js';
import {
  SUPPORTED_LANGUAGE_CODES,
  US_PRIORITY_LANGUAGE_CODES,
  attachLanguageRuntimeMetadata,
  detectSupportedLanguageFromText,
  parseSupportedLanguage,
  resolveLanguageRuntimeMetadata,
} from '../../server/src/runtime/language-runtime.js';
import { attachTruthEnvelopeToEvaluation } from '../../server/src/runtime/truth-envelope.js';
import { processGovernedVoiceWorkflow } from '../../server/src/runtime/governed-voice-workflow.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function baseRequest(extra: Partial<DecisionRequest> & Record<string, unknown> = {}): DecisionRequest & Record<string, unknown> {
  return {
    tenantId: 'primary',
    userId: 'language-proof-user',
    query: 'Should I follow up with this customer?',
    ...extra,
  } as DecisionRequest & Record<string, unknown>;
}

function baseResponse(extra: Partial<DecisionResponse> = {}): DecisionResponse {
  return {
    decisionId: 'language-proof-decision',
    timestamp: new Date().toISOString(),
    tenantId: 'primary',
    userId: 'language-proof-user',
    framework: 'general',
    policyStatus: 'PASSED',
    confidence: 0.82,
    confidenceDrivers: ['request is bounded'],
    verdict: 'CONDITIONS',
    providerDisplayName: 'local',
    executiveSummary: 'Follow up after validating the customer context and keeping an audit trail.',
    nextSteps: ['Confirm the customer record before sending anything.'],
    keyRisks: ['Missing customer context.'],
    changeMindFactors: ['A newer customer message changes the context.'],
    reasoningTrace: [],
    providerUsed: 'local',
    replayAvailable: true,
    auditHash: 'language-proof-audit',
    previousHash: 'language-proof-previous',
    certificateExports: { json: '', csv: '', pdf: '' },
    answer: 'Follow up after validating the customer context and keeping an audit trail.',
    internetUsed: false,
    ...extra,
  } as DecisionResponse;
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON LANGUAGE RUNTIME PROOF');
  console.log('============================================================\n');

  check(
    'LNG-01 installed registry covers priority US languages and broad expansion',
    ['en', 'es', 'zh', 'tl', 'vi', 'ar', 'fr', 'ko', 'ru'].every((code) => US_PRIORITY_LANGUAGE_CODES.includes(code as any))
      && SUPPORTED_LANGUAGE_CODES.length >= 30,
    `priority=${US_PRIORITY_LANGUAGE_CODES.join(',')} installed=${SUPPORTED_LANGUAGE_CODES.length}`,
  );

  check(
    'LNG-02 language aliases and locale forms resolve deterministically',
    parseSupportedLanguage('en-US') === 'en'
      && parseSupportedLanguage('Spanish') === 'es'
      && parseSupportedLanguage('es-MX') === 'es'
      && parseSupportedLanguage('fr-FR') === 'fr'
      && parseSupportedLanguage('Chinese') === 'zh',
    'locale and language-name aliases resolve within the installed registry',
  );

  check(
    'LNG-03 Spanish request text is detected without calling a provider',
    detectSupportedLanguageFromText('¿Debo enviar un correo al cliente con evidencia y gobernanza?') === 'es',
    'deterministic Spanish signal detection',
  );

  check(
    'LNG-03B script detection distinguishes Chinese and Japanese locally',
    detectSupportedLanguageFromText('请审查供应商合同和利润率。') === 'zh'
      && detectSupportedLanguageFromText('仕入先契約を確認してください。') === 'ja',
    'CJK script ranges are deterministic and provider-free',
  );

  const spanishRequest = baseRequest({
    query: '¿Debo enviar un correo al cliente con evidencia y gobernanza?',
    preferredLanguage: 'es',
    locale: 'es-MX',
  });
  const englishResponse = baseResponse();
  const metadata = resolveLanguageRuntimeMetadata(spanishRequest, englishResponse);

  check(
    'LNG-04 Spanish input never receives a fake translated PASS',
    metadata.requestedLanguage === 'es'
      && metadata.detectedInputLanguage === 'es'
      && metadata.responseLanguage === 'en'
      && metadata.translationState === 'TRANSLATION_REQUIRES_APPROVED_ADAPTER'
      && metadata.translationPerformed === false
      && metadata.fakeTranslationBlocked === true,
    `requested=${metadata.requestedLanguage} response=${metadata.responseLanguage} state=${metadata.translationState}`,
  );

  check(
    'LNG-05 language metadata preserves governance, evidence, citations, and connector behavior',
    metadata.governancePreserved === true
      && metadata.evidencePreserved === true
      && metadata.citationsPreserved === true
      && metadata.connectorBehaviorPreserved === true
      && metadata.futureExpansionKey === 'language-adapter-registry',
    'all preservation flags true',
  );

  const responseWithLanguage = attachLanguageRuntimeMetadata(spanishRequest, englishResponse);
  const enveloped = attachTruthEnvelopeToEvaluation(spanishRequest, responseWithLanguage, 'language-proof-trace');
  check(
    'LNG-06 Truth Envelope records and hashes language metadata',
    typeof enveloped.truthEnvelope.languageMetadataHash === 'string'
      && enveloped.truthEnvelope.detectedInputLanguage === 'es'
      && enveloped.truthEnvelope.responseLanguage === 'en'
      && enveloped.truthEnvelope.translationState === 'TRANSLATION_REQUIRES_APPROVED_ADAPTER'
      && enveloped.truthEnvelope.translationPerformed === false
      && enveloped.truthEnvelope.languageGovernancePreserved === true,
    `languageHash=${enveloped.truthEnvelope.languageMetadataHash ?? 'missing'}`,
  );

  const voice = processGovernedVoiceWorkflow({
    tenantId: 'primary',
    userId: 'language-proof-user',
    transcript: '¿Puedes investigar el estado actual del cliente?',
    mode: 'voice',
    preferredLanguage: 'es',
    locale: 'es-MX',
  });
  check(
    'LNG-07 governed voice workflow carries the same language contract',
    voice.languageMetadata.detectedInputLanguage === 'es'
      && voice.languageMetadata.translationPerformed === false
      && voice.languageMetadata.fakeTranslationBlocked === true
      && voice.governance.governanceFlags.includes('VOICE_AND_TEXT_SHARED_GOVERNED_PATH'),
    `route=${voice.workflowRoute} state=${voice.languageMetadata.translationState}`,
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  LANGUAGE RUNTIME: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
