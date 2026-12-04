// RUNTIME PROFILE (backend side): lean = load models on demand, full = keep them warm. The definition lives in
// desktop/runtime-profile.mjs so the desktop shell, the backend and `npm run solomon:mode` share one table.
//
// The backend reads the profile LIVE from process.env (the runtime .env is loaded into it at boot, and the
// `runtime.profile.set` command updates it), so a spoken "go lean" changes keep_alive on the very next call.
// An explicit knob in the shell or the runtime .env always wins over the profile.

import { describeProfile, profileSetting, resolveProfile, type ResolvedProfile } from '../../../desktop/runtime-profile.mjs';

export type { ResolvedProfile, RuntimeProfile } from '../../../desktop/runtime-profile.mjs';

export function runtimeProfile(env: NodeJS.ProcessEnv = process.env): ResolvedProfile {
  return resolveProfile({ env });
}

/** A profile-driven knob: the explicit setting, else the lean value under lean, else undefined (the caller's default). */
export function runtimeSetting(key: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return profileSetting(key, { env });
}

export function describeRuntimeProfile(env: NodeJS.ProcessEnv = process.env) {
  return describeProfile({ env });
}

/** keep_alive for chat/reasoning models outside the voice pin: 30m (full) or 3m (lean). */
export function chatKeepAlive(env: NodeJS.ProcessEnv = process.env): string {
  return runtimeSetting('SOLOMON_CHAT_KEEP_ALIVE', env) || '30m';
}
