// MODEL TRIALS — what Solomon's model choice reads: the model the operator adopted for a role on THIS device.
//
// Precedence everywhere it is wired (getOllamaModel, resolveFastClassifierModel, the agent planner, the codegen
// pick): the operator's own SOLOMON_* env pin → this device's adoption → the built-in ranking. An adoption whose
// model is no longer installed is ignored (never pulled, never substituted), so removing a model can never leave
// a role pointing at nothing.

import { currentDeviceProfile } from './device-profile.js';
import type { ModelTrialRole } from './model-licence-policy.js';
import { activeAdoption } from './trial-store.js';

/** The adopted model for `role` on this device, if one is active and (when `installed` is given) installed. */
export function adoptedRoleModel(role: ModelTrialRole, installed?: readonly string[] | null): string | null {
  const adoption = activeAdoption(currentDeviceProfile().deviceId, role);
  if (!adoption) return null;
  if (installed && installed.length && !installed.includes(adoption.model)) return null;
  return adoption.model;
}
