/**
 * Solomon's quality-first OpenAI profile.
 *
 * `xhigh` is the API reasoning-effort name for the product-level "very high"
 * request. The profile is a default for explicitly authorized OpenAI work; it
 * does not itself enable external network access or imply zero token usage.
 */
export const SOLOMON_OPENAI_DEFAULT_MODEL = 'gpt-5.6-sol';

export const OPENAI_REASONING_EFFORTS = [
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

export type OpenAIReasoningEffort = typeof OPENAI_REASONING_EFFORTS[number];

export const SOLOMON_OPENAI_DEFAULT_REASONING_EFFORT: OpenAIReasoningEffort = 'xhigh';

export function isOpenAIReasoningEffort(value: unknown): value is OpenAIReasoningEffort {
  return OPENAI_REASONING_EFFORTS.includes(String(value ?? '').trim().toLowerCase() as OpenAIReasoningEffort);
}

export function resolveOpenAIReasoningEffort(
  configured: unknown,
  fallback: OpenAIReasoningEffort = SOLOMON_OPENAI_DEFAULT_REASONING_EFFORT,
): OpenAIReasoningEffort {
  const normalized = String(configured ?? '').trim().toLowerCase();
  if (!normalized) return fallback;
  if (!isOpenAIReasoningEffort(normalized)) {
    throw new Error(`FAIL_CLOSED: Unsupported OpenAI reasoning effort "${normalized}"`);
  }
  return normalized;
}

export function isGpt56Model(model: string): boolean {
  return /^gpt-5\.6(?:$|-)/i.test(model.trim());
}
