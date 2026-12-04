import { totalmem } from 'node:os';
import { resolveProfile } from '../../../desktop/runtime-profile.mjs';

/** The desktop already warms chat after wake → STT → TTS. On 8 GB, a
 * separate backend boot warm reserves chat memory while speech models load.
 * The lean runtime profile (runtime-profile.ts) never preloads: models load when a turn needs them. */
export function shouldPreloadClassifierAtBoot(env: NodeJS.ProcessEnv = process.env, memoryBytes = totalmem()): boolean {
  if (env.SOLOMON_PRELOAD_CLASSIFIER_MODEL === '1') return true;
  if (env.SOLOMON_PRELOAD_CLASSIFIER_MODEL === '0') return false;
  if (resolveProfile({ env, totalMemBytes: memoryBytes }).profile === 'lean') return false;
  const smallDesktop = env.SOLOMON_PACKAGED_RUNTIME === '1'
    && Number.isFinite(memoryBytes) && memoryBytes > 0 && memoryBytes <= 8.5 * 1024 ** 3;
  return !smallDesktop;
}
