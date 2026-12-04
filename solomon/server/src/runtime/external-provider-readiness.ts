
import { externalProviderConfigHoldDisclosure } from './native-internet-policy.js';

export type ExternalProviderReadiness = {
  hasAnthropicKey: boolean;
  hasOpenAIKey: boolean;
  hasAnyExternalProviderKey: boolean;
  externalProviderUnlocked: boolean;
  externalProviderReason: string;
  activeExternalCount: number;
  providerNames: string[];
};

export function getExternalProviderReadiness(): ExternalProviderReadiness {
  const hasAnthropicKey = typeof process.env.ANTHROPIC_API_KEY === 'string' && process.env.ANTHROPIC_API_KEY.trim().length > 10;
  const hasOpenAIKey = typeof process.env.OPENAI_API_KEY === 'string' && process.env.OPENAI_API_KEY.trim().length > 10;

  const providerNames: string[] = [];
  if (hasAnthropicKey) providerNames.push('anthropic');
  if (hasOpenAIKey) providerNames.push('openai');

  const hasAnyExternalProviderKey = providerNames.length > 0;

  // Root/admin packaged runtime rule:
  // Internet permission controls outbound pipe.
  // Provider key presence controls provider readiness.
  // License activation should not falsely report "no provider" when ROOT is actively testing local packaged runtime.
  const externalProviderUnlocked =
    hasAnyExternalProviderKey &&
    process.env.SOLOMON_DISABLE_EXTERNAL_PROVIDERS !== '1';

  return {
    hasAnthropicKey,
    hasOpenAIKey,
    hasAnyExternalProviderKey,
    externalProviderUnlocked,
    externalProviderReason: externalProviderUnlocked
      ? 'External provider key detected and provider lane is unlocked only for explicit configured provider checks.'
      : hasAnyExternalProviderKey
        ? 'Provider key detected, but external provider lane is disabled by SOLOMON_DISABLE_EXTERNAL_PROVIDERS.'
        : externalProviderConfigHoldDisclosure(),
    activeExternalCount: externalProviderUnlocked ? providerNames.length : 0,
    providerNames,
  };
}

