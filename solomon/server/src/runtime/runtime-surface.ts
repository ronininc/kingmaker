import type { RuntimeSurface } from '../../../contracts/types.js';
import { isFabricationOnlyEdition } from './edition-profile.js';

function normalizeSurface(raw: string | undefined): RuntimeSurface | null {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'merchant') return 'merchant';
  if (value === 'operator') return 'operator';
  if (value === 'root') return 'root';
  return null;
}

export function resolveRuntimeSurface(env: NodeJS.ProcessEnv = process.env): RuntimeSurface {
  const explicit = normalizeSurface(env.SOLOMON_RUNTIME_SURFACE);
  if (explicit) return explicit;
  if (isFabricationOnlyEdition()) return 'operator';
  if (env.SOLOMON_PACKAGED_RUNTIME === '1') return 'merchant';
  return 'operator';
}

export function runtimeSurfaceLabel(surface: RuntimeSurface): string {
  if (surface === 'merchant') return 'Merchant runtime';
  if (surface === 'root') return 'Root authority surface';
  return 'Operator runtime';
}

