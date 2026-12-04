/**
 * Update Policy Engine — Per-class update application policy management.
 * Policy is stored locally as a JSON file.
 * Default: CLASS_A→AUTO_APPLY, CLASS_B→NOTIFY_ONLY, CLASS_C→MANUAL_APPROVAL
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';
import type { UpdateClass, UpdatePolicy, UpdatePolicyConfig } from '../../../contracts/types.js';
import { logger } from '../utils/logging.js';
import { getUpdatesDir } from '../utils/runtime-paths.js';
import {
  UPDATE_POLICY_AUTO_APPLY,
  UPDATE_POLICY_NOTIFY_ONLY,
  UPDATE_POLICY_MANUAL_APPROVAL,
} from '../config/constants.js';

const UPDATES_DIR   = getUpdatesDir();
const POLICY_FILE   = join(UPDATES_DIR, 'update-policy.json');

export const DEFAULT_POLICY: UpdatePolicyConfig = {
  CLASS_A_SAFE:     UPDATE_POLICY_AUTO_APPLY,
  CLASS_B_GOVERNED: UPDATE_POLICY_NOTIFY_ONLY,
  CLASS_C_CORE:     UPDATE_POLICY_MANUAL_APPROVAL,
};

export function loadUpdatePolicy(): UpdatePolicyConfig {
  mkdirSync(UPDATES_DIR, { recursive: true });
  if (!existsSync(POLICY_FILE)) {
    saveUpdatePolicyFile(DEFAULT_POLICY);
    return { ...DEFAULT_POLICY };
  }
  try {
    const raw = readFileSync(POLICY_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<UpdatePolicyConfig>;
    // Merge with defaults to ensure all classes are present
    return {
      CLASS_A_SAFE:     parsed.CLASS_A_SAFE     ?? DEFAULT_POLICY.CLASS_A_SAFE,
      CLASS_B_GOVERNED: parsed.CLASS_B_GOVERNED ?? DEFAULT_POLICY.CLASS_B_GOVERNED,
      CLASS_C_CORE:     parsed.CLASS_C_CORE     ?? DEFAULT_POLICY.CLASS_C_CORE,
    };
  } catch {
    logger.warn('update-policy-engine', 'Policy file corrupt — using defaults');
    return { ...DEFAULT_POLICY };
  }
}

function saveUpdatePolicyFile(config: UpdatePolicyConfig): void {
  mkdirSync(UPDATES_DIR, { recursive: true });
  writeFileSync(POLICY_FILE, JSON.stringify(config, null, 2), 'utf-8');
}

export function saveUpdatePolicy(config: UpdatePolicyConfig): void {
  saveUpdatePolicyFile(config);
  logger.info('update-policy-engine', 'Update policy saved', config);
}

export function getEffectivePolicyForClass(
  cls: UpdateClass,
  policy: UpdatePolicyConfig,
): UpdatePolicy {
  return policy[cls];
}

export function shouldAutoApply(cls: UpdateClass, policy: UpdatePolicyConfig): boolean {
  // CLASS_C can NEVER auto-apply regardless of policy
  if (cls === 'CLASS_C_CORE') return false;
  return policy[cls] === 'AUTO_APPLY';
}

export function requiresManualApproval(cls: UpdateClass, policy: UpdatePolicyConfig): boolean {
  if (cls === 'CLASS_C_CORE') return true; // always
  return policy[cls] === 'MANUAL_APPROVAL';
}

