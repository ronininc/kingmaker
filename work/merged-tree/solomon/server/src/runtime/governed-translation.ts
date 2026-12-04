import { createHash } from 'node:crypto';
import type { SupportedLanguageCode } from '../../../contracts/types.js';
import { parseSupportedLanguage } from './language-runtime.js';
import { runOllamaStructuredGeneration } from './ollama-local-provider.js';

export interface GovernedTranslationDraft {
  id: string;
  sourceLanguage: SupportedLanguageCode;
  targetLanguage: SupportedLanguageCode;
  sourceTextHash: string;
  translatedText: string;
  backTranslation: string;
  glossary: Array<{ source: string; target: string }>;
  ambiguities: string[];
  numericTokensPreserved: boolean;
  bindingContractCreated: false;
  externalMessageSent: false;
  operatorApprovalRequired: true;
  status: 'DRAFT_FOR_OPERATOR_REVIEW' | 'BLOCKED_VALIDATION' | 'LOCAL_TRANSLATOR_UNAVAILABLE';
  model?: string;
  disclosure: string;
}

const translationSchema = {
  type: 'object', additionalProperties: false,
  required: ['translatedText', 'glossary', 'ambiguities'],
  properties: {
    translatedText: { type: 'string', minLength: 1, maxLength: 40_000 },
    glossary: { type: 'array', maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['source', 'target'], properties: { source: { type: 'string', maxLength: 300 }, target: { type: 'string', maxLength: 300 } } } },
    ambiguities: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 500 } },
  },
} satisfies Record<string, unknown>;

function bounded(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function numericTokens(value: string): string[] {
  return value.match(/(?:(?:USD|EUR|GBP|CNY|RMB|[$€£¥])\s*)?\d[\d,]*(?:\.\d+)?\s*%?/gi)?.map((item) => item.replace(/\s+/g, '').toUpperCase()) ?? [];
}

function hasEveryNumericToken(source: string, translated: string): boolean {
  const targetTokens = new Set(numericTokens(translated));
  return numericTokens(source).every((token) => targetTokens.has(token));
}

export async function createGovernedTranslationDraft(input: {
  text: string;
  sourceLanguage: unknown;
  targetLanguage: unknown;
  purpose?: string;
}, dependencies: {
  generate?: typeof runOllamaStructuredGeneration;
} = {}): Promise<GovernedTranslationDraft> {
  const text = bounded(input.text, 30_000);
  if (!text) throw new Error('Translation text is required.');
  const sourceLanguage = parseSupportedLanguage(input.sourceLanguage);
  const targetLanguage = parseSupportedLanguage(input.targetLanguage);
  if (!sourceLanguage || !targetLanguage) throw new Error('Source and target languages must be in the installed Solomon language registry.');
  if (sourceLanguage === targetLanguage) throw new Error('Source and target languages must differ.');
  const sourceTextHash = createHash('sha256').update(text).digest('hex');
  const base = {
    id: `translation-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    sourceLanguage,
    targetLanguage,
    sourceTextHash,
    bindingContractCreated: false as const,
    externalMessageSent: false as const,
    operatorApprovalRequired: true as const,
  };
  const generate = dependencies.generate ?? runOllamaStructuredGeneration;
  const forward = await generate({
    prompt: JSON.stringify({ sourceLanguage, targetLanguage, purpose: bounded(input.purpose, 300), sourceText: text }),
    schema: translationSchema,
    system: 'Translate exactly and completely. Preserve every number, percentage, currency, quantity, date, Incoterm, SKU, proper noun, obligation, exception, and negation. Do not improve or agree to terms. List ambiguous language explicitly.',
    timeoutMs: 30_000,
  });
  const value = forward.value && typeof forward.value === 'object' ? forward.value as Record<string, unknown> : {};
  const translatedText = bounded(value.translatedText, 40_000);
  if (!forward.ok || !translatedText) {
    return { ...base, translatedText: '', backTranslation: '', glossary: [], ambiguities: [], numericTokensPreserved: false, status: 'LOCAL_TRANSLATOR_UNAVAILABLE', model: forward.model, disclosure: `No translation is claimed. ${bounded(forward.error, 500) || 'The local translator did not return a valid structured draft.'}` };
  }
  const backward = await generate({
    prompt: JSON.stringify({ sourceLanguage: targetLanguage, targetLanguage: sourceLanguage, sourceText: translatedText }),
    schema: translationSchema,
    system: 'Back-translate literally for comparison. Preserve every number, percentage, currency, quantity, date, Incoterm, SKU, proper noun, obligation, exception, and negation.',
    timeoutMs: 30_000,
  });
  const backValue = backward.value && typeof backward.value === 'object' ? backward.value as Record<string, unknown> : {};
  const backTranslation = bounded(backValue.translatedText, 40_000);
  const numericTokensPreserved = hasEveryNumericToken(text, translatedText) && Boolean(backTranslation) && hasEveryNumericToken(text, backTranslation);
  const glossary = Array.isArray(value.glossary) ? value.glossary.map((entry) => {
    const item = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
    return { source: bounded(item.source, 300), target: bounded(item.target, 300) };
  }).filter((entry) => entry.source && entry.target).slice(0, 100) : [];
  const ambiguities = Array.isArray(value.ambiguities) ? value.ambiguities.map((entry) => bounded(entry, 500)).filter(Boolean).slice(0, 100) : [];
  const status = numericTokensPreserved && backward.ok ? 'DRAFT_FOR_OPERATOR_REVIEW' : 'BLOCKED_VALIDATION';
  return {
    ...base,
    translatedText,
    backTranslation,
    glossary,
    ambiguities,
    numericTokensPreserved,
    status,
    model: forward.model,
    disclosure: status === 'DRAFT_FOR_OPERATOR_REVIEW'
      ? 'This is a local model translation draft with a back-translation and numeric preservation check. Review both versions and obtain qualified legal/import review where needed before approval.'
      : 'Translation validation did not preserve the complete numeric/back-translation contract. It is blocked from approval or sending.',
  };
}
