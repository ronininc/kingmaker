import type {
  DecisionRequest,
  DecisionResponse,
  LanguageRuntimeMetadata,
  SupportedLanguageCode,
} from '../../../contracts/types.js';

export const US_PRIORITY_LANGUAGE_CODES: readonly SupportedLanguageCode[] = ['en', 'es', 'zh', 'tl', 'vi', 'ar', 'fr', 'ko', 'ru'];
export const SUPPORTED_LANGUAGE_CODES: readonly SupportedLanguageCode[] = [
  ...US_PRIORITY_LANGUAGE_CODES,
  'pt', 'hi', 'de', 'it', 'ja', 'pl', 'he', 'fa', 'ur', 'uk', 'el', 'nl', 'tr', 'th', 'id', 'ms', 'bn', 'pa', 'gu', 'ta', 'te', 'ml', 'kn', 'sw', 'am', 'so', 'ht', 'hy',
];

const LANGUAGE_ALIASES: Record<string, SupportedLanguageCode> = {
  english: 'en', spanish: 'es', espanol: 'es', español: 'es', chinese: 'zh', mandarin: 'zh', cantonese: 'zh',
  tagalog: 'tl', filipino: 'tl', vietnamese: 'vi', arabic: 'ar', french: 'fr', korean: 'ko', russian: 'ru',
  portuguese: 'pt', hindi: 'hi', german: 'de', italian: 'it', japanese: 'ja', polish: 'pl', hebrew: 'he',
  persian: 'fa', farsi: 'fa', urdu: 'ur', ukrainian: 'uk', greek: 'el', dutch: 'nl', turkish: 'tr', thai: 'th',
  indonesian: 'id', malay: 'ms', bengali: 'bn', punjabi: 'pa', gujarati: 'gu', tamil: 'ta', telugu: 'te',
  malayalam: 'ml', kannada: 'kn', swahili: 'sw', amharic: 'am', somali: 'so', haitian: 'ht', armenian: 'hy',
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function parseSupportedLanguage(value: unknown): SupportedLanguageCode | null {
  const normalized = clean(value).toLowerCase().replace('_', '-');
  if (!normalized) return null;
  const base = normalized.split('-')[0];
  return LANGUAGE_ALIASES[normalized]
    ?? (SUPPORTED_LANGUAGE_CODES.includes(base as SupportedLanguageCode) ? base as SupportedLanguageCode : null);
}

function localeFrom(value: unknown): string | null {
  const locale = clean(value);
  return locale ? locale.slice(0, 32) : null;
}

function requestedLanguageFromRequest(request: Partial<DecisionRequest>): {
  language: SupportedLanguageCode | null;
  locale: string | null;
} {
  const structuredInputs = asRecord(request.structuredInputs);
  const extra = asRecord(request);
  const rawLocale = request.locale ?? structuredInputs.locale ?? structuredInputs.languageLocale;
  const locale = localeFrom(rawLocale);
  const directLanguage = parseSupportedLanguage(request.language)
    ?? parseSupportedLanguage(request.preferredLanguage)
    ?? parseSupportedLanguage(extra.targetLanguage)
    ?? parseSupportedLanguage(structuredInputs.language)
    ?? parseSupportedLanguage(structuredInputs.preferredLanguage)
    ?? parseSupportedLanguage(structuredInputs.targetLanguage)
    ?? parseSupportedLanguage(locale);

  return { language: directLanguage, locale };
}

export function detectSupportedLanguageFromText(text: unknown): SupportedLanguageCode {
  const value = clean(text);
  if (!value) return 'en';
  const lower = value.toLowerCase();
  if (/[\u3040-\u30ff]/u.test(value)) return 'ja';
  if (/[\uac00-\ud7af]/u.test(value)) return 'ko';
  if (/[\u4e00-\u9fff]/u.test(value)) return 'zh';
  if (/[\u0590-\u05ff]/u.test(value)) return 'he';
  if (/[\u0e00-\u0e7f]/u.test(value)) return 'th';
  if (/[\u0900-\u097f]/u.test(value)) return 'hi';
  if (/[\u0980-\u09ff]/u.test(value)) return 'bn';
  if (/[\u0b80-\u0bff]/u.test(value)) return 'ta';
  if (/[\u0c00-\u0c7f]/u.test(value)) return 'te';
  if (/[\u0400-\u04ff]/u.test(value)) return /[іїєґ]/iu.test(value) ? 'uk' : 'ru';
  if (/[\u0600-\u06ff]/u.test(value)) return 'ar';
  const spanishSignals = [
    /[¿¡áéíóúñü]/i,
    /\b(?:hola|gracias|por favor|necesito|quiero|debo|puedo|podemos|cliente|clientes|negocio|ventas|ingresos|calendario|correo|archivo|evidencia|gobernanza)\b/i,
    /\b(?:que|para|con|sin|este|esta|estos|estas|una|uno|los|las|del|al|sobre|segun|según)\b/i,
  ];
  const signalCount = spanishSignals.filter((pattern) => pattern.test(lower)).length;
  if (signalCount >= 2 || /[¿¡]/.test(value)) return 'es';
  if (/[ăâđêôơư]/iu.test(value) || /\b(?:xin chào|cảm ơn|nhà cung cấp|hợp đồng)\b/iu.test(value)) return 'vi';
  if (/\b(?:bonjour|merci|contrat|fournisseur|bénéfice)\b/iu.test(value)) return 'fr';
  if (/\b(?:olá|obrigad[oa]|contrato|fornecedor|lucro)\b/iu.test(value)) return 'pt';
  if (/\b(?:hallo|danke|vertrag|lieferant|gewinn)\b/iu.test(value)) return 'de';
  if (/\b(?:ciao|grazie|contratto|fornitore|profitto)\b/iu.test(value)) return 'it';
  if (/\b(?:kumusta|salamat|kontrata|tagapagtustos)\b/iu.test(value)) return 'tl';
  return 'en';
}

function responseText(response: Partial<DecisionResponse> | undefined): string {
  if (!response) return '';
  return [
    response.answer,
    response.plainLanguageSummary,
    response.reasoning_summary,
    response.executiveSummary,
    response.personaRenderedAnswer,
    response.spokenAnswer,
  ]
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .join('\n');
}

function buildDisclosure(params: {
  requestedLanguage: SupportedLanguageCode;
  responseLanguage: SupportedLanguageCode;
  translationState: LanguageRuntimeMetadata['translationState'];
}): string {
  if (params.translationState === 'SOURCE_LANGUAGE') {
    return `Solomon preserved ${params.responseLanguage} as the response language without translating governed facts, evidence, citations, or connector behavior.`;
  }
  if (params.translationState === 'TRANSLATION_REQUIRES_APPROVED_ADAPTER') {
    return `${params.requestedLanguage} input is accepted, but this response remains in ${params.responseLanguage} because no approved translation result was attached. Governance, evidence, citations, and connector behavior were not altered.`;
  }
  return 'No translation was requested or performed. Governance, evidence, citations, and connector behavior were preserved.';
}

export function resolveLanguageRuntimeMetadata(
  request: Partial<DecisionRequest>,
  response?: Partial<DecisionResponse>,
): LanguageRuntimeMetadata {
  const requested = requestedLanguageFromRequest(request);
  const detectedInputLanguage = detectSupportedLanguageFromText(request.query);
  const requestedLanguage = requested.language ?? detectedInputLanguage;
  const detectedResponseLanguage = detectSupportedLanguageFromText(responseText(response));
  const responseLanguage = detectedResponseLanguage;
  const translationState: LanguageRuntimeMetadata['translationState'] = requestedLanguage === responseLanguage
    ? 'SOURCE_LANGUAGE'
    : requestedLanguage === 'en'
      ? 'TRANSLATION_NOT_REQUESTED'
      : 'TRANSLATION_REQUIRES_APPROVED_ADAPTER';

  return {
    schemaVersion: 'language-runtime-v1',
    supportedLanguages: [...SUPPORTED_LANGUAGE_CODES],
    requestedLanguage,
    detectedInputLanguage,
    responseLanguage,
    locale: requested.locale,
    translationState,
    translationPerformed: false,
    translationProvider: 'none',
    fakeTranslationBlocked: true,
    governancePreserved: true,
    evidencePreserved: true,
    citationsPreserved: true,
    connectorBehaviorPreserved: true,
    futureExpansionKey: 'language-adapter-registry',
    disclosure: buildDisclosure({ requestedLanguage, responseLanguage, translationState }),
  };
}

export function attachLanguageRuntimeMetadata(
  request: Partial<DecisionRequest>,
  response: DecisionResponse,
): DecisionResponse {
  const languageMetadata = response.languageMetadata ?? resolveLanguageRuntimeMetadata(request, response);
  return {
    ...response,
    languageMetadata,
    languageDisclosure: response.languageDisclosure ?? languageMetadata.disclosure,
  };
}
