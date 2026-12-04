import type { ProviderHealthState } from './contracts.js';

export function normalizeHealthState(state: string | undefined): ProviderHealthState | undefined {
  return state === 'ACTIVE' || state === 'DEGRADED' || state === 'OFFLINE' ? state : undefined;
}


